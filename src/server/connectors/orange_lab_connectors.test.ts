import { test } from "node:test";
import assert from "node:assert/strict";

import { ClaudeCliConnector } from "./claude-cli.ts";
import { CodexCliConnector } from "./codex-cli.ts";
import { DeepSeekApiConnector } from "./deepseek_api.ts";
import { GeminiCliConnector } from "./gemini-cli.ts";
import { GrokApiConnector } from "./grok_api.ts";
import { KimiCliConnector } from "./kimi-cli.ts";
import { MiniMaxApiConnector } from "./minimax_api.ts";
import type { AskRequest, Connector } from "./types.ts";

const ACTIVE_CONNECTORS: Connector[] = [
  new ClaudeCliConnector(),
  new CodexCliConnector(),
  new GeminiCliConnector(),
  new KimiCliConnector(),
  new DeepSeekApiConnector(),
  new GrokApiConnector(),
  new MiniMaxApiConnector(),
];

function request(prompt: string): AskRequest {
  return { prompt, history: [], system: "" };
}

async function builtPrompt(connector: Connector, req: AskRequest): Promise<string> {
  const { internal } = await connector.sendMessage(req);
  if (typeof internal === "string") return internal;

  const payload = internal as {
    prompt?: unknown;
    messages?: Array<{ content: string }>;
  };
  if (typeof payload.prompt === "string") return payload.prompt;
  if (Array.isArray(payload.messages)) {
    return payload.messages.map((message) => message.content).join("\n");
  }
  throw new Error(`format interne inattendu pour ${connector.id}`);
}

test("les sept connecteurs actifs reçoivent ORANGE LAB exactement une fois", async () => {
  assert.equal(ACTIVE_CONNECTORS.length, 7);
  for (const connector of ACTIVE_CONNECTORS) {
    const prompt = await builtPrompt(connector, request("Active ORANGE LAB."));
    assert.equal(
      prompt.match(/\[Skill actif — ORANGE LAB\]/g)?.length,
      1,
      connector.id,
    );
  }
});

test("les sept connecteurs actifs n'injectent rien sur une tâche ordinaire", async () => {
  for (const connector of ACTIVE_CONNECTORS) {
    const prompt = await builtPrompt(connector, request("Réécris ce paragraphe."));
    assert.doesNotMatch(prompt, /Skill actif — ORANGE LAB/, connector.id);
  }
});
