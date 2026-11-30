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
import {
  DEFAULT_DEEPSEEK_DIRECT_MODEL,
  DEFAULT_DEEPSEEK_OPENROUTER_MODEL,
} from "./deepseek_api.ts";
import { DEFAULT_GLM_DIRECT_MODEL, DEFAULT_GLM_OPENROUTER_MODEL } from "./glm_api.ts";
import { buildGrokCliArgs, DEFAULT_GROK_MODEL, GrokApiConnector } from "./grok_api.ts";
import { KimiCliConnector } from "./kimi-cli.ts";
import { listConnectors } from "./registry.ts";

const req = { prompt: "ping", history: [] };

async function identityOf(connector: {
  sendMessage: (r: never) => Promise<{ internal: unknown }>;
}): Promise<string> {
  const handle = await connector.sendMessage(req as never);
  const internal = handle.internal as string | { prompt: string };
  return typeof internal === "string" ? internal : internal.prompt;
}

test("le conseil utilise uniquement les modèles frontier retenus le 2026-09-08", async () => {
  assert.match(await identityOf(new ClaudeCliConnector()), /claude-opus-5-5/);
  assert.match(await identityOf(new CodexCliConnector()), /gpt-6-astra/);
  assert.match(await identityOf(new KimiCliConnector()), /Kimi K3/);
  assert.match(await identityOf(new GrokApiConnector()), /grok-4\.7/); // Grok : défaut passé à 4.7 le 2026-11-30 (défaut de son CLI)
  assert.equal(DEFAULT_DEEPSEEK_DIRECT_MODEL, "deepseek-v4-pro");
  assert.equal(DEFAULT_DEEPSEEK_OPENROUTER_MODEL, "deepseek/deepseek-v4-pro-0813");
  assert.equal(DEFAULT_GLM_DIRECT_MODEL, "glm-5.1");
  assert.equal(DEFAULT_GLM_OPENROUTER_MODEL, "z-ai/glm-5.3");

  const ids = listConnectors().map((connector) => connector.id);
  assert.ok(ids.includes("glm_api"));
  assert.ok(!ids.includes("minimax"));
});

test("Grok 4.7 est le défaut épinglé et argv respecte l'override documenté", () => {
  const args = buildGrokCliArgs("/tmp/prompt.txt");
  const modelIndex = args.indexOf("--model");
  assert.ok(modelIndex >= 0);
  assert.equal(DEFAULT_GROK_MODEL, "grok-4.7");
  assert.equal(args[modelIndex + 1], process.env.GROK_CLI_MODEL || DEFAULT_GROK_MODEL);
});
