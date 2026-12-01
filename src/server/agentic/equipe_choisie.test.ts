// Tâche autonome : le pilote est Claude. Sans lui (décoché ou désactivé), refus net avant tout appel.
import "../test_helpers/force_test_db.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { getConnector } from "../connectors/registry.ts";
import type { AskRequest, ReplyHandle } from "../connectors/types.ts";
import { createConversation, listMessages, setSetting } from "../db.ts";
import { runTurn } from "../orchestrator.ts";
import type { ServerEvent } from "../protocol.ts";

test("tâche autonome sans Claude : refus expliqué, aucune IA appelée", async () => {
  const mock = getConnector("mock")!;
  const send = mock.sendMessage;
  let calls = 0;
  mock.sendMessage = async (req: AskRequest): Promise<ReplyHandle> => { calls++; return { connectorId: mock.id, internal: req }; };
  setSetting("agentic.loop.enabled", "true");
  try {
    const conv = createConversation("tâche autonome", "agentique");
    const events: ServerEvent[] = [];
    await runTurn({ type: "send", conversationId: conv.id, mode: "agentique", text: "agis", participantIds: ["mock"] }, (e) => events.push(e));
    // Dit dans le fil (message gardé en base), pas seulement dans une alerte qui s'efface.
    assert.ok(events.some((e) => e.type === "message.created" && e.message.content.includes("conduite par Claude")));
    assert.ok(listMessages(conv.id).some((m) => m.role === "assistant" && m.content.includes("conduite par Claude")));
    assert.equal(calls, 0);
    assert.equal(events.at(-1)?.type, "turn.complete");
  } finally {
    mock.sendMessage = send;
    setSetting("agentic.loop.enabled", "false");
  }
});
