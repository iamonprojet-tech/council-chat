import { test } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-tg-bridge-test.sqlite";
process.env.BOBY_LOG_DIR = "/tmp";

const { runEngineFromTelegram } = await import("./engine_bridge.ts");
import type { EngineRunRow } from "../engine/store.ts";

function mockClient() {
  const sent: string[] = [];
  return {
    sent,
    sendMessage: async (p: { chat_id: number; text: string }) => {
      sent.push(p.text);
      return { message_id: 1 } as never;
    },
  };
}

test("runEngineFromTelegram : rapporte le statut + le patch sur Telegram", async () => {
  const client = mockClient();
  const fakeRun = {
    id: "run-1", status: "done", project_id: null, patch_proposal_id: "patch-abcdef12",
  } as unknown as EngineRunRow;
  await runEngineFromTelegram("crée un fichier", 123, client as never, {
    runEngineFn: async (opts) => {
      opts.emit({ type: "message.chunk.batch", messageId: "m", delta: "Travail terminé : fichier créé." });
      return fakeRun;
    },
  });
  assert.equal(client.sent.length, 1);
  assert.match(client.sent[0], /statut : done/);
  assert.match(client.sent[0], /Travail terminé/);
  assert.match(client.sent[0], /Patch `patch-ab/); // note du patch (id tronqué 8 chars)
});

test("runEngineFromTelegram : erreur moteur → message d'erreur Telegram (ne throw pas)", async () => {
  const client = mockClient();
  await runEngineFromTelegram("x", 123, client as never, {
    runEngineFn: async () => { throw new Error("boom moteur"); },
  });
  assert.equal(client.sent.length, 1);
  assert.match(client.sent[0], /erreur.*boom moteur/);
});
