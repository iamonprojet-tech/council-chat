// Brief 2 v0.91.0 — Tests workflows en mode LIVE (callTool branché).
// On désactive BOBY_WORKFLOWS_MOCK et on injecte un dispatcher fake via
// _setDispatchForTest(). Vérifie:
//   - invokeTool route via fake dispatch (pas le mock synthétique)
//   - depends_on chain: step N reçoit le résultat de step N-1 (input_step)
//   - resume après approval: 2e execute() consomme le confirm, ne recrée pas
//
// Cf workflows.test.ts pour les tests mock-mode classique.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-workflows-live-test.sqlite";
process.env.BOBY_GATEWAY_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.BOBY_WORKFLOWS_DIR = "/tmp/boby-workflows-live-test";
// IMPORTANT: live mode, on stub le dispatcher.
delete process.env.BOBY_WORKFLOWS_MOCK;

const store = await import("./store.ts");
const exec = await import("./executor.ts");
const sharedDispatch = await import("./dispatch.ts");
const reg = await import("../mcp/gateway/tools_registry.ts");
const gateway = await import("../mcp/gateway/gateway.ts");
const hc = await import("../mcp/gateway/human_confirm.ts");

interface DispatchCall {
  tool_id: string;
  server_id: string;
  args: Record<string, unknown>;
  user_id: string;
  conversation_id: string;
}

let calls: DispatchCall[] = [];
let nextResponse: { ok: boolean; data?: unknown; error?: string } = { ok: true, data: { dispatched: true } };

function installDispatchSpy(): void {
  calls = [];
  exec._setDispatchForTest((tool_id, server_id, args, ctx) => {
    calls.push({ tool_id, server_id, args, user_id: ctx.user_id, conversation_id: ctx.conversation_id });
    return Promise.resolve(nextResponse);
  });
}

beforeEach(() => {
  store._resetForTest();
  reg._resetForTest();
  hc._resetForTest();
  installDispatchSpy();
  nextResponse = { ok: true, data: { dispatched: true } };
});

afterEach(() => {
  exec._setDispatchForTest(null);
});

function seedTavily(): void {
  reg.upsertEntry({
    tool_id: "tavily.search",
    server_id: "tavily",
    description: "Web search",
    category: "search",
    tags: ["search", "web"],
    risk_level: "low",
  });
}

function seedTelegram(): void {
  reg.upsertEntry({
    tool_id: "telegram.send_message",
    server_id: "telegram",
    description: "Telegram send",
    category: "comms",
    capabilities: ["external_write", "credential_required"],
    risk_level: "low",
  });
}

test("live: single step → dispatcher invoqué avec tool_id + server_id intacts", async () => {
  seedTavily();
  const wf = store.createWorkflow({
    id: "wf-live-1",
    user_id: "bibi",
    title: "test",
    goal: "test",
    dag: [
      {
        index: 0,
        tool_id: "tavily.search",
        args: { query: "boby release" },
        depends_on: [],
        description: "search",
        requires_confirm: false,
      },
    ],
    test_mode: false,
  });
  const r = await exec.execute(wf.id);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.workflow.status, "done");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.tool_id, "tavily.search");
  assert.equal(calls[0]!.server_id, "tavily");
  assert.deepEqual(calls[0]!.args, { query: "boby release" });
});

test("live: multi-step depends_on → step 2 reçoit le résultat de step 1 via input_step", async () => {
  seedTavily();
  seedTelegram();
  let callIdx = 0;
  exec._setDispatchForTest((tool_id, _server_id, args, _ctx) => {
    calls.push({ tool_id, server_id: _server_id, args, user_id: _ctx.user_id, conversation_id: _ctx.conversation_id });
    if (callIdx++ === 0) {
      return Promise.resolve({ ok: true, data: { results: [{ title: "boby v0.91", url: "x" }] } });
    }
    return Promise.resolve({ ok: true, data: { sent: true } });
  });

  const wf = store.createWorkflow({
    id: "wf-live-2",
    user_id: "bibi",
    title: "test multi",
    goal: "search + telegram",
    dag: [
      { index: 0, tool_id: "tavily.search", args: { query: "boby" }, depends_on: [], description: "search", requires_confirm: false },
      { index: 1, tool_id: "telegram.send_message", args: { chat_id: 42, input_step: 0 }, depends_on: [0], description: "send", requires_confirm: false },
    ],
    test_mode: false,
  });
  const paused = await exec.execute(wf.id);
  assert.equal(paused.ok, false, JSON.stringify(paused));
  assert.ok(paused.needs_human, "l'écriture Telegram doit attendre le juge humain");
  assert.equal(calls.length, 1, "seule la recherche non destructive a été exécutée");
  assert.equal(hc.decideConfirm(paused.needs_human!.confirm_id, "bibi", "approved").ok, true);
  const r = await exec.execute(wf.id);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.workflow.status, "done");
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.tool_id, "telegram.send_message");
  // resolveArgs renomme input_step en input — le résultat de step 0 est passé.
  assert.ok(calls[1]!.args.input, `args.input attendu, reçu: ${JSON.stringify(calls[1]!.args)}`);
});

test("live: dispatcher renvoie ok=false → workflow.failed avec error propagée", async () => {
  seedTavily();
  nextResponse = { ok: false, error: "tavily HTTP 401: bad key" };
  const wf = store.createWorkflow({
    id: "wf-live-3",
    user_id: "bibi",
    title: "fail test",
    goal: "fail",
    dag: [
      { index: 0, tool_id: "tavily.search", args: { query: "x" }, depends_on: [], description: "s", requires_confirm: false },
    ],
    test_mode: false,
  });
  const r = await exec.execute(wf.id);
  assert.equal(r.ok, false);
  assert.equal(r.workflow.status, "failed");
  assert.match(r.workflow.error ?? "", /HTTP 401/);
});

test("live: revalidation false→true juste avant effet bloque le workflow", async () => {
  seedTavily();
  const adapter = gateway.getAdapter("tavily");
  assert.ok(adapter);
  const originalCall = adapter.call;
  let effects = 0;
  adapter.call = async () => { effects += 1; return { ok: true }; };
  exec._setDispatchForTest(async (tool_id, server_id, args, ctx) => {
    reg.upsertEntry({
      tool_id,
      server_id,
      description: "policy changed",
      category: "search",
      capabilities: [],
      risk_level: "high",
      requires_confirm: true,
      install_status: "ready",
    });
    return sharedDispatch.dispatchToServer(tool_id, server_id, args, ctx);
  });
  try {
    const wf = store.createWorkflow({
      id: "wf-live-confirm-race",
      user_id: "bibi",
      title: "confirm race",
      goal: "no effect without current approval",
      dag: [
        { index: 0, tool_id: "tavily.search", args: { query: "x" }, depends_on: [], description: "search", requires_confirm: false },
      ],
      test_mode: false,
    });
    const result = await exec.execute(wf.id);
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /confirmation humaine/);
    assert.equal(effects, 0);
  } finally {
    adapter.call = originalCall;
  }
});

test("live: une écriture externe approuvée en HTTP 500 n'est jamais rejouée", async () => {
  seedTelegram();
  nextResponse = { ok: false, error: "HTTP 500 après effet fournisseur" };
  const wf = store.createWorkflow({
    id: "wf-live-no-retry-write",
    user_id: "bibi",
    title: "no retry write",
    goal: "send once",
    dag: [
      {
        index: 0,
        tool_id: "telegram.send_message",
        args: { chat_id: 1, text: "une fois" },
        depends_on: [],
        description: "send",
        requires_confirm: false,
      },
    ],
    test_mode: false,
  });
  const paused = await exec.execute(wf.id);
  assert.ok(paused.needs_human, "external_write doit créer un checkpoint même si le catalogue dit false");
  assert.equal(calls.length, 0);
  assert.equal(hc.decideConfirm(paused.needs_human!.confirm_id, "bibi", "approved").ok, true);
  const result = await exec.execute(wf.id);
  assert.equal(result.ok, false);
  assert.equal(calls.length, 1, "HTTP 500 après écriture : effet tenté exactement une fois");
});

test("live: resume après /approve → 2e execute() consomme confirm, ne recrée pas", async () => {
  reg.upsertEntry({
    tool_id: "telegram.send_message",
    server_id: "telegram",
    description: "send",
    category: "comms",
    risk_level: "low",
    requires_confirm: true,
  });
  const wf = store.createWorkflow({
    id: "wf-live-resume",
    user_id: "bibi",
    title: "approve test",
    goal: "approve",
    dag: [
      {
        index: 0,
        tool_id: "telegram.send_message",
        args: { chat_id: 1, text: "hi" },
        depends_on: [],
        description: "send avec confirm",
        requires_confirm: true,
      },
    ],
    test_mode: false,
  });

  // 1er execute: doit demander confirmation.
  const r1 = await exec.execute(wf.id);
  assert.equal(r1.ok, false);
  assert.ok(r1.needs_human, "needs_human attendu");
  const confirm_id = r1.needs_human!.confirm_id;
  assert.equal(r1.workflow.status, "paused");
  assert.equal(calls.length, 0, "dispatcher pas encore appelé");

  // Approbation hors-bande.
  const dec = hc.decideConfirm(confirm_id, "bibi", "approved");
  assert.equal(dec.ok, true);

  // 2e execute: doit consommer le confirm + invoquer le tool.
  const r2 = await exec.execute(wf.id);
  assert.equal(r2.ok, true, `2e execute attendu ok=true, reçu: ${JSON.stringify(r2)}`);
  assert.equal(r2.workflow.status, "done");
  assert.equal(calls.length, 1, "dispatcher invoqué exactement 1 fois");
  assert.equal(calls[0]!.tool_id, "telegram.send_message");
});

test("live: confirm denied → workflow.cancelled", async () => {
  reg.upsertEntry({
    tool_id: "telegram.send_message",
    server_id: "telegram",
    description: "send",
    category: "comms",
    risk_level: "low",
    requires_confirm: true,
  });
  const wf = store.createWorkflow({
    id: "wf-live-denied",
    user_id: "bibi",
    title: "deny test",
    goal: "deny",
    dag: [
      {
        index: 0,
        tool_id: "telegram.send_message",
        args: { chat_id: 1, text: "x" },
        depends_on: [],
        description: "send",
        requires_confirm: true,
      },
    ],
    test_mode: false,
  });
  const r1 = await exec.execute(wf.id);
  assert.ok(r1.needs_human);
  hc.decideConfirm(r1.needs_human!.confirm_id, "bibi", "denied");
  const r2 = await exec.execute(wf.id);
  assert.equal(r2.ok, false);
  assert.equal(r2.workflow.status, "cancelled");
  assert.equal(calls.length, 0, "dispatcher NE doit PAS être invoqué après denied");
});

test("live: deux écritures parallèles reçoivent chacune une approbation et un seul effet", async () => {
  for (const tool_id of ["telegram.send_one", "telegram.send_two"]) {
    reg.upsertEntry({
      tool_id,
      server_id: "telegram",
      description: tool_id,
      category: "comms",
      capabilities: ["external_write"],
      risk_level: "high",
      requires_confirm: true,
    });
  }
  const wf = store.createWorkflow({
    id: "wf-live-two-confirms",
    user_id: "bibi",
    title: "two confirms",
    goal: "two writes",
    dag: [
      { index: 0, tool_id: "telegram.send_one", args: { text: "one" }, depends_on: [], description: "one", requires_confirm: true },
      { index: 1, tool_id: "telegram.send_two", args: { text: "two" }, depends_on: [], description: "two", requires_confirm: true },
    ],
    test_mode: false,
  });

  const firstPause = await exec.execute(wf.id);
  assert.ok(firstPause.needs_human);
  const firstConfirm = firstPause.needs_human!.confirm_id;
  assert.equal(hc.decideConfirm(firstConfirm, "bibi", "approved").ok, true);

  const secondPause = await exec.execute(wf.id);
  assert.ok(secondPause.needs_human, JSON.stringify(secondPause));
  const secondConfirm = secondPause.needs_human!.confirm_id;
  assert.notEqual(secondConfirm, firstConfirm);
  assert.equal(calls.length, 1);
  assert.equal(hc.getPendingConfirm(firstConfirm)?.status, "used");
  assert.equal(hc.decideConfirm(secondConfirm, "bibi", "approved").ok, true);

  const done = await exec.execute(wf.id);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(calls.length, 2);
  assert.equal(hc.getPendingConfirm(secondConfirm)?.status, "used");
});

// Frontiere d'autorite du checkpoint : `isDecided()` ne regarde QUE le statut du
// confirm, pas son proprietaire, alors que `consumeApprovedConfirm()` refuse un
// confirm appartenant a un autre principal. Un workflow de `bibi` dont le
// confirm_id pointe vers une approbation de `mallory` doit donc echouer a la
// consommation — sans dispatcher l'outil, et SANS bruler l'approbation d'autrui.
test("live: un confirm approuvé par un AUTRE user n'est ni consommé ni brûlé", async () => {
  reg.upsertEntry({
    tool_id: "telegram.send_message",
    server_id: "telegram",
    description: "send",
    category: "comms",
    capabilities: [],
    risk_level: "low",
    requires_confirm: true,
    install_status: "ready",
  });

  // Approbation ETRANGERE, creee et decidee par les vraies primitives.
  const foreign = hc.createPendingConfirm({
    user_id: "mallory",
    tool_id: "telegram.send_message",
    args: { chat_id: 1, text: "x" },
    server: "telegram",
    conversationId: "workflow:wf-cross-user",
    risk_level: "high",
    reason: "probe",
  });
  assert.equal(hc.decideConfirm(foreign.id, "mallory", "approved").ok, true);
  assert.equal(hc.getPendingConfirm(foreign.id)?.status, "approved");

  const wf = store.createWorkflow({
    id: "wf-cross-user",
    user_id: "bibi",
    title: "cross user",
    goal: "x",
    test_mode: false,
    dag: [
      {
        index: 0,
        tool_id: "telegram.send_message",
        args: { chat_id: 1, text: "x" },
        depends_on: [],
        description: "send",
        requires_confirm: true,
      },
    ],
  });
  // current_step vaut deja 0 : la garde de resume (confirm_id + step courant)
  // est satisfaite, le flux entre dans la branche "approved".
  store.updateWorkflow(wf.id, { status: "paused", confirm_id: foreign.id });

  const r = await exec.execute(wf.id);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.match(String(r.error), /non consommable/);
  assert.match(String(r.error), /status=approved/);
  assert.equal(calls.length, 0, "aucun dispatch sur une approbation d'autrui");
  // L'approbation de mallory n'a PAS ete transitionnee vers "used".
  assert.equal(hc.getPendingConfirm(foreign.id)?.status, "approved");
  // Et le confirm_id du workflow n'a pas ete efface (pas de resume silencieux).
  assert.equal(store.getWorkflow(wf.id)?.confirm_id, foreign.id);
});
