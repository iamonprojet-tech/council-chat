import "./test_helpers/force_test_db.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { getConnector, setKilled, isKilled } from "./connectors/registry.ts";
import { createConversation, db, listMessages, setContextPath } from "./db.ts";
import { runTurn } from "./orchestrator.ts";
import Fastify from "fastify";
import { registerConversationFileRoutes } from "./conversation_files.ts";
import { getBreakerState } from "./health/circuit_breaker.ts";
import type { AskRequest } from "./connectors/types.ts";

test("la livraison est enregistrée avant message.done, sans outil hors atelier", async () => {
  const connector = getConnector("mock")!;
  const send = connector.sendMessage, fetch = connector.fetchReply;
  Object.defineProperty(connector, "supportsAtelier", { value: true, configurable: true });
  connector.sendMessage = async (req: AskRequest) => {
    assert.ok(req.atelierPath);
    assert.ok(!req.noTools);
    writeFileSync(join(req.atelierPath!, "rapport.pdf"), "%PDF-1.7 rapport réel du test");
    return { connectorId: "mock", internal: null };
  };
  connector.fetchReply = async function* () { yield { delta: "Voici le rapport." }; };
  const conv = createConversation("atelier orchestré", "direct");
  let delivered = false;
  try {
    await runTurn({ type: "send", conversationId: conv.id, mode: "direct", participantIds: ["mock"], text: "rapport PDF" }, (event) => {
      if (event.type !== "message.done" || event.status !== "done") return;
      const files = db.prepare("SELECT * FROM conversation_files WHERE message_id = ?").all(event.messageId);
      assert.equal(files.length, 1);
      assert.deepEqual(event.meta?.atelier_delivery, { agent: "mock", files: 1 });
      delivered = true;
    });
    assert.equal(delivered, true);
    assert.equal(listMessages(conv.id).at(-1)?.status, "done");
  } finally {
    connector.sendMessage = send; connector.fetchReply = fetch;
    delete (connector as any).supportsAtelier;
  }
});


test("une pièce jointe avec contexte projet reste confinée dans l'atelier", async () => {
  const connector = getConnector("mock")!;
  const send = connector.sendMessage, fetch = connector.fetchReply;
  Object.defineProperty(connector, "supportsAtelier", { value: true, configurable: true });
  const app = Fastify(); registerConversationFileRoutes(app); await app.ready();
  const conv = createConversation("projet et pièce", "direct");
  setContextPath(conv.id, process.cwd());
  const uploaded = await app.inject({ method: "POST", url: `/api/conversations/${conv.id}/files`, headers: { "content-type": "application/octet-stream", "x-file-name": "note.txt" }, payload: "Document de test" });
  let called = false;
  connector.sendMessage = async (req) => {
    called = true; assert.equal(req.contextPath, undefined); assert.ok(req.atelierPath);
    return { connectorId: "mock", internal: null };
  };
  connector.fetchReply = async function* () { yield { delta: "Lu." }; };
  try {
    await runTurn({ type: "send", conversationId: conv.id, mode: "direct", participantIds: ["mock"], text: "Lis la pièce", fileIds: [uploaded.json().file.id] }, () => {});
    assert.equal(called, true);
  } finally { connector.sendMessage = send; connector.fetchReply = fetch; delete (connector as any).supportsAtelier; await app.close(); }
});

test("un fichier refusé ne dégrade pas la santé du fournisseur", async () => {
  const connector = getConnector("mock")!;
  const send = connector.sendMessage, fetch = connector.fetchReply;
  Object.defineProperty(connector, "supportsAtelier", { value: true, configurable: true });
  connector.sendMessage = async (req) => {
    writeFileSync(join(req.atelierPath!, "faux.pdf"), "ceci n'est pas un PDF");
    return { connectorId: "mock", internal: null };
  };
  connector.fetchReply = async function* () { yield { delta: "Réponse conservée." }; };
  const conv = createConversation("livraison refusée", "direct");
  try {
    await runTurn({ type: "send", conversationId: conv.id, mode: "direct", participantIds: ["mock"], text: "rapport" }, () => {});
    const message = listMessages(conv.id).at(-1)!;
    assert.equal(message.status, "done"); assert.match(message.content, /Réponse conservée/);
    assert.match(message.content, /Livraison refusée/);
    assert.equal(getBreakerState("mock").consecutiveFailures, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversation_files WHERE message_id = ?").get(message.id)?.n, 0);
  } finally { connector.sendMessage = send; connector.fetchReply = fetch; delete (connector as any).supportsAtelier; }
});


test("le juge Codex reste dans l'atelier après lecture d'une pièce jointe", async () => {
  const connector = getConnector("codex")!;
  const killed = isKilled("codex"); setKilled("codex", false);
  const send = connector.sendMessage, fetch = connector.fetchReply, health = connector.healthCheck;
  const app = Fastify(); registerConversationFileRoutes(app); await app.ready();
  const conv = createConversation("juge et pièce", "debate");
  setContextPath(conv.id, process.cwd());
  const uploaded = await app.inject({ method: "POST", url: `/api/conversations/${conv.id}/files`, headers: { "content-type": "application/octet-stream", "x-file-name": "note.txt" }, payload: "Document de test" });
  const requests: AskRequest[] = [];
  connector.healthCheck = async () => ({ ok: true, available: true, authenticated: true, detail: "fixture" });
  connector.sendMessage = async (req) => {
    requests.push(req);
    return { connectorId: "codex", internal: null };
  };
  connector.fetchReply = async function* () { yield { delta: "Lu." }; };
  try {
    await runTurn({ type: "send", conversationId: conv.id, mode: "debate", participantIds: ["codex", "mock"], judgeId: "codex", text: "Lis la pièce", fileIds: [uploaded.json().file.id] }, () => {});
    assert.equal(listMessages(conv.id).at(-1)?.role, "judge");
    assert.equal(requests.length, 3);
    for (const req of requests) {
      assert.equal(req.contextPath, undefined);
      assert.ok(req.atelierPath);
      // Pièce jointe : noTools reste posé, il interdit tout repli hors atelier.
      assert.equal(req.noTools, true);
    }
  } finally { connector.sendMessage = send; connector.fetchReply = fetch; connector.healthCheck = health; setKilled("codex", killed); await app.close(); }
});

test("atelier impossible à ouvrir : la réponse arrive quand même, sans atelier", async () => {
  const connector = getConnector("mock")!;
  const send = connector.sendMessage, fetch = connector.fetchReply;
  Object.defineProperty(connector, "supportsAtelier", { value: true, configurable: true });
  connector.sendMessage = async (req: AskRequest) => { assert.equal(req.atelierPath, undefined); return { connectorId: "mock", internal: null }; };
  connector.fetchReply = async function* () { yield { delta: "bonjour" }; };
  process.env.BOBY_ATELIER_ROOT = process.cwd();
  const conv = createConversation("atelier absent", "direct");
  try {
    await runTurn({ type: "send", conversationId: conv.id, mode: "direct", participantIds: ["mock"], text: "bonjour" }, () => {});
    assert.equal(listMessages(conv.id).at(-1)?.status, "done");
  } finally {
    delete process.env.BOBY_ATELIER_ROOT;
    connector.sendMessage = send; connector.fetchReply = fetch;
    delete (connector as any).supportsAtelier;
  }
});

test("atelier ouvert : une proposition d'outil est enregistrée, mais jamais lancée sans accord", async () => {
  const { upsertEntry } = await import("./mcp/gateway/tools_registry.ts");
  const { canAutoApprove } = await import("./workflows/auto_approve.ts");
  const { getWorkflow } = await import("./workflows/store.ts");
  upsertEntry({ tool_id: "test.atelier.lecture", server_id: "test", description: "lecture", category: "search", risk_level: "low", install_status: "ready" });
  // Témoin : hors atelier, cet outil partirait sans clic.
  assert.equal(canAutoApprove([{ index: 1, tool_id: "test.atelier.lecture", args: {}, depends_on: [], description: "lecture", requires_confirm: false }]).ok, true);
  const connector = getConnector("mock")!;
  const send = connector.sendMessage, fetch = connector.fetchReply;
  Object.defineProperty(connector, "supportsAtelier", { value: true, configurable: true });
  connector.sendMessage = async (req: AskRequest) => { assert.ok(req.atelierPath); return { connectorId: "mock", internal: null }; };
  connector.fetchReply = async function* () {
    yield { delta: 'Je propose :\n\n```workflow\n{"goal":"lire","summary":"Lire","steps":[{"step":1,"tool_id":"test.atelier.lecture","args":{},"depends_on":[]}]}\n```' };
  };
  const conv = createConversation("atelier et outil", "direct");
  const envBefore = process.env.BOBY_AUTO_APPROVE_ENABLED;
  process.env.BOBY_AUTO_APPROVE_ENABLED = "true"; // même le réglage global ne lance rien sans accord
  try {
    await runTurn({ type: "send", conversationId: conv.id, mode: "direct", participantIds: ["mock"], text: "lis" }, () => {});
    const meta = listMessages(conv.id).at(-1)?.meta as { workflow_id?: string; workflow_auto_approved?: boolean };
    assert.ok(meta.workflow_id, "la proposition doit être enregistrée");
    assert.equal(meta.workflow_auto_approved, false);
    assert.equal(getWorkflow(meta.workflow_id!)?.status, "pending_approval");
  } finally {
    connector.sendMessage = send; connector.fetchReply = fetch;
    delete (connector as any).supportsAtelier;
    if (envBefore === undefined) delete process.env.BOBY_AUTO_APPROVE_ENABLED; else process.env.BOBY_AUTO_APPROVE_ENABLED = envBefore;
    db.prepare("DELETE FROM tools_registry WHERE tool_id = 'test.atelier.lecture'").run();
  }
});

test("accord donné après coup : l'IA rédige la réponse dans la discussion, sans atelier ni outils", async () => {
  const { upsertEntry } = await import("./mcp/gateway/tools_registry.ts");
  const { getWorkflow, updateWorkflow } = await import("./workflows/store.ts");
  const executor = await import("./workflows/executor.ts");
  const { answerApprovedWorkflow } = await import("./orchestrator.ts");
  upsertEntry({ tool_id: "test.atelier.lecture", server_id: "test", description: "lecture", category: "search", risk_level: "low", install_status: "ready" });
  const connector = getConnector("mock")!;
  const send = connector.sendMessage, fetch = connector.fetchReply;
  Object.defineProperty(connector, "supportsAtelier", { value: true, configurable: true });
  connector.sendMessage = async () => ({ connectorId: "mock", internal: null });
  connector.fetchReply = async function* () {
    yield { delta: 'Je propose :\n\n```workflow\n{"goal":"lire","summary":"Lire","steps":[{"step":1,"tool_id":"test.atelier.lecture","args":{},"depends_on":[]}]}\n```' };
  };
  const kind = connector.kind;
  executor._setDispatchForTest(() => Promise.resolve({ ok: true, data: { reponse: "le code est 4271" } }));
  const conv = createConversation("accord après coup", "direct");
  const events: string[] = [];
  try {
    await runTurn({ type: "send", conversationId: conv.id, mode: "direct", participantIds: ["mock"], text: "quel est le code ?" }, (e) => events.push(e.type));
    assert.ok(events.includes("message.meta"), "la demande d'accord arrive à l'écran sans rechargement");
    const id = (listMessages(conv.id).at(-1)?.meta as { workflow_id: string }).workflow_id;
    updateWorkflow(id, { status: "planned" }); // l'accord, donné par la route
    assert.equal((await executor.execute(id)).workflow.status, "done");

    let seen: AskRequest | undefined;
    connector.sendMessage = async (req: AskRequest) => { seen = req; return { connectorId: "mock", internal: null }; };
    connector.fetchReply = async function* () { yield { delta: "Le code est 4271." }; };
    const after: string[] = [];
    await answerApprovedWorkflow(id, (e) => after.push(e.type));
    assert.equal(seen?.atelierPath, undefined, "aucun atelier pour relire une sortie d'outil");
    assert.equal(seen?.noTools, true);
    assert.match(seen?.prompt ?? "", /le code est 4271/);
    assert.match(seen?.prompt ?? "", /quel est le code \?/);
    const last = listMessages(conv.id).at(-1)!;
    assert.equal(last.content, "Le code est 4271.");
    assert.equal((last.meta as { workflow_id?: string } | null)?.workflow_id, undefined, "la réponse ne propose pas d'action à son tour");
    assert.equal(after.at(-1), "turn.complete", "sinon la discussion resterait « en cours »");

    // IA indisponible : le résultat est quand même écrit dans la discussion.
    connector.sendMessage = async () => { throw new Error("IA en panne"); };
    await answerApprovedWorkflow(id, () => {});
    assert.match(listMessages(conv.id).at(-1)!.content, /Résultat de l'action « Lire »[\s\S]*le code est 4271/);
    assert.equal(getWorkflow(id)?.status, "done");

    // IA qui garde ses outils hors atelier (comme Gemini ou Grok) : elle ne relit pas la sortie.
    delete (connector as any).supportsAtelier;
    Object.defineProperty(connector, "kind", { value: "cli", configurable: true, writable: true, enumerable: true });
    let called = false;
    connector.sendMessage = async () => { called = true; return { connectorId: "mock", internal: null }; };
    const before = listMessages(conv.id).length;
    await answerApprovedWorkflow(id, () => {});
    assert.equal(called, false);
    assert.equal(listMessages(conv.id).length, before + 1);
    assert.match(listMessages(conv.id).at(-1)!.content, /Résultat de l'action « Lire »/);
  } finally {
    executor._setDispatchForTest(null);
    connector.sendMessage = send; connector.fetchReply = fetch;
    Object.defineProperty(connector, "kind", { value: kind, configurable: true, writable: true, enumerable: true });
    delete (connector as any).supportsAtelier;
    db.prepare("DELETE FROM tools_registry WHERE tool_id = 'test.atelier.lecture'").run();
  }
});
