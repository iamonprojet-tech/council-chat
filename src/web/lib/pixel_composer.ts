// Adapté de Munder Difflin (MIT), src/renderer/src/scene/office/portraitArt.ts @ 41f900f — voir THIRD_PARTY_NOTICES.md
// Primitives reprises (l. 1-492 et 510-591) : tons, pixels, contour, tête, visage, coiffures, pilosité,
// lunettes, buste et jambes de scène, nuque. Non repris : la table des personnages, son repli, `cast.ts`.
// Modifications : un seul tampon 18 × 32 (le portrait en est tiré), palette à 14 couleurs au plus
// (contour pour les pupilles et les chaussures, ombre des cheveux pour les montures), regard droit,
// reflet de peau sous l'œil, nuque sans raie, une image de rebond, une image de frappe,
// sortie en grille de couleurs pour le cache du bureau ; nos recettes, tirées de `LOOKS`.
// Écrits par nous (absents de la source) : nos signes (casque, deux macarons, bonnet, salopette, carré,
// chignon, barbe, coupe garçonne, boucles longues), la vue de profil, la frappe en 3 images, la lecture en 2.

import { LOOKS, type Frame, type Grid, type Look, type LookKey, type Pose, type Style } from "./pixel_avatars.ts";

export const SPRITE_W = 18;
export const SPRITE_H = 32;
/** Le portrait : le haut du personnage assis de face (tête, cou, épaules). */
export const PORTRAIT_H = 20;
/** Marche : pied gauche levé, debout, pied droit levé, rebond d'1 px. */
export const WALK: readonly Frame[] = [1, 0, 2, 5];
/** Frappe au clavier (assis) : mains posées, coude gauche, coude droit. */
export const TYPE: readonly Frame[] = [4, 6, 7];
/** Lecture (debout) : page ouverte, page qui se tourne. */
export const READ: readonly Frame[] = [8, 9];
/** Images assises : le buste seul, les jambes sont sous la table. */
export const isSeated = (f: Frame): boolean => f === 3 || f === 4 || f === 6 || f === 7;

type RGB = [number, number, number];
type Buf = Uint8ClampedArray;
export const OUTLINE: RGB = [38, 34, 46];
const WHITE: RGB = [250, 248, 244];
const MOUTH: RGB = [158, 86, 80];
const CUP: RGB = [201, 87, 58]; // écouteurs du casque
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
function clear(buf: Buf, x: number, y: number): void {
  buf[(y * SPRITE_W + x) * 4 + 3] = 0;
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
  for (let y = 10; y < 12; y++) set(buf, 5, y, hi);
  set(buf, 6, 5, hi); set(buf, 7, 5, hi);
  for (let y = 6; y < 15; y++) set(buf, 12, y, sh);
  for (const x of [7, 8, 9, 10, 11]) set(buf, x, 16, sh);
  for (const ex of [HX0 - 1, HX1 + 1]) { set(buf, ex, 9, base); set(buf, ex, 10, base); set(buf, ex, 11, sh); }
  rect(buf, 7, 17, 10, 18, sh); rect(buf, 7, 17, 9, 17, base);
}

type Brow = "flat" | "raised" | "soft";
type Mouth = "neutral" | "smile";
function drawFace(buf: Buf, skinSh: RGB, line: RGB, brow: Brow, mouth: Mouth): Array<[number, number]> {
  for (const [a, b, p] of [[5, 6, 6], [10, 11, 11]] as const) {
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
  return mouths[mouth];
}

// ─── coiffures ───────────────────────────────────────────────────────────────
interface HairArgs { part?: "L" | "R"; hat?: RGB }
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

/** Carré : frange droite, pointes coupées net au menton. */
const styleBob: HairFn = (buf, color) => {
  const [hi, base, sh] = shades(color);
  rect(buf, HX0, 3, HX1, 3, base);
  rect(buf, HX0 - 1, 4, HX1 + 1, 6, base);
  rect(buf, HX0 + 1, 2, HX1 - 1, 2, hi);
  for (let y = 7; y <= 14; y++) { set(buf, HX0 - 1, y, base); set(buf, HX0, y, base); set(buf, HX1, y, base); set(buf, HX1 + 1, y, sh); }
  for (const x of [HX0 - 1, HX0, HX1]) set(buf, x, 14, sh);
};

/** Coupe garçonne : courte, une mèche balayée sur le front. */
const stylePixie: HairFn = (buf, color) => {
  const [hi, base, sh] = shades(color);
  rect(buf, HX0, 2, HX1, 5, base);
  rect(buf, HX0 - 1, 3, HX1 + 1, 5, base);
  for (const [x, y] of [[4, 6], [5, 6], [6, 6], [7, 6], [8, 6], [4, 7], [5, 7]] as const) set(buf, x, y, base);
  for (let y = 3; y < 8; y++) set(buf, HX1, y, sh);
  for (let x = HX0 + 1; x < 9; x++) set(buf, x, 2, hi);
};

/** Calotte tirée en arrière, raie au milieu du front. */
const styleCap: HairFn = (buf, color, skinBase) => {
  const [hi, base] = shades(color);
  rect(buf, HX0, 3, HX1, 5, base);
  for (let x = HX0 - 1; x <= HX1 + 1; x++) set(buf, x, 4, base);
  for (let x = HX0; x <= HX1; x++) set(buf, x, 5, base);
  for (let x = 6; x < 12; x++) set(buf, x, 6, base);
  set(buf, 8, 6, skinBase); set(buf, 9, 6, skinBase);
  for (let y = 6; y < 9; y++) { set(buf, HX0, y, base); set(buf, HX1, y, base); }
  for (let x = HX0; x <= HX1; x++) if (alphaAt(buf, x, 3)) set(buf, x, 3, hi);
};
const styleBun: HairFn = (buf, color, skinBase, a) => { styleCap(buf, color, skinBase, a); rect(buf, 7, 1, 10, 2, shades(color)[1]); };

/** Deux macarons ronds de part et d'autre du sommet. */
function buns(buf: Buf, color: RGB): void {
  const [hi, base] = shades(color);
  for (const x0 of [1, 13]) { rect(buf, x0 + 1, 1, x0 + 2, 1, base); rect(buf, x0, 2, x0 + 3, 3, base); set(buf, x0 + 1, 1, hi); }
}
const styleTwobuns: HairFn = (buf, color, skinBase, a) => { styleCap(buf, color, skinBase, a); buns(buf, color); };

/** Bonnet côtelé à revers ; `x0`..`x1` : largeur du revers. */
function hat(buf: Buf, color: RGB, x0 = HX0 - 1, x1 = HX1 + 1): void {
  const [, base, sh] = shades(color);
  rect(buf, 6, 1, 11, 1, base);
  rect(buf, HX0, 2, HX1, 4, base);
  for (const x of [6, 9, 12]) rect(buf, x, 2, x, 4, sh);
  rect(buf, x0, 5, x1, 6, sh);
}
const styleBeanie: HairFn = (buf, color, _skin, a) => {
  const base = shades(color)[1];
  for (let y = 7; y < 9; y++) { set(buf, HX0, y, base); set(buf, HX1, y, base); }
  hat(buf, a.hat ?? color);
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

/** Boucles longues : les boucles du dessus, des mèches ondulées jusqu'aux épaules. */
const styleCurlylong: HairFn = (buf, color, skinBase, a) => {
  styleCurly(buf, color, skinBase, a);
  const base = shades(color)[1];
  for (let y = 6; y <= 17; y++) {
    for (const x of [HX0 - 1, HX0, HX1, HX1 + 1]) set(buf, x, y, base);
    if (y % 2 === 0) { set(buf, HX0 - 2, y, base); set(buf, HX1 + 2, y, base); }
  }
};

const HAIR: Record<Style, HairFn> = {
  short: styleShort, pixie: stylePixie, bob: styleBob, bun: styleBun, twobuns: styleTwobuns,
  curly: styleCurly, curlylong: styleCurlylong, beanie: styleBeanie,
};

// ─── barbe, lunettes, casque ─────────────────────────────────────────────────
/** Barbe pleine des favoris au menton ; la bouche reste visible. */
function drawBeard(buf: Buf, color: RGB, mouth: Array<[number, number]>): void {
  const [, base, sh] = shades(color);
  for (let y = 11; y <= 15; y++) { set(buf, HX0, y, base); set(buf, HX1, y, sh); }
  rect(buf, HX0 + 1, 13, HX1 - 1, 15, base);
  rect(buf, 5, 16, 12, 16, base);
  for (let y = 13; y <= 16; y++) set(buf, 12, y, sh);
  for (const [x, y] of mouth) set(buf, x, y, MOUTH);
}

/** Lunettes transparentes : une monture fine (ombre des cheveux) autour de chaque œil et un reflet. */
function drawGlasses(buf: Buf, rim: RGB): void {
  for (const x of [5, 6, 10, 11]) { set(buf, x, 8, rim); set(buf, x, 10, rim); }
  for (const x of [4, 7, 9, 12]) { set(buf, x, 9, rim); set(buf, x, 8, rim); }
  set(buf, 8, 8, rim); set(buf, 3, 9, rim); set(buf, 13, 9, rim);
  set(buf, 4, 8, WHITE); set(buf, 9, 8, WHITE);
}

/** Casque : arceau de la couleur du haut, écouteurs orange sur les oreilles. */
function drawHeadphones(buf: Buf, band: RGB, side: boolean): void {
  if (side) {
    for (let y = 1; y <= 7; y++) set(buf, 7, y, band);
    rect(buf, 6, 8, 8, 11, CUP);
    return;
  }
  rect(buf, 5, 1, 12, 1, band); set(buf, 4, 2, band); set(buf, 13, 2, band);
  for (let y = 3; y < 8; y++) { set(buf, 3, y, band); set(buf, 14, y, band); }
  rect(buf, 2, 8, 3, 11, CUP); rect(buf, 14, 8, 15, 11, CUP);
}

// ─── corps de scène ──────────────────────────────────────────────────────────
type Cloth = "dressshirt" | "polo" | "blouse" | "sweater" | "collar";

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
  } else if (r.cloth === "collar") {
    for (const x of [5, 6, 11, 12]) set(buf, x, 18, WHITE);
  } else {
    for (const x of [6, 7, 8, 9, 10, 11]) set(buf, x, 18, sh);
  }
}

/** Salopette : bretelles et ceinture ; de face, la bavette et ses deux boutons. */
function drawOveralls(buf: Buf, pants: RGB, pose: Pose): void {
  const [, base, sh] = shades(pants);
  if (pose === "side") { rect(buf, 10, 19, 12, 24, base); set(buf, 10, 18, base); rect(buf, 6, 22, 9, 24, base); return; }
  rect(buf, 4, 22, 13, 24, base);
  for (let y = 18; y <= 21; y++) { set(buf, 6, y, base); set(buf, 11, y, base); }
  for (let y = 22; y <= 24; y++) set(buf, 13, y, sh);
  if (pose === "front") { rect(buf, 6, 20, 11, 21, base); set(buf, 7, 20, WHITE); set(buf, 10, 20, WHITE); }
}

/** Bras : repliés pour la frappe et la lecture, un coude qui s'écarte à chaque touche, le livre. */
function drawArms(buf: Buf, r: Recipe, pose: Pose, frame: Frame): void {
  const [, skin] = shades(r.skin), sleeve = shades(r.top)[2];
  if (pose === "side") {
    const hand: Partial<Record<Frame, [number, number]>> = { 1: [10, 24], 2: [8, 24], 4: [12, 22], 6: [12, 21], 7: [13, 22], 8: [12, 21], 9: [13, 21] };
    const [hx, hy] = hand[frame] ?? [9, 24];
    for (let y = 19; y <= 23; y++) set(buf, 9, y, sleeve);
    for (let x = 10; x < hx && hy < 24; x++) set(buf, x, hy, sleeve);
    set(buf, hx, hy, skin);
    return;
  }
  if (frame === 3 || !(isSeated(frame) || READ.includes(frame))) return;
  for (const x of [3, 14]) for (const y of [23, 24]) clear(buf, x, y);
  if (frame === 6) rect(buf, 2, 21, 2, 22, sleeve);
  if (frame === 7) rect(buf, 15, 21, 15, 22, sleeve);
  if (pose !== "front" || !READ.includes(frame)) return;
  rect(buf, 5, 20, 12, 22, WHITE);
  rect(buf, 5, 23, 12, 23, OUTLINE);
  rect(buf, 8, 22, 9, 22, OUTLINE);
  set(buf, 5, 22, skin); set(buf, 12, 22, skin);
  if (frame === 9) rect(buf, 10, 19, 11, 19, WHITE);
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
  for (let y = 4; y <= 12; y++) { set(buf, 4, y, sh); set(buf, 13, y, sh); }
  for (const [x, y] of [[5, 3], [12, 3], [5, 13], [12, 13], [6, 14], [11, 14]] as const) set(buf, x, y, sh);
  for (const [x, y] of [[7, 2], [8, 2], [9, 2], [10, 2], [7, 3], [8, 3], [9, 3]] as const) set(buf, x, y, hi);
  rect(buf, 7, 14, 10, 14, sh);
  rect(buf, 7, 15, 10, 17, ssh);
  rect(buf, 7, 15, 9, 15, sbase);
  // Nos signes, vus de dos.
  if (r.hair === "bun") rect(buf, 7, 1, 10, 2, base);
  if (r.hair === "twobuns") buns(buf, r.hairc);
  if (r.hair === "curly" || r.hair === "curlylong") for (const [x, y] of [[6, 1], [8, 1], [10, 1], [3, 5], [3, 7], [14, 6], [14, 8]] as const) set(buf, x, y, base);
  if (r.hair === "bob") for (let y = 5; y <= 14; y++) { set(buf, 3, y, base); set(buf, 14, y, y === 14 ? sh : base); }
  if (r.hair === "curlylong") { rect(buf, 3, 9, 14, 17, base); for (let y = 10; y <= 17; y += 2) { set(buf, 2, y, base); set(buf, 15, y, sh); } }
  if (r.hair === "beanie") hat(buf, r.hat ?? r.hairc);
}

// ─── profil (vers la droite) ─────────────────────────────────────────────────
/** Tête de profil : crâne, nez en avant, un œil, l'oreille, la nuque couverte de cheveux. */
function drawSideHead(buf: Buf, r: Recipe): void {
  const [hi, base, sh] = shades(r.skin);
  const [hhi, hbase, hsh] = shades(r.hairc);
  for (let y = 4; y <= 15; y++) for (let x = 5; x <= 13; x++) if (!((x === 5 || x === 13) && (y === 4 || y === 15))) set(buf, x, y, base);
  rect(buf, 7, 16, 12, 16, sh);
  set(buf, 14, 10, base); set(buf, 14, 11, sh);
  rect(buf, 7, 17, 10, 18, sh); rect(buf, 8, 17, 10, 17, base);
  set(buf, 12, 12, hi);
  for (const [x, y] of [[7, 9], [7, 10], [7, 11], [8, 10]] as const) set(buf, x, y, sh);
  set(buf, 11, 9, WHITE); set(buf, 12, 9, OUTLINE);
  const browY = r.brow === "raised" ? 6 : 7;
  set(buf, 12, browY, hsh); set(buf, 11, browY, r.brow === "soft" ? sh : hsh);
  const mouth: Array<[number, number]> = r.mouth === "smile" ? [[11, 13], [12, 14], [13, 14]] : [[12, 14], [13, 14]];
  for (const [x, y] of mouth) set(buf, x, y, MOUTH);
  if (r.beard) {
    rect(buf, 9, 13, 12, 16, hbase); set(buf, 8, 11, hbase); set(buf, 8, 12, hbase); set(buf, 9, 12, hbase);
    for (const [x, y] of mouth) set(buf, x, y, MOUTH);
  }
  // Cheveux : calotte, arrière du crâne jusqu'à la nuque ou aux épaules, et le signe de chacune.
  const s = r.hair;
  if (s === "beanie") {
    rect(buf, 4, 6, 6, 9, hbase);
    hat(buf, r.hat ?? r.hairc, HX0, HX1);
  } else {
    rect(buf, 6, 2, 11, 2, hhi); rect(buf, 5, 3, 12, 3, hbase); rect(buf, 4, 4, 13, 5, hbase);
    const to = s === "bob" ? 14 : s === "curlylong" ? 17 : s === "pixie" ? 8 : 10;
    rect(buf, 4, 6, 6, to, hbase); set(buf, 7, 6, hbase); set(buf, 7, 7, hbase);
    for (let y = 6; y <= to; y++) set(buf, 4, y, hsh);
    if (s === "bob" || s === "curlylong") for (let y = 6; y <= to; y++) set(buf, 3, y, y % 2 || s === "bob" ? hbase : hsh);
    if (s === "bob") rect(buf, 11, 6, 13, 6, hbase);
    if (s === "pixie") { rect(buf, 11, 6, 13, 6, hbase); set(buf, 13, 7, hbase); }
    if (s === "bun") rect(buf, 3, 1, 5, 3, hbase);
    if (s === "twobuns") { rect(buf, 7, 0, 8, 0, hbase); rect(buf, 6, 1, 9, 1, hbase); }
    if (s === "curly" || s === "curlylong") for (const [x, y] of [[6, 1], [8, 1], [10, 1], [3, 5], [3, 7], [3, 9]] as const) set(buf, x, y, hbase);
  }
  if (r.glasses) {
    rect(buf, 11, 8, 13, 8, hsh); rect(buf, 11, 10, 13, 10, hsh);
    set(buf, 13, 9, hsh); set(buf, 9, 9, hsh); set(buf, 10, 9, hsh);
  }
}

function drawSideTorso(buf: Buf, r: Recipe): void {
  const [, base, sh] = shades(r.top);
  rect(buf, 6, 18, 12, 24, base);
  for (let y = 19; y <= 24; y++) set(buf, 6, y, sh);
}

/** Jambes de profil : jointes, ou en ciseaux (l'image 2 inverse la jambe du premier plan). */
function drawSideLegs(buf: Buf, pants: RGB, frame: Frame): void {
  const [, base, sh] = shades(pants);
  if (frame !== 1 && frame !== 2) {
    rect(buf, 7, 25, 8, 30, sh); rect(buf, 9, 25, 11, 30, base);
    rect(buf, 7, 31, 12, 31, OUTLINE);
    return;
  }
  const [near, far] = frame === 1 ? [base, sh] : [sh, base];
  rect(buf, 6, 25, 8, 27, far); rect(buf, 5, 28, 7, 30, far);
  rect(buf, 9, 25, 11, 27, near); rect(buf, 10, 28, 12, 30, near);
  rect(buf, 4, 31, 7, 31, OUTLINE); rect(buf, 10, 31, 13, 31, OUTLINE);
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
type Parts = Pick<Recipe, "cloth" | "brow" | "mouth" | "part">;
export interface Recipe {
  skin: RGB; hairc: RGB; hair: Style; part?: "L" | "R"; hat?: RGB;
  cloth: Cloth; top: RGB; pants: RGB;
  brow: Brow; mouth: Mouth; beard?: boolean; glasses?: boolean; headphones?: boolean; overalls?: boolean;
}

const rgb = (hex: string): RGB => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as RGB;
export const hexOf = (c: RGB): string => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

/** Recette d'après une apparence : ses couleurs, sa coiffure et ses signes, plus une coupe et une expression. */
export function recipeOf(L: Look, parts: Parts): Recipe {
  return {
    ...parts, skin: rgb(L.skin), hairc: rgb(L.hair), hair: L.style, top: rgb(L.top), pants: rgb(L.pants),
    hat: L.hat ? rgb(L.hat) : undefined, glasses: L.acc.includes("glasses"), headphones: L.acc.includes("headphones"),
    beard: L.acc.includes("beard"), overalls: L.acc.includes("overalls"),
  };
}

/** Nos recettes : coiffure et signes de `LOOKS`, une coupe et une expression pour chaque IA. */
const PARTS: Record<LookKey, Parts> = {
  claude: { cloth: "blouse", brow: "soft", mouth: "smile" },
  codex: { part: "R", cloth: "dressshirt", brow: "flat", mouth: "neutral" },
  gemini: { cloth: "sweater", brow: "soft", mouth: "smile" },
  deepseek: { cloth: "polo", brow: "flat", mouth: "neutral" },
  kimi: { cloth: "polo", brow: "raised", mouth: "smile" },
  grok: { part: "L", cloth: "sweater", brow: "flat", mouth: "neutral" },
  locale: { cloth: "sweater", brow: "raised", mouth: "smile" },
};

export const CAST = Object.fromEntries((Object.keys(LOOKS) as LookKey[]).map((k) => [k, recipeOf(LOOKS[k], PARTS[k])])) as Record<LookKey, Recipe>;

/** Tête de face : tête, visage, pilosité, coiffure, lunettes. */
function drawHeadGroup(buf: Buf, r: Recipe): void {
  const skin = shades(r.skin);
  drawHead(buf, skin);
  const mouth = drawFace(buf, skin[2], shades(r.hairc)[2], r.brow, r.mouth);
  if (r.beard) drawBeard(buf, r.hairc, mouth);
  HAIR[r.hair](buf, r.hairc, skin[1], { part: r.part, hat: r.hat });
  if (r.glasses) drawGlasses(buf, shades(r.hairc)[2]);
}

/**
 * Personnage 18 × 32 : 0 debout, 1 et 2 un pied levé, 3 assis (sans jambes), 4, 6 et 7 frappe (assis),
 * 5 rebond (le corps descend d'1 px, les pieds restent au sol), 8 et 9 lecture (debout). Profil : vers la droite.
 */
function compose(r: Recipe, pose: Pose, frame: Frame): Buf {
  const buf = new Uint8ClampedArray(SPRITE_W * SPRITE_H * 4);
  const side = pose === "side";
  if (side) drawSideTorso(buf, r);
  else drawSceneTorso(buf, r, pose === "back");
  if (r.overalls) drawOveralls(buf, r.pants, pose);
  if (pose === "back") drawHeadBack(buf, r);
  else if (side) drawSideHead(buf, r);
  else drawHeadGroup(buf, r);
  if (r.headphones) drawHeadphones(buf, shades(r.top)[1], side);
  drawArms(buf, r, pose, frame);
  if (frame === 5) buf.copyWithin(SPRITE_W * 4, 0, SPRITE_W * 4 * 25).fill(0, 0, SPRITE_W * 4);
  if (!isSeated(frame)) {
    // Au rebond, la jambe raccourcit d'1 px sous le buste descendu.
    const legs = new Uint8ClampedArray(buf.length);
    if (side) drawSideLegs(legs, r.pants, frame);
    else drawSceneLegs(legs, r.pants, frame);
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

/** Image d'une recette, mise en cache sous `id` (une IA, ou « Vous » et ses choix). */
export function spriteOf(id: string, r: Recipe, pose: Pose, frame: Frame): Grid {
  const k = `${id}|${pose}|${frame}`;
  let g = sprites.get(k);
  if (!g) { g = toGrid(compose(r, pose, frame), SPRITE_H); sprites.set(k, g); }
  return g;
}

/** Image d'une IA. */
export function sprite(key: LookKey, pose: Pose, frame: Frame): Grid {
  return spriteOf(key, CAST[key], pose, frame);
}

/** Portrait de l'interface : le haut du même tampon que le personnage assis de face. */
export function portrait(key: LookKey): Grid {
  let g = portraits.get(key);
  if (!g) { g = sprite(key, "front", 3).slice(0, PORTRAIT_H); portraits.set(key, g); }
  return g;
}
