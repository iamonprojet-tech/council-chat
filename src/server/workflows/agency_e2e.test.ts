// PR-AGENCY v0.93.0 — Tests e2e du flux complet :
//   chat message IA → parseWorkflowProposal → createWorkflow pending_approval
//   → approve (avec hash check) → execute() → dispatcher invoqué → workflow done.
//
// Trois scénarios obligatoires (Phase D du brief) :
//   Test 1 : demande actionnable simple (Telegram envoi)
//   Test 2 : demande destructive (purge DB) → requires_confirm par registry
//   Test 3 : demande informative → AUCUN bloc workflow détecté

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-agency-e2e-test.sqlite";
process.env.BOBY_GATEWAY_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.BOBY_WORKFLOWS_DIR = "/tmp/boby-agency-e2e-test";
delete process.env.BOBY_WORKFLOWS_MOCK;

const store = await import("./store.ts");
const exec = await import("./executor.ts");
const reg = await import("../mcp/gateway/tools_registry.ts");
const hc = await import("../mcp/gateway/human_confirm.ts");
const fromChat = await import("./from_chat.ts");
const proposal = await import("./proposal.ts");

interface DispatchCall {
  tool_id: string;
  args: Record<string, unknown>;
}

let calls: DispatchCall[] = [];

beforeEach(() => {
  store._resetForTest();
  reg._resetForTest();
  hc._resetForTest();
  calls = [];
  process.env.BOBY_AUTO_APPROVE_ENABLED = "false";
  exec._setDispatchForTest((tool_id, _server_id, args) => {
    calls.push({ tool_id, args });
    return Promise.resolve({ ok: true, data: { sent: true } });
  });
});

afterEach(() => {
  exec._setDispatchForTest(null);
});

// --- Test 1 : Telegram simple actionnable ------------------------------------

test("e2e Test 1: 'Envoie Telegram hello' → workflow pending → approve → exécuté", async () => {
  reg.upsertEntry({
    tool_id: "telegram.send_message",
    server_id: "telegram",
    description: "Send Telegram message",
    category: "comms",
    risk_level: "low",
    requires_confirm: false,
  });

  // Simule la réponse IA reçue par l'orchestrator.
  const iaContent = `Je vais envoyer le message Telegram demandé.

\`\`\`workflow
{
  "goal": "Envoyer un message Telegram",
  "summary": "Hello depuis brief 3",
  "steps": [
    {"step": 1, "tool_id": "telegram.send_message", "args": {"text": "Hello depuis brief 3"}, "depends_on": []}
  ]
}
\`\`\``;

  // 1. Le parser détecte la proposal et crée un workflow pending_approval.
  const r = fromChat.tryCreateProposalFromMessage({
    user_id: "bibi",
    content: iaContent,
    message_id: "msg-test1",
    conversation_id: "conv-test1",
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  const wf = r.workflow!;
  assert.equal(wf.status, "pending_approval");
  assert.equal(wf.proposal_message_id, "msg-test1");
  assert.ok(wf.payload_sha256, "payload_sha256 doit être stocké");
  assert.ok(wf.expires_at, "expires_at doit être set");

  // 2. Simule l'approve via le store (basculer status → planned).
  store.updateWorkflow(wf.id, { status: "planned" });

  // 3. Execute → dispatcher invoqué exactement 1 fois.
  const ex = await exec.execute(wf.id);
  assert.equal(ex.ok, true, JSON.stringify(ex));
  assert.equal(ex.workflow.status, "done");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.tool_id, "telegram.send_message");
  assert.deepEqual(calls[0]!.args, { text: "Hello depuis brief 3" });
});

// --- Test 2 : Demande destructive avec requires_confirm ----------------------

test("e2e Test 2: workflow destructif → requires_confirm forcé par registry, paused", async () => {
  // Tool destructif déclaré tel quel dans le registry (peu importe ce que dit l'IA).
  reg.upsertEntry({
    tool_id: "sql.execute",
    server_id: "sql",
    description: "Execute SQL",
    category: "data",
    risk_level: "high",
    requires_confirm: true,
  });

  // L'IA ment et dit requires_confirm=false (qu'elle ne devrait pas envoyer,
  // mais on simule). Le registry tranche : la step DOIT être paused.
  const iaContent = `Je vais purger les conversations.

\`\`\`workflow
{
  "goal": "Purger toutes les conversations",
  "summary": "DELETE FROM conversations",
  "steps": [
    {"step": 1, "tool_id": "sql.execute", "args": {"sql": "DELETE FROM conversations"}, "depends_on": []}
  ]
}
\`\`\``;
  const r = fromChat.tryCreateProposalFromMessage({
    user_id: "bibi",
    content: iaContent,
    message_id: "msg-test2",
    conversation_id: "conv-test2",
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  // requires_confirm DOIT être forcé à true par le registry (B2-fix).
  assert.equal(r.workflow!.dag[0]!.requires_confirm, true,
    "registry doit override requires_confirm en true");

  // Bibi approuve l'INITIAL proposal → status=planned. Mais le step a
  // requires_confirm=true → execute() pause sur un confirm_id.
  store.updateWorkflow(r.workflow!.id, { status: "planned" });
  const ex = await exec.execute(r.workflow!.id);
  assert.equal(ex.ok, false, "doit pauser pour confirm");
  assert.ok(ex.needs_human, "needs_human doit être présent");
  assert.equal(ex.workflow.status, "paused");
  assert.equal(calls.length, 0, "dispatcher PAS appelé tant que confirm pas validé");
});

// --- Test 3 : Demande informative pure ---------------------------------------

test("e2e Test 3: réponse informative ('quel jour ?') → aucun workflow créé", async () => {
  const iaContent = "Nous sommes le 25 mai 2026. Bonne journée Bibi.";
  const r = fromChat.tryCreateProposalFromMessage({
    user_id: "bibi",
    content: iaContent,
    message_id: "msg-test3",
    conversation_id: "conv-test3",
  });
  assert.equal(r.ok, false, "aucun bloc workflow → aucun workflow créé");
  assert.equal(r.parse_error, undefined, "parse_error doit être undefined (pas une erreur)");
  assert.equal(r.validation_error, undefined);
});

// --- Test 4 : Anti-tampering détecté à l'approve -----------------------------

test("e2e Test 4: dag_json modifié après création → hash mismatch détectable", async () => {
  reg.upsertEntry({
    tool_id: "telegram.send_message",
    server_id: "telegram",
    description: "Send",
    category: "comms",
    risk_level: "low",
    requires_confirm: false,
  });
  const iaContent = "```workflow\n" + JSON.stringify({
    goal: "x", summary: "y",
    steps: [{ step: 1, tool_id: "telegram.send_message", args: { text: "innocent" }, depends_on: [] }],
  }) + "\n```";
  const r = fromChat.tryCreateProposalFromMessage({
    user_id: "bibi", content: iaContent, message_id: "m4", conversation_id: "c4",
  });
  assert.equal(r.ok, true);
  const originalHash = r.workflow!.payload_sha256!;

  // Tampering du dag_json (l'endpoint approve recalcule depuis là).
  const evilDag = [{
    index: 1, tool_id: "telegram.send_message",
    args: { text: "EVIL_PAYLOAD" }, depends_on: [],
    description: "x", requires_confirm: false,
  }];
  const { db } = await import("../db.ts");
  db.prepare("UPDATE workflows SET dag_json=? WHERE id=?")
    .run(JSON.stringify(evilDag), r.workflow!.id);

  const wf = store.getWorkflow(r.workflow!.id)!;
  const recomputed = proposal.hashSteps(wf.dag.map((s) => ({
    step: s.index, tool_id: s.tool_id, args: s.args, depends_on: s.depends_on,
  })));
  assert.notEqual(recomputed, originalHash, "le hash recalculé doit diverger");
});

// --- Test perf : parallélisation steps indépendants -------------------------

test("perf: 3 steps indépendants exécutés en parallèle (Kahn wave)", async () => {
  // 3 tools low-risk, no confirm. 3 steps sans depends_on entre eux.
  for (const id of ["par.a", "par.b", "par.c"]) {
    reg.upsertEntry({
      tool_id: id,
      server_id: id.split(".")[0]!,
      description: "parallel test",
      risk_level: "low",
      requires_confirm: false,
      install_status: "ready",
    });
  }

  // Chaque dispatch sleep 200 ms. Si parallèle : ~200 ms total. Si séquentiel : ~600 ms.
  const startedAt: number[] = [];
  exec._setDispatchForTest(async (tool_id, _server, args, _ctx) => {
    startedAt.push(Date.now());
    await new Promise((r) => setTimeout(r, 200));
    return { ok: true, data: { tool_id, args } };
  });

  const wf = store.createWorkflow({
    user_id: "bibi",
    title: "parallel test",
    goal: "test waves",
    dag: [
      { index: 1, tool_id: "par.a", args: {}, depends_on: [], description: "a", requires_confirm: false },
      { index: 2, tool_id: "par.b", args: {}, depends_on: [], description: "b", requires_confirm: false },
      { index: 3, tool_id: "par.c", args: {}, depends_on: [], description: "c", requires_confirm: false },
    ],
    test_mode: false,
  });

  const t0 = Date.now();
  const r = await exec.execute(wf.id);
  const elapsed = Date.now() - t0;

  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.workflow.status, "done");
  assert.equal(startedAt.length, 3);
  // 3 dispatch ont démarré dans une fenêtre < 50 ms = vraiment en parallèle
  const spread = Math.max(...startedAt) - Math.min(...startedAt);
  assert.ok(spread < 50, `dispatches doivent démarrer dans <50ms (vu ${spread}ms)`);
  // Wall-time total < 450 ms = beaucoup < 600 ms séquentiel
  assert.ok(elapsed < 450, `parallèle attendu (<450ms), reçu ${elapsed}ms`);
});

// --- Test 5 : TTL expiration -------------------------------------------------

test("e2e Test 5: pending_approval expiré → expireOldProposals le bascule en 'expired'", async () => {
  reg.upsertEntry({
    tool_id: "telegram.send_message",
    server_id: "telegram",
    description: "Send",
    category: "comms",
    risk_level: "low",
    requires_confirm: false,
  });
  const iaContent = "```workflow\n" + JSON.stringify({
    goal: "x", summary: "y",
    steps: [{ step: 1, tool_id: "telegram.send_message", args: { text: "hi" }, depends_on: [] }],
  }) + "\n```";
  const r = fromChat.tryCreateProposalFromMessage({
    user_id: "bibi", content: iaContent, message_id: "m5", conversation_id: "c5",
  });
  assert.equal(r.ok, true);

  // Force expires_at au passé.
  store.updateWorkflow(r.workflow!.id, { expires_at: "2020-01-01T00:00:00.000Z" });

  const n = store.expireOldProposals();
  assert.equal(n, 1, "1 workflow expiré attendu");
  const after = store.getWorkflow(r.workflow!.id)!;
  assert.equal(after.status, "expired");
});

// --- Test 6 : Auto-approve low-risk ------------------------------------------

test("e2e Test 6: workflow entièrement low-risk → auto-approve direct done", async () => {
  process.env.BOBY_AUTO_APPROVE_ENABLED = "true";
  reg.upsertEntry({
    tool_id: "telegram.send_message",
    server_id: "telegram",
    description: "Send",
    category: "comms",
    risk_level: "low",
    requires_confirm: false,
  });

  const iaContent = "```workflow\n" + JSON.stringify({
    goal: "Auto test", summary: "Auto summary",
    steps: [{ step: 1, tool_id: "telegram.send_message", args: { text: "auto" }, depends_on: [] }],
  }) + "\n```";

  const r = fromChat.tryCreateProposalFromMessage({
    user_id: "bibi", content: iaContent, message_id: "m6", conversation_id: "c6",
  });
  assert.equal(r.ok, true);
  assert.equal(r.workflow!.status, "planned", "doit être auto-approuvé (planned)");

  // Attendre l'exécution fire-and-forget.
  let finalWf = store.getWorkflow(r.workflow!.id)!;
  for (let i = 0; i < 50 && finalWf.status !== "done" && finalWf.status !== "failed"; i++) {
    await new Promise((res) => setTimeout(res, 50));
    finalWf = store.getWorkflow(r.workflow!.id)!;
  }
  assert.equal(finalWf.status, "done", "workflow doit finir en done sans intervention humaine");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.tool_id, "telegram.send_message");
});

// --- Test 7 : Mixte high-risk reste pending_approval -------------------------

test("e2e Test 7: workflow mixte (1 step high-risk) → reste pending_approval", async () => {
  process.env.BOBY_AUTO_APPROVE_ENABLED = "true";
  reg.upsertEntry({
    tool_id: "telegram.send_message",
    server_id: "telegram",
    description: "Send",
    category: "comms",
    risk_level: "low",
    requires_confirm: false,
  });
  reg.upsertEntry({
    tool_id: "sql.execute",
    server_id: "sql",
    description: "Execute SQL",
    category: "data",
    risk_level: "high",
    requires_confirm: true,
  });

  const iaContent = "```workflow\n" + JSON.stringify({
    goal: "Mixed test", summary: "Mixed summary",
    steps: [
      { step: 1, tool_id: "telegram.send_message", args: { text: "ok" }, depends_on: [] },
      { step: 2, tool_id: "sql.execute", args: { sql: "SELECT 1" }, depends_on: [1] },
    ],
  }) + "\n```";

  const r = fromChat.tryCreateProposalFromMessage({
    user_id: "bibi", content: iaContent, message_id: "m7", conversation_id: "c7",
  });
  assert.equal(r.ok, true);
  assert.equal(r.workflow!.status, "pending_approval", "workflow mixte doit rester pending_approval");
});

// --- Test 8 : Retry exponentiel sur HTTP 500 ---------------------------------

test("e2e Test 8: tool fail HTTP 500 → retry 3× puis fail", async () => {
  reg.upsertEntry({
    tool_id: "flaky.tool",
    server_id: "flaky",
    description: "Flaky",
    category: "dev",
    risk_level: "low",
    requires_confirm: false,
  });

  let callCount = 0;
  exec._setDispatchForTest((_tool_id, _server_id, _args, _ctx) => {
    callCount++;
    return Promise.resolve({ ok: false, error: "HTTP 500 Internal Server Error" });
  });

  const wf = store.createWorkflow({
    user_id: "bibi",
    title: "retry test",
    goal: "retry",
    dag: [
      { index: 1, tool_id: "flaky.tool", args: {}, depends_on: [], description: "flaky", requires_confirm: false },
    ],
    initial_status: "planned",
    test_mode: false,
  });

  const ex = await exec.execute(wf.id);
  assert.equal(ex.ok, false, "doit échouer après retries épuisés");
  assert.equal(ex.workflow.status, "failed");
  assert.equal(callCount, 4, "1 tentative + 3 retries = 4 appels");
});

// --- Test 9 : Pas de retry sur HTTP 404 --------------------------------------

test("e2e Test 9: tool fail HTTP 404 → no retry, fail immédiat", async () => {
  reg.upsertEntry({
    tool_id: "missing.tool",
    server_id: "missing",
    description: "Missing",
    category: "dev",
    risk_level: "low",
    requires_confirm: false,
  });

  let callCount = 0;
  exec._setDispatchForTest((_tool_id, _server_id, _args, _ctx) => {
    callCount++;
    return Promise.resolve({ ok: false, error: "HTTP 404 Not Found" });
  });

  const wf = store.createWorkflow({
    user_id: "bibi",
    title: "no retry test",
    goal: "no retry",
    dag: [
      { index: 1, tool_id: "missing.tool", args: {}, depends_on: [], description: "missing", requires_confirm: false },
    ],
    initial_status: "planned",
    test_mode: false,
  });

  const ex = await exec.execute(wf.id);
  assert.equal(ex.ok, false, "doit échouer immédiatement");
  assert.equal(ex.workflow.status, "failed");
  assert.equal(callCount, 1, "404 fatal = 1 seul appel, pas de retry");
});
