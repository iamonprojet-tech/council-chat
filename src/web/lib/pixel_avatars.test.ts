import assert from "node:assert/strict";
import { test } from "node:test";
import { LOOKS, lookFor, runs } from "./pixel_avatars.ts";
import { sprite } from "./pixel_composer.ts";

test("couleurs et noms des IA", () => {
  assert.deepEqual(Object.keys(LOOKS), ["claude", "codex", "gemini", "deepseek", "kimi", "grok", "locale"]);
  assert.equal(LOOKS.claude.color, "#B8862E");
  assert.equal(LOOKS.locale.name, "IA locale");
});

test("plages : une par suite de pixels de même couleur", () => {
  assert.deepEqual(runs([["#a", "#a", null, "#b"], [null, "#b", "#b", "#b"]]), [
    { x: 0, y: 0, w: 2, fill: "#a" },
    { x: 3, y: 0, w: 1, fill: "#b" },
    { x: 1, y: 1, w: 3, fill: "#b" },
  ]);
  const p = sprite("claude", "front", 3);
  const filled = p.flat().filter(Boolean).length;
  assert.equal(runs(p).reduce((n, r) => n + r.w, 0), filled);
});

test("connecteur boby → personnage, sinon aucun", () => {
  assert.equal(lookFor("claude"), "claude");
  assert.equal(lookFor("deepseek_api"), "deepseek");
  assert.equal(lookFor("grok_api"), "grok");
  assert.equal(lookFor("ollama"), "locale");
  assert.equal(lookFor("boby-local"), "locale");
  assert.equal(lookFor("mistral_api"), null);
  // Pas de personnage dans la maquette validée : GLM garde son logo.
  assert.equal(lookFor("glm_api"), null);
  assert.equal(lookFor("constructor"), null);
});
