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
  });

  const saved = store.getRun(run.id)!;
  assert.equal(saved.status, "aborted");
  assert.equal(saved.pending, null);
  assert.equal(saved.confirm_id, null);
  assert.equal(saved.pending_tool_id, null);
  assert.equal(store.getLatestApprovalReceipt(run.id)?.decision, "denied");
});
