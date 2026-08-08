import assert from "node:assert/strict";
import { test } from "node:test";

import { listConnectors } from "./registry.ts";

test("le roster principal ne charge aucun connecteur API payant", () => {
  const connectors = listConnectors();
  const visible = connectors.filter((connector) => !connector.hideFromCouncil);

  assert.deepEqual(
    visible.map((connector) => connector.id),
    ["claude", "codex", "gemini", "kimi"],
  );
  assert.ok(visible.every((connector) => connector.kind === "cli"));
  assert.ok(visible.every((connector) => connector.tier === 1));
  assert.ok(!visible.some((connector) => connector.kind === "http"));
});

test("le mock reste disponible uniquement pour les tests internes", () => {
  const mock = listConnectors().find((connector) => connector.id === "mock");
  assert.ok(mock);
  assert.equal(mock.hideFromCouncil, true);
});
