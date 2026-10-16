import assert from "node:assert/strict";
import { test } from "node:test";
import { CAST, OUTLINE, PORTRAIT_H, SPRITE_H, SPRITE_W, WALK, hexOf, portrait, shades, sprite } from "./pixel_composer.ts";
import { LOOKS, type Frame, type LookKey, type Pose } from "./pixel_avatars.ts";

const KEYS = Object.keys(LOOKS) as LookKey[];
const POSES: Pose[] = ["front", "back"];
const FRAMES: Frame[] = [0, 1, 2, 3, 4, 5];
const rowFilled = (g: ReturnType<typeof sprite>, y: number): boolean => g[y].some(Boolean);
const firstRow = (g: ReturnType<typeof sprite>): number => g.findIndex((r) => r.some(Boolean));

test("18 × 32, au plus 14 couleurs par personnage, toutes images comprises", () => {
  assert.deepEqual(Object.keys(CAST), KEYS);
  for (const key of KEYS) {
    const colors = new Set<string>();
    for (const pose of POSES) for (const f of FRAMES) {
      const g = sprite(key, pose, f);
      assert.equal(g.length, SPRITE_H);
      assert.ok(g.every((r) => r.length === SPRITE_W));
      for (const c of g.flat()) if (c) colors.add(c);
    }
    assert.ok(colors.size <= 14, `${key} : ${colors.size} couleurs`);
  }
});

test("tête de face : 10 px de peau en 3 tons, contour autour", () => {
  for (const key of KEYS) {
    const skin = shades(CAST[key].skin).map(hexOf);
    const g = sprite(key, "front", 0);
    // Sous les yeux, la ligne 11 de la tête : colonnes 4 à 13, rien que de la peau (cheveux longs exceptés).
    const row = g[11].slice(4, 14);
    if (CAST[key].hair !== "frame") assert.ok(row.every((c) => c !== null && skin.includes(c)), `${key} : ${row.join(" ")}`);
    const tones = new Set(g.slice(4, 17).flatMap((r) => r.slice(4, 14)).filter((c) => c !== null && skin.includes(c)));
    assert.equal(tones.size, 3, `${key} : tons de peau`);
    // Le contour borde la silhouette : à gauche de la première case pleine de chaque ligne.
    for (const r of g) { const x = r.findIndex(Boolean); if (x > 0) assert.equal(r[x], hexOf(OUTLINE)); }
  }
});

test("recettes tirées de LOOKS : haut, cheveux et pantalon de chaque IA", () => {
  for (const key of KEYS) {
    const flat = [...sprite(key, "front", 0).flat(), ...sprite(key, "back", 0).flat()];
    for (const c of [LOOKS[key].top, LOOKS[key].hair, LOOKS[key].pants]) assert.ok(flat.includes(c.toLowerCase()), `${key} : ${c}`);
  }
});

test("regard droit : pupilles du même côté, aucun reflet dans l'œil, lunettes plus claires que le contour", () => {
  for (const key of KEYS) {
    const g = sprite(key, "front", 0), o = hexOf(OUTLINE);
    assert.deepEqual([g[9][6], g[9][11]], [o, o], key);
    const hi = hexOf(shades(CAST[key].skin)[0]);
    assert.ok([8, 9].every((y) => g[y][5] !== hi), `${key} : reflet près de l'œil`);
  }
  assert.equal(sprite("claude", "front", 0)[8][5], hexOf(shades(CAST.claude.hairc)[2]));
});

test("face et dos : les yeux seulement de face", () => {
  const white = (g: ReturnType<typeof sprite>): boolean => g.flat().includes("#faf8f4");
  for (const key of KEYS) {
    assert.ok(white(sprite(key, "front", 0)), key);
    assert.ok(!white(sprite(key, "back", 0)), key);
  }
});

test("marche : 4 images distinctes, un pied levé d'1 px, puis le rebond d'1 px", () => {
  assert.deepEqual(WALK, [1, 0, 2, 5]);
  for (const pose of POSES) {
    const imgs: string[] = WALK.map((f) => JSON.stringify(sprite("kimi", pose, f)));
    assert.equal(new Set(imgs).size, 4, pose);
  }
  const stand = sprite("kimi", "front", 0), left = sprite("kimi", "front", 1), right = sprite("kimi", "front", 2), bob = sprite("kimi", "front", 5);
  // Chaussure (couleur du contour) sur la ligne 30 : le pied est levé d'1 px.
  const shoe = (g: ReturnType<typeof sprite>, x: number): boolean => g[30][x] === hexOf(OUTLINE);
  assert.ok(!shoe(stand, 5) && !shoe(stand, 10));
  assert.ok(shoe(left, 5) && !shoe(left, 10), "pied gauche levé");
  assert.ok(!shoe(right, 5) && shoe(right, 10), "pied droit levé");
  assert.equal(firstRow(bob), firstRow(stand) + 1, "le corps descend d'1 px");
  assert.deepEqual(bob[31], stand[31], "les pieds restent au sol");
});

test("assis : buste sans jambes ; frappe : bras repliés", () => {
  for (const pose of POSES) {
    const seated = sprite("codex", pose, 3);
    assert.ok(rowFilled(seated, 24) && !rowFilled(seated, 27), pose);
    assert.notDeepEqual(sprite("codex", pose, 4), seated);
  }
});

test("portrait tiré du même tampon que le personnage assis de face, mis en cache", () => {
  for (const key of KEYS) {
    const p = portrait(key);
    assert.equal(p.length, PORTRAIT_H);
    assert.deepEqual(p, sprite(key, "front", 3).slice(0, PORTRAIT_H));
  }
  assert.equal(sprite("grok", "back", 1), sprite("grok", "back", 1));
  assert.equal(portrait("grok"), portrait("grok"));
});
