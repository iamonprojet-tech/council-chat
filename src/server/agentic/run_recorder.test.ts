import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-agentic-recorder-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const store = await import("./store.ts");
const { dbRecorder } = await import("./run_recorder.ts");

test("un terminal nettoie tout l'état de pause sans effacer sa trace", () => {
  store._resetForTest();
  const run = store.createRun({
    user_id: "bibi",
    conversation_id: "c",
    goal: "g",
    model: "m",
  });
  store.updateRun(run.id, {
    status: "needs_confirm",
    pending: {
      queue: [{ id: "call-1", name: "github__create_issue", arguments: "{}" }],
      iteration: 1,
      total_tool_calls: 1,
    },
    confirm_id: "confirm-1",
    pending_tool_id: "github.create_issue",
  });
  store.appendApprovalReceipt(run.id, {
    iteration: 1,
    tool_id: "github.create_issue",
    decision: "denied",
  });

  dbRecorder(run.id).onTerminal({
    status: "aborted",
    final_text: null,
    error: "arrêt de test",
    messages: [],
    iterations: 1,
    tool_calls: 1,
    cost_usd: null,
  });

  const saved = store.getRun(run.id)!;
  assert.equal(saved.status, "aborted");
  assert.equal(saved.pending, null);
  assert.equal(saved.confirm_id, null);
  assert.equal(saved.pending_tool_id, null);
  assert.equal(store.getLatestApprovalReceipt(run.id)?.decision, "denied");
});

test("coût du run : écrit estimé à la pause et en fin de run, rien quand il n'est pas mesuré", () => {
  store._resetForTest();
  const run = store.createRun({ user_id: "bibi", conversation_id: "c", goal: "g", model: "m" });
  const rec = dbRecorder(run.id);
  const pending = { queue: [], iteration: 1, total_tool_calls: 0, cost_usd: 0.012 };
  rec.onPause({ messages: [], pending, confirm_id: "k", pending_tool_id: "t", iterations: 1, tool_calls: 0, cost_usd: 0.012 });
  assert.deepEqual([store.getRun(run.id)!.cost_usd, store.getRun(run.id)!.cost_kind], [0.012, "estimated"]);
  rec.onTerminal({ status: "done", final_text: "ok", messages: [], iterations: 2, tool_calls: 0, cost_usd: 0.03 });
  assert.deepEqual([store.getRun(run.id)!.cost_usd, store.getRun(run.id)!.cost_kind], [0.03, "estimated"]);

  const idle = store.createRun({ user_id: "bibi", conversation_id: "c", goal: "g", model: "m" });
  dbRecorder(idle.id).onTerminal({ status: "aborted", final_text: null, messages: [], iterations: 0, tool_calls: 0, cost_usd: null });
  assert.deepEqual([store.getRun(idle.id)!.cost_usd, store.getRun(idle.id)!.cost_kind], [null, null]);
});
