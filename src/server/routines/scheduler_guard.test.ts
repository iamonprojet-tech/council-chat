// Spec 007 (déclencheur 8) — runs `error` consécutifs d'une routine :
// 2 → steering (notification), 3 → constrained (run suivant sauté), 4 → stopped
// (`enabled=false`) ; un `ok` remet à zéro ; `guard.enabled=false` neutralise tout.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-routines-guard-")), "test.sqlite");

const store = await import("./store.ts");
const sched = await import("./scheduler.ts");
const { db, setSetting } = await import("../db.ts");
import type { SchedulerDeps } from "./scheduler.ts";
import type { CouncilResult } from "../telegram/council.ts";
import type { Routine } from "./store.ts";

interface Spy {
  telegram: string[];
  push: Array<{ title: string; body: string; tag?: string }>;
  councilCalls: number;
}

function makeDeps(behaviour: { fail: boolean }): { deps: SchedulerDeps; spy: Spy } {
  const spy: Spy = { telegram: [], push: [], councilCalls: 0 };
  const deps: SchedulerDeps = {
    now: () => new Date("2026-10-14T06:00:30.000Z"),
    isHalted: () => false,
    runCouncil: async (prompt, agents): Promise<CouncilResult> => {
      spy.councilCalls++;
      if (behaviour.fail) throw new Error("council KO");
      return { question: prompt, totalDurationMs: 1, answers: agents.map((agent) => ({ agent, text: `avis de ${agent}`, durationMs: 1 })) };
    },
    runAssistant: async () => ({ text: "ok", usd: 0 }),
    assertWithinBudget: () => {},
    recordAgentCall: () => {},
    estimateCost: () => 0.03,
    telegramReady: () => true,
    notifyTelegram: async (text) => { spy.telegram.push(text); return true; },
    sendPush: (p) => { spy.push.push({ title: p.title, body: p.body, tag: p.tag }); },
  };
  return { deps, spy };
}

function councilRoutine(name = "Veille"): Routine {
  return store.createRoutine({
    name,
    cron: "0 8 * * *",
    tz: "Europe/Paris",
    action: { kind: "council_prompt", prompt: "météo ?", agents: ["claude"] },
    deliverTelegram: true,
    deliverPush: true,
    enabled: true,
    nextRunAt: "2026-10-14T06:00:00.000Z",
  });
}

/** Pushes du garde-fou seulement : la livraison d'un run ok pousse aussi (tag routine-<id>). */
function guardPushes(spy: Spy): Spy["push"] {
  return spy.push.filter((p) => p.tag?.startsWith("guard-routine-"));
}

function guardAudits(routineId: string): Array<Record<string, unknown>> {
  return (db.prepare(
    "SELECT payload_json FROM audit_events WHERE kind='routine.guard' AND json_extract(payload_json,'$.routine_id')=? ORDER BY rowid",
  ).all(routineId) as Array<{ payload_json: string }>).map((r) => JSON.parse(r.payload_json) as Record<string, unknown>);
}

beforeEach(() => {
  store._resetForTest();
  sched._resetSchedulerForTest();
  db.prepare("DELETE FROM settings WHERE key LIKE 'guard.%'").run();
});

test("routine : erreurs 2 / 3 / 4 → notification / run suivant skipped / enabled=false", async () => {
  const r = councilRoutine();
  const { deps, spy } = makeDeps({ fail: true });

  assert.equal((await sched.runRoutine(r, "manual", deps)).status, "error");
  assert.equal(spy.push.length, 0, "1 erreur : rien");

  assert.equal((await sched.runRoutine(r, "manual", deps)).status, "error");
  assert.equal(spy.push.length, 1, "2 erreurs : steering, notification");
  assert.equal(spy.push[0].tag, `guard-routine-${r.id}`);
  assert.match(spy.push[0].body, /surveillée — 2 runs en erreur consécutifs/);
  assert.equal(spy.telegram.length, 1);
  assert.match(spy.telegram[0], /⚠️ Garde-fou boby : routine « Veille » surveillée/);

  assert.equal((await sched.runRoutine(r, "manual", deps)).status, "error");
  assert.equal(spy.push.length, 2, "3 erreurs : constrained");
  assert.match(spy.push[1].body, /prochain run sauté/);

  const skipped = await sched.runRoutine(r, "schedule", deps);
  assert.equal(skipped.status, "skipped");
  assert.equal(skipped.error, sched.ROUTINE_GUARD_SKIP_REASON);
  assert.equal(spy.councilCalls, 3, "le run sauté n'appelle pas le council");
  assert.equal(store.getRoutine(r.id)?.enabled, true, "toujours active après le run sauté");

  const fourth = await sched.runRoutine(r, "manual", deps);
  assert.equal(fourth.status, "error");
  assert.equal(spy.councilCalls, 4, "après le run sauté, un nouvel essai a lieu");
  assert.equal(store.getRoutine(r.id)?.enabled, false, "4 erreurs : stopped, routine désactivée");
  assert.equal(spy.push.length, 3);
  assert.match(spy.push[2].body, /désactivée — 4 runs en erreur consécutifs/);
  assert.equal(spy.telegram.length, 2);
  assert.match(spy.telegram[1], /⛔ Garde-fou boby : routine « Veille » désactivée/);

  const audits = guardAudits(r.id);
  assert.deepEqual(audits.map((a) => [a.from, a.to, a.beat]), [
    ["healthy", "steering", 2],
    ["steering", "constrained", 3],
    ["constrained", "stopped", 4],
  ]);
  for (const a of audits) assert.deepEqual(a.trigger, ["error_streak"]);
  assert.equal(store.listRuns(r.id).filter((run) => run.status === "skipped").length, 1);
});

test("routine : un run ok remet la série à zéro", async () => {
  const r = councilRoutine("Reset");
  const behaviour = { fail: true };
  const { deps, spy } = makeDeps(behaviour);
  await sched.runRoutine(r, "manual", deps);
  await sched.runRoutine(r, "manual", deps);
  assert.equal(guardPushes(spy).length, 1, "steering après 2 erreurs");
  behaviour.fail = false;
  assert.equal((await sched.runRoutine(r, "manual", deps)).status, "ok");
  behaviour.fail = true;
  await sched.runRoutine(r, "manual", deps);
  assert.equal(guardPushes(spy).length, 1, "1 erreur après un ok : rien");
  await sched.runRoutine(r, "manual", deps);
  assert.equal(guardPushes(spy).length, 2, "2 erreurs → steering de nouveau, pas constrained");
  assert.match(guardPushes(spy)[1].body, /surveillée/);
  assert.equal((await sched.runRoutine(r, "manual", deps)).status, "error", "aucun run sauté : le palier constrained n'est pas atteint");
  assert.equal(store.getRoutine(r.id)?.enabled, true);
});

test("routine : guard.enabled=false → aucune notification, aucun run sauté, routine intacte", async () => {
  setSetting("guard.enabled", "false");
  const r = councilRoutine("Libre");
  const { deps, spy } = makeDeps({ fail: true });
  for (let i = 0; i < 5; i++) assert.equal((await sched.runRoutine(r, "manual", deps)).status, "error");
  assert.equal(spy.push.length, 0);
  assert.equal(spy.telegram.length, 0);
  assert.equal(spy.councilCalls, 5);
  assert.equal(store.getRoutine(r.id)?.enabled, true);
  assert.deepEqual(guardAudits(r.id), []);
});

test("routine : le kill-switch prime sur le run sauté du garde-fou", async () => {
  const r = councilRoutine("Halt");
  const { deps } = makeDeps({ fail: true });
  for (let i = 0; i < 3; i++) await sched.runRoutine(r, "manual", deps);
  const halted = await sched.runRoutine(r, "schedule", { ...deps, isHalted: () => true });
  assert.equal(halted.status, "skipped");
  assert.equal(halted.error, "autonomy.halt actif");
  const skipped = await sched.runRoutine(r, "schedule", deps);
  assert.equal(skipped.error, sched.ROUTINE_GUARD_SKIP_REASON, "le run sauté du garde-fou reste dû après le halt");
});
