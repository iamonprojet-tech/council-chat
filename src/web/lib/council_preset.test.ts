import { strict as assert } from "node:assert";
import { test } from "node:test";

import { resolveCoreCouncilIds } from "./council_preset.ts";

test("le preset sélectionne exactement Claude, Codex et Kimi disponibles", () => {
  const connectors = [
    { id: "claude", enabled: true, health: { ok: true } },
    { id: "codex", enabled: true, health: { ok: true } },
    { id: "kimi", enabled: true, health: { ok: true } },
    { id: "gemini", enabled: true, health: { ok: true } },
  ];
  assert.deepEqual(resolveCoreCouncilIds(connectors), ["claude", "codex", "kimi"]);
});

test("le preset omet les connecteurs désactivés ou en échec", () => {
  const connectors = [
    { id: "claude", enabled: true, health: { ok: true } },
    { id: "codex", enabled: false, health: { ok: true } },
    { id: "kimi", enabled: true, health: { ok: false } },
  ];
  assert.deepEqual(resolveCoreCouncilIds(connectors), ["claude"]);
});

test("une santé non encore mesurée ne masque pas un connecteur activé", () => {
  const connectors = [
    { id: "claude", enabled: true, health: null },
    { id: "codex", enabled: true },
    { id: "kimi", enabled: true, health: { ok: true } },
  ];
  assert.deepEqual(resolveCoreCouncilIds(connectors), ["claude", "codex", "kimi"]);
});

test("un membre absent de la liste n'est jamais inventé", () => {
  assert.deepEqual(
    resolveCoreCouncilIds([
      { id: "claude", enabled: true, health: { ok: true } },
      { id: "kimi", enabled: true, health: { ok: true } },
    ]),
    ["claude", "kimi"],
  );
});
