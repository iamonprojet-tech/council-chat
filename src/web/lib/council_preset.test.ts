import { strict as assert } from "node:assert";
import { test } from "node:test";

import { resolveCoreCouncilIds } from "./council_preset.ts";

const healthy = {
  ok: true,
  available: true,
  authenticated: true,
  inference_tested: true,
  failed: false,
} as const;

test("le preset sélectionne exactement Claude, Codex et Kimi disponibles", () => {
  const connectors = [
    { id: "claude", enabled: true, health: healthy },
    { id: "codex", enabled: true, health: healthy },
    { id: "kimi", enabled: true, health: healthy },
    { id: "gemini", enabled: true, health: healthy },
  ];
  assert.deepEqual(resolveCoreCouncilIds(connectors), ["claude", "codex", "kimi"]);
});

test("le preset omet les connecteurs désactivés ou en échec", () => {
  const connectors = [
    { id: "claude", enabled: true, health: healthy },
    { id: "codex", enabled: false, health: healthy },
    { id: "kimi", enabled: true, health: { ...healthy, ok: false, failed: true } },
  ];
  assert.deepEqual(resolveCoreCouncilIds(connectors), ["claude"]);
});

test("une santé non encore mesurée interdit une équipe héritée mensongère", () => {
  const connectors = [
    { id: "claude", enabled: true, health: null },
    { id: "codex", enabled: true },
    { id: "kimi", enabled: true, health: healthy },
  ];
  assert.deepEqual(resolveCoreCouncilIds(connectors), ["kimi"]);
});

test("un membre absent de la liste n'est jamais inventé", () => {
  assert.deepEqual(
    resolveCoreCouncilIds([
      { id: "claude", enabled: true, health: healthy },
      { id: "kimi", enabled: true, health: healthy },
    ]),
    ["claude", "kimi"],
  );
});
