import "./test_helpers/force_test_db.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { getConnector } from "./connectors/registry.ts";
import { createConversation, db, listMessages } from "./db.ts";
import { runTurn } from "./orchestrator.ts";
import type { AskRequest } from "./connectors/types.ts";

test("la livraison est enregistrée avant message.done, sans outil hors atelier", async () => {
  const connector = getConnector("mock")!;
  const send = connector.sendMessage, fetch = connector.fetchReply;
  Object.defineProperty(connector, "supportsAtelier", { value: true, configurable: true });
  connector.sendMessage = async (req: AskRequest) => {
    assert.ok(req.atelierPath);
    assert.equal(req.noTools, false);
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
