import assert from "node:assert/strict";
import { test } from "node:test";

import { listConnectors } from "./registry.ts";

const METERED_IDS = new Set([
  "deepseek_api",
  "grok_api",
  "minimax_api",
  "mistral_api",
  "qwen_api",
  "glm_api",
]);

test("le roster workspace ne charge aucun connecteur API facturé à l'usage", () => {
  const ids = listConnectors().map((connector) => connector.id);
  assert.deepEqual(
    ids.filter((id) => METERED_IDS.has(id)),
    [],
  );
});

test("les quatre CLI abonnement restent toujours disponibles", () => {
  const ids = new Set(listConnectors().map((connector) => connector.id));
  for (const id of ["claude", "codex", "gemini", "kimi"]) {
    assert.ok(ids.has(id), `connecteur ${id} absent du roster`);
  }
});
