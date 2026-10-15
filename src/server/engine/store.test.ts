import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-engine-store-test.sqlite";

const store = await import("./store.ts");

beforeEach(() => {
  store._resetForTest();
});

test("createEngineRun + getEngineRun : valeurs par défaut", () => {
  const r = store.createEngineRun({ conversation_id: "conv1", goal: "fais X" });
  assert.equal(r.conversation_id, "conv1");
  assert.equal(r.goal, "fais X");
  assert.equal(r.status, "created");
  assert.equal(r.phase, null);
  assert.equal(r.project_id, null);
  assert.equal(r.test_mode, false);
  const got = store.getEngineRun(r.id);
  assert.deepEqual(got, r);
});

test("updateEngineRun : progression de phase + artefacts", () => {
  const r = store.createEngineRun({ conversation_id: "c", goal: "g" });
  store.updateEngineRun(r.id, { status: "executing", phase: "execute", project_id: "proj-1", agentic_run_id: "ar-1" });
  const got = store.getEngineRun(r.id)!;
  assert.equal(got.status, "executing");
  assert.equal(got.phase, "execute");
  assert.equal(got.project_id, "proj-1");
  assert.equal(got.agentic_run_id, "ar-1");
});

test("updateEngineRun : allowlist H5 rejette un champ inconnu", () => {
  const r = store.createEngineRun({ conversation_id: "c", goal: "g" });
  assert.throws(
    () => store.updateEngineRun(r.id, { goal: "hack" } as never),
    /champ non autorisé/,
  );
});

test("listEngineRuns : filtré par conversation, ordre desc", () => {
  store.createEngineRun({ conversation_id: "A", goal: "1" });
  store.createEngineRun({ conversation_id: "A", goal: "2" });
  store.createEngineRun({ conversation_id: "B", goal: "3" });
  const a = store.listEngineRuns("A", "bibi");
  assert.equal(a.length, 2);
  assert.ok(a.every((r) => r.conversation_id === "A"));
});

test("countActiveForProject : compte les runs non terminaux", () => {
  const r1 = store.createEngineRun({ conversation_id: "c", goal: "g1", project_id: "P" });
  store.updateEngineRun(r1.id, { status: "executing" });
  const r2 = store.createEngineRun({ conversation_id: "c", goal: "g2", project_id: "P" });
  store.updateEngineRun(r2.id, { status: "done" }); // terminal → pas compté
  assert.equal(store.countActiveForProject("P"), 1);
  assert.equal(store.countActiveForProject("autre"), 0);
});

test("countActiveForConversation : protège aussi les runs sans projet", () => {
  const active = store.createEngineRun({ conversation_id: "conv-null", goal: "g1" });
  store.updateEngineRun(active.id, { status: "planning" });
  const done = store.createEngineRun({ conversation_id: "conv-null", goal: "g2" });
  store.updateEngineRun(done.id, { status: "done" });
  assert.equal(store.countActiveForConversation("conv-null"), 1);
  assert.equal(store.countActiveForConversation("autre"), 0);
});

test("reconcileEngineRunsAtBoot : marque les runs actifs orphelins interrupted", () => {
  const r1 = store.createEngineRun({ conversation_id: "c", goal: "g1" });
  store.updateEngineRun(r1.id, { status: "executing" });
  const r2 = store.createEngineRun({ conversation_id: "c", goal: "g2" });
  store.updateEngineRun(r2.id, { status: "done" });
  const n = store.reconcileEngineRunsAtBoot();
  assert.equal(n, 1);
  assert.equal(store.getEngineRun(r1.id)!.status, "interrupted");
  assert.equal(store.getEngineRun(r2.id)!.status, "done"); // inchangé
});
