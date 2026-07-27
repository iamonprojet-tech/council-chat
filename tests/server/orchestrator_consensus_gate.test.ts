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

test("runDiscussion câble le gate exactement une fois avec les messages du tour", async () => {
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
  assert.equal(messages.length, 2);
  assert.deepEqual(
    messages.map((m) => m.author_id).sort(),
    ["claude", "codex"],
  );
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
