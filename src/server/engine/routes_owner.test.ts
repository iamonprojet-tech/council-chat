// S.3 — Propriétaire des missions : une mission appartient à l'utilisateur qui
// l'a créée. Un autre utilisateur ne la voit dans aucune liste et reçoit 404
// (jamais 403 : l'existence n'est pas révélée) sur toute lecture ou action.

import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import Fastify from "fastify";

const TMP = `/tmp/boby-engine-owner-${process.pid}`;
mkdirSync(resolve(TMP, "projects"), { recursive: true });
process.env.BOBY_DB_PATH = resolve(TMP, "db.sqlite");
process.env.BOBY_PROJECTS_ROOT = resolve(TMP, "projects");
process.env.BOBY_GATEWAY_KEY =
  process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.BOBY_AGENTIC_DRIVER = "openrouter";
delete process.env.OPENROUTER_API_KEY;

// Base antérieure à la colonne : la table d'origine et une mission historique.
{
  const legacy = new DatabaseSync(process.env.BOBY_DB_PATH);
  legacy.exec(`CREATE TABLE engine_runs (
    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, project_id TEXT, goal TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'created', phase TEXT, workflow_plan_id TEXT, agentic_run_id TEXT,
    patch_proposal_id TEXT, access_mode TEXT NOT NULL DEFAULT 'WRITE', test_mode INTEGER NOT NULL DEFAULT 0,
    error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, finished_at TEXT, confirm_id TEXT)`);
  legacy.exec(`CREATE TABLE tools_pending_confirm (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, tool_id TEXT NOT NULL, args_json TEXT NOT NULL,
    risk_level TEXT NOT NULL, reason TEXT NOT NULL, estimated_cost TEXT, status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL, decided_at TEXT, expires_at TEXT NOT NULL)`);
  const at = "2026-01-01T00:00:00.000Z";
  legacy.prepare("INSERT INTO tools_pending_confirm (id, user_id, tool_id, args_json, risk_level, reason, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?)")
    .run("legacy-confirm", "carol", "engine.plan", "{}", "high", "plan", at, at);
  const insert = legacy.prepare("INSERT INTO engine_runs (id, conversation_id, goal, status, created_at, updated_at, confirm_id) VALUES (?,?,?,?,?,?,?)");
  insert.run("legacy-run", "legacy-conv", "mission historique", "done", at, at, null);
  insert.run("legacy-confirmed", "legacy-conv", "plan historique", "awaiting_plan_approval", at, at, "legacy-confirm");
  legacy.close();
}

const { registerEngineRoutes } = await import("./routes.ts");
const { db, createConversation, createProject, setSetting } = await import("../db.ts");
const { createEngineRun, getEngineRun } = await import("./store.ts");
const { createPlanConfirm } = await import("./plan_approval.ts");
const { getPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
const { listConnectors, setKilled } = await import("../connectors/registry.ts");
const { buildDay, loadFiche } = await import("../day/routes.ts");
const { registerProjectLifecycleRoutes } = await import("../projects/routes.ts");

const app = Fastify({ logger: false });
registerEngineRoutes(app, () => {});
registerProjectLifecycleRoutes(app);

before(async () => {
  for (const c of listConnectors()) setKilled(c.id, true);
  await app.ready();
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

function as(user: string, method: "GET" | "POST", url: string, payload?: object) {
  return app.inject({
    method,
    url,
    headers: { "x-boby-user": user, ...(payload ? { "content-type": "application/json" } : {}) },
    ...(payload ? { payload } : {}),
  });
}

const project = createProject("owner-ws", null, "#fff", "owner-ws", TMP);

/** Mission d'Alice réellement en pause d'approbation (confirmation signée). */
function aliceAwaiting(): { id: string; conversationId: string; confirmId: string } {
  const conv = createConversation("mission d'alice", "projet", project.id);
  const run = createEngineRun({
    conversation_id: conv.id, goal: "objectif d'alice", project_id: project.id, test_mode: true, user_id: "alice",
  });
  const confirmId = createPlanConfirm(getEngineRun(run.id)!, "PLAN: 1) lire", run.goal, "alice");
  return { id: run.id, conversationId: conv.id, confirmId };
}

test("migration : une mission historique va à l'auteur de sa confirmation, sinon au propriétaire unique « bibi »", () => {
  assert.equal(getEngineRun("legacy-run")!.user_id, "bibi");
  assert.equal(getEngineRun("legacy-confirmed")!.user_id, "carol");
  const col = db.prepare("SELECT \"notnull\" AS nn FROM pragma_table_info('engine_runs') WHERE name='user_id'").get() as { nn: number };
  assert.equal(col.nn, 1);
});

test("création : POST /api/engine/run renseigne user_id avec l'utilisateur appelant", async () => {
  const res = await as("alice", "POST", "/api/engine/run", { goal: "inspecte le dépôt", test_mode: true });
  assert.equal(res.statusCode, 200, res.body);
  const id = res.json().run.id as string;
  assert.equal(res.json().run.user_id, "alice");
  assert.equal(getEngineRun(id)!.user_id, "alice");
});

test("B ne lit, n'approuve, n'arrête ni ne reprend la mission de A : 404 partout, rien ne bouge", async () => {
  setSetting("engine.enabled", "true");
  const a = aliceAwaiting();
  const calls = [
    as("bob", "GET", `/api/engine/runs/${a.id}`),
    as("bob", "POST", `/api/engine/runs/${a.id}/approve-plan`, { decision: "approved", confirm_id: a.confirmId }),
    as("bob", "POST", `/api/engine/runs/${a.id}/approve-plan`, { decision: "denied", confirm_id: a.confirmId }),
    as("bob", "POST", `/api/engine/runs/${a.id}/stop`),
    as("bob", "POST", `/api/engine/runs/${a.id}/retry-workspace`, { project_id: project.id }),
    as("bob", "POST", `/api/engine/runs/${a.id}/recover-plan-new-project`),
  ];
  for (const res of await Promise.all(calls)) {
    assert.equal(res.statusCode, 404, res.body);
    assert.equal(res.json().error, "engine run introuvable");
  }
  const stash = await as("bob", "POST", "/api/engine/workspace-stash", { project_id: project.id, run_id: a.id });
  assert.equal(stash.statusCode, 400, stash.body);
  assert.match(stash.json().error, /run incompatible/);
  assert.equal(getEngineRun(a.id)!.status, "awaiting_plan_approval");
  assert.equal(getPendingConfirm(a.confirmId)!.status, "pending");
  const mine = await as("alice", "GET", `/api/engine/runs/${a.id}`);
  assert.equal(mine.statusCode, 200, mine.body);
  assert.equal(mine.json().run.user_id, "alice");
});

test("listes : par conversation et missions actives, B ne voit jamais la mission de A", async () => {
  const a = aliceAwaiting();
  const ids = async (user: string, url: string) =>
    ((await as(user, "GET", url)).json().runs as Array<{ id: string }>).map((r) => r.id);
  assert.deepEqual(await ids("bob", `/api/engine/runs?conversation_id=${a.conversationId}`), []);
  assert.deepEqual(await ids("alice", `/api/engine/runs?conversation_id=${a.conversationId}`), [a.id]);
  assert.ok(!(await ids("bob", "/api/engine/runs?scope=active")).includes(a.id));
  assert.ok((await ids("alice", "/api/engine/runs?scope=active")).includes(a.id));
});

test("À valider / Ma journée et fiche : filtrés sur le propriétaire de la mission", () => {
  const a = aliceAwaiting();
  const keys = (user: string) => buildDay({ userId: user, now: new Date() }).to_validate.items.map((i) => i.id);
  assert.ok(keys("alice").includes(`engine_plan:${a.id}`));
  assert.ok(!keys("bob").includes(`engine_plan:${a.id}`));
  // Même une confirmation au nom de B ne rend pas la mission de A visible pour B.
  db.prepare("UPDATE tools_pending_confirm SET user_id='bob' WHERE id=?").run(a.confirmId);
  assert.ok(!keys("bob").includes(`engine_plan:${a.id}`));
  assert.equal(loadFiche(`engine_plan:${a.id}`, "bob").code, 404);
});

test("statut de projet : dernière mission et coût des missions limités à leur propriétaire", async () => {
  const a = aliceAwaiting();
  const status = async (user: string) => (await as(user, "GET", `/api/projects/lifecycle/${project.id}`)).json();
  assert.equal((await status("alice")).latest_mission?.id, a.id);
  assert.equal((await status("bob")).latest_mission, null);
  db.prepare("INSERT INTO agentic_runs (id, user_id, conversation_id, goal, model, created_at, updated_at, cost_usd, cost_kind) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(`cost-${a.id}`, "bibi", `engine:${a.id}`, "g", "m", "2026-01-01", "2026-01-01", 0.25, "real");
  assert.equal((await status("alice")).spent_usd, 0.25);
  assert.equal((await status("bob")).spent_usd, null);
});
