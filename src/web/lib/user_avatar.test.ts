import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AVATAR_KEY, DEFAULT_AVATAR, HAIRS, SKINS, STYLES, TOPS, YOU_COLOR, avatarFigure, avatarLook, avatarPortrait, loadAvatar,
  parseAvatar, randomAvatar, saveAvatar,
} from "./user_avatar.ts";
import { LOOKS } from "./pixel_avatars.ts";

test("lecture tolérante : valeur abîmée ou hors palette → avatar par défaut", () => {
  assert.deepEqual(parseAvatar(null), DEFAULT_AVATAR);
  assert.deepEqual(parseAvatar("{"), DEFAULT_AVATAR);
  assert.deepEqual(parseAvatar(JSON.stringify({ ...DEFAULT_AVATAR, skin: 99 })), DEFAULT_AVATAR);
  assert.deepEqual(parseAvatar(JSON.stringify({ ...DEFAULT_AVATAR, style: "crete" })), DEFAULT_AVATAR);
  const ok = { skin: 5, hair: 3, style: "curlylong", top: 2, glasses: true, extra: "ignoré" };
  assert.deepEqual(parseAvatar(JSON.stringify(ok)), { skin: 5, hair: 3, style: "curlylong", top: 2, glasses: true });
});

test("mémorisé dans ce navigateur ; stockage indisponible sans plantage", () => {
  const mem = new Map<string, string>();
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  const a = { skin: 0, hair: 5, style: "bun" as const, top: 4, glasses: false };
  saveAvatar(store, a);
  assert.ok(mem.has(AVATAR_KEY));
  assert.deepEqual(loadAvatar(store), a);
  const broken = { getItem: () => { throw new Error("bloqué"); }, setItem: () => { throw new Error("plein"); } };
  assert.deepEqual(loadAvatar(broken), DEFAULT_AVATAR);
  assert.doesNotThrow(() => saveAvatar(broken, a));
});

test("au hasard : toujours dans les palettes", () => {
  let i = 0;
  const seq = [0, 0.99, 0.5, 0.2, 0.7];
  const a = randomAvatar(() => seq[i++ % seq.length]);
  assert.deepEqual(a, { skin: 0, hair: HAIRS.length - 1, style: STYLES[4].id, top: 1, glasses: false });
  assert.equal(randomAvatar(() => 0.1).glasses, true);
});

test("personnage : nos couleurs, terracotta « vous », jamais celle d'une IA", () => {
  const look = avatarLook({ skin: 2, hair: 0, style: "beanie", top: 3, glasses: true }, "Vous");
  assert.equal(look.skin, SKINS[2][0]);
  assert.equal(look.top, TOPS[3][0]);
  assert.equal(look.hat, TOPS[3][0]);
  assert.deepEqual(look.acc, ["glasses"]);
  assert.equal(look.color, YOU_COLOR);
  assert.ok(Object.values(LOOKS).every((l) => l.color !== YOU_COLOR));
  const g = avatarFigure(DEFAULT_AVATAR, "front", 0);
  assert.equal(g.length, 24);
  assert.equal(g[12][7], "#e8dccb", "col clair de face");
  assert.notEqual(avatarFigure(DEFAULT_AVATAR, "back", 0)[12][7], "#e8dccb");
  const p = avatarPortrait(DEFAULT_AVATAR);
  assert.deepEqual([p.length, p[0].length], [15, 14]);
  for (const s of STYLES) assert.equal(avatarFigure({ ...DEFAULT_AVATAR, style: s.id }, "back", 3).length, 24);
});
