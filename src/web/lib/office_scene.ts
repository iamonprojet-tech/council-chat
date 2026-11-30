// Le bureau (spec 023), logique pure : où se tient chaque IA selon son état
// réel, par où elle passe pour changer de pièce, quel décor de saison, quelle
// bulle. Porté de la maquette (design-v2/assets/office.js) ; grille logique
// 672 × 368 en tuiles de 16. Aucune activité inventée : une IA ne change de
// place que si son état change.

import type { Frame, LookKey, Pose } from "./pixel_avatars.ts";
import { READ, SPRITE_W, TYPE, WALK } from "./pixel_composer.ts";
import { drivenRuns, linkScope, linkVisible, type Known } from "./bureau_links.ts";
import type { ServerEvent } from "./types.ts";
import { SOLIDS, places } from "./office_map.ts";

export const SCENE_W = 672;
export const SCENE_H = 368;

export type Room = "chef" | "meeting" | "kitchen" | "open" | "library" | "interns";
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

/** Postes de l'open space : coin haut-gauche de chaque bureau (la place est 18 px à droite, 14 px plus bas). */
export const DESKS: ReadonlyArray<readonly [number, number]> = places("poste").map((s) => [s.x - 18, s.y - 14] as const);
/** Poste fixe de chaque personnage ; Grok lit à la bibliothèque (six bureaux seulement). */
const DESK_OF: Record<LookKey, number> = { claude: 0, gemini: 1, codex: 2, kimi: 3, deepseek: 4, locale: 5, grok: 6 };

/** Bureau des stagiaires : une place par sous-agent ou assistant au travail. */
export const INTERN_SPOTS: ReadonlyArray<Spot> = places("stagiaire");

/** Places lues dans la carte du bureau (office_map.json). */
export const CHEF_SPOT: Spot = places("chef")[0];

export function deskSpot(key: LookKey): Spot {
  const i = DESK_OF[key];
  return i >= DESKS.length ? places("bibliotheque")[0] : places("poste")[i];
}

/** Places de la salle de réunion : rangée nord face à nous, puis rangée sud de dos. */
const MEETING: ReadonlyArray<Spot> = places("reunion");
const KITCHEN: ReadonlyArray<Spot> = places("cuisine");
/** Devant la porte du bureau du chef, sablier en main. */
const WAITING: ReadonlyArray<Spot> = places("attente");

export interface Placement {
  key: LookKey;
  place: Place;
}

/** Places d'un lieu partagé (le poste, lui, est propre à chaque IA). */
function slots(place: Exclude<Place, "desk">): Spot[] {
  return [...(place === "meeting" ? MEETING : place === "kitchen" ? KITCHEN : WAITING)];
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

/** Ce qui bloque la marche : murs (portes ouvertes) et meubles du calque de collision de la carte du décor (office_map.json). Chaises et tapis restent praticables. */
export const OBSTACLES: ReadonlyArray<readonly [number, number, number, number]> = SOLIDS;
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

/** Rectangle effectivement recopié sur la toile : même géométrie pour le dessin et ses obstacles. */
export const spriteBounds = (p: { x: number; y: number }, h: number): { x: number; y: number; w: number; h: number } =>
  ({ x: Math.round(p.x) - 1, y: Math.round(p.y) - 9, w: SPRITE_W, h: h + 9 });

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

// ── Imprimante : elle ne s'anime que sur une livraison réelle ─────────────

/** Durée de l'animation de l'imprimante après une livraison (ms). */
export const PRINT_MS = 2_400;

/**
 * Une livraison réelle : un run autonome, une mission ou un workflow terminé (statut « done » du serveur).
 * Le run agentique qu'une mission pilote (`driven`) termine avant la vérification et la revue : il n'imprime pas,
 * c'est la mission qui livre.
 */
export function isDelivery(e: ServerEvent, driven: ReadonlySet<string> = new Set()): boolean {
  if (e.type === "agentic.run") return e.status === "done" && !(typeof e.missionId === "string" && e.missionId) && !driven.has(e.runId);
  return (e.type === "engine.run" || e.type === "workflow.update") && e.status === "done";
}

/** L'imprimante sort une feuille : livraison réelle, et dans un projet seulement si elle vient de ce projet (vue « Tous » : toujours). */
export const prints = (e: ServerEvent, known: Known, project: string | null): boolean =>
  isDelivery(e, drivenRuns(known)) && linkVisible(linkScope(e), known, project);

/** Position d'une étiquette en pourcentage de la scène. */
export function pct(x: number, y: number): { left: string; top: string } {
  return { left: `${(x / SCENE_W) * 100}%`, top: `${(y / SCENE_H) * 100}%` };
}
