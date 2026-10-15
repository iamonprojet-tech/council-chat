import "./test_helpers/force_test_db.ts";
// S.5 + traçage des effets : un effet est tracé au moment où il part vraiment
// et à son retour ; une mission coupée par l'extinction finit `aborted`, avec
// « résultat à vérifier » seulement si un effet était parti sans revenir.

import { test } from "node:test";
import assert from "node:assert/strict";
import { db } from "./db.ts";
import { createEngineRun, getEngineRun, reconcileEngineRunsAtBootDetailed, updateEngineRun } from "./engine/store.ts";
import { decisionEffectState, trackEffect } from "./effect_log.ts";
import { callTool, getAdapter, setServerStateForConv } from "./mcp/gateway/gateway.ts";

const effects = (conv: string) => db.prepare(
  "SELECT started_at, finished_at, outcome FROM effect_dispatches WHERE conversation_id=? ORDER BY id",
).all(conv) as { started_at: string; finished_at: string | null; outcome: string | null }[];

function executingMission() {
  const run = createEngineRun({ conversation_id: `c-${Math.random()}`, goal: "g" });
  updateEngineRun(run.id, { status: "executing", phase: "execute" });
  return run.id;
}

test("extinction pendant un effet parti : mission aborted + résultat à vérifier", () => {
  const id = executingMission();
  trackEffect({ conversation_id: `engine:${id}`, tool: "github.create_pr" }).start();
  reconcileEngineRunsAtBootDetailed();
  const run = getEngineRun(id)!;
  assert.equal(run.status, "aborted");
  assert.equal(run.result_to_verify, true);
  assert.equal(effects(`engine:${id}`)[0]!.outcome, "cut");
  const audit = db.prepare(
    "SELECT payload_json FROM audit_events WHERE kind='engine.interrupted_at_boot' AND json_extract(payload_json,'$.run_id')=?",
  ).get(id) as { payload_json: string };
  assert.equal(JSON.parse(audit.payload_json).effect_outcome, "unknown");
});

test("extinction sans effet en cours : aborted sans la mention, projet resynchronisé", () => {
  const ts = new Date().toISOString();
  const projectId = `p-${Math.random()}`;
  db.prepare("INSERT INTO projects (id,name,root_path,color,created_at,updated_at,slug,status) VALUES (?,?,?,?,?,?,?,?)")
    .run(projectId, projectId, null, "#fff", ts, ts, projectId, "building");
  const run = createEngineRun({ conversation_id: `c-${Math.random()}`, goal: "g", project_id: projectId });
  updateEngineRun(run.id, { status: "executing" });
  reconcileEngineRunsAtBootDetailed();
  assert.equal(getEngineRun(run.id)!.status, "aborted");
  assert.equal(getEngineRun(run.id)!.result_to_verify, false);
  assert.equal((db.prepare("SELECT status FROM projects WHERE id=?").get(projectId) as { status: string }).status, "cancelled");
});

test("effet fini avant l'extinction : pas de mention ; aucune reprise d'effet au redémarrage", () => {
  const id = executingMission();
  const effect = trackEffect({ conversation_id: `engine:${id}`, tool: "tavily.search" });
  effect.start();
  effect.end(true);
  const before = (db.prepare("SELECT COUNT(*) AS n FROM effect_dispatches").get() as { n: number }).n;
  reconcileEngineRunsAtBootDetailed();
  reconcileEngineRunsAtBootDetailed();
  assert.equal(getEngineRun(id)!.status, "aborted");
  assert.equal(getEngineRun(id)!.result_to_verify, false);
  assert.equal(effects(`engine:${id}`)[0]!.outcome, "ok");
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM effect_dispatches").get() as { n: number }).n, before, "rien n'est relancé");
});

test("mission sous Continuity (writer ACTIVE) : reste interrupted, reprenable par sa reprise canonique", () => {
  const id = executingMission();
  const ts = new Date().toISOString();
  db.prepare(`INSERT INTO continuity_mission_runs (run_id, mission_id, provider, cli, state, access_mode,
    worker_instance_id, worker_pid, worker_start_token, started_at, last_heartbeat_at)
    VALUES (?,?,'p','c','ACTIVE','READ_ONLY','w',1,'t',?,?)`).run(`cr-${id}`, id, ts, ts);
  trackEffect({ conversation_id: `engine:${id}`, tool: "x" }).start();
  reconcileEngineRunsAtBootDetailed();
  assert.equal(getEngineRun(id)!.status, "interrupted");
  assert.equal(getEngineRun(id)!.result_to_verify, true);
});

test("« Annuler » possible seulement tant qu'aucun effet n'est parti depuis la décision", () => {
  const conv = `workflow:${Math.random()}`;
  const earlier = trackEffect({ conversation_id: conv, tool: "a" });
  earlier.start();
  earlier.end(true);
  const decidedAt = new Date(Date.now() + 1).toISOString();
  while (new Date().toISOString() < decidedAt) { /* horodatage strictement postérieur */ }
  assert.deepEqual(decisionEffectState({ conversation_id: conv }, decidedAt, true), { cancellable: true, effect_started_at: null });
  assert.deepEqual(decisionEffectState({ conversation_id: conv }, decidedAt, false), { cancellable: false, effect_started_at: null });
  trackEffect({ conversation_id: conv, run_id: "r1", tool: "b" }).start();
  const after = decisionEffectState({ run_id: "r1" }, decidedAt, true);
  assert.equal(after.cancellable, false);
  assert.ok(after.effect_started_at! >= decidedAt);
  assert.equal(decisionEffectState({ conversation_id: conv }, decidedAt, true).cancellable, false);
});

test("passerelle : l'effet est tracé avant l'appel de l'adaptateur et clos à son retour", async () => {
  const conv = `conv-gw-${Math.random()}`;
  const adapter = getAdapter("tavily")!;
  const { call, isConnected } = adapter;
  let seen: ReturnType<typeof effects> = [];
  adapter.isConnected = () => true;
  adapter.call = async () => {
    seen = effects(conv);
    return { ok: true, data: {} };
  };
  setServerStateForConv(conv, "tavily", { enabled: true, grantedScopes: ["web:read"] });
  try {
    const res = await callTool({ server: "tavily", tool: "tavily.search", args: { query: "météo" }, conversationId: conv,
      origin: { kind: "chat", user_id: "bibi", run_id: "run-gw", simulation: false, guard_level: "healthy" } });
    assert.equal(res.status, 200);
  } finally {
    adapter.call = call;
    adapter.isConnected = isConnected;
  }
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.outcome, null, "parti, pas encore revenu, pendant l'appel");
  const [row] = effects(conv);
  assert.equal(row!.outcome, "ok");
  assert.ok(row!.finished_at);
  assert.equal(decisionEffectState({ run_id: "run-gw" }, "2000-01-01T00:00:00.000Z", true).cancellable, false);
});

test("passerelle : un appel HTTP direct n'est jamais attribué à une mission", async () => {
  const adapter = getAdapter("tavily")!;
  const { call, isConnected } = adapter;
  adapter.isConnected = () => true;
  adapter.call = async () => ({ ok: true, data: {} });
  const conv = `engine:direct-${Math.random()}`;
  setServerStateForConv(conv, "tavily", { enabled: true, grantedScopes: ["web:read"] });
  try {
    await callTool({ server: "tavily", tool: "tavily.search", args: { query: "x" }, conversationId: conv, direct: true });
  } finally {
    adapter.call = call;
    adapter.isConnected = isConnected;
  }
  assert.equal(effects(conv).length, 0);
  assert.equal(effects(`tools-invoke:${conv}`).length, 1);
});

test("passerelle : un refus avant l'adaptateur ne trace aucun effet", async () => {
  const conv = `conv-gw-off-${Math.random()}`;
  const res = await callTool({ server: "tavily", tool: "tavily.search", args: { query: "x" }, conversationId: conv });
  assert.equal(res.status, 403);
  assert.equal(effects(conv).length, 0);
});
