import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const registry = readFileSync("src/server/connectors/registry.ts", "utf8");
const envTemplate = readFileSync(".env.example", "utf8");

const FORBIDDEN_RUNTIME_CONNECTORS = [
  "DeepSeekApiConnector",
  "GrokApiConnector",
  "MiniMaxApiConnector",
  "MistralApiConnector",
  "QwenApiConnector",
  "GlmApiConnector",
  "PerplexityChatConnector",
];

test("le registre workspace n'instancie aucun fournisseur LLM facturé à l'appel", () => {
  for (const connectorName of FORBIDDEN_RUNTIME_CONNECTORS) {
    assert.doesNotMatch(
      registry,
      new RegExp(`new\\s+${connectorName}\\b`),
      `${connectorName} ne doit pas entrer dans le roster runtime`,
    );
  }
  assert.match(registry, /new ClaudeCliConnector\(\)/);
  assert.match(registry, /new CodexCliConnector\(\)/);
  assert.match(registry, /new GeminiCliConnector\(\)/);
  assert.match(registry, /new KimiCliConnector\(\)/);
});

test("les modèles locaux sont désactivés par défaut et sans adresse distante codée en dur", () => {
  assert.match(registry, /if \(envEnabled\("BOBY_ENABLE_OLLAMA"\)\)/);
  assert.doesNotMatch(
    registry,
    /envEnabled\("BOBY_ENABLE_OLLAMA"\)[\s\S]{0,120}\|\|[\s\S]{0,120}OLLAMA_MODEL/,
  );
  assert.match(envTemplate, /^BOBY_ENABLE_OLLAMA=0$/m);
  assert.match(envTemplate, /^OLLAMA_MODEL=llama3\.2$/m);
  assert.match(envTemplate, /^BOBY_LOCAL_VLLM_URL=$/m);
  assert.doesNotMatch(envTemplate, /^BOBY_LOCAL_VLLM_URL=https?:\/\/(?!127\.0\.0\.1|localhost)/m);
});

test("le template correspond aux CLI abonnement et au contexte borné", () => {
  assert.match(envTemplate, /^CLAUDE_CLI=claude$/m);
  assert.match(envTemplate, /^CODEX_CLI=codex$/m);
  assert.match(envTemplate, /^GEMINI_CLI=agy$/m);
  assert.match(envTemplate, /^KIMI_CLI=kimi$/m);
  assert.match(envTemplate, /^BOBY_CONTEXT_MAX_TURNS=24$/m);
  assert.match(envTemplate, /^BOBY_CONTEXT_MAX_CHARS=48000$/m);
  assert.match(envTemplate, /^BOBY_CONTEXT_ANCHOR_CHARS=2000$/m);
  assert.doesNotMatch(envTemplate, /^TIER2_ENABLED=/m);
});
