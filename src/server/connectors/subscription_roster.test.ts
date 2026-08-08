import assert from "node:assert/strict";
import { test } from "node:test";

import { listConnectors } from "./registry.ts";

test("le workspace charge les quatre CLI abonnement et aucun fournisseur API payant", () => {
  const connectors = listConnectors();
  const ids = new Set(connectors.map((connector) => connector.id));

  for (const required of ["claude", "codex", "gemini", "kimi", "mock"]) {
    assert.equal(ids.has(required), true, `connecteur obligatoire absent : ${required}`);
  }

  for (const forbidden of [
    "deepseek_api",
    "grok_api",
    "minimax_api",
    "mistral_api",
    "qwen_api",
    "glm_api",
    "perplexity",
  ]) {
    assert.equal(ids.has(forbidden), false, `connecteur API interdit chargé : ${forbidden}`);
  }

  const visible = connectors.filter((connector) => !connector.hideFromCouncil);
  for (const connector of visible) {
    const allowed = connector.kind === "cli"
      || connector.id === "ollama"
      || connector.id === "boby-local";
    assert.equal(
      allowed,
      true,
      `${connector.id} n'est ni un CLI abonnement ni un modèle local explicite`,
    );
  }
});
