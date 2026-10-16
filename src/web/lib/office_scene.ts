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
/** Devant la porte du bureau du chef, sablier en main. */
const WAITING: ReadonlyArray<Omit<Spot, "room">> = [
  { x: 104, y: 158, pose: "front", seated: false, tagBelow: 26, hourglass: true },
  { x: 128, y: 188, pose: "front", seated: false, hourglass: true },
  { x: 80, y: 188, pose: "front", seated: false, hourglass: true },
  { x: 152, y: 188, pose: "front", seated: false, hourglass: true },
  { x: 56, y: 188, pose: "front", seated: false, hourglass: true },
  { x: 176, y: 188, pose: "front", seated: false, hourglass: true },
  { x: 32, y: 188, pose: "front", seated: false, hourglass: true },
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

type Pt = readonly [number, number];
/** Couloir de l'open space, entre les deux rangées de bureaux. */
const AISLE = 262;

/** Du couloir jusqu'à la place, en passant par la porte de la pièce. */
function entry(s: Spot): Pt[] {
  switch (s.room) {
    case "open": return [[s.x, AISLE]];
    case "chef": return [[112, AISLE], [112, 176], [112, 140], [s.x, 140]];
    case "meeting": return s.y < 80 ? [[240, AISLE], [240, 176], [240, 140], [182, 140], [182, 56], [s.x, 56]] : [[240, AISLE], [240, 176], [240, 140], [s.x, 140]];
    case "kitchen": return [[392, AISLE], [388, 196], [416, 178], [416, 140]];
    case "library": return [[392, AISLE]];
  }
}

/** Trajet d'une place à l'autre : sortie par sa porte, couloir, entrée par l'autre. */
export function route(from: Spot, to: Spot): Pt[] {
  if (from.room === to.room && from.room !== "open") return [[from.x, from.y], [to.x, to.y]];
  const out = entry(from).reverse();
  return [[from.x, from.y], ...out, ...entry(to), [to.x, to.y]];
}

/** Durée d'un trajet (ms), quelle que soit la distance : bref et décoratif, l'état est déjà affiché (spec 023 §A.4). */
export const WALK_MS = 400;

export function routeLength(pts: Pt[]): number {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return d;
}

export interface Pose2D {
  x: number;
  y: number;
  pose: Pose;
  frame: Frame;
  seated: boolean;
  walking: boolean;
}

/** Position sur le trajet après `elapsed` ms ; à l'arrivée, la pose de la place. */
export function walkAt(pts: Pt[], to: Spot, elapsed: number): Pose2D {
  let d = (elapsed / WALK_MS) * routeLength(pts);
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    const seg = Math.hypot(x1 - x0, y1 - y0);
    if (d <= seg && seg > 0) {
      const k = d / seg;
      const pose: Pose = Math.abs(y1 - y0) > Math.abs(x1 - x0) && y1 < y0 ? "back" : "front";
      return { x: x0 + (x1 - x0) * k, y: y0 + (y1 - y0) * k, pose, frame: WALK[Math.floor((elapsed / WALK_MS) * WALK.length) % WALK.length], seated: false, walking: true };
    }
    d -= seg;
  }
  return still(to, false, 0);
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

// ── Mouvement : seulement quand la place change ─────────────────────────

export interface Motion {
  spot: Spot;
  path: Pt[] | null;
  start: number;
}

/** Nouvelle place : trajet animé depuis l'ancienne, ou saut direct (animations coupées). */
export function moveTo(m: Motion | undefined, spot: Spot, now: number, animate: boolean): Motion {
  if (!m) return { spot, path: null, start: now };
  if (m.spot.x === spot.x && m.spot.y === spot.y) return m;
  return { spot, path: animate ? route(m.spot, spot) : null, start: now };
}

/** Encore en chemin à l'instant `now` ? */
export function isWalking(m: Motion, now: number): boolean {
  return m.path !== null && now - m.start < WALK_MS;
}

/** Pose à l'instant `now` (`null` : scène figée, personnage à sa place). */
export function poseAt(m: Motion, typing: boolean, now: number | null): Pose2D {
  if (now === null) return still(m.spot, false, 0);
  if (m.path && isWalking(m, now)) return walkAt(m.path, m.spot, now - m.start);
  return still(m.spot, typing, now);
}

/** Position d'une étiquette en pourcentage de la scène. */
export function pct(x: number, y: number): { left: string; top: string } {
  return { left: `${(x / SCENE_W) * 100}%`, top: `${(y / SCENE_H) * 100}%` };
}
