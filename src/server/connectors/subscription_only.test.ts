import assert from "node:assert/strict";
import { test } from "node:test";

import { listConnectors } from "./registry.ts";

const CORE_SUBSCRIPTION_IDS = ["claude", "codex", "gemini", "kimi"] as const;
const OPTIONAL_LOCAL_IDS = new Set(["boby-local", "ollama"]);
const FORBIDDEN_PAID_IDS = new Set([
  "deepseek_api",
  "grok_api",
  "minimax_api",
  "mistral_api",
  "qwen_api",
  "glm_api",
  "perplexity-chat",
]);

test("le roster principal charge les abonnements et uniquement les locaux opt-in", () => {
  const visible = listConnectors().filter((connector) => !connector.hideFromCouncil);
  const byId = new Map(visible.map((connector) => [connector.id, connector]));

  for (const id of CORE_SUBSCRIPTION_IDS) {
    const connector = byId.get(id);
    assert.ok(connector, `${id} doit rester disponible dans le workspace`);
    assert.equal(connector.kind, "cli");
    assert.equal(connector.tier, 1);
  }

  assert.ok(
    visible.every(
      (connector) =>
        CORE_SUBSCRIPTION_IDS.includes(connector.id as typeof CORE_SUBSCRIPTION_IDS[number])
        || OPTIONAL_LOCAL_IDS.has(connector.id),
    ),
    "seuls les abonnements officiels et les modèles locaux explicites sont autorisés",
  );
  assert.ok(
    !visible.some((connector) => FORBIDDEN_PAID_IDS.has(connector.id)),
    "aucun connecteur facturé à l'appel ne doit être chargé",
  );
});

test("le mock reste disponible uniquement pour les tests internes", () => {
  const mock = listConnectors().find((connector) => connector.id === "mock");
  assert.ok(mock);
  assert.equal(mock.hideFromCouncil, true);
});
