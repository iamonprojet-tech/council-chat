import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { LOOKS, OUT, grid, lookFor, outline, person, portrait, runs, type LookKey } from "./pixel_avatars.ts";

const hash = (v: unknown): string => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);

// Empreintes relevées sur la maquette validée (design-v2/assets/pixel.js) :
// le portage doit rester identique pixel pour pixel.
const MAQUETTE: Record<LookKey, [string, string]> = {
  claude: ["356324bece320c3d", "3c8472697910c41f"],
  codex: ["c8312b7e20a6583b", "c00c0e3b1e46b43e"],
  gemini: ["288fb9b624c8e6bd", "c6c371e11aaa8330"],
  deepseek: ["76633def595772e1", "8b8b232cf5cf9320"],
  kimi: ["67076d4a0197ff93", "70a03aa5997d7b33"],
  grok: ["675875b56b4e4757", "413b9de615b5523a"],
  locale: ["f37a7780ba82c6d2", "50346f2cdbd4e06f"],
};

test("mêmes personnages, mêmes couleurs que la maquette", () => {
  assert.deepEqual(Object.keys(LOOKS), Object.keys(MAQUETTE));
  for (const key of Object.keys(MAQUETTE) as LookKey[]) {
    assert.equal(hash(portrait(key)), MAQUETTE[key][0], `portrait ${key}`);
    assert.equal(hash(person(key, "back", 1)), MAQUETTE[key][1], `dos ${key}`);
  }
  assert.equal(LOOKS.claude.color, "#B8862E");
  assert.equal(LOOKS.locale.name, "IA locale");
});

test("grille 16 × 24, portrait 14 × 15, contour autour de la silhouette", () => {
  const g = person("codex", "front", 0);
  assert.equal(g.length, 24);
  assert.equal(g[0].length, 16);
  const p = portrait("gemini");
  assert.equal(p.length, 15);
  assert.ok(p.every((row) => row.length === 14));
  // Assis ou en frappe : pas de jambes ; debout et en marche : des chaussures.
  assert.equal(person("kimi", "front", 3)[21].some(Boolean), false);
  assert.equal(person("kimi", "front", 4)[21].some(Boolean), false);
  assert.ok(person("kimi", "front", 0)[21].includes(LOOKS.kimi.shoes));
  assert.ok(person("kimi", "front", 2)[20].includes(LOOKS.kimi.shoes));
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
  const p = portrait("claude");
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
