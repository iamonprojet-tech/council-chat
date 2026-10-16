// Le bureau : dessin de la scène sur canvas, porté de la maquette
// (design-v2/assets/office.js), mêmes couleurs et mêmes coordonnées. Pièces,
// mobilier, décor de saison, personnages, puis la lumière du moment au soleil
// de Paris (aube, jour, crépuscule, nuit ; office_light.ts). Décor v3 (PR 10) : sols, murs et mobilier viennent de la
// carte Tiled et de notre atlas (office_map.ts, office_atlas.ts).
// Moteur (plan Bureau v3, PR 4) : le fond immobile est pré-rendu dans un calque
// hors écran, refait seulement quand le décor change ; les personnages et les
// accessoires sont mis en cache ; chaque image ne redessine que ce qui vit.

import { runs, type Frame, type Grid, type Pose } from "./pixel_avatars.ts";
import { ATLAS_COLS, ATLAS_ROWS, P, paintAtlas } from "./office_atlas.ts";
import { ATLAS_COLUMNS, FURNITURE, TILE, TILE_LAYERS, type TileDraw } from "./office_map.ts";
import { DESKS, parisParts, SCENE_H as H, SCENE_W as W, type Season } from "./office_scene.ts";
import { dayPhase, flicker, lanternsLit, LIGHT_SLOT_MS, type DayPhase } from "./office_light.ts";
import { px, SEASON_PLAN } from "./office_season.ts";

/** Ce que le dessin utilise du contexte 2D (un faux suffit aux tests). */
export type Ctx = Pick<CanvasRenderingContext2D,
  "fillStyle" | "globalAlpha" | "globalCompositeOperation" | "imageSmoothingEnabled" | "fillRect" | "beginPath" | "moveTo" | "lineTo" |
  "closePath" | "fill" | "rect" | "clip" | "save" | "restore" | "createRadialGradient" | "drawImage" | "clearRect">;

/** Canvas hors écran : son contexte et l'image à recopier. */
export interface Layer { ctx: Ctx; image: CanvasImageSource }
export type MakeLayer = (w: number, h: number) => Layer;

/** Calques gardés d'une image à l'autre : fond, lumière (voile et lueurs), petits dessins (personnages, accessoires). */
export interface SceneCache {
  mk: MakeLayer;
  bg: { key: string; layer: Layer } | null;
  veil: { key: string; layer: Layer } | null;
  glow: { key: string; layer: Layer } | null;
  stamps: Map<string, CanvasImageSource>;
  /** Empreinte de la dernière image : une image identique n'est pas redessinée. */
  last: string;
}

export const sceneCache = (mk: MakeLayer): SceneCache => ({ mk, bg: null, veil: null, glow: null, stamps: new Map(), last: "" });

/** Images par seconde : 30 en marche, 12 pour la micro-vie (frappe, vapeur, guirlande, lanternes), 0 sinon ou scène figée. */
export function sceneFps(frozen: boolean, walking: boolean, lively: boolean): number {
  return frozen ? 0 : walking ? 30 : lively ? 12 : 0;
}

/** Échelle du canvas : entière sur un écran dense (devicePixelRatio ≥ 2), 1 sinon. */
export const pixelScale = (dpr: number): number => (dpr >= 2 ? Math.floor(dpr) : 1);

const C = {
  rim: "#4a3d35", scr: "#a9d0de", scrL: "#6f9fb4", chairT: "#b5512f", chairTS: "#9f4528",
  glass: "#cfe3ea", glassS: "#b2cfd9", frame: "#f6f1e8",
};

export type Screen = "doc" | null;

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
}

export interface SceneConfig {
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
}

type R = (x: number, y: number, w: number, h: number, c: string) => void;

const LAMPS: ReadonlyArray<readonly [number, number]> = [[100, 128], [252, 100], [470, 104], [96, 254], [206, 254], [316, 254], [448, 250]];

const rects = (ctx: Ctx): R => (x, y, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };

/** Calque plein cadre (fond, voile), redessiné seulement quand `key` change. */
function keyed(cache: SceneCache, slot: "bg" | "veil" | "glow", key: string, draw: (ctx: Ctx) => void): CanvasImageSource {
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
  const slot = Math.floor(Date.now() / LIGHT_SLOT_MS);
  const lit = dayPhase(new Date(slot * LIGHT_SLOT_MS));
  const { hour, minute } = parisParts(new Date());
  const lanterns = lanternsLit(cfg.season, lit) ? SEASON_PLAN.lanterns.map((_, k) => flicker(t, k)) : [];
  // Ce qui change avec le temps : défilement des écrans, vapeur du café, guirlande, feuille imprimée (le reste est dans `cfg`).
  const phase = t === null ? null : [cfg.screens.some(Boolean) && Math.floor(t / 420) % 3, cfg.agents.some((a) => a.mug) && Math.floor(t / 300) % 3, cfg.season === "noel" && Math.floor(t / 600) % 2, cfg.printing !== null && printStep(t - cfg.printing), lanterns];
  const sig = JSON.stringify([cfg, slot, phase, hour, minute]);
  if (sig === cache.last) return;
  cache.last = sig;
  ctx.imageSmoothingEnabled = false;
  const R = rects(ctx);
  // Fond pré-rendu : refait au changement de moment du jour, de saison, d’occupation ou de tranche de 15 min.
  const bgKey = JSON.stringify([lit, cfg.season, cfg.screens, [...cfg.occupied].sort(), [...cfg.meetSouth].sort(), slot]);
  ctx.drawImage(keyed(cache, "bg", bgKey, (c) => drawStatic(c, cfg, cache, lit)), 0, 0);
  // Horloge murale à l'heure de Paris ; feuille qui sort de l'imprimante après une livraison (figée en mouvement réduit).
  ctx.drawImage(stamp(cache, `clock${hour}:${minute}`, 12, 12, (r) => clockHands(r, hour, minute)), 108, 10);
  if (cfg.printing !== null && t !== null) {
    // Une seule feuille par livraison : elle sort en 4 temps puis reste, le voyant clignote.
    const [k, blink] = printStep(t - cfg.printing);
    R(336, 241, 16, 2 + k * 2, P.paper); R(338, 243, 8, 1, P.wallS);
    R(351, 245, 3, 2, blink ? P.gold : P.teal);
  }
  DESKS.forEach(([dx, dy], i) => { if (cfg.screens[i]) screenLines(R, dx, dy, t); });
  if (cfg.season === "noel") {
    const on = t === null ? 0 : Math.floor(t / 600) % 2;
    ctx.drawImage(stamp(cache, `garland${on}`, W, 12, (r) => garland(r, on)), 0, 0);
  }
  // ---------- personnages, du fond vers l'avant ----------
  for (const a of [...cfg.agents].sort((p, q) => p.y - q.y)) drawAgent(ctx, R, cache, a, t);
  light(ctx, cfg, cache, lit, lanterns);
}

/** Tout ce qui ne bouge pas : la carte du bureau (sols, murs, mobilier), fenêtres, chaises libres, écrans allumés, décor de saison. */
function drawStatic(ctx: Ctx, cfg: SceneConfig, cache: SceneCache, lit: DayPhase): void {
  const R = rects(ctx);
  const atlas = stamp(cache, "atlas", ATLAS_COLS * TILE, ATLAS_ROWS * TILE, paintAtlas);
  const tile = (t: TileDraw): void => {
    ctx.drawImage(atlas, ((t.gid - 1) % ATLAS_COLUMNS) * TILE, Math.floor((t.gid - 1) / ATLAS_COLUMNS) * TILE, TILE, TILE, t.x, t.y, TILE, TILE);
  };
  R(0, 0, W, H, C.rim);
  for (const layer of TILE_LAYERS) layer.forEach(tile);

  if (lit === "jour") {
    // Soleil des fenêtres en marches de 2 px : une seule teinte de plus par teinte du sol, aucun bord adouci.
    ctx.fillStyle = "rgba(255,248,228,0.22)";
    for (const [x0, w] of [[36, 44], [172, 40], [296, 40], [462, 34]]) {
      ctx.beginPath();
      for (let k = 0; k < 21; k++) ctx.rect(x0 + Math.round((k * 22) / 21), 32 + k * 2, w, 2);
      ctx.fill();
    }
  }
  // ---------- fenêtres ----------
  const win = (x0: number, w: number): void => {
    R(x0, 8, w, 18, C.frame); R(x0 + 2, 10, w - 4, 14, SKY[lit]);
    R(x0 + w / 2 - 1, 10, 2, 14, C.frame);
    if (lit === "jour") { R(x0 + 4, 12, 3, 3, "#ffffff"); R(x0 + w / 2 + 3, 12, 2, 2, "#ffffff"); R(x0 + 2, 20, w - 4, 4, C.glassS); }
    else if (lit === "nuit") for (const [a, b] of [[6, 13], [w - 9, 15], [w / 2 + 5, 12]]) R(x0 + a, b, 1, 1, "#f6e7b8");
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
  if (cfg.season === "halloween") halloween(R, lit !== "jour");
  if (cfg.season === "noel") noel(R);
}

/** Ciel des fenêtres selon le moment du jour. */
const SKY: Record<DayPhase, string> = { aube: "#e8b9a0", jour: C.glass, crepuscule: "#8a5a74", nuit: "#28324f" };
/** Voile de chaque moment (rien le jour) et force des trouées de lumière (aube : lampes encore allumées). */
const VEIL: Record<Exclude<DayPhase, "jour">, string> = { aube: "rgba(120,70,90,0.18)", crepuscule: "rgba(60,30,70,0.38)", nuit: "rgba(16,14,28,0.7)" };
const LANTERN_GLOW = "rgba(255,150,60,0.1)";

/** Disque en pixels pleins (une rangée de rectangles par ligne), à ajouter au chemin en cours. */
function disc(d: Ctx, x0: number, y0: number, r: number): void {
  for (let j = -r; j <= r; j++) { const w = Math.round(Math.sqrt(r * r - j * j)); d.rect(x0 - w, y0 + j, w * 2, 1); }
}

/** Lueur en anneaux quantifiés : `n` disques concentriques de rayon décroissant, chacun d'une même opacité. */
function rings(d: Ctx, x0: number, y0: number, r: number, n: number): void {
  for (let k = 0; k < n; k++) { d.beginPath(); disc(d, x0, y0, Math.round((r * (n - k)) / n)); d.fill(); }
}

/** Sources de lumière : suspensions, deux fenêtres hautes et le lampadaire, écrans allumés, lanternes d'Halloween. */
function sources(cfg: SceneConfig, lit: DayPhase): Array<readonly [number, number, number]> {
  const out: Array<readonly [number, number, number]> = [...LAMPS.map(([x, y]) => [x, y + 16, 54] as const), [43, 74, 34], [70, 66, 30], [470, 280, 40]];
  DESKS.forEach(([dx, dy], i) => { if (cfg.screens[i]) out.push([dx + 26, dy + 4, 26]); });
  if (lanternsLit(cfg.season, lit)) for (const c of SEASON_PLAN.lanterns) { const [x, y] = px(c); out.push([x + 8, y + 10, 22]); }
  return out;
}

/**
 * Calque lumière, par-dessus les personnages : rien le jour ; sinon un voile percé d'anneaux et des lueurs chaudes
 * en anneaux, mis en cache (refaits seulement au changement de tranche de 15 min, de saison ou d'écrans allumés).
 * Seules les lanternes changent d'une image à l'autre : leur intensité suit `lanterns` (niveaux quantifiés).
 */
function light(ctx: Ctx, cfg: SceneConfig, cache: SceneCache, lit: DayPhase, lanterns: number[]): void {
  if (lit === "jour") return;
  const key = JSON.stringify([lit, cfg.screens, cfg.season]);
  ctx.drawImage(keyed(cache, "veil", key, (d) => {
    d.globalCompositeOperation = "source-over";
    d.clearRect(0, 0, W, H);
    d.fillStyle = VEIL[lit]; d.fillRect(0, 0, W, H);
    d.globalCompositeOperation = "destination-out";
    d.fillStyle = "rgba(0,0,0,0.25)";
    for (const [x, y, r] of sources(cfg, lit)) rings(d, x, y, r, 6);
    d.globalCompositeOperation = "source-over";
  }), 0, 0);
  ctx.globalCompositeOperation = "lighter";
  ctx.drawImage(keyed(cache, "glow", key, (d) => {
    d.clearRect(0, 0, W, H);
    d.fillStyle = "rgba(255,190,120,0.03)";
    for (const [lx, ly] of LAMPS) rings(d, lx, ly + 18, 60, 6);
  }), 0, 0);
  ctx.fillStyle = LANTERN_GLOW;
  lanterns.forEach((level, k) => { const [x, y] = px(SEASON_PLAN.lanterns[k]); rings(ctx, x + 8, y + 10, 10 + level * 3, level + 1); });
  ctx.globalCompositeOperation = "source-over";
  ctx.drawImage(stamp(cache, "lamps", W, H, (R) => { for (const [lx, ly] of LAMPS) lamp(R, lx, ly); }), 0, 0);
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

/** Lignes qui défilent sur un écran allumé, à chaque image, par-dessus le fond. */
function screenLines(R: R, x: number, y: number, t: number | null): void {
  const off = Math.floor((t ?? 0) / 420) % 3;
  for (let i = 0; i < 3; i++) R(x + 20, y - 5 + i * 3, 10 + ((i + off) % 3) * 2, 1, C.scrL);
  R(x + 30, y - 5, 4, 4, "#e6c07a");
}

function emptyChair(R: R, x: number, y: number): void {
  R(x + 1, y, 14, 12, "#2a2320"); R(x + 2, y + 1, 12, 10, C.chairT); R(x + 2, y + 1, 12, 2, "#c9663f"); R(x + 2, y + 9, 12, 2, C.chairTS); R(x + 7, y + 12, 2, 2, "#2a2320");
}

function chairBack(R: R, x: number, y: number): void {
  y += 4;
  R(x + 2, y, 12, 6, "#2a2320"); R(x + 3, y + 1, 10, 4, C.chairT); R(x + 3, y + 3, 10, 2, C.chairTS); R(x + 7, y + 6, 2, 3, "#2a2320");
}

function halloween(R: R, lit: boolean): void {
  const pump = (x: number, y: number): void => { R(x + 1, y + 1, 8, 6, "#2a2320"); R(x, y + 2, 10, 4, "#2a2320"); R(x + 1, y + 2, 8, 4, "#e07b2a"); R(x + 2, y + 1, 6, 6, "#e07b2a"); R(x + 3, y + 3, 1, 1, "#2a2320"); R(x + 6, y + 3, 1, 1, "#2a2320"); R(x + 4, y + 5, 2, 1, "#2a2320"); R(x + 4, y - 1, 2, 2, "#47703a"); };
  for (const c of SEASON_PLAN.pumpkins) { const [x, y] = px(c); pump(x + 3, y + 7); }
  // Lanterne : bocal de verre, anse, bougie (flamme seulement hors du jour, sa lueur est dans le calque lumière).
  for (const c of SEASON_PLAN.lanterns) {
    const [x, y] = px(c);
    R(x + 7, y + 2, 3, 1, "#2a2320"); R(x + 4, y + 4, 9, 11, "#2a2320"); R(x + 5, y + 5, 7, 9, "#f2e2c4"); R(x + 7, y + 9, 3, 5, "#fffaf0");
    if (lit) { R(x + 8, y + 6, 1, 3, "#e07b2a"); R(x + 8, y + 7, 1, 1, "#ffe2ad"); }
  }
  const web = (x: number, y: number, fx: number, fy: number): void => {
    for (let i = 0; i < 14; i++) { R(x + fx * i, y, 1, 1, "#ffffff"); R(x, y + fy * i, 1, 1, "#ffffff"); R(x + fx * i, y + fy * i, 1, 1, "rgba(255,255,255,.9)"); }
    for (let i = 3; i < 12; i += 4) for (let j = 0; j <= i; j++) R(x + fx * j, y + fy * (i - j), 1, 1, "rgba(255,255,255,.75)");
  };
  web(7, 33, 1, 1); web(514, 33, -1, 1); web(385, 185, 1, 1);
  for (let x = 12; x < 516; x += 10) { R(x, 6 + (x % 20 ? 1 : 0), 6, 1, "#5a3d55"); const c = (x / 10) % 2 ? "#e07b2a" : "#5a3d55"; R(x + 1, 7, 4, 3, c); R(x + 2, 10, 2, 1, c); }
}

/** Noël : sapin près de l'entrée, paquets, fil de la guirlande, houx sur les portes. */
function noel(R: R): void {
  const tree = (x: number, y: number): void => {
    R(x + 7, y + 30, 4, 5, "#6e4630");
    for (let k = 0; k < 4; k++) { const w = 6 + k * 4; R(x + 9 - w / 2, y + 4 + k * 7, w, 8, k % 2 ? "#2f6b3a" : "#3b7a45"); }
    R(x + 8, y, 2, 4, "#e6c07a"); R(x + 7, y + 1, 4, 2, "#e6c07a");
    for (const [bx, by, c] of [[6, 12, "#b5512f"], [12, 18, "#e6c07a"], [5, 25, "#4f6d8f"], [13, 29, "#b5512f"]] as const) R(x + bx, y + by, 2, 2, c);
  };
  for (const c of SEASON_PLAN.trees) { const [x, y] = px(c); tree(x + 7, y - 3); }
  const gift = (x: number, y: number, c: string): void => { R(x, y, 9, 7, c); R(x + 4, y, 1, 7, "#efe3cf"); R(x, y + 3, 9, 1, "#efe3cf"); R(x + 3, y - 2, 3, 2, "#efe3cf"); };
  // Deux paquets au pied de chaque sapin.
  SEASON_PLAN.trees.forEach((c, i) => { const [x, y] = px(c); gift(x + 1, y + 24, i ? "#4f6d8f" : "#b5512f"); gift(x + 22, y + 25, "#2f8077"); });
  for (let x = 12, i = 0; x < 516; x += 12, i++) R(x, 6 + (i % 2), 10, 1, "#2f4a32");
  const holly = (x: number, y: number): void => { R(x, y, 5, 3, "#3b7a45"); R(x + 6, y, 5, 3, "#3b7a45"); R(x + 4, y + 2, 3, 3, "#b5512f"); };
  holly(106, 162); holly(246, 162); holly(410, 162);
}

/** Ampoules de la guirlande de Noël, qui changent de couleur toutes les 600 ms. */
function garland(R: R, on: number): void {
  const bulbs = ["#e6c07a", "#b5512f", "#7fb685", "#a9c3d6"];
  for (let x = 12, i = 0; x < 516; x += 12, i++) R(x + 4, 8, 3, 3, bulbs[(i + on) % 4]);
}

/** Trame ordonnée 4 × 4 : un pixel est allumé si son seuil est sous la densité (en seizièmes). */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** Halo tramé de 12 px de rayon : cœur (8 px) plus dense que l'anneau ; sélection : densités doublées. */
function halo(R: R, color: string, selected: boolean): void {
  const [inner, outer] = selected ? [8, 4] : [4, 2];
  for (let j = -12; j <= 12; j++) for (let i = -12; i <= 12; i++) {
    const d = i * i + j * j;
    if (d <= 144 && BAYER[((j + 12) % 4) * 4 + ((i + 12) % 4)] < (d <= 64 ? inner : outer)) R(i + 12, j + 12, 1, 1, color);
  }
}

/** Teintes de la palette du décor : une teinte de personnage qui en est très proche (distance < 16 sur 441) la prend. */
const PALETTE = Object.values(P).map((h) => [h, parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)] as const);
const snapped = new Map<string, string>();
export function snap(c: string): string {
  let out = snapped.get(c);
  if (out === undefined) {
    out = c;
    if (/^#[0-9a-f]{6}$/i.test(c)) {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
      let best = 16;
      for (const [h, pr, pg, pb] of PALETTE) { const d = Math.hypot(r - pr, g - pg, b - pb); if (d < best) { best = d; out = h; } }
    }
    snapped.set(c, out);
  }
  return out;
}

/** Dessine une grille de pixels, ligne par ligne, au plus `h` lignes. */
function blit(R: R, g: Grid, x: number, y: number, h: number): void {
  for (const r of runs(g.slice(0, h))) R(x + r.x, y + r.y, r.w, 1, r.fill);
}

// Les dessins opaques sont recopiés depuis le cache ; ce qui est translucide (halo, silhouette
// estompée, vapeur) est rempli directement, pour un mélange identique au pixel près.
function drawAgent(ctx: Ctx, R: R, cache: SceneCache, a: DrawAgent, t: number | null): void {
  const x = Math.round(a.x), y = Math.round(a.y);
  const cx = x + 8, cy = y + 12;
  // halo de la couleur de l'IA en deux anneaux tramés (aucune teinte mélangée), plus dense si elle est sélectionnée
  ctx.drawImage(stamp(cache, `halo${a.color}${a.selected}`, 25, 25, (r) => halo(r, snap(a.color), a.selected)), cx - 12, cy - 12);
  if (a.selected) {
    ctx.drawImage(stamp(cache, `ring${a.color}`, 29, 29, (r) => {
      for (let k = 0; k < 360; k += 6) { const rad = (k * Math.PI) / 180; r(14 + Math.round(Math.cos(rad) * 14), 14 + Math.round(Math.sin(rad) * 14), 1, 1, a.color); }
    }), cx - 14, cy - 14);
  }
  if (a.dim) {
    // silhouette estompée : un remplissage par couleur (les plages ne se chevauchent pas)
    const byColor = new Map<string, Array<{ x: number; y: number; w: number }>>();
    for (const r of runs(a.sprite(a.pose, a.frame).slice(0, a.h))) byColor.set(r.fill, [...(byColor.get(r.fill) ?? []), r]);
    ctx.globalAlpha = 0.45;
    for (const [fill, rs] of byColor) {
      ctx.fillStyle = fill;
      ctx.beginPath();
      for (const r of rs) ctx.rect(x + r.x, y + r.y, r.w, 1);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  } else ctx.drawImage(stamp(cache, `${a.id}|${a.pose}|${a.frame}|${a.h}`, 16, a.h, (r) => blit((px0, py, w, h, c) => r(px0, py, w, h, snap(c)), a.sprite(a.pose, a.frame), 0, 0, a.h)), x, y);
  if (a.chairBack) ctx.drawImage(stamp(cache, "chair", 16, 30, (r) => chairBack(r, 0, 13)), x, y);
  if (a.mug) {
    ctx.drawImage(stamp(cache, "mug", 21, 19, (r) => { r(14, 13, 5, 5, "#fbf7ef"); r(19, 14, 1, 3, "#fbf7ef"); r(15, 14, 3, 2, "#6e4630"); }), x, y);
    if (t !== null) { const k = Math.floor(t / 300) % 3; R(x + 15 + (k % 2), y + 10 - k, 1, 2, "rgba(255,255,255,.8)"); R(x + 17 - (k % 2), y + 7 - k, 1, 2, "rgba(255,255,255,.6)"); }
  }
  if (a.hourglass) {
    ctx.drawImage(stamp(cache, "hourglass", 21, 10, (r) => { r(15, 2, 5, 1, "#5d4a3e"); r(16, 3, 3, 2, "#e6c07a"); r(17, 5, 1, 1, "#e6c07a"); r(16, 6, 3, 2, "#e6c07a"); r(15, 8, 5, 1, "#5d4a3e"); }), x, y);
  }
}
