// Le bureau (spec 023), logique pure : où se tient chaque IA selon son état
// réel, par où elle passe pour changer de pièce, quel décor de saison, quelle
// bulle. Porté de la maquette (design-v2/assets/office.js) ; grille logique
// 528 × 368 en tuiles de 16. Aucune activité inventée : une IA ne change de
// place que si son état change.

import type { Frame, LookKey, Pose } from "./pixel_avatars.ts";
import { READ, TYPE, WALK } from "./pixel_composer.ts";

export const SCENE_W = 528;
export const SCENE_H = 368;

export type Room = "chef" | "meeting" | "kitchen" | "open" | "library";
/** Lieu sémantique : poste, salle de réunion, porte du chef, cuisine. */
export type Place = "desk" | "meeting" | "waiting" | "kitchen";

export interface Spot {
  x: number;
  y: number;
  room: Room;
  pose: Pose;
  seated: boolean;
  /** Hauteur visible du personnage (le reste est caché par la table). */
  crop?: number;
  /** Décalage de l'étiquette sous le personnage. */
  tagBelow?: number;
  /** Poste de l'open space occupé (0 à 5). */
  desk?: number;
  /** Chaise sud de la salle de réunion masquée par le personnage assis. */
  south?: number;
  mug?: boolean;
  hourglass?: boolean;
}

/** Postes de l'open space : coin haut-gauche de chaque bureau. */
export const DESKS: ReadonlyArray<readonly [number, number]> = [[40, 206], [150, 206], [260, 206], [40, 282], [150, 282], [260, 282]];
/** Poste fixe de chaque personnage ; Grok lit à la bibliothèque (six bureaux seulement). */
const DESK_OF: Record<LookKey, number> = { claude: 0, gemini: 1, codex: 2, kimi: 3, deepseek: 4, locale: 5, grok: 6 };
const MEET_X = [206, 236, 266, 290];

export const CHEF_SPOT: Spot = { x: 64, y: 62, room: "chef", pose: "front", seated: true, crop: 15, tagBelow: 40 };

export function deskSpot(key: LookKey): Spot {
  const i = DESK_OF[key];
  if (i >= DESKS.length) return { x: 440, y: 290, room: "library", pose: "front", seated: false };
  const [dx, dy] = DESKS[i];
  return { x: dx + 18, y: dy + 14, room: "open", pose: "back", seated: true, desk: i };
}

/** Places de la salle de réunion : rangée nord face à nous, puis rangée sud de dos. */
const MEETING: ReadonlyArray<Spot> = [
  ...MEET_X.map((x): Spot => ({ x, y: 67, room: "meeting", pose: "front", seated: true, crop: 15 })),
  ...MEET_X.map((x): Spot => ({ x, y: 104, room: "meeting", pose: "back", seated: true, south: x })),
];

const KITCHEN: ReadonlyArray<Omit<Spot, "room">> = [
  { x: 412, y: 82, pose: "front", seated: true, crop: 16, tagBelow: 31, mug: true },
  { x: 384, y: 94, pose: "front", seated: false, mug: true },
  { x: 452, y: 68, pose: "front", seated: false, mug: true },
  { x: 470, y: 100, pose: "front", seated: false, mug: true },
  { x: 396, y: 122, pose: "front", seated: false, mug: true },
  { x: 500, y: 104, pose: "front", seated: false, mug: true },
  { x: 430, y: 130, pose: "front", seated: false, mug: true },
];
/** Devant la porte du bureau du chef, sablier en main, entre le mur et les écrans (pas sur les bureaux). */
const WAITING: ReadonlyArray<Omit<Spot, "room">> = [
  { x: 104, y: 158, pose: "front", seated: false, tagBelow: 26, hourglass: true },
  { x: 128, y: 168, pose: "front", seated: false, hourglass: true },
  { x: 80, y: 168, pose: "front", seated: false, hourglass: true },
  { x: 152, y: 168, pose: "front", seated: false, hourglass: true },
  { x: 56, y: 168, pose: "front", seated: false, hourglass: true },
  { x: 176, y: 168, pose: "front", seated: false, hourglass: true },
  { x: 32, y: 168, pose: "front", seated: false, hourglass: true },
];

export interface Placement {
  key: LookKey;
  place: Place;
}

/** Places d'un lieu partagé (le poste, lui, est propre à chaque IA). */
function slots(place: Exclude<Place, "desk">): Spot[] {
  if (place === "meeting") return [...MEETING];
  if (place === "kitchen") return KITCHEN.map((k) => ({ ...k, room: "kitchen" }));
  return WAITING.map((k) => ({ ...k, room: "open" }));
}

/**
 * Une place par personnage. Qui reste dans le même lieu garde sa place (aucun
 * déplacement sans changement d'état) ; les autres prennent la première place
 * libre. Chaque lieu a une place pour chacun des sept personnages : la liste
 * et la scène disent toujours le même lieu.
 */
export function assignSpots(list: Placement[], prev: Map<LookKey, { place: Place; spot: Spot }> = new Map()): Map<LookKey, Spot> {
  const out = new Map<LookKey, Spot>();
  const taken = new Set<string>();
  const id = (s: Spot): string => `${s.x},${s.y}`;
  const rest: Array<{ key: LookKey; place: Exclude<Place, "desk"> }> = [];
  for (const p of list) {
    const before = prev.get(p.key);
    if (p.place === "desk") out.set(p.key, deskSpot(p.key));
    else if (before && before.place === p.place && !taken.has(id(before.spot))) { out.set(p.key, before.spot); taken.add(id(before.spot)); }
    else rest.push({ key: p.key, place: p.place });
  }
  for (const p of rest) {
    const free = slots(p.place).find((s) => !taken.has(id(s))) as Spot;
    taken.add(id(free));
    out.set(p.key, free);
  }
  return out;
}

// ── Grille de marche (plan Bureau v3, PR 6) ─────────────────────────────

/** Côté d'une case de la grille de marche, en px de scène : 66 × 46 cases. */
export const CELL = 8;

/**
 * Ce qui bloque la marche, relevé sur le dessin (office_draw.ts) : murs (portes ouvertes), bureaux et
 * leurs écrans, tables, plan de travail, frigo, étagères, fauteuil, lampadaire, fontaine, imprimante,
 * banc, plantes. Chaises et tapis restent praticables. [x, y, largeur, hauteur].
 */
export const OBSTACLES: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 0, SCENE_W, 32], [0, 0, 6, SCENE_H], [SCENE_W - 6, 0, 6, SCENE_H], [0, SCENE_H - 8, SCENE_W, 8],
  [144, 0, 8, 184], [352, 0, 8, 184], [376, 160, 8, 86], [376, 294, 8, 66],
  [6, 160, 90, 24], [128, 160, 104, 24], [272, 160, 112, 24], [400, 160, 122, 24],
  [60, 58, 24, 12], [34, 68, 76, 34], [14, 116, 10, 34],
  [196, 80, 116, 36],
  [366, 30, 104, 26], [480, 18, 34, 56], [406, 98, 28, 12],
  ...DESKS.map(([x, y]) => [x - 1, y - 9, 54, 35] as const),
  [350, 186, 14, 30], [330, 232, 28, 18], [160, 344, 48, 16],
  [400, 164, 52, 57], [454, 164, 52, 57], [486, 296, 24, 24], [464, 272, 14, 36], [420, 300, 18, 12],
  ...[[14, 36], [122, 128], [158, 36], [334, 138], [504, 138], [12, 188], [352, 338], [12, 338], [504, 340]].map(([x, y]) => [x + 1, y - 2, 12, 21] as const),
];
/** Sapins de Noël : dessinés, donc bloquants, seulement avec le décor de Noël. */
export const NOEL_TREES: ReadonlyArray<readonly [number, number, number, number]> = [[212, 312, 18, 35], [486, 214, 18, 35]];

const COLS = SCENE_W / CELL;
const ROWS = SCENE_H / CELL;
/** Grille : une case est praticable si rien de ce qui bloque ne la touche. */
function grid(obstacles: ReadonlyArray<readonly [number, number, number, number]>) {
  const open = Array.from({ length: COLS * ROWS }, (_, i) => {
    const x = (i % COLS) * CELL, y = Math.floor(i / COLS) * CELL;
    return !obstacles.some(([ox, oy, ow, oh]) => x < ox + ow && ox < x + CELL && y < oy + oh && oy < y + CELL);
  });
  return { width: COLS, height: ROWS, isWalkable: (x: number, y: number): boolean => x >= 0 && y >= 0 && x < COLS && y < ROWS && open[y * COLS + x] };
}
export const GRID = grid(OBSTACLES);
export const NOEL_GRID = grid([...OBSTACLES, ...NOEL_TREES]);

export interface Pose2D {
  x: number;
  y: number;
  pose: Pose;
  frame: Frame;
  seated: boolean;
  walking: boolean;
}

/** Pose immobile à sa place ; tâche en cours : frappe en 3 images au poste, lecture en 2 à la bibliothèque. */
export function still(s: Spot, typing: boolean, t: number): Pose2D {
  const reading = typing && s.room === "library";
  const frame: Frame = s.seated ? (typing ? TYPE[Math.floor(t / 260) % TYPE.length] : 3) : reading ? READ[Math.floor(t / 900) % READ.length] : 0;
  return { x: s.x, y: s.y, pose: s.pose, frame, seated: s.seated, walking: false };
}

/** Hauteur dessinée et position de l'étiquette sous le personnage. */
export function spriteBox(s: Spot, p: Pose2D): { h: number; below: number } {
  const h = !p.walking && s.crop ? s.crop : p.seated && p.frame >= 3 ? 18 : 24;
  const below = !p.walking && s.tagBelow !== undefined ? s.tagBelow : p.seated && p.pose === "back" ? 27 : h + 1;
  return { h, below };
}

// ── Heure de Paris et saisons ────────────────────────────────────────────

const PARIS = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" });

export function parisParts(d: Date): { month: number; day: number; hour: number; minute: number } {
  const get = (t: string): number => Number(PARIS.formatToParts(d).find((p) => p.type === t)?.value);
  return { month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute") };
}

export type Season = "halloween" | "noel";

/** Halloween du 24 au 31 octobre, Noël du 1er au 31 décembre, à l'heure de Paris. */
export function seasonOf(now: Date): Season | null {
  const { month, day } = parisParts(now);
  if (month === 10 && day >= 24) return "halloween";
  if (month === 12) return "noel";
  return null;
}

export const SEASON_LABEL: Record<Season, string> = { halloween: "Halloween", noel: "Noël" };

/** « 18 h 05 » à l'heure de Paris. */
export function parisClock(d: Date): string {
  const { hour, minute } = parisParts(d);
  return `${hour} h ${String(minute).padStart(2, "0")}`;
}

/** Position d'une étiquette en pourcentage de la scène. */
export function pct(x: number, y: number): { left: string; top: string } {
  return { left: `${(x / SCENE_W) * 100}%`, top: `${(y / SCENE_H) * 100}%` };
}
