// Une action d'une seule étape se décide en un accord : celui qui porte l'empreinte de l'outil
// et de ses arguments. Plusieurs étapes, ou un accord sans empreinte : l'étape sensible garde le sien.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-single-approval-test.sqlite";
process.env.BOBY_GATEWAY_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.BOBY_WORKFLOWS_DIR = "/tmp/boby-single-approval-test";
delete process.env.BOBY_WORKFLOWS_MOCK;

const store = await import("./store.ts");
const exec = await import("./executor.ts");
const reg = await import("../mcp/gateway/tools_registry.ts");
const hc = await import("../mcp/gateway/human_confirm.ts");
const fromChat = await import("./from_chat.ts");
const { registerWorkflowsRoutes } = await import("./routes.ts");

let calls: string[] = [];
let answered: string[] = [];

beforeEach(() => {
  store._resetForTest();
  reg._resetForTest();
  hc._resetForTest();
  calls = [];
  answered = [];
  process.env.BOBY_AUTO_APPROVE_ENABLED = "false";
  reg.upsertEntry({ tool_id: "sql.execute", server_id: "sql", description: "Execute SQL", category: "data", risk_level: "high", requires_confirm: true });
  exec._setDispatchForTest((tool_id) => { calls.push(tool_id); return Promise.resolve({ ok: true, data: { rows: 3 } }); });
});
afterEach(() => exec._setDispatchForTest(null));

function propose(steps: number, messageId: string) {
  const content = "```workflow\n" + JSON.stringify({
    goal: "compter", summary: "Compter les lignes",
    steps: Array.from({ length: steps }, (_, i) => ({ step: i + 1, tool_id: "sql.execute", args: { sql: `SELECT ${i + 1}` }, depends_on: i ? [i] : [] })),
  }) + "\n```";
  const r = fromChat.tryCreateProposalFromMessage({ user_id: "bibi", content, message_id: messageId, conversation_id: "conv-single" });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.workflow!;
}

async function approve(id: string, payload: Record<string, unknown>) {
  const app = Fastify({ logger: false });
  registerWorkflowsRoutes(app, { onApprovedDone: (wf) => answered.push(wf) });
  await app.ready();
  try { return await app.inject({ method: "POST", url: `/api/workflows/${id}/approve`, headers: { "x-boby-user": "bibi" }, payload }); }
  finally { await app.close(); }
}

test("une seule étape : un accord lié à l'empreinte suffit, l'outil part une fois", async () => {
  const wf = propose(1, "m-one");
  const res = await approve(wf.id, { decision: "approved", payload_sha256: wf.payload_sha256 });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(store.getWorkflow(wf.id)?.status, "done");
  assert.deepEqual(calls, ["sql.execute"]);
  assert.equal(hc.listPendingForUser("bibi").length, 0, "aucune seconde demande ne reste en attente");
  assert.deepEqual(answered, [wf.id], "la discussion est prévenue pour y rédiger la réponse");
});

test("une seule étape, accord sans empreinte : l'étape sensible demande encore le sien", async () => {
  const wf = propose(1, "m-unbound");
  const res = await approve(wf.id, { decision: "approved" });
  assert.equal(res.statusCode, 202, res.body);
  assert.equal(store.getWorkflow(wf.id)?.status, "paused");
  assert.deepEqual(calls, []);
  assert.deepEqual(answered, []);
});

test("plusieurs étapes : chaque étape sensible garde son propre accord", async () => {
  const wf = propose(2, "m-two");
  const res = await approve(wf.id, { decision: "approved", payload_sha256: wf.payload_sha256 });
  assert.equal(res.statusCode, 202, res.body);
  assert.equal(store.getWorkflow(wf.id)?.status, "paused");
  assert.deepEqual(calls, []);
  assert.equal(hc.listPendingForUser("bibi").length, 1);
  assert.deepEqual(answered, []);
});
