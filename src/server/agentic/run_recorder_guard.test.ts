// Spec 007 — palier du garde-fou persisté sur le run ; push dès `constrained`,
// push + Telegram à `stopped` (client Telegram absent ici : best-effort, aucune erreur).

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-agentic-recorder-guard-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const store = await import("./store.ts");
const { dbRecorder } = await import("./run_recorder.ts");
const { deletePushSubscription, insertPushSubscription, listPushSubscriptions } = await import("../db.ts");
const triggers = await import("../push/triggers.ts");
const { addLiveEmit } = await import("../live.ts");

test("onGuard persiste guard_level/guard_reason et notifie aux paliers constrained et stopped", () => {
  store._resetForTest();
  const run = store.createRun({ user_id: "bibi", conversation_id: "c", goal: "g", model: "m" });
  const sent: Array<{ tag?: string; title: string; body: string }> = [];
  for (const s of listPushSubscriptions()) deletePushSubscription(s.id);
  insertPushSubscription({ endpoint: "https://push.example.test/guard", p256dh: "k", auth: "a", label: "test", user_agent: "node:test" });
  triggers._resetTriggersForTest();
  triggers._setSenderForTest((p) => { sent.push({ tag: p.tag, title: p.title, body: p.body }); });
  triggers.setPushTriggersEnabled(true);
  // Bureau v3 : chaque palier part aussi en direct (anneau d'alerte au poste).
  const live: unknown[] = [];
  const off = addLiveEmit((e) => { if (e.type === "run.guard") live.push(e); });
  try {
    const recorder = dbRecorder(run.id);
    assert.equal(recorder.run_id, run.id);

    recorder.onGuard!({ level: "steering", reason: "appels d'outil identiques répétés (3× fs.read)" });
    let saved = store.getRun(run.id)!;
    assert.equal(saved.guard_level, "steering");
    assert.equal(saved.guard_reason, "appels d'outil identiques répétés (3× fs.read)");
    assert.equal(sent.length, 0, "steering : audit seulement, pas de push");

    recorder.onGuard!({ level: "constrained", reason: "erreurs d'outil consécutives (5)" });
    saved = store.getRun(run.id)!;
    assert.equal(saved.guard_level, "constrained");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.tag, `guard-${run.id}`);
    assert.match(sent[0]!.title, /bridé/);
    assert.match(sent[0]!.body, /constrained/);
    assert.match(sent[0]!.body, /erreurs d'outil consécutives/);

    recorder.onGuard!({ level: "stopped", reason: null });
    saved = store.getRun(run.id)!;
    assert.equal(saved.guard_level, "stopped");
    assert.equal(saved.guard_reason, null);
    assert.equal(sent.length, 2);
    assert.equal(sent[1]!.tag, `guard-${run.id}-stopped`, "tag distinct : la déduplication 60 s ne doit pas avaler l'arrêt");
    assert.match(sent[1]!.title, /arrêté/);

    recorder.onGuard!({ level: "healthy", reason: null });
    assert.equal(store.getRun(run.id)!.guard_level, "healthy");
    assert.equal(sent.length, 2, "la récupération ne notifie pas");
    assert.deepEqual(live.map((e) => (e as { level: string }).level), ["steering", "constrained", "stopped", "healthy"]);
    assert.deepEqual(live[1], { type: "run.guard", surface: "agentic", runId: run.id, level: "constrained", reason: "erreurs d'outil consécutives (5)" });
  } finally {
    off();
    triggers._setSenderForTest(null);
    for (const s of listPushSubscriptions()) deletePushSubscription(s.id);
  }
});
