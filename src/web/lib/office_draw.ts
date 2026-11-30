// Le bureau : dessin de la scène sur canvas, porté de la maquette
// (design-v2/assets/office.js), mêmes couleurs et mêmes coordonnées. Pièces,
// mobilier, décor de saison, personnages, puis la lumière : jour en clair,
// soir en sombre. Décor v3 (PR 10) : sols, murs et mobilier viennent de la
// carte Tiled et de notre atlas (office_map.ts, office_atlas.ts).
// Moteur (plan Bureau v3, PR 4) : le fond immobile est pré-rendu dans un calque
// hors écran, refait seulement quand le décor change ; les personnages et les
// accessoires sont mis en cache ; chaque image ne redessine que ce qui vit.

import { runs, type Frame, type Grid, type Pose } from "./pixel_avatars.ts";
import { isSeated, SPRITE_W, TYPE } from "./pixel_composer.ts";
import { ATLAS_COLS, ATLAS_ROWS, P, paintAtlas } from "./office_atlas.ts";
import { ATLAS_COLUMNS, FURNITURE, TILE, TILE_LAYERS, type TileDraw } from "./office_map.ts";
import { DESKS, parisParts, spriteBounds, SCENE_H as H, SCENE_W as W, type Season } from "./office_scene.ts";
import { confetti, drawGlyph, halo, type Glyph } from "./office_fx.ts";
import { ENVELOPE_H, ENVELOPE_W, drawEnvelope, envelopePixels, type EnvelopeFrame } from "./bureau_envelope.ts";

/** Ce que le dessin utilise du contexte 2D (un faux suffit aux tests). */
export type Ctx = Pick<CanvasRenderingContext2D,
  "fillStyle" | "globalAlpha" | "globalCompositeOperation" | "imageSmoothingEnabled" | "fillRect" | "beginPath" | "moveTo" | "lineTo" |
  "closePath" | "fill" | "rect" | "clip" | "save" | "restore" | "createRadialGradient" | "drawImage" | "clearRect" | "translate" | "rotate">;

/** Canvas hors écran : son contexte et l'image à recopier. */
export interface Layer { ctx: Ctx; image: CanvasImageSource }
export type MakeLayer = (w: number, h: number) => Layer;

/** Calques gardés d'une image à l'autre : fond, voile du soir, petits dessins (personnages, accessoires). */
export interface SceneCache {
  mk: MakeLayer;
  bg: { key: string; layer: Layer } | null;
  veil: { key: string; layer: Layer } | null;
  stamps: Map<string, CanvasImageSource>;
  /** Empreinte de la dernière image : une image identique n'est pas redessinée. */
  last: string;
}

export const sceneCache = (mk: MakeLayer): SceneCache => ({ mk, bg: null, veil: null, stamps: new Map(), last: "" });

/** Images par seconde : 30 en marche, 12 pour la micro-vie (frappe, vapeur, guirlande), 0 sinon ou scène figée. */
export function sceneFps(frozen: boolean, walking: boolean, lively: boolean): number {
  return frozen ? 0 : walking ? 30 : lively ? 12 : 0;
}

/** Échelle du canvas : entière sur un écran dense (devicePixelRatio ≥ 2), 1 sinon. */
export const pixelScale = (dpr: number): number => (dpr >= 2 ? Math.floor(dpr) : 1);

const C = {
  rim: "#4a3d35", scr: "#a9d0de", scrL: "#6f9fb4", chairT: "#b5512f", chairTS: "#9f4528",
  glass: "#cfe3ea", glassS: "#b2cfd9", frame: "#f6f1e8",
};

/** Écran d'un poste : allumé sans outil connu (`doc`, immobile), frappe ou lecture ; `null` : éteint. */
export type Screen = "doc" | "frappe" | "lecture" | null;

export interface DrawAgent {
  /** Identifie le dessin du personnage (clé du cache) : change avec son apparence. */
  id: string;
  color: string;
  sprite: (pose: Pose, frame: Frame) => Grid;
  x: number;
  y: number;
  pose: Pose;
  frame: Frame;
  /** Hauteur dessinée (le bas est caché par la table ou le bureau). */
  h: number;
  /** Dossier de chaise devant un personnage assis de dos. */
  chairBack: boolean;
  mug: boolean;
  hourglass: boolean;
  selected: boolean;
  /** État inconnu : silhouette estompée. */
  dim: boolean;
  /** Au travail : le halo respire. */
  breathe?: boolean;
  glyph?: Glyph;
  /** Acclamation en cours depuis tant de ms (confettis). */
  cheer?: number;
}

export interface SceneConfig {
  night: boolean;
  season: Season | null;
  /** Écran allumé de chaque poste de l'open space. */
  screens: Screen[];
  /** Postes dont la chaise est occupée. */
  occupied: number[];
  /** Chaises sud de la salle de réunion occupées. */
  meetSouth: number[];
  /** Début (même horloge que `t`) de l'impression qui suit une livraison réelle, sinon `null`. */
  printing: number | null;
  agents: DrawAgent[];
  /** Stagiaires (sous-tâches ouvertes, PR 12) : coin haut-gauche et couleur de leur IA. */
  interns?: Array<{ x: number; y: number; color: string; hair?: string; hairS?: string; skin?: string; id?: string; dots?: boolean; sprite?: (pose: Pose, frame: Frame) => Grid }>;
  /** Enveloppes en vol (liens réels), par-dessus tout. */
  envelopes?: EnvelopeFrame[];
}

type R = (x: number, y: number, w: number, h: number, c: string) => void;

const LAMPS: ReadonlyArray<readonly [number, number]> = [[100, 128], [252, 100], [470, 104], [96, 254], [206, 254], [316, 254], [448, 250], [598, 110], [598, 262]];

const rects = (ctx: Ctx): R => (x, y, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };

/** Calque plein cadre (fond, voile), redessiné seulement quand `key` change. */
function keyed(cache: SceneCache, slot: "bg" | "veil", key: string, draw: (ctx: Ctx) => void): CanvasImageSource {
  const c = cache[slot] ?? (cache[slot] = { key: "", layer: cache.mk(W, H) });
  if (c.key !== key) {
    c.key = key;
    c.layer.ctx.imageSmoothingEnabled = false;
    draw(c.layer.ctx);
  }
  return c.layer.image;
}

/** Petit dessin opaque (personnage, accessoire) dessiné une fois puis recopié tel quel. */
function stamp(cache: SceneCache, key: string, w: number, h: number, draw: (R: R) => void): CanvasImageSource {
  let image = cache.stamps.get(key);
  if (!image) {
    if (cache.stamps.size >= 256) cache.stamps.clear();
    const l = cache.mk(w, h);
    draw(rects(l.ctx));
    image = l.image;
    cache.stamps.set(key, image);
  }
  return image;
}

/** Dessine une image de la scène ; `t` en ms, `null` = scène figée. */
export function drawScene(ctx: Ctx, cfg: SceneConfig, t: number | null, cache: SceneCache): void {
  const slot = Math.floor(Date.now() / 900_000);
  const { hour, minute } = parisParts(new Date());
  // Ce qui change avec le temps : défilement des écrans, vapeur du café, guirlande (le reste est dans `cfg`).
  // Signaux : halo, glyphes, confettis ; le « ! » seul ne change que toutes les 0,4 s.
  const fx = cfg.agents.some((a) => a.breathe || a.cheer !== undefined || (a.glyph && a.glyph !== "attente" && a.glyph !== "arret")) ? Math.floor(t ?? 0) : cfg.agents.some((a) => a.glyph === "attente") && Math.floor((t ?? 0) / 400) % 2;
  const typing = cfg.screens.includes("frappe"), reading = cfg.screens.includes("lecture");
  const phase = t === null ? null : [typing && Math.floor(t / 420) % 3, typing && Math.floor(t / 530) % 2, reading && Math.floor(t / 800) % 3, cfg.agents.some((a) => a.mug) && Math.floor(t / 300) % 3, cfg.season === "noel" && Math.floor(t / 600) % 2, fx, cfg.printing !== null && printStep(t - cfg.printing)];
  const sig = JSON.stringify([cfg, slot, phase, hour, minute]);
  if (sig === cache.last) return;
  cache.last = sig;
  ctx.imageSmoothingEnabled = false;
  const R = rects(ctx);
  // Fond pré-rendu : refait au changement de thème, de saison, d'occupation ou de tranche de 15 min.
  const bgKey = JSON.stringify([cfg.night, cfg.season, cfg.screens, [...cfg.occupied].sort(), [...cfg.meetSouth].sort(), slot]);
  ctx.drawImage(keyed(cache, "bg", bgKey, (c) => drawStatic(c, cfg, cache)), 0, 0);
  // Horloge murale à l'heure de Paris ; feuille qui sort de l'imprimante après une livraison (figée en mouvement réduit).
  ctx.drawImage(stamp(cache, `clock${hour}:${minute}`, 12, 12, (r) => clockHands(r, hour, minute)), 108, 10);
  if (cfg.printing !== null && t !== null) {
    // Une seule feuille par livraison : elle sort en 4 temps puis reste, le voyant clignote.
    const [k, blink] = printStep(t - cfg.printing);
    R(336, 241, 16, 2 + k * 2, P.paper); R(338, 243, 8, 1, P.wallS);
    R(351, 245, 3, 2, blink ? P.gold : P.teal);
  }
  DESKS.forEach(([dx, dy], i) => { const s = cfg.screens[i]; if (s) screenLines(R, dx, dy, s, t); });
  if (cfg.season === "noel") {
    const on = t === null ? 0 : Math.floor(t / 600) % 2;
    ctx.drawImage(stamp(cache, `garland${on}`, W, 12, (r) => garland(r, on)), 0, 0);
  }
  (cfg.interns ?? []).forEach((s, i) => {
    if (!s.sprite) return;
    // Mini-personnage : le vrai dessin de son IA, assis de dos, réduit ; il tape au clavier, décalé de ses voisins.
    const f: Frame = t === null ? 3 : TYPE[Math.floor((t + i * 90) / 260) % TYPE.length];
    const g = s.sprite("back", f);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(stamp(cache, `mini|${s.id}|${f}`, SPRITE_W, 27, (r) => blit(r, g, 0, 2, 25)), s.x, s.y, MINI_W, MINI_H);
    // Trois points qui défilent au-dessus de sa tête : il travaille (rien quand les animations sont en pause).
    if (s.dots && t !== null) { const k = Math.floor((t + i * 130) / 320) % 3; R(s.x, s.y - 8, 16, 6, "#2a2320"); R(s.x + 1, s.y - 7, 14, 4, "#fbf7ef"); for (let j = 0; j < 3; j++) R(s.x + 3 + j * 4, s.y - 6, 2, 2, j === k ? s.color : "#c9bfb0"); }
  });
  for (const s of (cfg.interns ?? []).filter((q) => !q.sprite)) ctx.drawImage(stamp(cache, `intern${s.color}${s.hair ?? ""}`, INTERN_W, INTERN_H, (r) => intern(r, s.color, s.hair, s.hairS, s.skin)), s.x, s.y);
  // ---------- personnages, du fond vers l'avant ----------
  for (const a of [...cfg.agents].sort((p, q) => p.y - q.y)) drawAgent(ctx, R, cache, a, t);
  light(ctx, cfg, cache);
  // Signaux par-dessus la lumière : lisibles le soir comme le jour.
  for (const a of cfg.agents) {
    // Pastille à gauche de la tête : la bulle est au-dessus, le sablier à droite.
    if (a.glyph) drawGlyph(ctx, a.glyph, Math.round(a.x) - 7, Math.round(a.y) + 1, t);
    if (a.cheer === undefined || t === null) continue;
    for (const p of confetti(Math.round(a.x * 31 + a.y), a.cheer)) {
      ctx.globalAlpha = p.alpha;
      R(a.x + 8 + p.x, a.y + p.y, 2, 2, p.c);
    }
    ctx.globalAlpha = 1;
  }
  for (const f of cfg.envelopes ?? []) drawEnvelope(ctx, f, stamp(cache, `env-${f.kind}`, ENVELOPE_W, ENVELOPE_H, (r) => envelopePixels(r, f.kind)));
}

/** Tout ce qui ne bouge pas : la carte du bureau (sols, murs, mobilier), fenêtres, chaises libres, écrans allumés, décor de saison. */
function drawStatic(ctx: Ctx, cfg: SceneConfig, cache: SceneCache): void {
  const R = rects(ctx);
  const night = cfg.night;
  const atlas = stamp(cache, "atlas", ATLAS_COLS * TILE, ATLAS_ROWS * TILE, paintAtlas);
  const tile = (t: TileDraw): void => {
    ctx.drawImage(atlas, ((t.gid - 1) % ATLAS_COLUMNS) * TILE, Math.floor((t.gid - 1) / ATLAS_COLUMNS) * TILE, TILE, TILE, t.x, t.y, TILE, TILE);
  };
  R(0, 0, W, H, C.rim);
  for (const layer of TILE_LAYERS) layer.forEach(tile);

  if (!night) {
    ctx.fillStyle = "rgba(255,248,228,0.22)";
    for (const [x0, w] of [[36, 44], [172, 40], [296, 40], [462, 34]]) {
      ctx.beginPath(); ctx.moveTo(x0, 32); ctx.lineTo(x0 + w, 32); ctx.lineTo(x0 + w + 22, 74); ctx.lineTo(x0 + 22, 74); ctx.closePath(); ctx.fill();
    }
  }
  // ---------- fenêtres ----------
  const win = (x0: number, w: number): void => {
    R(x0, 8, w, 18, C.frame); R(x0 + 2, 10, w - 4, 14, night ? "#28324f" : C.glass);
    R(x0 + w / 2 - 1, 10, 2, 14, C.frame);
    if (!night) { R(x0 + 4, 12, 3, 3, "#ffffff"); R(x0 + w / 2 + 3, 12, 2, 2, "#ffffff"); R(x0 + 2, 20, w - 4, 4, C.glassS); }
    else for (const [a, b] of [[6, 13], [w - 9, 15], [w / 2 + 5, 12]]) R(x0 + a, b, 1, 1, "#f6e7b8");
  };
  win(36, 44); win(172, 40); win(296, 40); win(462, 34);
  FURNITURE.forEach(tile);

  // ---------- chaises de la salle de réunion, chaises libres et écrans allumés des postes ----------
  for (const cx of [206, 236, 266, 290]) {
    R(cx - 1, 68, 18, 12, "#2a2320"); R(cx, 69, 16, 10, C.chairT); R(cx, 69, 16, 2, "#c9663f");
    if (!cfg.meetSouth.includes(cx)) { R(cx - 1, 116, 18, 12, "#2a2320"); R(cx, 117, 16, 10, C.chairT); R(cx, 124, 16, 2, C.chairTS); }
  }
  DESKS.forEach(([dx, dy], i) => {
    if (cfg.screens[i]) R(dx + 18, dy - 7, 18, 11, C.scr);
    if (!cfg.occupied.includes(i)) emptyChair(R, dx + 18 + (i % 2 ? 6 : -4), dy + 28);
  });

  // ---------- décor de saison ----------
  if (cfg.season === "halloween") halloween(R);
  if (cfg.season === "noel") noel(R);
}

/** Éclairage, par-dessus les personnages : voile du soir mis en cache, lueurs recalculées. */
function light(ctx: Ctx, cfg: SceneConfig, cache: SceneCache): void {
  if (cfg.night) {
    ctx.drawImage(keyed(cache, "veil", JSON.stringify(cfg.screens), (d) => veil(d, cfg)), 0, 0);
    ctx.globalCompositeOperation = "lighter";
    for (const [lx, ly] of LAMPS) {
      const g = ctx.createRadialGradient(lx, ly + 18, 0, lx, ly + 18, 60); g.addColorStop(0, "rgba(255,190,120,0.16)"); g.addColorStop(1, "rgba(255,190,120,0)");
      ctx.fillStyle = g; ctx.fillRect(lx - 60, ly - 42, 120, 120);
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(stamp(cache, "lamps", W, H, (R) => { for (const [lx, ly] of LAMPS) lamp(R, lx, ly); }), 0, 0);
  } else {
    ctx.globalCompositeOperation = "soft-light";
    for (const [lx, ly] of LAMPS) {
      const g = ctx.createRadialGradient(lx, ly + 18, 0, lx, ly + 18, 56); g.addColorStop(0, "rgba(255,214,160,0.55)"); g.addColorStop(1, "rgba(255,214,160,0)");
      ctx.fillStyle = g; ctx.fillRect(lx - 56, ly - 38, 112, 112);
    }
    ctx.globalCompositeOperation = "source-over";
  }
}

/** Voile du soir percé par les lampes, les fenêtres et les écrans allumés. */
function veil(d: Ctx, cfg: SceneConfig): void {
  d.globalCompositeOperation = "source-over";
  d.clearRect(0, 0, W, H);
  d.fillStyle = "rgba(16,14,28,0.7)"; d.fillRect(0, 0, W, H);
  d.globalCompositeOperation = "destination-out";
  const pool = (x0: number, y0: number, r: number, a: number): void => {
    const g = d.createRadialGradient(x0, y0, 0, x0, y0, r); g.addColorStop(0, `rgba(0,0,0,${a})`); g.addColorStop(1, "rgba(0,0,0,0)");
    d.fillStyle = g; d.fillRect(x0 - r, y0 - r, r * 2, r * 2);
  };
  for (const [lx, ly] of LAMPS) pool(lx, ly + 16, 54, 0.9);
  for (const [gx, gy, gr] of [[43, 74, 34], [70, 66, 30], [470, 280, 40]]) pool(gx, gy, gr, 0.85);
  DESKS.forEach(([dx, dy], i) => { if (cfg.screens[i]) pool(dx + 26, dy + 4, 26, 0.7); });
}

/** Suspension allumée, le soir. */
function lamp(R: R, lx: number, ly: number): void {
  R(lx - 2, ly - 4, 4, 1, "#2a2320"); R(lx - 3, ly - 3, 6, 1, "#2a2320"); R(lx - 4, ly - 2, 8, 4, "#2a2320"); R(lx - 3, ly + 2, 6, 1, "#2a2320"); R(lx - 2, ly + 3, 4, 1, "#2a2320");
  R(lx - 2, ly - 3, 4, 1, "#ffe2ad"); R(lx - 3, ly - 2, 6, 4, "#ffe2ad"); R(lx - 2, ly + 2, 4, 1, "#ffe2ad"); R(lx - 1, ly - 1, 2, 2, "#fffaf0");
}

/** Temps de l'impression (0 à 3, borné) et voyant allumé ou non, `ms` après la livraison. */
const printStep = (ms: number): [number, number] => [Math.min(3, Math.floor(Math.max(0, ms) / 400)), Math.floor(Math.max(0, ms) / 200) % 2];

/** Aiguilles de l'horloge (cadran de 12 px) : petite aiguille sur 3 px, grande sur 4 px. */
function clockHands(R: R, hour: number, minute: number): void {
  const hand = (turn: number, len: number, c: string): void => {
    for (let k = 1; k <= len; k++) R(Math.floor(5.5 + k * Math.sin(turn * 2 * Math.PI)), Math.floor(5.5 - k * Math.cos(turn * 2 * Math.PI)), 1, 1, c);
  };
  hand(((hour % 12) + minute / 60) / 12, 3, P.ink);
  hand(minute / 60, 4, P.terraD);
  R(5, 5, 2, 2, P.terra);
}

/** Lignes d'un écran allumé : la frappe allonge les lignes sous un curseur (0,53 s), la lecture les fait défiler. */
function screenLines(R: R, x: number, y: number, s: Exclude<Screen, null>, t: number | null): void {
  const k = t === null ? 0 : t;
  const off = s === "frappe" ? Math.floor(k / 420) % 3 : s === "lecture" ? Math.floor(k / 800) % 3 : 0;
  for (let i = 0; i < 3; i++) R(x + 20, y - 5 + ((i + (s === "lecture" ? off : 0)) % 3) * 3, 10 + ((i + (s === "frappe" ? off : 0)) % 3) * 2, 1, C.scrL);
  R(x + 30, y - 5, 4, 4, "#e6c07a");
  if (s === "frappe" && Math.floor(k / 530) % 2 === 0) R(x + 32, y + 1, 1, 2, C.scrL);
}

function emptyChair(R: R, x: number, y: number): void {
  R(x + 1, y, 14, 12, "#2a2320"); R(x + 2, y + 1, 12, 10, C.chairT); R(x + 2, y + 1, 12, 2, "#c9663f"); R(x + 2, y + 9, 12, 2, C.chairTS); R(x + 7, y + 12, 2, 2, "#2a2320");
}

function chairBack(R: R, x: number, y: number): void {
  y += 4;
  R(x + 2, y, 12, 6, "#2a2320"); R(x + 3, y + 1, 10, 4, C.chairT); R(x + 3, y + 3, 10, 2, C.chairTS); R(x + 7, y + 6, 2, 3, "#2a2320");
}

function halloween(R: R): void {
  const pump = (x: number, y: number): void => { R(x + 1, y + 1, 8, 6, "#2a2320"); R(x, y + 2, 10, 4, "#2a2320"); R(x + 1, y + 2, 8, 4, "#e07b2a"); R(x + 2, y + 1, 6, 6, "#e07b2a"); R(x + 3, y + 3, 1, 1, "#2a2320"); R(x + 6, y + 3, 1, 1, "#2a2320"); R(x + 4, y + 5, 2, 1, "#2a2320"); R(x + 4, y - 1, 2, 2, "#47703a"); };
  pump(126, 66); pump(84, 206); pump(300, 282); pump(500, 140); pump(330, 148); pump(10, 166);
  const web = (x: number, y: number, fx: number, fy: number): void => {
    for (let i = 0; i < 14; i++) { R(x + fx * i, y, 1, 1, "#ffffff"); R(x, y + fy * i, 1, 1, "#ffffff"); R(x + fx * i, y + fy * i, 1, 1, "rgba(255,255,255,.9)"); }
    for (let i = 3; i < 12; i += 4) for (let j = 0; j <= i; j++) R(x + fx * j, y + fy * (i - j), 1, 1, "rgba(255,255,255,.75)");
  };
  web(7, 33, 1, 1); web(514, 33, -1, 1); web(385, 185, 1, 1);
  for (let x = 12; x < W - 12; x += 10) { R(x, 6 + (x % 20 ? 1 : 0), 6, 1, "#5a3d55"); const c = (x / 10) % 2 ? "#e07b2a" : "#5a3d55"; R(x + 1, 7, 4, 3, c); R(x + 2, 10, 2, 1, c); }
}

/** Noël : sapin près de l'entrée, paquets, fil de la guirlande, houx sur les portes. */
function noel(R: R): void {
  const tree = (x: number, y: number): void => {
    R(x + 7, y + 30, 4, 5, "#6e4630");
    for (let k = 0; k < 4; k++) { const w = 6 + k * 4; R(x + 9 - w / 2, y + 4 + k * 7, w, 8, k % 2 ? "#2f6b3a" : "#3b7a45"); }
    R(x + 8, y, 2, 4, "#e6c07a"); R(x + 7, y + 1, 4, 2, "#e6c07a");
    for (const [bx, by, c] of [[6, 12, "#b5512f"], [12, 18, "#e6c07a"], [5, 25, "#4f6d8f"], [13, 29, "#b5512f"]] as const) R(x + bx, y + by, 2, 2, c);
  };
  tree(212, 312); tree(486, 214);
  const gift = (x: number, y: number, c: string): void => { R(x, y, 9, 7, c); R(x + 4, y, 1, 7, "#efe3cf"); R(x, y + 3, 9, 1, "#efe3cf"); R(x + 3, y - 2, 3, 2, "#efe3cf"); };
  gift(234, 340, "#b5512f"); gift(200, 342, "#2f8077"); gift(126, 140, "#4f6d8f");
  for (let x = 12, i = 0; x < W - 12; x += 12, i++) R(x, 6 + (i % 2), 10, 1, "#2f4a32");
  const holly = (x: number, y: number): void => { R(x, y, 5, 3, "#3b7a45"); R(x + 6, y, 5, 3, "#3b7a45"); R(x + 4, y + 2, 3, 3, "#b5512f"); };
  holly(106, 162); holly(246, 162); holly(410, 162);
}

/** Ampoules de la guirlande de Noël, qui changent de couleur toutes les 600 ms. */
function garland(R: R, on: number): void {
  const bulbs = ["#e6c07a", "#b5512f", "#7fb685", "#a9c3d6"];
  for (let x = 12, i = 0; x < W - 12; x += 12, i++) R(x + 4, 8, 3, 3, bulbs[(i + on) % 4]);
}

/** Mini-personnage d'un stagiaire : le dessin 18 × 27 de son IA, réduit. */
export const MINI_W = 16;
export const MINI_H = 24;
export const INTERN_W = 10;
export const INTERN_H = 11;
/**
 * Stagiaire assis de dos sur la chaise d'un poste : petit assistant de la couleur de son IA. Dessin
 * provisoire du système actuel, à raccorder aux personnages v3 (pixel_composer) après leur fusion.
 */
function intern(R: R, color: string, hair = "#5d4a3e", hairS = "#7a6150", skin = "#d9a27e"): void {
  // Vu de dos : les cheveux et la peau sont ceux de son IA, pour qu'on reconnaisse à qui il appartient.
  R(1, 0, 8, 6, "#2a2320"); R(2, 1, 6, 4, hair); R(3, 1, 3, 1, hairS);
  R(0, 5, 10, 6, "#2a2320"); R(1, 6, 8, 4, color); R(1, 9, 8, 1, "rgba(0,0,0,.25)"); R(4, 5, 2, 1, skin);
}

/** Dessine une grille de pixels, ligne par ligne, au plus `h` lignes. */
function blit(R: R, g: Grid, x: number, y: number, h: number): void {
  for (const r of runs(g.slice(0, h))) R(x + r.x, y + r.y, r.w, 1, r.fill);
}

/**
 * Personnage 18 × 32 (pixel_composer) calé sur une place prévue pour l'ancien 16 × 24 : même centre,
 * buste assis à la même hauteur, pieds au même sol ; `h` (hauteur visible de l'ancien) garde la coupe
 * sous la table.
 */
function figure(R: R, a: DrawAgent, g: Grid): void {
  const top = isSeated(a.frame) ? 2 : 0;
  blit(R, g, 0, top, a.h + 9 - top);
}

// Les dessins opaques sont recopiés depuis le cache ; ce qui est translucide (halo, vapeur) est
// rempli directement, pour un mélange identique au pixel près.
function drawAgent(ctx: Ctx, R: R, cache: SceneCache, a: DrawAgent, t: number | null): void {
  const x = Math.round(a.x), y = Math.round(a.y);
  const g = a.sprite(a.pose, a.frame);
  // Halo et anneau au centre du dessin 18 × 32, dessiné de y − 9.
  const cx = x + 8, cy = y + 6;
  // halo de la couleur de l'IA, plus marqué si elle est sélectionnée, en un seul remplissage
  const hl = a.breathe && !a.selected ? halo(t) : { alpha: a.selected ? 0.5 : 0.28, scale: 1 };
  const rr = Math.round(12 * hl.scale);
  ctx.globalAlpha = hl.alpha;
  ctx.fillStyle = a.color;
  ctx.beginPath();
  for (let j = -rr; j <= rr; j++) { const w = Math.round(Math.sqrt(rr * rr - j * j)); ctx.rect(cx - w, cy + j, w * 2, 1); }
  ctx.fill();
  ctx.globalAlpha = 1;
  // L'anneau de sélection, qui respire, est dans le DOM (`.v2-oring`) : aucune image de plus sur la toile.
  // Silhouette estompée (état inconnu) : le même dessin, recopié à 45 %.
  ctx.globalAlpha = a.dim ? 0.45 : 1;
  const bounds = spriteBounds(a, a.h);
  ctx.drawImage(stamp(cache, `${a.id}|${a.pose}|${a.frame}|${a.h}`, bounds.w, bounds.h, (r) => figure(r, a, g)), bounds.x, bounds.y);
  ctx.globalAlpha = 1;
  if (a.chairBack) ctx.drawImage(stamp(cache, "chair", 16, 30, (r) => chairBack(r, 0, 13)), x, y);
  if (a.mug) {
    ctx.drawImage(stamp(cache, "mug", 21, 19, (r) => { r(14, 13, 5, 5, "#fbf7ef"); r(19, 14, 1, 3, "#fbf7ef"); r(15, 14, 3, 2, "#6e4630"); }), x, y);
    if (t !== null) { const k = Math.floor(t / 300) % 3; R(x + 15 + (k % 2), y + 10 - k, 1, 2, "rgba(255,255,255,.8)"); R(x + 17 - (k % 2), y + 7 - k, 1, 2, "rgba(255,255,255,.6)"); }
  }
  if (a.hourglass) {
    ctx.drawImage(stamp(cache, "hourglass", 21, 10, (r) => { r(15, 2, 5, 1, "#5d4a3e"); r(16, 3, 3, 2, "#e6c07a"); r(17, 5, 1, 1, "#e6c07a"); r(16, 6, 3, 2, "#e6c07a"); r(15, 8, 5, 1, "#5d4a3e"); }), x, y);
  }
}
