// Spec 008 — tables cli_hook_runs / cli_hook_events, pagination, purge, colonne executor_runs.cli_session_id.
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-cli-hooks-store-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { db } = await import("../db.ts");
const {
  EVENTS_LIMIT_MAX,
  getCliHookRun,
  getExecutorRunCliSessionId,
  insertCliHookEvent,
  insertCliHookRun,
  listCliHookEvents,
  purgeCliHookRuns,
  setExecutorRunCliSessionId,
  updateCliHookRun,
} = await import("./store.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
});

test("store : run inséré avec jeton haché seulement ; vue sans token ; patch allowlisté", () => {
  insertCliHookRun({ runId: "r1", kind: "executor", tokenSha256: "ab".repeat(32), enforce: true, startedAt: "2026-10-13T10:00:00.000Z" });
  const run = getCliHookRun("r1");
  assert.ok(run);
  assert.equal(run.kind, "executor");
  assert.equal(run.enforce, true);
  assert.equal(run.state, "registered");
  assert.equal("token_sha256" in run, false);
  assert.equal(run.denied_count, 0);
  const stored = db.prepare("SELECT token_sha256 FROM cli_hook_runs WHERE run_id = 'r1'").get() as { token_sha256: string };
  assert.equal(stored.token_sha256, "ab".repeat(32));

  updateCliHookRun("r1", { state: "working", session_id: "sess", cost_usd: 0.25, denied_count: 2, repeat_max: 3 });
  const after1 = getCliHookRun("r1");
  assert.equal(after1?.state, "working");
  assert.equal(after1?.session_id, "sess");
  assert.equal(after1?.cost_usd, 0.25);
  assert.equal(after1?.denied_count, 2);
  assert.equal(after1?.repeat_max, 3);
  updateCliHookRun("r1", {});
  assert.throws(() => updateCliHookRun("r1", { token_sha256: "x" } as never), /Colonnage dynamique invalide/);
  assert.equal(getCliHookRun("inconnu"), null);
});

test("store : événements paginés par seq (after/limit ≤ 500), payload JSON décodé, illisible → {}", () => {
  insertCliHookRun({ runId: "r2", kind: "job", tokenSha256: "cd".repeat(32), enforce: false, startedAt: "2026-10-13T10:00:00.000Z" });
  for (let seq = 1; seq <= 12; seq += 1) {
    insertCliHookEvent({
      runId: "r2", seq, ts: `2026-10-13T10:00:${String(seq).padStart(2, "0")}.000Z`, event: seq % 2 ? "PreToolUse" : "PostToolUse",
      toolName: "Read", decision: seq % 2 ? "allow" : null, payloadJson: JSON.stringify({ n: seq }),
    });
  }
  db.prepare("INSERT INTO cli_hook_events (run_id, seq, ts, event, tool_name, decision, payload_json) VALUES ('r2', 13, 't', 'Stop', NULL, NULL, '{pas json')").run();
  const first = listCliHookEvents("r2", { limit: 5 });
  assert.deepEqual(first.map((e) => e.seq), [1, 2, 3, 4, 5]);
  assert.deepEqual(first[0].payload, { n: 1 });
  assert.equal(first[0].decision, "allow");
  const next = listCliHookEvents("r2", { after: 5, limit: 5 });
  assert.deepEqual(next.map((e) => e.seq), [6, 7, 8, 9, 10]);
  const tail = listCliHookEvents("r2", { after: 10 });
  assert.deepEqual(tail.map((e) => e.seq), [11, 12, 13]);
  assert.deepEqual(tail[2].payload, {});
  assert.equal(listCliHookEvents("r2", { after: -3, limit: 0 }).length, 13);
  assert.equal(listCliHookEvents("r2", { limit: 10_000 }).length, 13);
  assert.equal(EVENTS_LIMIT_MAX, 500);
  assert.deepEqual(listCliHookEvents("inconnu"), []);
});

test("store : purge des runs > 30 jours supprime aussi leurs événements, garde les récents", () => {
  insertCliHookRun({ runId: "old", kind: "council", tokenSha256: "ef".repeat(32), enforce: false, startedAt: "2026-08-01T00:00:00.000Z" });
  insertCliHookEvent({ runId: "old", seq: 1, ts: "2026-08-01T00:00:01.000Z", event: "SessionStart", toolName: null, decision: null, payloadJson: "{}" });
  const removed = purgeCliHookRuns("2026-09-13T00:00:00.000Z");
  assert.equal(removed, 1);
  assert.equal(getCliHookRun("old"), null);
  assert.deepEqual(listCliHookEvents("old"), []);
  assert.ok(getCliHookRun("r1"));
  assert.ok(getCliHookRun("r2"));
  assert.equal(listCliHookEvents("r2").length, 13);
});

test("store : executor_runs.cli_session_id existe (ALTER idempotent) et se met à jour", async () => {
  const cols = (db.prepare("PRAGMA table_info(executor_runs)").all() as Array<{ name: string }>).map((c) => c.name);
  assert.ok(cols.includes("cli_session_id"));
  const { createConversation, insertWorkOrder, decideWorkOrder, consumeAndCreateRun } = await import("../db.ts");
  const conv = createConversation("hooks", "direct");
  const wo = insertWorkOrder(conv.id, {
    project_name: "p", project_path: "/tmp/p", goal: "g", executor: "claude-code", tasks: [], constraints: [],
    files_to_create: [], files_to_modify: [], acceptance_criteria: [], risk_level: "low", requires_human_approval: true,
  });
  assert.ok(decideWorkOrder(wo.id, "approved"));
  const run = consumeAndCreateRun(wo.id, "claude-code", "/tmp/p");
  assert.ok(run);
  assert.equal(getExecutorRunCliSessionId(run.id), null);
  setExecutorRunCliSessionId(run.id, "sess-xyz");
  assert.equal(getExecutorRunCliSessionId(run.id), "sess-xyz");
  assert.equal(getExecutorRunCliSessionId("inconnu"), null);
});
