// Adapté de Munder Difflin (MIT), src/renderer/src/scene/office/portraitArt.ts @ 41f900f — voir THIRD_PARTY_NOTICES.md
// Primitives reprises (l. 1-492 et 510-591) : tons, pixels, contour, tête, visage, coiffures, pilosité,
// lunettes, buste et jambes de scène, nuque. Non repris : la table des personnages, son repli, `cast.ts`.
// Modifications : un seul tampon 18 × 32 (le portrait en est tiré), palette à 14 couleurs au plus
// (contour pour les pupilles, les chaussures et les montures), une image de rebond, une image de frappe,
// sortie en grille de couleurs pour le cache du bureau ; nos recettes, tirées de `LOOKS`.

import { LOOKS, type Frame, type Grid, type LookKey, type Pose } from "./pixel_avatars.ts";

export const SPRITE_W = 18;
export const SPRITE_H = 32;
/** Le portrait : le haut du personnage assis de face (tête, cou, épaules). */
export const PORTRAIT_H = 20;
/** Marche : pied gauche levé, debout, pied droit levé, rebond d'1 px. */
export const WALK: readonly Frame[] = [1, 0, 2, 5];

type RGB = [number, number, number];
type Buf = Uint8ClampedArray;
export const OUTLINE: RGB = [38, 34, 46];
const WHITE: RGB = [250, 248, 244];
const MOUTH: RGB = [158, 86, 80];
const HX0 = 4, HX1 = 13; // colonnes de peau de la tête

const clamp = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
/** Trois tons : clair, base, ombre. */
export function shades(rgb: RGB, dl = 1.22, dd = 0.68): [RGB, RGB, RGB] {
  return [
    [clamp(rgb[0] * dl), clamp(rgb[1] * dl), clamp(rgb[2] * dl)],
    [rgb[0], rgb[1], rgb[2]],
    [clamp(rgb[0] * dd), clamp(rgb[1] * dd), clamp(rgb[2] * dd)],
  ];
}

function set(buf: Buf, x: number, y: number, c: RGB): void {
  if (x < 0 || x >= SPRITE_W || y < 0 || y >= SPRITE_H) return;
  const i = (y * SPRITE_W + x) * 4;
  buf[i] = c[0]; buf[i + 1] = c[1]; buf[i + 2] = c[2]; buf[i + 3] = 255;
}
function alphaAt(buf: Buf, x: number, y: number): number {
  if (x < 0 || x >= SPRITE_W || y < 0 || y >= SPRITE_H) return 0;
  return buf[(y * SPRITE_W + x) * 4 + 3];
}
function is(buf: Buf, x: number, y: number, c: RGB): boolean {
  const i = (y * SPRITE_W + x) * 4;
  return buf[i + 3] === 255 && buf[i] === c[0] && buf[i + 1] === c[1] && buf[i + 2] === c[2];
}
function rect(buf: Buf, x0: number, y0: number, x1: number, y1: number, c: RGB): void {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) set(buf, x, y, c);
}

// ─── tête et visage ──────────────────────────────────────────────────────────
function drawHead(buf: Buf, s: [RGB, RGB, RGB]): void {
  const [hi, base, sh] = s;
  for (let y = 4; y <= 16; y++) {
    for (let x = HX0; x <= HX1; x++) {
      if (((x === HX0 || x === HX1) && (y === 4 || y === 5 || y === 16)) || ((x === 5 || x === 12) && y === 4)) continue;
      set(buf, x, y, base);
    }
  }
  for (let y = 6; y < 12; y++) set(buf, 5, y, hi);
  set(buf, 6, 5, hi); set(buf, 7, 5, hi);
  for (let y = 6; y < 15; y++) set(buf, 12, y, sh);
  for (const x of [7, 8, 9, 10, 11]) set(buf, x, 16, sh);
  for (const ex of [HX0 - 1, HX1 + 1]) { set(buf, ex, 9, base); set(buf, ex, 10, base); set(buf, ex, 11, sh); }
  rect(buf, 7, 17, 10, 18, sh); rect(buf, 7, 17, 9, 17, base);
}

type Brow = "flat" | "raised" | "soft";
type Mouth = "neutral" | "smile";
function drawFace(buf: Buf, skinSh: RGB, line: RGB, brow: Brow, mouth: Mouth): void {
  for (const [a, b, p] of [[5, 6, 6], [10, 11, 10]] as const) {
    set(buf, a, 9, WHITE); set(buf, b, 9, WHITE); set(buf, p, 9, OUTLINE);
  }
  if (brow === "flat") for (const x of [5, 6, 10, 11]) set(buf, x, 7, line);
  else if (brow === "raised") for (const x of [5, 6, 10, 11]) set(buf, x, 6, line);
  else { for (const x of [5, 11]) set(buf, x, 7, line); for (const x of [6, 10]) set(buf, x, 7, skinSh); }
  set(buf, 8, 11, skinSh); set(buf, 8, 12, skinSh); set(buf, 7, 12, skinSh);
  const mouths: Record<Mouth, Array<[number, number]>> = {
    neutral: [[7, 14], [8, 14], [9, 14], [10, 14]],
    smile: [[7, 14], [8, 14], [9, 14], [10, 14], [6, 13], [11, 13]],
  };
  for (const [x, y] of mouths[mouth]) set(buf, x, y, MOUTH);
}

// ─── coiffures ───────────────────────────────────────────────────────────────
interface HairArgs { part?: "L" | "R"; length?: number; vol?: number }
type HairFn = (buf: Buf, color: RGB, skinBase: RGB, a: HairArgs) => void;

const styleShort: HairFn = (buf, color, _skin, a) => {
  const [hi, base, sh] = shades(color);
  rect(buf, HX0, 2, HX1, 4, base);
  for (let x = HX0 - 1; x <= HX1 + 1; x++) set(buf, x, 3, base);
  rect(buf, HX0 - 1, 4, HX1 + 1, 5, base);
  for (let y = 6; y < 9; y++) { set(buf, HX0 - 1, y, base); set(buf, HX0, y, base); set(buf, HX1, y, base); set(buf, HX1 + 1, y, base); }
  for (let x = HX0; x <= HX1; x++) set(buf, x, 5, base);
  const hx = (a.part ?? "L") === "L" ? 6 : 11;
  for (let y = 2; y < 6; y++) set(buf, hx, y, sh);
  for (let x = HX0; x < hx; x++) if (alphaAt(buf, x, 3)) set(buf, x, 3, hi);
  for (let x = HX0; x <= HX1; x++) if (alphaAt(buf, x, 2)) set(buf, x, 2, hi);
};

const styleFloppy: HairFn = (buf, color) => {
  const [hi, base] = shades(color);
  rect(buf, HX0, 2, HX1, 4, base);
  for (let x = HX0 - 1; x <= HX1 + 1; x++) set(buf, x, 3, base);
  rect(buf, HX0 - 1, 4, HX1 + 1, 5, base);
  for (let x = HX0; x <= HX1; x++) set(buf, x, 5, base);
  for (let x = 6; x <= 12; x++) set(buf, x, 6, base);
  set(buf, 9, 7, base); set(buf, 10, 7, base); set(buf, 11, 7, base);
  for (let y = 6; y < 9; y++) { set(buf, HX0 - 1, y, base); set(buf, HX0, y, base); set(buf, HX1, y, base); set(buf, HX1 + 1, y, base); }
  for (let x = HX0; x <= HX1; x++) if (alphaAt(buf, x, 2)) set(buf, x, 2, hi);
  for (const x of [7, 8, 9]) set(buf, x, 6, hi);
};

const styleFrame: HairFn = (buf, color, skinBase, a) => {
  const [hi, base, sh] = shades(color);
  const length = a.length ?? 17, vol = a.vol ?? 1;
  rect(buf, HX0 - 1, 2, HX1 + 1, 5, base);
  for (let x = HX0 - 1; x <= HX1 + 1; x++) set(buf, x, 3, base);
  for (let x = HX0; x <= HX1; x++) set(buf, x, 5, base);
  for (let x = 6; x < 12; x++) set(buf, x, 6, base);
  set(buf, 8, 6, skinBase); set(buf, 9, 6, skinBase);
  for (let y = 6; y <= length; y++) {
    for (let dx = 0; dx < vol; dx++) { set(buf, HX0 - 1 - dx, y, base); set(buf, HX1 + 1 + dx, y, base); }
    set(buf, HX0, y, base); set(buf, HX1, y, base);
  }
  for (let x = HX0 - 1; x < HX0 + 1; x++) set(buf, x, length + 1, base);
  for (let x = HX1; x < HX1 + 2; x++) set(buf, x, length + 1, base);
  for (let y = 2; y < 6; y++) if (alphaAt(buf, HX1, y)) set(buf, HX1, y, sh);
  for (let x = HX0; x < 9; x++) if (alphaAt(buf, x, 2)) set(buf, x, 2, hi);
};

const styleBun: HairFn = (buf, color, skinBase) => {
  const [hi, base] = shades(color);
  rect(buf, HX0, 3, HX1, 5, base);
  for (let x = HX0 - 1; x <= HX1 + 1; x++) set(buf, x, 4, base);
  for (let x = HX0; x <= HX1; x++) set(buf, x, 5, base);
  for (let x = 6; x < 12; x++) set(buf, x, 6, base);
  set(buf, 8, 6, skinBase); set(buf, 9, 6, skinBase);
  for (let y = 6; y < 9; y++) { set(buf, HX0, y, base); set(buf, HX1, y, base); }
  rect(buf, 7, 1, 10, 2, base);
  for (let x = HX0; x <= HX1; x++) if (alphaAt(buf, x, 3)) set(buf, x, 3, hi);
};

const styleCurly: HairFn = (buf, color, skinBase) => {
  const [hi, base] = shades(color);
  const pts: Array<[number, number]> = [[4, 3], [5, 2], [6, 3], [7, 2], [8, 3], [9, 2], [10, 3], [11, 2], [12, 3], [13, 3],
    [3, 4], [4, 4], [13, 4], [14, 4], [3, 5], [4, 5], [13, 5], [14, 5], [3, 6], [13, 6], [4, 6], [12, 6], [3, 7], [13, 7], [4, 7]];
  rect(buf, HX0, 3, HX1, 5, base);
  for (let x = HX0 - 1; x <= HX1 + 1; x++) set(buf, x, 4, base);
  for (const [x, y] of pts) set(buf, x, y, base);
  for (let x = 6; x < 12; x++) set(buf, x, 6, base);
  set(buf, 8, 6, skinBase); set(buf, 9, 6, skinBase);
  for (const [x, y] of [[5, 2], [7, 2], [9, 2], [11, 2]] as const) set(buf, x, y, hi);
};

const styleSpiky: HairFn = (buf, color, skinBase) => {
  const [hi, base] = shades(color);
  rect(buf, HX0, 3, HX1, 5, base);
  for (let x = HX0 - 1; x <= HX1 + 1; x++) set(buf, x, 4, base);
  for (let x = HX0; x <= HX1; x++) set(buf, x, 5, base);
  const spikes: Array<[number, number]> = [[5, 2], [7, 1], [9, 2], [11, 1], [6, 2], [8, 2], [10, 2], [12, 2]];
  for (const [x, y] of spikes) set(buf, x, y, base);
  for (let x = 6; x < 12; x++) set(buf, x, 6, base);
  set(buf, 8, 6, skinBase); set(buf, 9, 6, skinBase);
  for (let y = 6; y < 8; y++) { set(buf, HX0, y, base); set(buf, HX1, y, base); }
  for (const [x, y] of spikes) set(buf, x, y, hi);
};

const HAIR = { short: styleShort, floppy: styleFloppy, frame: styleFrame, bun: styleBun, curly: styleCurly, spiky: styleSpiky };

// ─── pilosité et lunettes ────────────────────────────────────────────────────
type Facial = "mustache" | "goatee";
function drawFacial(buf: Buf, kind: Facial, color: RGB): void {
  const base = shades(color)[1];
  if (kind === "mustache") {
    for (const x of [6, 7, 8, 9, 10]) set(buf, x, 13, base);
    set(buf, 6, 12, base); set(buf, 10, 12, base);
  } else {
    for (const x of [8, 9]) set(buf, x, 15, base);
    set(buf, 8, 14, base); set(buf, 9, 14, base);
    for (const x of [7, 8, 9, 10]) set(buf, x, 13, base);
  }
}

/** Lunettes transparentes : une monture fine autour de chaque œil et un reflet. */
function drawGlasses(buf: Buf): void {
  for (const x of [5, 6, 10, 11]) { set(buf, x, 8, OUTLINE); set(buf, x, 10, OUTLINE); }
  for (const x of [4, 7, 9, 12]) { set(buf, x, 9, OUTLINE); set(buf, x, 8, OUTLINE); }
  set(buf, 8, 8, OUTLINE); set(buf, 3, 9, OUTLINE); set(buf, 13, 9, OUTLINE);
  set(buf, 4, 8, WHITE); set(buf, 9, 8, WHITE);
}

// ─── corps de scène ──────────────────────────────────────────────────────────
type Cloth = "dressshirt" | "polo" | "blouse" | "sweater";

function drawSceneLegs(buf: Buf, pants: RGB, frame: Frame): void {
  const [, base, sh] = shades(pants);
  for (const [lx0, lx1] of [[5, 7], [10, 12]] as const) {
    rect(buf, lx0, 25, lx1, 30, base);
    for (let y = 25; y <= 30; y++) set(buf, lx1, y, sh);
  }
  // Un pied levé d'1 px par pas.
  const leftLow = frame !== 1, rightLow = frame !== 2;
  rect(buf, 5, leftLow ? 31 : 30, 7, leftLow ? 31 : 30, OUTLINE);
  rect(buf, 10, rightLow ? 31 : 30, 12, rightLow ? 31 : 30, OUTLINE);
}

function drawSceneTorso(buf: Buf, r: Recipe, back: boolean): void {
  const [hi, base, sh] = shades(r.top);
  rect(buf, 4, 18, 13, 18, base);
  rect(buf, 3, 19, 14, 19, base);
  rect(buf, 4, 20, 13, 24, base);
  for (let y = 20; y <= 24; y++) { set(buf, 3, y, sh); set(buf, 14, y, sh); set(buf, 13, y, sh); }
  if (back) {
    rect(buf, 6, 18, 11, 18, sh);
    for (let y = 19; y <= 24; y++) set(buf, 8, y, sh);
    return;
  }
  if (r.cloth === "dressshirt") {
    for (const [x, y] of [[6, 18], [7, 18], [10, 18], [11, 18], [7, 19], [10, 19]] as const) set(buf, x, y, sh);
    for (let y = 20; y <= 24; y += 2) set(buf, 8, y, sh);
  } else if (r.cloth === "polo") {
    for (const [x, y] of [[6, 18], [7, 18], [10, 18], [11, 18]] as const) set(buf, x, y, hi);
    set(buf, 8, 19, sh); set(buf, 8, 21, sh);
  } else if (r.cloth === "blouse") {
    const skinSh = shades(r.skin)[2];
    for (const [x, y] of [[7, 18], [8, 18], [9, 18], [10, 18], [8, 19], [9, 19]] as const) set(buf, x, y, skinSh);
    for (let x = 5; x < 13; x++) if (is(buf, x, 19, base)) set(buf, x, 19, hi);
  } else {
    for (const x of [6, 7, 8, 9, 10, 11]) set(buf, x, 18, sh);
  }
}

/** Arrière de la tête : crâne arrondi couvert de cheveux, reflet, raie, nuque. */
function drawHeadBack(buf: Buf, r: Recipe): void {
  const [, sbase, ssh] = shades(r.skin);
  const [hi, base, sh] = shades(r.hairc);
  const rows: Array<[number, number, number]> = [
    [2, 6, 11], [3, 5, 12], [4, 4, 13], [5, 4, 13], [6, 4, 13], [7, 4, 13], [8, 4, 13],
    [9, 4, 13], [10, 4, 13], [11, 4, 13], [12, 4, 13], [13, 5, 12], [14, 6, 11],
  ];
  for (const [y, a, b] of rows) rect(buf, a, y, b, y, base);
  const len = r.hair === "frame" ? (r.hairargs?.length ?? 17) : 0;
  for (let y = 11; y <= len; y++) { set(buf, HX0 - 1, y, base); set(buf, HX0, y, base); set(buf, HX1, y, base); set(buf, HX1 + 1, y, base); }
  for (let y = 4; y <= 12; y++) { set(buf, 4, y, sh); set(buf, 13, y, sh); }
  for (const [x, y] of [[5, 3], [12, 3], [5, 13], [12, 13], [6, 14], [11, 14]] as const) set(buf, x, y, sh);
  for (const [x, y] of [[7, 2], [8, 2], [9, 2], [10, 2], [7, 3], [8, 3], [9, 3]] as const) set(buf, x, y, hi);
  for (let y = 4; y <= 11; y++) set(buf, 9, y, hi);
  for (let y = 4; y <= 12; y++) set(buf, 8, y, sh);
  rect(buf, 7, 14, 10, 14, sh);
  rect(buf, 7, 15, 10, 17, ssh);
  rect(buf, 7, 15, 9, 15, sbase);
}

// ─── contour ─────────────────────────────────────────────────────────────────
function outlinePass(buf: Buf): void {
  const pts: Array<[number, number]> = [];
  for (let y = 0; y < SPRITE_H; y++) {
    for (let x = 0; x < SPRITE_W; x++) {
      if (alphaAt(buf, x, y) !== 0) continue;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        if (alphaAt(buf, x + dx, y + dy) === 255) { pts.push([x, y]); break; }
      }
    }
  }
  for (const [x, y] of pts) set(buf, x, y, OUTLINE);
}

// ─── recettes ────────────────────────────────────────────────────────────────
export interface Recipe {
  skin: RGB; hairc: RGB; hair: keyof typeof HAIR; hairargs?: HairArgs;
  cloth: Cloth; top: RGB; pants: RGB;
  brow: Brow; mouth: Mouth; facial?: Facial; glasses?: boolean;
}

const rgb = (hex: string): RGB => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as RGB;
export const hexOf = (c: RGB): string => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

/** Nos recettes : les couleurs de `LOOKS`, une coupe, une coiffure et une expression pour chaque IA. */
const PARTS: Record<LookKey, Omit<Recipe, "skin" | "hairc" | "top" | "pants">> = {
  claude: { hair: "bun", cloth: "blouse", glasses: true, brow: "soft", mouth: "smile" },
  codex: { hair: "short", hairargs: { part: "R" }, cloth: "dressshirt", brow: "flat", mouth: "neutral" },
  gemini: { hair: "frame", hairargs: { length: 17, vol: 1 }, cloth: "sweater", brow: "soft", mouth: "smile" },
  deepseek: { hair: "curly", cloth: "polo", facial: "goatee", brow: "flat", mouth: "neutral" },
  kimi: { hair: "frame", hairargs: { length: 12, vol: 2 }, cloth: "polo", brow: "raised", mouth: "smile" },
  grok: { hair: "spiky", cloth: "sweater", facial: "mustache", brow: "flat", mouth: "neutral" },
  locale: { hair: "floppy", cloth: "dressshirt", brow: "raised", mouth: "smile" },
};

export const CAST = Object.fromEntries((Object.keys(LOOKS) as LookKey[]).map((k) => {
  const L = LOOKS[k];
  return [k, { ...PARTS[k], skin: rgb(L.skin), hairc: rgb(L.hair), top: rgb(L.top), pants: rgb(L.pants) }];
})) as Record<LookKey, Recipe>;

/** Tête de face : tête, visage, pilosité, coiffure, lunettes. */
function drawHeadGroup(buf: Buf, r: Recipe): void {
  const skin = shades(r.skin);
  drawHead(buf, skin);
  drawFace(buf, skin[2], shades(r.hairc)[2], r.brow, r.mouth);
  if (r.facial) drawFacial(buf, r.facial, r.hairc);
  HAIR[r.hair](buf, r.hairc, skin[1], r.hairargs ?? {});
  if (r.glasses) drawGlasses(buf);
}

/**
 * Personnage 18 × 32 : 0 debout, 1 et 2 un pied levé, 3 assis (sans jambes), 4 assis bras repliés
 * vers le clavier, 5 rebond (le corps descend d'1 px, les pieds restent au sol).
 */
function compose(r: Recipe, pose: Pose, frame: Frame): Buf {
  const buf = new Uint8ClampedArray(SPRITE_W * SPRITE_H * 4);
  const back = pose === "back";
  drawSceneTorso(buf, r, back);
  if (back) drawHeadBack(buf, r);
  else drawHeadGroup(buf, r);
  if (frame === 4) for (const x of [3, 14]) for (const y of [23, 24]) buf[(y * SPRITE_W + x) * 4 + 3] = 0;
  if (frame === 5) buf.copyWithin(SPRITE_W * 4, 0, SPRITE_W * 4 * 25).fill(0, 0, SPRITE_W * 4);
  if (frame !== 3 && frame !== 4) {
    // Au rebond, la jambe raccourcit d'1 px sous le buste descendu.
    const legs = new Uint8ClampedArray(buf.length);
    drawSceneLegs(legs, r.pants, frame);
    const from = frame === 5 ? 26 : 25;
    buf.set(legs.subarray(from * SPRITE_W * 4), from * SPRITE_W * 4);
  }
  outlinePass(buf);
  return buf;
}

function toGrid(buf: Buf, rows: number): Grid {
  return Array.from({ length: rows }, (_, y) => Array.from({ length: SPRITE_W }, (_, x) => {
    const i = (y * SPRITE_W + x) * 4;
    return buf[i + 3] ? hexOf([buf[i], buf[i + 1], buf[i + 2]]) : null;
  }));
}

const sprites = new Map<string, Grid>();
const portraits = new Map<LookKey, Grid>();

/** Image d'un personnage, mise en cache. */
export function sprite(key: LookKey, pose: Pose, frame: Frame): Grid {
  const id = `${key}|${pose}|${frame}`;
  let g = sprites.get(id);
  if (!g) { g = toGrid(compose(CAST[key], pose, frame), SPRITE_H); sprites.set(id, g); }
  return g;
}

/** Portrait de l'interface : le haut du même tampon que le personnage assis de face. */
export function portrait(key: LookKey): Grid {
  let g = portraits.get(key);
  if (!g) { g = sprite(key, "front", 3).slice(0, PORTRAIT_H); portraits.set(key, g); }
  return g;
}
