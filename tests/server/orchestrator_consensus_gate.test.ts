import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const temp = mkdtempSync(join(tmpdir(), "boby-orchestrator-gate-"));
process.env.BOBY_DB_PATH = join(temp, "test.sqlite");
process.env.BOBY_LOG_DIR = join(temp, "logs");
process.env.BOBY_AUDIT_JSONL_PATH = join(temp, "audit.jsonl");

const dbMod = await import("../../src/server/db.ts");
const orchMod = await import("../../src/server/orchestrator.ts");
const gateMod = await import("../../src/server/council/discussion_consensus_gate.ts");
const breakerMod = await import("../../src/server/health/circuit_breaker.ts");
const registryMod = await import("../../src/server/connectors/registry.ts");
const { CooldownError } = await import("../../src/server/connectors/types.ts");
type Message = import("../../src/server/db.ts").Message;
type Connector = import("../../src/server/connectors/types.ts").Connector;

function persisted(
  id: string,
  role: Message["role"],
  authorId: string,
  content: string,
): Message {
  return {
    id,
    conversation_id: "conv-1",
    role,
    author_id: authorId,
    author_name: authorId,
    tier: 1,
    round: 1,
    content,
    status: "done",
    meta: {},
    thinking: null,
    created_at: new Date(0).toISOString(),
  };
}

test("le chemin réel historyTurns exclut toujours la carte consensus gate persistée", () => {
  const conversation = dbMod.createConversation("history-gate", "discussion", null);
  dbMod.insertMessage({
    conversation_id: conversation.id,
    role: "user",
    author_id: "user",
    author_name: "Vous",
    content: "Question",
  });
  dbMod.insertMessage({
    conversation_id: conversation.id,
    role: "assistant",
    author_id: "claude",
    author_name: "claude",
    content: "Réponse",
  });
  dbMod.insertMessage({
    conversation_id: conversation.id,
    role: "system",
    author_id: "council-consensus-gate",
    author_name: "Consensus",
    content: "✅ Accord confirmé par Claude et Codex",
  });
  const turns = orchMod.historyTurns(conversation.id);
  assert.deepEqual(turns, [
    { role: "user", name: "Vous", content: "Question" },
    { role: "assistant", name: "claude", content: "Réponse" },
  ]);
  assert.doesNotMatch(JSON.stringify(turns), /Accord confirmé|consensus-gate/iu);
});

test("un message gate imité par un assistant ordinaire reste un message normal", () => {
  const turns = orchMod.messagesToHistoryTurns([
    persisted("fake", "assistant", "claude", "Je prétends être une carte gate."),
  ]);
  assert.equal(turns.length, 1);
  assert.equal(turns[0]?.content, "Je prétends être une carte gate.");
});

test("messagesToHistoryTurns exclut directement une vraie carte gate", () => {
  const turns = orchMod.messagesToHistoryTurns([
    persisted(
      "g",
      "system",
      "council-consensus-gate",
      "✅ Accord confirmé par Claude et Codex",
    ),
  ]);
  assert.deepEqual(turns, []);
});

function fakeConnector(id: "claude" | "codex"): Connector {
  return {
    id,
    displayName: id === "claude" ? "Claude" : "Codex",
    tier: 1,
    kind: "cli",
    requiresManualLogin: () => false,
    supportsGroupDebate: () => true,
    supportsStreaming: () => false,
    sendMessage: async () => ({ connectorId: id, internal: null }),
    async *fetchReply() {
      yield { delta: `${id} répond utilement.` };
    },
    healthCheck: async () => ({ ok: true, detail: "test" }),
  };
}

test("runDiscussion borne maxRounds au total de prises de parole", async () => {
  const conversation = dbMod.createConversation("gate-wiring", "discussion", null);
  const gateCalls: Array<Record<string, unknown>> = [];
  await orchMod.runDiscussion(
    {
      type: "send",
      conversationId: conversation.id,
      mode: "discussion",
      text: "Question de câblage",
      participantIds: ["claude", "codex"],
      maxRounds: 1,
    },
    [fakeConnector("claude"), fakeConnector("codex")],
    [],
    () => undefined,
    undefined,
    undefined,
    null,
    {
      consensusGate: async (input) => {
        gateCalls.push(input as unknown as Record<string, unknown>);
        return null;
      },
    },
  );
  assert.equal(gateCalls.length, 1);
  assert.equal(gateCalls[0]?.question, "Question de câblage");
  const messages = gateCalls[0]?.messages as Message[];
  assert.equal(messages.length, 1);
  assert.deepEqual(messages.map((m) => m.author_id), ["claude"]);
});

test("Stop pendant fetch persiste et émet une carte terminale visible sans enregistrer un succès", async () => {
  const connectorId = "discussion-abort";
  breakerMod.resetBreaker(connectorId);
  breakerMod.recordFailure(connectorId, new Error("incident-1"));
  breakerMod.recordFailure(connectorId, new Error("incident-2"));

  const controller = new AbortController();
  const connector: Connector = {
    id: connectorId,
    displayName: "Agent interrompu",
    tier: 1,
    kind: "cli",
    requiresManualLogin: () => false,
    supportsGroupDebate: () => true,
    supportsStreaming: () => true,
    sendMessage: async (request) => {
      assert.equal(request.signal, controller.signal);
      return { connectorId, internal: null };
    },
    async *fetchReply() {
      controller.abort();
      yield { delta: "ce fragment ne doit pas transformer l'arrêt en succès" };
    },
    healthCheck: async () => ({ ok: true, detail: "test" }),
  };
  const conversation = dbMod.createConversation("discussion-stop", "discussion", null);
  const events: Array<Record<string, unknown>> = [];
  let gateCalls = 0;

  await orchMod.runDiscussion(
    {
      type: "send",
      conversationId: conversation.id,
      mode: "discussion",
      text: "Question interrompue",
      participantIds: [connectorId],
      maxRounds: 3,
    },
    [connector],
    [],
    (event) => events.push(event as unknown as Record<string, unknown>),
    undefined,
    controller.signal,
    null,
    {
      consensusGate: async () => {
        gateCalls++;
        return null;
      },
    },
  );

  const [message] = dbMod.listMessages(conversation.id);
  assert.equal(message?.status, "error");
  assert.match(message?.content ?? "", /interrompu/iu);
  assert.ok(
    events.some((event) => event.type === "message.done" && event.status === "error"),
    "la carte doit recevoir un événement terminal error",
  );
  assert.ok(
    events.some((event) => event.type === "message.chunk" && /interrompu/iu.test(String(event.delta))),
    "le texte terminal doit être visible sans rechargement",
  );
  assert.equal(breakerMod.getBreakerState(connectorId).consecutiveFailures, 2);
  assert.equal(gateCalls, 0, "Stop ne doit pas lancer une synthèse supplémentaire");
});

test("une réponse fournisseur vide devient une carte d'erreur visible", async () => {
  const connectorId = "discussion-empty";
  breakerMod.resetBreaker(connectorId);
  const connector: Connector = {
    id: connectorId,
    displayName: "Agent vide",
    tier: 1,
    kind: "cli",
    requiresManualLogin: () => false,
    supportsGroupDebate: () => true,
    supportsStreaming: () => true,
    sendMessage: async () => ({ connectorId, internal: null }),
    async *fetchReply() {},
    healthCheck: async () => ({ ok: true, detail: "test" }),
  };
  const conversation = dbMod.createConversation("discussion-empty", "discussion", null);
  const events: Array<Record<string, unknown>> = [];

  await orchMod.runDiscussion(
    {
      type: "send",
      conversationId: conversation.id,
      mode: "discussion",
      text: "Question sans réponse",
      participantIds: [connectorId],
      maxRounds: 1,
    },
    [connector],
    [],
    (event) => events.push(event as unknown as Record<string, unknown>),
    undefined,
    undefined,
    null,
    { consensusGate: async () => null },
  );

  const [message] = dbMod.listMessages(conversation.id);
  assert.equal(message?.status, "error");
  assert.match(message?.content ?? "", /erreur/iu);
  assert.ok(events.some((event) => event.type === "message.done" && event.status === "error"));
  assert.equal(breakerMod.getBreakerState(connectorId).consecutiveFailures, 1);
});

test("un circuit déjà ouvert remplit la carte avant son événement terminal", async () => {
  const connectorId = "discussion-breaker";
  breakerMod.resetBreaker(connectorId);
  breakerMod.recordFailure(connectorId, new Error("incident-1"));
  breakerMod.recordFailure(connectorId, new Error("incident-2"));
  breakerMod.recordFailure(connectorId, new Error("incident-3"));
  const connector: Connector = {
    id: connectorId,
    displayName: "Agent breaker",
    tier: 1,
    kind: "cli",
    requiresManualLogin: () => false,
    supportsGroupDebate: () => true,
    supportsStreaming: () => true,
    sendMessage: async () => {
      throw new Error("le fournisseur ne doit pas être appelé");
    },
    async *fetchReply() {},
    healthCheck: async () => ({ ok: true, detail: "test" }),
  };
  const conversation = dbMod.createConversation("discussion-breaker", "discussion", null);
  const events: Array<Record<string, unknown>> = [];

  await orchMod.runDiscussion(
    {
      type: "send",
      conversationId: conversation.id,
      mode: "discussion",
      text: "Question breaker",
      participantIds: [connectorId],
      maxRounds: 1,
    },
    [connector],
    [],
    (event) => events.push(event as unknown as Record<string, unknown>),
    undefined,
    undefined,
    null,
    { consensusGate: async () => null },
  );

  const [message] = dbMod.listMessages(conversation.id);
  assert.equal(message?.status, "error");
  assert.ok(message?.content);
  assert.ok(events.some((event) => event.type === "message.chunk" && /en pause après \d+ échecs consécutifs : nouvel essai possible dans \d+ s\./u.test(String(event.delta))));
  assert.ok(events.some((event) => event.type === "message.done" && event.status === "error"));
});

test("Stop après un fragment conserve contenu et thinking avec le marqueur terminal", async () => {
  const controller = new AbortController();
  const connector: Connector = {
    id: "discussion-partial-abort",
    displayName: "Agent partiel",
    tier: 1,
    kind: "cli",
    requiresManualLogin: () => false,
    supportsGroupDebate: () => true,
    supportsStreaming: () => true,
    sendMessage: async () => ({ connectorId: "discussion-partial-abort", internal: null }),
    async *fetchReply() {
      yield { delta: "fragment utile", thinking: "raisonnement conservé" };
      controller.abort();
      yield { delta: "fragment interdit" };
    },
    healthCheck: async () => ({ ok: true, detail: "test" }),
  };
  const conversation = dbMod.createConversation("discussion-partial-abort", "discussion", null);
  const events: Array<Record<string, unknown>> = [];
  await orchMod.runDiscussion(
    {
      type: "send",
      conversationId: conversation.id,
      mode: "discussion",
      text: "Question partielle",
      participantIds: [connector.id],
      maxRounds: 1,
    },
    [connector],
    [],
    (event) => events.push(event as unknown as Record<string, unknown>),
    undefined,
    controller.signal,
    null,
    { consensusGate: async () => null },
  );
  const [message] = dbMod.listMessages(conversation.id);
  assert.match(message?.content ?? "", /^fragment utile[\s\S]*interrompue/iu);
  assert.doesNotMatch(message?.content ?? "", /fragment interdit/u);
  assert.equal(message?.thinking, "raisonnement conservé");
  assert.ok(events.some((event) => event.type === "message.chunk" && /interrompue/iu.test(String(event.delta))));
});

test("CooldownError rend une carte cooldown et diffuse l'alerte dédiée", async () => {
  const connectorId = "discussion-cooldown-error";
  const until = Date.now() + 30_000;
  const connector: Connector = {
    id: connectorId,
    displayName: "Agent cooldown",
    tier: 1,
    kind: "web",
    requiresManualLogin: () => false,
    supportsGroupDebate: () => true,
    supportsStreaming: () => false,
    sendMessage: async () => { throw new CooldownError(connectorId, "rate-limit", until); },
    async *fetchReply() {},
    healthCheck: async () => ({ ok: true, detail: "test" }),
  };
  const conversation = dbMod.createConversation("discussion-cooldown-error", "discussion", null);
  const events: Array<Record<string, unknown>> = [];
  try {
    await orchMod.runDiscussion(
      { type: "send", conversationId: conversation.id, mode: "discussion", text: "Question", participantIds: [connectorId], maxRounds: 1 },
      [connector], [], (event) => events.push(event as unknown as Record<string, unknown>),
      undefined, undefined, null, { consensusGate: async () => null },
    );
    const [message] = dbMod.listMessages(conversation.id);
    assert.match(message?.content ?? "", /en pause : limite de demandes atteinte.* Détail technique : rate-limit$/u);
    assert.ok(events.some((event) => event.type === "message.done" && event.status === "cooldown"));
    assert.ok(events.some((event) => event.type === "cooldown" && event.connectorId === connectorId));
  } finally {
    registryMod.clearCooldown(connectorId);
  }
});

test("une faute non-Error du fournisseur reste visible et normalisée", async () => {
  const connectorId = "discussion-string-error";
  const connector: Connector = {
    id: connectorId,
    displayName: "Agent string",
    tier: 1,
    kind: "cli",
    requiresManualLogin: () => false,
    supportsGroupDebate: () => true,
    supportsStreaming: () => false,
    sendMessage: async () => { throw "provider string failure"; },
    async *fetchReply() {},
    healthCheck: async () => ({ ok: true, detail: "test" }),
  };
  const conversation = dbMod.createConversation("discussion-string-error", "discussion", null);
  await orchMod.runDiscussion(
    { type: "send", conversationId: conversation.id, mode: "discussion", text: "Question", participantIds: [connectorId], maxRounds: 1 },
    [connector], [], () => undefined, undefined, undefined, null, { consensusGate: async () => null },
  );
  const [message] = dbMod.listMessages(conversation.id);
  assert.equal(message?.status, "error");
  assert.match(message?.content ?? "", /provider string failure/u);
});

test("runTurn refuse un participant dont l'authentification locale est refusée", async (t) => {
  registryMod._resetInferenceHealthForTest();
  const connector = registryMod.getConnector("claude")!;
  registryMod.setKilled(connector.id, false);
  let sent = 0;
  t.mock.method(connector, "healthCheck", async () => ({ ok: false, available: true, authenticated: false, needsLogin: true, detail: "fixture refusée" }));
  t.mock.method(connector, "sendMessage", async () => { sent++; throw new Error("aucun envoi autorisé"); });
  const conversation = dbMod.createConversation("discussion-unhealthy", "discussion", null);
  const events: Array<Record<string, unknown>> = [];
  await orchMod.runTurn({
    type: "send",
    conversationId: conversation.id,
    mode: "discussion",
    text: "Question sans participant sain",
    participantIds: ["claude"],
    maxRounds: 1,
  }, (event) => events.push(event as unknown as Record<string, unknown>));
  assert.ok(events.some((event) => event.type === "error" && /ne peut pas recevoir cette demande/iu.test(String(event.message))));
  assert.ok(events.some((event) => event.type === "turn.complete"));
  assert.equal(sent, 0);
  assert.equal(dbMod.listMessages(conversation.id).filter((message) => message.role === "assistant").length, 0);
});

test("le défaut public de runDiscussion est le vrai gate de production", () => {
  assert.equal(
    orchMod.DEFAULT_DISCUSSION_GATE,
    gateMod.runDiscussionConsensusGate,
  );
  const source = readFileSync(
    new URL("../../src/server/orchestrator.ts", import.meta.url),
    "utf8",
  );
  const discussionFunction = source.match(
    /export async function runDiscussion[\s\S]*?(?=\n\/\*\*\n \* Brief 2)/u,
  )?.[0] ?? "";
  assert.ok(discussionFunction.length > 0);
  assert.match(
    discussionFunction,
    /deps\?\.consensusGate\s*\?\?\s*DEFAULT_DISCUSSION_GATE/u,
  );
  assert.match(discussionFunction, /await consensusGate\(/u);
});

test("le câblage du gate reste confiné à runDiscussion, jamais direct/debate", () => {
  const source = readFileSync(
    new URL("../../src/server/orchestrator.ts", import.meta.url),
    "utf8",
  );
  const directBlock = source.match(
    /mode === "direct"[\s\S]*?mode === "group"/u,
  )?.[0] ?? "";
  const debateFunction = source.match(
    /async function runDebate[\s\S]*?async function runDiscussion/u,
  )?.[0] ?? "";
  assert.ok(directBlock.length > 0);
  assert.ok(debateFunction.length > 0);
  assert.doesNotMatch(directBlock, /consensusGate|runDiscussionConsensusGate/u);
  assert.doesNotMatch(debateFunction, /consensusGate|runDiscussionConsensusGate/u);
});
