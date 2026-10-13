import assert from "node:assert/strict";
import { test } from "node:test";
import { CONNECTOR_PROVIDER } from "./connector_providers.ts";

// « Mes IA » n'affiche que les membres présents dans cette table : un oubli
// cache l'IA (GLM était absente, « 6 IA » pour un council de 7).
test("chaque membre du council a son fournisseur, GLM compris", () => {
  for (const id of ["claude", "codex", "gemini", "kimi", "deepseek_api", "grok_api", "glm_api"]) {
    assert.equal(typeof CONNECTOR_PROVIDER[id], "string", id);
  }
  assert.equal(CONNECTOR_PROVIDER.glm_api, "Zhipu AI (Z.ai)");
});
