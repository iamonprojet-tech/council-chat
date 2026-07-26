// Garde anti-dérive des modèles annoncés aux agents CLI.
//
// Pourquoi ce test : l'identité passée dans le prompt ("tu tournes sur le
// modèle X") était codée en dur et a vieilli en silence — les connecteurs
// annonçaient encore Opus 4.8 / GPT-5.5 / K2.6 alors que les CLI servaient
// autre chose. Un modèle qui s'auto-étiquette faux ment à Bibi dans le chat.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { ClaudeCliConnector } from "./claude-cli.ts";
import { CodexCliConnector } from "./codex-cli.ts";
import { KimiCliConnector } from "./kimi-cli.ts";

const req = { prompt: "ping", history: [] };

async function identityOf(connector: {
  sendMessage: (r: never) => Promise<{ internal: unknown }>;
}): Promise<string> {
  const handle = await connector.sendMessage(req as never);
  const internal = handle.internal as string | { prompt: string };
  return typeof internal === "string" ? internal : internal.prompt;
}

test("l'identité annoncée = le modèle réellement épinglé (défauts 2026-07-26)", async () => {
  assert.match(await identityOf(new ClaudeCliConnector()), /claude-opus-5/);
  assert.match(await identityOf(new CodexCliConnector()), /gpt-5\.6-sol/);
  assert.match(await identityOf(new KimiCliConnector()), /Kimi K3/);
});
