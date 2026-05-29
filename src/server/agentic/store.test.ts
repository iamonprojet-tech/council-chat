// L1.3 — Tests de la persistance des runs agentiques.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-agentic-store-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const store = await import("./store.ts");

describe("agentic store", () => {
  beforeEach(() => store._resetForTest());

  it("createRun puis getRun round-trip", () => {
    const r = store.createRun({
      user_id: "bibi",
      conversation_id: "agentic:x1",
      goal: "cherche X",
      model: "anthropic/claude-opus-4.8",
    });
    assert.equal(r.status, "running");
    assert.equal(r.iterations, 0);
    assert.deepEqual(r.messages, []);
    assert.equal(r.pending, null);
    const got = store.getRun(r.id)!;
    assert.equal(got.goal, "cherche X");
    assert.equal(got.model, "anthropic/claude-opus-4.8");
  });

  it("updateRun persiste messages + pending (JSON) et le statut", () => {
    const r = store.createRun({ user_id: "bibi", conversation_id: "c", goal: "g", model: "m" });
    const messages = [
      { role: "system", content: "sys" },
      { role: "user", content: "g" },
      { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "x", arguments: "{}" } }] },
    ];
    const pending = {
      queue: [{ id: "c1", name: "danger__delete", arguments: '{"id":1}' }],
      iteration: 1,
      total_tool_calls: 1,
    };
    store.updateRun(r.id, {
      status: "needs_confirm",
      messages,
      pending,
      confirm_id: "cf-123",
      pending_tool_id: "danger.delete",
      iterations: 1,
      tool_calls: 1,
    });
    const got = store.getRun(r.id)!;
    assert.equal(got.status, "needs_confirm");
    assert.equal(got.confirm_id, "cf-123");
    assert.equal(got.pending_tool_id, "danger.delete");
    assert.equal(got.messages.length, 3);
    assert.equal(got.pending?.queue[0]?.name, "danger__delete");
    assert.equal(got.pending?.iteration, 1);
  });

  it("updateRun nettoie pending=null", () => {
    const r = store.createRun({ user_id: "bibi", conversation_id: "c", goal: "g", model: "m" });
    store.updateRun(r.id, { pending: { queue: [], iteration: 2, total_tool_calls: 3 }, confirm_id: "z" });
    store.updateRun(r.id, { status: "done", pending: null, confirm_id: null, final_text: "fini" });
    const got = store.getRun(r.id)!;
    assert.equal(got.pending, null);
    assert.equal(got.confirm_id, null);
    assert.equal(got.final_text, "fini");
  });

  it("updateRun rejette un champ hors allowlist (H5)", () => {
    const r = store.createRun({ user_id: "bibi", conversation_id: "c", goal: "g", model: "m" });
    assert.throws(
      () => store.updateRun(r.id, { ["status; DROP TABLE agentic_runs"]: "x" } as never),
      /allowlist/,
    );
  });

  it("appendEvent ordonne par seq, listEvents relit la trace", () => {
    const r = store.createRun({ user_id: "bibi", conversation_id: "c", goal: "g", model: "m" });
    store.appendEvent(r.id, { iteration: 1, fn_name: "tavily__search", tool_id: "tavily.search", args: { query: "x" }, ok: true, result_preview: '{"items":[]}' });
    store.appendEvent(r.id, { iteration: 1, fn_name: "gh__create_pr", tool_id: "gh.create_pr", args: {}, ok: false, error: "boom" });
    store.appendEvent(r.id, { iteration: 2, fn_name: "x", tool_id: null, args: {}, ok: false, blocked_by_safety: true, error: "ASI01" });
    const evts = store.listEvents(r.id);
    assert.equal(evts.length, 3);
    assert.deepEqual(evts.map((e) => e.seq), [1, 2, 3]);
    assert.equal(evts[0]!.ok, true);
    assert.deepEqual(evts[0]!.args, { query: "x" });
    assert.equal(evts[1]!.error, "boom");
    assert.equal(evts[2]!.blocked_by_safety, true);
    assert.equal(evts[2]!.tool_id, null);
  });

  it("listRuns filtre par user_id, tri desc", () => {
    store.createRun({ user_id: "bibi", conversation_id: "c1", goal: "a", model: "m" });
    store.createRun({ user_id: "autre", conversation_id: "c2", goal: "b", model: "m" });
    const mine = store.listRuns("bibi", 10);
    assert.equal(mine.length, 1);
    assert.equal(mine[0]!.goal, "a");
  });
});
