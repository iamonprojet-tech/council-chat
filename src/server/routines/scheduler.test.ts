// Routines (spec 002) — scheduler avec dépendances injectées.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? join(mkdtempSync(join(tmpdir(), "boby-routines-sched-")), "test.sqlite");

const store = await import("./store.ts");
const sched = await import("./scheduler.ts");
const { BudgetExceededError } = await import("../billing/budget.ts");
import type { SchedulerDeps } from "./scheduler.ts";
import type { CouncilResult } from "../telegram/council.ts";
import type { Routine, RoutineInput } from "./store.ts";

const NOW = new Date("2026-10-14T06:00:30.000Z"); // 08:00:30 Paris

interface Spy {
  telegram: string[];
  push: Array<{ title: string; body: string; tag?: string }>;
  recorded: string[];
  councilCalls: number;
}

function makeDeps(over: Partial<SchedulerDeps> = {}): { deps: SchedulerDeps; spy: Spy } {
  const spy: Spy = { telegram: [], push: [], recorded: [], councilCalls: 0 };
  const deps: SchedulerDeps = {
    now: () => NOW,
    isHalted: () => false,
    runCouncil: async (_prompt, agents): Promise<CouncilResult> => {
      spy.councilCalls++;
      return {
        question: _prompt,
        totalDurationMs: 1200,
        answers: agents.map((agent) => ({ agent, text: `avis de ${agent}`, durationMs: 1000 })),
      };
    },
    runAssistant: async () => ({ text: "réponse de l'assistant", usd: 0.01 }),
    assertWithinBudget: () => {},
    recordAgentCall: (agent) => {
      spy.recorded.push(agent);
    },
    estimateCost: () => 0.03,
    telegramReady: () => true,
    notifyTelegram: async (text) => {
      spy.telegram.push(text);
      return true;
    },
    sendPush: (p) => {
      spy.push.push({ title: p.title, body: p.body, tag: p.tag });
    },
    ...over,
  };
  return { deps, spy };
}

function notifyRoutine(over: Partial<RoutineInput> = {}): Routine {
  return store.createRoutine({
    name: "Rappel",
    cron: "0 8 * * *",
    tz: "Europe/Paris",
    action: { kind: "notify", text: "Bois de l'eau" },
    deliverTelegram: true,
    deliverPush: true,
    enabled: true,
    nextRunAt: "2026-10-14T06:00:00.000Z",
    ...over,
  });
}

beforeEach(() => {
  store._resetForTest();
  sched._resetSchedulerForTest();
  sched.setRoutinesEnabled(false);
});

test("scheduler: gate OFF → aucun run même si échu", async () => {
  notifyRoutine();
  const { deps, spy } = makeDeps();
  assert.deepEqual(await sched.runDueRoutines(deps), []);
  assert.equal(spy.telegram.length, 0);
});

test("scheduler: routine notify échue → run ok, livraison Telegram + push, échéance recalculée", async () => {
  sched.setRoutinesEnabled(true);
  const r = notifyRoutine();
  store.createRoutine({ ...r, name: "Plus tard", nextRunAt: "2026-10-14T07:00:00.000Z", action: r.action });
  const { deps, spy } = makeDeps();
  const ran = await sched.runDueRoutines(deps);
  assert.deepEqual(ran, [r.id], "seule la routine échue tourne");
  assert.equal(spy.telegram.length, 1);
  assert.match(spy.telegram[0], /⏰ Routine « Rappel »\n\nBois de l'eau/);
  assert.equal(spy.push.length, 1);
  assert.equal(spy.push[0].tag, `routine-${r.id}`);
  const after = store.getRoutine(r.id);
  assert.equal(after?.lastRunAt, NOW.toISOString());
  assert.equal(after?.nextRunAt, "2026-10-15T06:00:00.000Z", "lendemain 08:00 Paris");
  const runs = store.listRuns(r.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, "ok");
  assert.equal(runs[0].trigger, "schedule");
  assert.equal(runs[0].output, "Bois de l'eau");
  assert.deepEqual([runs[0].costUsd, runs[0].costKind], [null, null], "aucun appel d'IA compté : coût non mesuré");
});

test("scheduler: council_prompt → budget comptabilisé par agent répondant, sortie formatée", async () => {
  sched.setRoutinesEnabled(true);
  const r = notifyRoutine({
    action: { kind: "council_prompt", prompt: "Météo du projet ?", agents: ["claude", "codex"] },
    deliverPush: false,
  });
  const { deps, spy } = makeDeps({
    runCouncil: async (q, agents) => ({
      question: q,
      totalDurationMs: 1,
      answers: [
        { agent: agents[0], text: "ça avance", durationMs: 1500 },
        { agent: agents[1], text: "", durationMs: 10, error: "timeout" },
      ],
    }),
  });
  const run = await sched.runRoutine(r, "manual", deps);
  assert.equal(run.status, "ok");
  assert.deepEqual(spy.recorded, ["claude", "codex"], "réservés avant le spawn : surcompte si un agent échoue (overcount = safe)");
  assert.deepEqual([run.costUsd, run.costKind], [0.06, "estimated"], "coût du run = forfait compté par boby, marqué estimé");
  assert.match(run.output ?? "", /🧠 CLAUDE \(1\.5s\)\n\nça avance/);
  assert.equal(spy.push.length, 0, "push désactivé sur cette routine");
  assert.equal(spy.telegram.length, 1);
});

test("scheduler: assistant_prompt → la réponse de l'assistant devient la sortie, coût estimé, livraison", async () => {
  sched.setRoutinesEnabled(true);
  const r = notifyRoutine({ action: { kind: "assistant_prompt", assistantId: "a1", prompt: "Le point du matin ?" } });
  const seen: string[] = [];
  const { deps, spy } = makeDeps({
    runAssistant: async (routine, action) => { seen.push(`${routine.id}:${action.assistantId}:${action.prompt}`); return { text: "Rien à signaler.", usd: 0.01 }; },
  });
  const run = await sched.runRoutine(r, "manual", deps);
  assert.equal(run.status, "ok");
  assert.deepEqual(seen, [`${r.id}:a1:Le point du matin ?`]);
  assert.equal(run.output, "Rien à signaler.");
  assert.deepEqual([run.costUsd, run.costKind], [0.01, "estimated"]);
  assert.equal(spy.councilCalls, 0, "aucun council pour une routine d'assistant");
  assert.equal(spy.telegram.length, 1);
});

test("scheduler: assistant_prompt en échec → run error, rien livré", async () => {
  sched.setRoutinesEnabled(true);
  const r = notifyRoutine({ action: { kind: "assistant_prompt", assistantId: "a1", prompt: "?" } });
  const { deps, spy } = makeDeps({ runAssistant: async () => { throw new Error("assistant supprimé"); } });
  const run = await sched.runRoutine(r, "manual", deps);
  assert.equal(run.status, "error");
  assert.match(run.error ?? "", /assistant supprimé/);
  assert.equal(spy.telegram.length + spy.push.length, 0);
});

test("scheduler: budget dépassé → run error, rien livré", async () => {
  sched.setRoutinesEnabled(true);
  const r = notifyRoutine({ action: { kind: "council_prompt", prompt: "x", agents: ["claude"] } });
  const { deps, spy } = makeDeps({
    assertWithinBudget: () => {
      throw new BudgetExceededError(5, 5, 0.03);
    },
  });
  const run = await sched.runRoutine(r, "schedule", deps);
  assert.equal(run.status, "error");
  assert.match(run.error ?? "", /Budget quotidien dépassé/);
  assert.equal(run.costUsd, null, "refusé avant toute réservation : rien compté");
  assert.equal(spy.councilCalls, 0);
  assert.equal(spy.telegram.length + spy.push.length, 0);
});

test("scheduler: council sans aucune réponse → run error", async () => {
  sched.setRoutinesEnabled(true);
  const r = notifyRoutine({ action: { kind: "council_prompt", prompt: "x", agents: ["claude"] } });
  const { deps } = makeDeps({
    runCouncil: async (q) => ({ question: q, totalDurationMs: 1, answers: [{ agent: "claude", text: "", durationMs: 1, error: "exit 1" }] }),
  });
  const run = await sched.runRoutine(r, "manual", deps);
  assert.equal(run.status, "error");
  assert.match(run.error ?? "", /council sans réponse — claude: exit 1/);
});

test("scheduler: kill-switch autonomie → run skipped sans livraison", async () => {
  sched.setRoutinesEnabled(true);
  const r = notifyRoutine();
  const { deps, spy } = makeDeps({ isHalted: () => true });
  const run = await sched.runRoutine(r, "schedule", deps);
  assert.equal(run.status, "skipped");
  assert.equal(spy.telegram.length, 0);
});

test("scheduler: Telegram non prêt → push seul, run quand même ok", async () => {
  sched.setRoutinesEnabled(true);
  const r = notifyRoutine();
  const { deps, spy } = makeDeps({ telegramReady: () => false });
  const run = await sched.runRoutine(r, "manual", deps);
  assert.equal(run.status, "ok");
  assert.equal(spy.telegram.length, 0);
  assert.equal(spy.push.length, 1);
});

test("scheduler: verrou — deux exécutions concurrentes de la même routine → une seule", async () => {
  sched.setRoutinesEnabled(true);
  const r = notifyRoutine({ action: { kind: "council_prompt", prompt: "lent", agents: ["claude"] } });
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => {
    release = res;
  });
  const { deps } = makeDeps({
    runCouncil: async (q) => {
      await gate;
      return { question: q, totalDurationMs: 1, answers: [{ agent: "claude", text: "ok", durationMs: 1 }] };
    },
  });
  const first = sched.runRoutine(r, "manual", deps);
  assert.equal(sched.isRoutineRunning(r.id), true);
  await assert.rejects(sched.runRoutine(r, "manual", deps), sched.RoutineBusyError);
  release();
  assert.equal((await first).status, "ok");
  assert.equal(sched.isRoutineRunning(r.id), false);
  assert.equal(store.listRuns(r.id).length, 1);
});

test("scheduler: cron devenu invalide en base → échéance nulle, run quand même tenté", async () => {
  sched.setRoutinesEnabled(true);
  const r = notifyRoutine({ cron: "0 8 * * *" });
  // Corruption volontaire hors API (l'API refuse un cron invalide).
  const { db } = await import("../db.ts");
  db.prepare("UPDATE routines SET cron = ? WHERE id = ?").run("pas un cron", r.id);
  const { deps } = makeDeps();
  const ran = await sched.runDueRoutines(deps);
  assert.deepEqual(ran, [r.id]);
  assert.equal(store.getRoutine(r.id)?.nextRunAt, null, "plus d'échéance : la routine ne rejouera pas en boucle");
});

test("scheduler: budget vérifié sur la SOMME des estimations du council (finding Codex)", async () => {
  sched.setRoutinesEnabled(true);
  const r = notifyRoutine({ action: { kind: "council_prompt", prompt: "x", agents: ["claude", "codex"] } });
  const asserted: number[] = [];
  const { deps, spy } = makeDeps({
    estimateCost: (agent) => (agent === "claude" ? 0.25 : 0.5),
    assertWithinBudget: (usd) => {
      asserted.push(usd);
      if (usd > 0.6) throw new BudgetExceededError(0, 0.6, usd);
    },
  });
  const run = await sched.runRoutine(r, "manual", deps);
  assert.deepEqual(asserted, [0.75], "une seule vérification, sur le total");
  assert.equal(run.status, "error");
  assert.equal(spy.councilCalls, 0, "le council n'est pas lancé");
});

test("scheduler: désactivation globale pendant un lot → les routines suivantes ne démarrent pas (finding Codex P1)", async () => {
  sched.setRoutinesEnabled(true);
  const a = notifyRoutine({ name: "A", nextRunAt: "2026-10-14T05:59:00.000Z", action: { kind: "council_prompt", prompt: "x", agents: ["claude"] } });
  const b = notifyRoutine({ name: "B" });
  const { deps, spy } = makeDeps({
    runCouncil: async (q) => {
      sched.setRoutinesEnabled(false); // Bibi coupe pendant que A attend le council
      return { question: q, totalDurationMs: 1, answers: [{ agent: "claude", text: "ok", durationMs: 1 }] };
    },
  });
  const ran = await sched.runDueRoutines(deps);
  assert.deepEqual(ran, [a.id]);
  assert.equal(store.listRuns(b.id).length, 0, "B n'a pas tourné");
  assert.equal(store.getRoutine(b.id)?.nextRunAt, "2026-10-14T06:00:00.000Z", "échéance de B intacte");
  assert.equal(spy.telegram.length, 1);
});

test("scheduler: routine suspendue, replanifiée ou supprimée pendant un lot → ignorée (finding Codex P1)", async () => {
  sched.setRoutinesEnabled(true);
  const a = notifyRoutine({ name: "A", nextRunAt: "2026-10-14T05:58:00.000Z", action: { kind: "council_prompt", prompt: "x", agents: ["claude"] } });
  const b = notifyRoutine({ name: "B", nextRunAt: "2026-10-14T05:59:00.000Z" });
  const c = notifyRoutine({ name: "C", nextRunAt: "2026-10-14T06:00:00.000Z" });
  const d = notifyRoutine({ name: "D", nextRunAt: "2026-10-14T06:00:01.000Z" });
  const { deps, spy } = makeDeps({
    runCouncil: async (q) => {
      store.updateRoutine(b.id, { enabled: false, nextRunAt: null });
      store.updateRoutine(c.id, { nextRunAt: "2026-10-20T06:00:00.000Z" });
      store.deleteRoutine(d.id);
      return { question: q, totalDurationMs: 1, answers: [{ agent: "claude", text: "ok", durationMs: 1 }] };
    },
  });
  const ran = await sched.runDueRoutines(deps);
  assert.deepEqual(ran, [a.id]);
  assert.equal(store.listRuns(b.id).length, 0);
  assert.equal(store.listRuns(c.id).length, 0);
  assert.equal(store.getRoutine(c.id)?.nextRunAt, "2026-10-20T06:00:00.000Z", "replanification respectée");
  assert.equal(store.getRoutine(d.id), null);
  assert.equal(spy.telegram.length, 1, "seule A a livré");
});

test("scheduler: deux routines concurrentes ne dépassent pas ensemble le plafond (finding Codex #192)", async () => {
  sched.setRoutinesEnabled(true);
  const a = notifyRoutine({ name: "A", action: { kind: "council_prompt", prompt: "a", agents: ["claude"] } });
  const b = notifyRoutine({ name: "B", action: { kind: "council_prompt", prompt: "b", agents: ["claude"] } });
  // Grand livre partagé : plafond 0.05, chaque council estimé 0.03 → un seul passe.
  let ledger = 0;
  const CAP = 0.05;
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => {
    release = res;
  });
  const { deps, spy } = makeDeps({
    estimateCost: () => 0.03,
    assertWithinBudget: (usd) => {
      if (ledger + usd > CAP) throw new BudgetExceededError(ledger, CAP, usd);
    },
    recordAgentCall: (_agent, usd) => {
      ledger += usd;
    },
    runCouncil: async (q) => {
      await gate;
      return { question: q, totalDurationMs: 1, answers: [{ agent: "claude", text: "ok", durationMs: 1 }] };
    },
  });
  const runA = sched.runRoutine(a, "manual", deps); // réserve 0.03 avant d'attendre le council
  const runB = await sched.runRoutine(b, "manual", deps); // 0.03 + 0.03 > 0.05 → refusé immédiatement
  assert.equal(runB.status, "error");
  assert.match(runB.error ?? "", /Budget quotidien dépassé/);
  release();
  assert.equal((await runA).status, "ok");
  assert.equal(ledger, 0.03, "une seule réservation enregistrée");
  assert.equal(spy.telegram.length, 1, "seule A a livré");
});

test("scheduler: start/stop idempotents", () => {
  sched.startRoutinesScheduler();
  sched.startRoutinesScheduler();
  sched.stopRoutinesScheduler();
  sched.stopRoutinesScheduler();
});
