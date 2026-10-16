import assert from "node:assert/strict";
import { test } from "node:test";
import { LOOKS, OUT, figure, grid, lookFor, outline, runs } from "./pixel_avatars.ts";

test("couleurs et noms des IA", () => {
  assert.deepEqual(Object.keys(LOOKS), ["claude", "codex", "gemini", "deepseek", "kimi", "grok", "locale"]);
  assert.equal(LOOKS.claude.color, "#B8862E");
  assert.equal(LOOKS.locale.name, "IA locale");
});

test("grille 16 × 24, contour autour de la silhouette", () => {
  const g = figure(LOOKS.codex, "front", 0);
  assert.equal(g.length, 24);
  assert.equal(g[0].length, 16);
  // Assis ou en frappe : pas de jambes ; debout et en marche : des chaussures.
  assert.equal(figure(LOOKS.kimi, "front", 3)[21].some(Boolean), false);
  assert.equal(figure(LOOKS.kimi, "front", 4)[21].some(Boolean), false);
  assert.ok(figure(LOOKS.kimi, "front", 0)[21].includes(LOOKS.kimi.shoes));
  assert.ok(figure(LOOKS.kimi, "front", 2)[20].includes(LOOKS.kimi.shoes));
});

test("contour : seules les cases vides voisines d'une case pleine sont tracées", () => {
  const g = grid(3, 3);
  g[1][1] = "#fff";
  const o = outline(g);
  assert.deepEqual(o, [[null, OUT, null], [OUT, "#fff", OUT], [null, OUT, null]]);
  assert.equal(outline(g, "#000")[0][1], "#000");
});

test("plages : une par suite de pixels de même couleur", () => {
  assert.deepEqual(runs([["#a", "#a", null, "#b"], [null, "#b", "#b", "#b"]]), [
    { x: 0, y: 0, w: 2, fill: "#a" },
    { x: 3, y: 0, w: 1, fill: "#b" },
    { x: 1, y: 1, w: 3, fill: "#b" },
  ]);
  const p = figure(LOOKS.claude, "front", 3);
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
