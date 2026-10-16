import assert from "node:assert/strict";
import { test } from "node:test";
import { CAST, OUTLINE, PORTRAIT_H, READ, SPRITE_H, SPRITE_W, TYPE, WALK, hexOf, isSeated, portrait, shades, sprite } from "./pixel_composer.ts";
import { LOOKS, type Frame, type LookKey, type Pose } from "./pixel_avatars.ts";

const KEYS = Object.keys(LOOKS) as LookKey[];
const POSES: Pose[] = ["front", "back", "side"];
const FRAMES: Frame[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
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
    if (!["bob", "curlylong"].includes(CAST[key].hair) && !CAST[key].beard) assert.ok(row.every((c) => c !== null && skin.includes(c)), `${key} : ${row.join(" ")}`);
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

test("assis : buste sans jambes ; frappe en 3 images, lecture en 2, debout", () => {
  assert.deepEqual([TYPE, READ], [[4, 6, 7], [8, 9]]);
  assert.deepEqual(FRAMES.filter(isSeated), [3, 4, 6, 7]);
  for (const pose of POSES) {
    const seated = sprite("codex", pose, 3);
    assert.ok(rowFilled(seated, 24) && !rowFilled(seated, 27), pose);
    const typing = TYPE.map((f) => sprite("codex", pose, f));
    assert.equal(new Set([seated, ...typing].map((g) => JSON.stringify(g))).size, 4, `${pose} : 3 images de frappe`);
    assert.ok(typing.every((g) => !rowFilled(g, 27)), pose);
  }
  const reading = READ.map((f) => sprite("grok", "front", f));
  assert.notDeepEqual(reading[0], reading[1]);
  for (const g of reading) {
    assert.ok(rowFilled(g, 31), "debout");
    assert.ok(g.slice(19, 24).flatMap((r) => r.slice(5, 13)).filter((c) => c === "#faf8f4").length >= 8, "page ouverte devant la poitrine");
  }
});

const has = (g: ReturnType<typeof sprite>, x: number, y: number, hex: string): boolean => g[y][x] === hex.toLowerCase();
const hairOf = (k: LookKey): string => hexOf(CAST[k].hairc);

test("nos signes, repris de LOOKS : chacune les retrouve de face, de dos et de profil", () => {
  for (const k of KEYS) assert.equal(CAST[k].hair, LOOKS[k].style, k);
  for (const pose of POSES) {
    const g = (k: LookKey): ReturnType<typeof sprite> => sprite(k, pose, 0);
    const flat = (k: LookKey): string[] => g(k).flat().filter((c): c is string => c !== null);
    // Casque de Codex : écouteurs orange ; bonnet de l'IA locale à sa couleur.
    assert.ok(flat("codex").includes("#c9573a"), `${pose} : casque`);
    assert.ok(flat("locale").includes(LOOKS.locale.color.toLowerCase()), `${pose} : bonnet`);
    // Chignon de Claude au-dessus du crâne.
    assert.ok(g("claude").slice(0, 2).some((r) => r.includes(hairOf("claude"))), `${pose} : chignon`);
  }
  for (const pose of ["front", "back"] as const) {
    const g = sprite("gemini", pose, 0);
    assert.ok(has(g, 2, 2, hairOf("gemini")) && has(g, 15, 2, hairOf("gemini")), `${pose} : deux macarons`);
    const kimi = sprite("kimi", pose, 0);
    const tones = shades(CAST.kimi.hairc).map(hexOf);
    assert.ok([kimi[13][3], kimi[13][14]].every((c) => tones.includes(c as string)), `${pose} : carré jusqu'au menton`);
  }
  for (const k of ["deepseek", "grok"] as const) assert.ok(has(sprite(k, "front", 0), 8, 16, hairOf(k)) && has(sprite(k, "side", 0), 11, 16, hairOf(k)), `${k} : barbe`);
  assert.ok(has(sprite("locale", "front", 0), 8, 21, LOOKS.locale.pants), "salopette");
  assert.ok(has(sprite("claude", "side", 0), 13, 9, hexOf(shades(CAST.claude.hairc)[2])), "lunettes de profil");
});

test("silhouettes : sept têtes différentes ; Codex et l'IA locale nettement distinctes", () => {
  const mask = (k: LookKey): string => sprite(k, "front", 0).slice(0, 18).map((r) => r.map((c) => (c ? 1 : 0)).join("")).join("/");
  assert.equal(new Set(KEYS.map(mask)).size, KEYS.length);
  const a = sprite("codex", "front", 0), b = sprite("locale", "front", 0);
  const diff = a.flatMap((r, y) => r.filter((c, x) => c !== b[y][x])).length;
  assert.ok(diff >= 150, `${diff} pixels différents`);
});

test("profil : un seul œil, le nez en avant, pas un miroir de la face", () => {
  for (const k of KEYS) {
    const side = sprite(k, "side", 0), front = sprite(k, "front", 0);
    const skin = shades(CAST[k].skin).map(hexOf);
    const pupils = side[9].filter((c, x) => c === hexOf(OUTLINE) && x > 5 && x < 14).length;
    assert.equal(pupils, 1, `${k} : un œil`);
    assert.ok(side[10][14] !== null && skin.includes(side[10][14] as string), `${k} : nez`);
    assert.notDeepEqual(side, front.map((r) => [...r].reverse()), k);
    assert.notDeepEqual(side, front, k);
  }
  // Marche de profil : jambes en ciseaux, 4 images distinctes.
  assert.equal(new Set(WALK.map((f) => JSON.stringify(sprite("kimi", "side", f)))).size, 4);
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
