import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, test } from "node:test";
import Fastify from "fastify";

import { db, setSetting } from "../../src/server/db.ts";
import { registerMarketplaceRoutes } from "../../src/server/connectors_marketplace/routes.ts";
import { registerEngineRoutes } from "../../src/server/engine/routes.ts";
import { labSpawnEnv } from "../../src/server/e2e_lab_env.ts";
import { allowExternalMcpDispatch } from "../../src/server/mcp/external/callable.ts";
import { registerMcpExternalRoutes } from "../../src/server/mcp/external/routes.ts";
import { BobyLocalAdapter } from "../../src/server/mcp/gateway/adapters/boby_local.ts";
import { registerToolsV2Routes } from "../../src/server/mcp/gateway/routes_v2.ts";
import { createPendingConfirm, decideConfirm } from "../../src/server/mcp/gateway/human_confirm.ts";
import { markVerified } from "../../src/server/mcp/gateway/service_honesty.ts";
import { enforceToolConfirmGate } from "../../src/server/mcp/gateway/tool_confirm_gate.ts";
import { upsertEntry } from "../../src/server/mcp/gateway/tools_registry.ts";
import { createWorkflow, getWorkflow, updateWorkflow } from "../../src/server/workflows/store.ts";
import { hashSteps } from "../../src/server/workflows/proposal.ts";
import { registerWorkflowsRoutes } from "../../src/server/workflows/routes.ts";

const tmp = mkdtempSync(join(tmpdir(), "boby-coverage-99-backend-"));
process.env.BOBY_WORKFLOWS_DIR = tmp;

const app = Fastify({ logger: false });
registerWorkflowsRoutes(app);
registerEngineRoutes(app, () => {});
registerToolsV2Routes(app);
registerMarketplaceRoutes(app);
registerMcpExternalRoutes(app);

before(async () => {
  await app.ready();
});

after(async () => {
  await app.close();
  rmSync(tmp, { recursive: true, force: true });
});

const req = (method: string, url: string, payload?: unknown, user = "bibi") => app.inject({
  method: method as "GET" | "POST",
  url,
  headers: payload === undefined
    ? { "x-boby-user": user }
    : { "x-boby-user": user, "content-type": "application/json" },
  payload,
});
const gateStatus = (result: ReturnType<typeof enforceToolConfirmGate>) => result.kind === "halt" ? result.status : 200;

test("workflows routes — erreurs, ownership, listes et audit", async () => {
  assert.equal((await req("POST", "/api/workflows/plan", {})).statusCode, 400);
  upsertEntry({
    tool_id: "tavily.search",
    server_id: "tavily",
    description: "Lire un fichier via une recherche de test",
    tags: ["lire", "fichier"],
    category: "search",
    install_status: "ready",
    risk_level: "low",
    requires_confirm: false,
  });
  const planned = await req("POST", "/api/workflows/plan", { goal: "Lire un fichier", test_mode: true });
  assert.equal(planned.statusCode, 200);
  const id = planned.json().workflow.id as string;

  assert.equal((await req("POST", "/api/workflows/missing/execute")).statusCode, 404);
  assert.equal((await req("POST", `/api/workflows/${id}/execute`, undefined, "intrus")).statusCode, 403);
  assert.equal((await req("POST", "/api/workflows/missing/cancel")).statusCode, 404);
  assert.equal((await req("POST", `/api/workflows/${id}/cancel`, undefined, "intrus")).statusCode, 403);
  assert.equal((await req("POST", `/api/workflows/${id}/cancel`)).statusCode, 200);

  assert.equal((await req("GET", "/api/workflows?limit=9999")).statusCode, 200);
  assert.equal((await req("GET", "/api/workflows/missing")).statusCode, 404);
  assert.equal((await req("GET", `/api/workflows/${id}`, undefined, "intrus")).statusCode, 403);
  assert.equal((await req("GET", `/api/workflows/${id}`)).statusCode, 200);
  assert.equal((await req("GET", "/api/workflows/missing/steps")).statusCode, 404);
  assert.equal((await req("GET", `/api/workflows/${id}/steps`, undefined, "intrus")).statusCode, 403);
  assert.equal((await req("GET", `/api/workflows/${id}/steps`)).statusCode, 200);
  assert.equal((await req("GET", "/api/workflows/missing/audit")).statusCode, 404);
  assert.equal((await req("GET", `/api/workflows/${id}/audit`, undefined, "intrus")).statusCode, 403);
  assert.equal((await req("GET", `/api/workflows/${id}/audit`)).statusCode, 200);
});

test("workflows approve — pending, hash, refus et absence de confirmation", async () => {
  const steps = [{ step: 0, tool_id: "git.status", args: {}, depends_on: [] }];
  const hash = hashSteps(steps);
  const wf = createWorkflow({
    user_id: "bibi", title: "approval", goal: "status", initial_status: "pending_approval",
    payload_sha256: hash,
    dag: [{ index: 0, tool_id: "git.status", args: {}, depends_on: [], description: "status", requires_confirm: false }],
  });
  assert.equal((await req("POST", `/api/workflows/${wf.id}/approve`, { decision: "approve" }, "intrus")).statusCode, 403);
  assert.equal((await req("POST", `/api/workflows/${wf.id}/approve`, { decision: "approve", payload_sha256: "bad" })).statusCode, 409);
  const denied = await req("POST", `/api/workflows/${wf.id}/approve`, { decision: "reject", payload_sha256: hash });
  assert.equal(denied.statusCode, 200);
  assert.equal(getWorkflow(wf.id)?.status, "cancelled");
  assert.equal((await req("POST", "/api/workflows/missing/approve", { decision: "approve" })).statusCode, 404);
  assert.equal((await req("POST", `/api/workflows/${wf.id}/approve`, { decision: "approve" })).statusCode, 400);

  const tampered = createWorkflow({
    user_id: "bibi", title: "tampered", goal: "status", initial_status: "pending_approval",
    payload_sha256: "0".repeat(64),
    dag: [{ index: 0, tool_id: "git.status", args: {}, depends_on: [], description: "status", requires_confirm: false }],
  });
  assert.equal((await req("POST", `/api/workflows/${tampered.id}/approve`, { decision: "approve" })).statusCode, 409);
  updateWorkflow(tampered.id, { status: "cancelled" });

  const approved = createWorkflow({
    user_id: "bibi", title: "approved", goal: "status", initial_status: "pending_approval",
    payload_sha256: hash,
    dag: [{ index: 0, tool_id: "git.status", args: {}, depends_on: [], description: "status", requires_confirm: false }],
  });
  const approval = await req("POST", `/api/workflows/${approved.id}/approve`, { decision: "approve", payload_sha256: hash });
  assert.notEqual(approval.statusCode, 409);

  upsertEntry({
    tool_id: "coverage.paused", server_id: "coverage", description: "paused",
    install_status: "ready", risk_level: "high", requires_confirm: true,
  });
  const paused = createWorkflow({
    user_id: "bibi", title: "paused", goal: "confirmation", initial_status: "planned",
    dag: [{ index: 0, tool_id: "coverage.paused", args: {}, depends_on: [], description: "paused", requires_confirm: true }],
  });
  const pendingConfirm = createPendingConfirm({
    user_id: "bibi", tool_id: "coverage.paused", args: {}, server: "coverage",
    conversationId: "conv-paused", risk_level: "high", reason: "test",
  });
  updateWorkflow(paused.id, { status: "paused", confirm_id: pendingConfirm.id });
  const rejectedPaused = await req("POST", `/api/workflows/${paused.id}/approve`, {
    decision: "reject", confirm_id: pendingConfirm.id,
  });
  assert.equal(rejectedPaused.statusCode, 200);
  assert.equal(rejectedPaused.json().decision, "denied");
});

test("engine routes — gates et erreurs actionnables", async () => {
  setSetting("engine.enabled", "false");
  assert.equal((await req("POST", "/api/engine/run", {})).statusCode, 400);
  assert.equal((await req("POST", "/api/engine/run", { goal: "Construire" })).statusCode, 403);
  const dry = await req("POST", "/api/engine/run", { goal: "Construire", test_mode: true });
  assert.equal(dry.statusCode, 200);
  const runId = dry.json().run.id as string;
  const readOnly = await req("POST", "/api/engine/run", {
    goal: "Inspecter",
    access_mode: "READ_ONLY",
    test_mode: true,
  });
  assert.equal(readOnly.statusCode, 200);
  assert.equal(readOnly.json().run.access_mode, "READ_ONLY");

  assert.equal((await req("GET", "/api/engine/runs")).statusCode, 400);
  assert.equal((await req("GET", "/api/engine/runs?scope=active&limit=9999")).statusCode, 200);
  assert.equal((await req("GET", "/api/engine/runs?conversation_id=missing&limit=nope")).statusCode, 200);
  assert.equal((await req("GET", "/api/engine/runs/missing")).statusCode, 404);
  assert.equal((await req("GET", `/api/engine/runs/${runId}`)).statusCode, 200);
  assert.equal((await req("GET", "/api/engine/workspace-status")).statusCode, 400);
  assert.equal((await req("GET", "/api/engine/workspace-status?project_id=missing")).statusCode, 400);
  assert.equal((await req("POST", "/api/engine/workspace-stash", {})).statusCode, 400);
  assert.equal((await req("POST", "/api/engine/workspace-stash", { project_id: "missing" })).statusCode, 400);
  assert.equal((await req("POST", "/api/engine/runs/missing/approve-plan", { decision: "approved" })).statusCode, 404);
  assert.equal((await req("POST", `/api/engine/runs/${runId}/approve-plan`, { decision: "approved" })).statusCode, 403);
  assert.equal((await req("POST", "/api/engine/audit-self", {})).statusCode, 403);
});

test("tools registry — honnêteté par utilisateur et sondes live en échec", async () => {
  upsertEntry({ tool_id: "slack.send", server_id: "slack", description: "send", install_status: "ready" });
  markVerified("bibi", "slack");
  const registry = await req("GET", "/api/tools/registry?status=ready");
  assert.equal(registry.statusCode, 200);
  assert.equal(registry.json().tools.some((entry: { id: string }) => entry.id === "slack.send"), true);
  assert.equal((await req("POST", "/api/tools/test/slack")).statusCode, 400);
  assert.equal((await req("POST", "/api/tools/test/service-inconnu")).statusCode, 404);
});

test("marketplace — inconnu, coming-soon, adapter absent, adapter présent et stdio refusé", async () => {
  assert.equal((await req("GET", "/api/connectors/marketplace")).statusCode, 200);
  assert.equal((await req("POST", "/api/connectors/marketplace/install/inconnu", {})).statusCode, 404);
  assert.equal((await req("POST", "/api/connectors/marketplace/install/gmail", {})).statusCode, 409);

  const stored = db.prepare("SELECT * FROM tools_credentials WHERE user_id=?").all("bibi");
  const unmapped = await req("POST", "/api/connectors/marketplace/install/fly_io", { api_key: "lab-key" });
  assert.equal(unmapped.statusCode, 409);
  assert.equal(unmapped.json().ok, false);
  assert.equal(unmapped.json().error, "installation_indisponible");
  assert.deepEqual(db.prepare("SELECT * FROM tools_credentials WHERE user_id=?").all("bibi"), stored);

  const mapped = await req("POST", "/api/connectors/marketplace/install/e2b_sandbox", { api_key: "lab-key" });
  assert.equal(mapped.statusCode, 200);
  assert.equal(mapped.json().ok, true);

  assert.equal((await req("POST", "/api/connectors/marketplace/install/postgres", {})).statusCode, 403);
  const native = await req("POST", "/api/connectors/marketplace/install/github", {});
  assert.equal(native.statusCode, 409);
  assert.equal(native.json().ok, false);
  assert.equal(native.json().error, "configuration_separee");
});

test("confirmation directe — disabled, contexte, raisons et preuves invalides", () => {
  upsertEntry({
    tool_id: "coverage.disabled", server_id: "coverage", description: "disabled",
    install_status: "disabled", risk_level: "low", requires_confirm: false,
  });
  assert.equal(gateStatus(enforceToolConfirmGate({ user_id: "bibi", tool_id: "coverage.disabled", args: {} })), 403);

  for (const [tool_id, capabilities] of [
    ["coverage.high", []],
    ["coverage.money", ["monetary"]],
    ["coverage.irreversible", ["irreversible"]],
  ] as const) {
    upsertEntry({
      tool_id, server_id: "coverage", description: tool_id, install_status: "ready",
      risk_level: "high", requires_confirm: true, capabilities: [...capabilities],
    });
    assert.equal(gateStatus(enforceToolConfirmGate({ user_id: "bibi", tool_id, args: {} })), 403);
    const pending = enforceToolConfirmGate({
      user_id: "bibi", tool_id, server: "coverage", conversationId: "conv-coverage", args: { value: 1 },
    });
    assert.equal(gateStatus(pending), 202);
  }

  const missing = enforceToolConfirmGate({
    user_id: "bibi", tool_id: "coverage.high", server: "coverage", conversationId: "conv-coverage",
    args: {}, confirm_id: "confirm-missing",
  });
  assert.equal(gateStatus(missing), 404);

  const pending = enforceToolConfirmGate({
    user_id: "bibi", tool_id: "coverage.high", server: "coverage", conversationId: "conv-coverage", args: { value: 7 },
  });
  assert.equal(pending.kind, "halt");
  const confirmId = String(pending.kind === "halt" ? pending.body.confirm_id : "");
  assert.equal(decideConfirm(confirmId, "bibi", "approved").ok, true);
  assert.equal(gateStatus(enforceToolConfirmGate({
    user_id: "bibi", tool_id: "coverage.money", server: "coverage", conversationId: "conv-coverage",
    args: { value: 7 }, confirm_id: confirmId,
  })), 403);
  assert.equal(gateStatus(enforceToolConfirmGate({
    user_id: "bibi", tool_id: "coverage.high", server: "coverage", conversationId: "conv-coverage",
    args: { value: 8 }, confirm_id: confirmId,
  })), 403);
});

test("migration service_honesty — legacy, reprise temp et rollback atomique", () => {
  const honestyUrl = pathToFileURL(join(process.cwd(), "src/server/mcp/gateway/service_honesty.ts")).href;
  const dbUrl = pathToFileURL(join(process.cwd(), "src/server/db.ts")).href;
  const childDb = join(tmp, "honesty-legacy.sqlite");
  const script = `
    import { DatabaseSync } from "node:sqlite";
    const raw = new DatabaseSync(${JSON.stringify(childDb)});
    raw.exec("CREATE TABLE service_activation(service_name TEXT PRIMARY KEY, credential_only INTEGER NOT NULL DEFAULT 1, adapter_error TEXT, updated_at TEXT NOT NULL)");
    raw.prepare("INSERT INTO service_activation(service_name,credential_only,adapter_error,updated_at) VALUES(?,?,?,?)").run("legacy",1,null,new Date().toISOString());
    raw.close();
    const mod = await import(${JSON.stringify(honestyUrl)});
    const { db } = await import(${JSON.stringify(dbUrl)});
    if (!mod.listServiceHonesty("bibi").has("legacy")) process.exit(3);
    db.exec("CREATE TABLE service_activation_per_user(user_id TEXT, service_name TEXT)");
    mod.ensureServiceHonestySchema();
    db.exec("DROP TABLE service_activation");
    db.exec("CREATE TABLE service_activation(service_name TEXT PRIMARY KEY, credential_only INTEGER NOT NULL DEFAULT 1, adapter_error TEXT, verified INTEGER NOT NULL DEFAULT 0, probe_verified INTEGER NOT NULL DEFAULT 0, verified_at TEXT, updated_at TEXT NOT NULL)");
    db.exec("BEGIN IMMEDIATE");
    mod.ensureServiceHonestySchema();
    db.exec("COMMIT");
  `;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    env: { ...process.env, NODE_ENV: "test", BOBY_DB_PATH: childDb },
  });
  assert.equal(child.status, 0, child.stderr);

  const brokenDb = join(tmp, "honesty-broken.sqlite");
  const broken = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { DatabaseSync } from "node:sqlite";
    const raw = new DatabaseSync(${JSON.stringify(brokenDb)});
    raw.exec("CREATE TABLE service_activation(service_name TEXT PRIMARY KEY, credential_only INTEGER, adapter_error TEXT)");
    raw.close();
    try { await import(${JSON.stringify(honestyUrl)}); } catch { process.exit(0); }
    process.exit(4);
  `], { encoding: "utf8", env: { ...process.env, NODE_ENV: "test", BOBY_DB_PATH: brokenDb } });
  assert.equal(broken.status, 0, broken.stderr);
});

test("MCP externe — refresh et test échouent fermé avant tout réseau privé", async () => {
  db.prepare(`INSERT INTO mcp_external_servers
    (id,name,transport,endpoint,install_status,last_seen,tools_count,last_error)
    VALUES(?,?,?,?,?,?,?,?)`)
    .run("coverage-private", "Coverage private", "http", "http://127.0.0.1:9/mcp", "pending", null, 2, null);
  upsertEntry({
    tool_id: "mcp:coverage-private.read", server_id: "mcp:coverage-private",
    description: "read", install_status: "ready",
  });
  const refreshed = await req("POST", "/api/mcp/external/servers/coverage-private/refresh-tools");
  assert.equal(refreshed.statusCode, 502);
  const tested = await req("POST", "/api/mcp/external/servers/coverage-private/test");
  assert.equal(tested.statusCode, 502);
  const row = db.prepare("SELECT tools_count, install_status FROM mcp_external_servers WHERE id=?")
    .get("coverage-private") as { tools_count: number; install_status: string };
  assert.equal(row.tools_count, 0);
  assert.equal(row.install_status, "failed");
});

test("frontières utilitaires — port laboratoire, mismatch MCP et probe boby_local", async () => {
  assert.throws(() => labSpawnEnv({
    port: 0,
    dbPath: "/tmp/db", keychainFile: "/tmp/keychain", editorRoot: "/tmp/editor",
    logDir: "/tmp/log", auditPath: "/tmp/audit", workflowsDir: "/tmp/workflows",
    mediaDir: "/tmp/media", projectsRoot: "/tmp/projects", webDistDir: "/tmp/web-dist",
  }), /port e2e invalide/);

  upsertEntry({
    tool_id: "mcp:coverage-one.read", server_id: "mcp:coverage-one",
    description: "read", install_status: "ready",
  });
  const mismatch = allowExternalMcpDispatch("mcp:coverage-one.read", "mcp:coverage-two");
  assert.equal(mismatch.ok, false);
  if (!mismatch.ok) assert.match(mismatch.error, /not on server/);

  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return new Response("unavailable", { status: 503 });
  };
  try {
    const probe = await new BobyLocalAdapter().connect({ baseUrl: "http://203.0.113.10:8000" });
    assert.equal(probe.ok, false);
    assert.match(probe.error ?? "", /BOBY_LOCAL_VLLM_URL non configurée/);
    assert.equal(fetchCalls, 0, "aucune URL fournie par le client ne doit être contactée");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
