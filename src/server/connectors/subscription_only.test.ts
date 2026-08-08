import assert from "node:assert/strict";
import { test } from "node:test";

import { listConnectors } from "./registry.ts";
import { safeEnv } from "./process.ts";

const FORBIDDEN_CONNECTORS = [
  "deepseek_api",
  "grok_api",
  "minimax_api",
  "mistral_api",
  "qwen_api",
  "glm_api",
  "perplexity",
];

test("le roster principal ne charge aucun connecteur API facturé à l'usage", () => {
  const ids = listConnectors().map((connector) => connector.id);

  for (const id of ["claude", "codex", "gemini", "kimi", "mock"]) {
    assert.ok(ids.includes(id), `connecteur attendu absent: ${id}`);
  }
  for (const id of FORBIDDEN_CONNECTORS) {
    assert.ok(!ids.includes(id), `connecteur API chargé par erreur: ${id}`);
  }
});

test("safeEnv retire les clés API même si le préfixe fournisseur est autorisé", () => {
  const previous = {
    KIMI_API_KEY: process.env.KIMI_API_KEY,
    MOONSHOT_API_KEY: process.env.MOONSHOT_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    KIMI_CLI_MODEL: process.env.KIMI_CLI_MODEL,
  };

  try {
    process.env.KIMI_API_KEY = "secret-kimi";
    process.env.MOONSHOT_API_KEY = "secret-moonshot";
    process.env.OPENAI_API_KEY = "secret-openai";
    process.env.KIMI_CLI_MODEL = "kimi-code/k3";

    const env = safeEnv({ prefixes: ["KIMI_", "MOONSHOT_", "OPENAI_"] });
    assert.equal(env.KIMI_API_KEY, undefined);
    assert.equal(env.MOONSHOT_API_KEY, undefined);
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.KIMI_CLI_MODEL, "kimi-code/k3");
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
