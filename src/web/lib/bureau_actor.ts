// Adapté de Munder Difflin (MIT), src/renderer/src/scene/office/Character.ts @ 41f900f (v0.5.5),
// lui-même adapté de shahar061/the-office (ISC), office/characters/Character.ts @ 9a11be7 —
// voir THIRD_PARTY_NOTICES.md. Repris : la marche à 48 px/s de case en case, en visant le centre bas
// de chaque case, direction donnée par l'axe dominant (`updateWalk`, l. 768-816) ; la pose assise :
// arrivée sur la case de la chaise, puis le personnage est posé sur le siège et ses jambes sont coupées
// (`applySitPose`, l. 233-251 ; décalages et coupes propres à nos places, `Spot` et `spriteBox`).
// Modifications : sans Pixi ni état mutable (la pose se calcule à l'instant t) ; trajet plafonné à 6 s
// (décision D6) ; nouvel état en pleine marche : on repart d'où l'on est ; pas toutes les 8 px ; le
// chemin contourne les collègues immobiles quand c'est possible.
// Seule la position est animée : la place (`spot`) est la destination dès le départ, et la liste
// « Qui fait quoi », les bulles et les panneaux suivent l'état sans attendre la fin de la marche.

import { findPath } from "./bureau_path.ts";
import { CELL, GRID, still, type Pose2D, type Spot } from "./office_scene.ts";
import type { Frame } from "./pixel_avatars.ts";
import { WALK } from "./pixel_composer.ts";

type Pt = readonly [number, number];

/**
 * Vitesse de marche, en px de scène par seconde (3 cases de 16 px, comme la source). Décision D6 de
 * Bibi : « à juger en vrai » ; c'est le seul réglage à changer pour marcher plus vite ou plus lentement.
 */
export const WALK_PX_PER_S = 48;
/** Plafond d'un trajet (ms) : un trajet plus long que 6 s à 48 px/s est parcouru plus vite. */
export const WALK_MAX_MS = 6_000;
/** Images de marche (pas gauche, debout, pas droit, debout), une toutes les 8 px parcourus. */
const STEPS: readonly Frame[] = WALK;
const STEP_PX = 8;

export interface Motion {
  /** Place visée : connue dès le départ, c'est elle que l'état décrit. */
  spot: Spot;
  /** Points du trajet (coin haut gauche du dessin 16 × 24) ; `null` : déjà à sa place. */
  path: Pt[] | null;
  start: number;
  ms: number;
}

/** Coin haut gauche du dessin quand les pieds sont au centre bas de la case. */
const anchor = ([cx, cy]: readonly [number, number]): Pt => [cx * CELL + CELL / 2 - 8, (cy + 1) * CELL - 24];

/** Case praticable la plus proche des pieds posés en (x, y) (coin haut gauche du dessin). */
function nearestCell(x: number, y: number): [number, number] {
  let best: [number, number] = [0, 0];
  let bestD = Infinity;
  for (let cy = 0; cy < GRID.height; cy++) for (let cx = 0; cx < GRID.width; cx++) {
    if (!GRID.isWalkable(cx, cy)) continue;
    const [ax, ay] = anchor([cx, cy]);
    const d = Math.hypot(ax - x, ay - y);
    if (d < bestD) { bestD = d; best = [cx, cy]; }
  }
  return best;
}

const seats = new Map<string, [number, number]>();
/** Case où l'on se tient pour prendre cette place : la place elle-même, ou la chaise d'un siège. */
export function seatCell(s: Spot): [number, number] {
  const k = `${s.x},${s.y}`;
  let c = seats.get(k);
  if (!c) seats.set(k, (c = nearestCell(s.x, s.y)));
  return c;
}

export function pathLength(pts: Pt[]): number {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return d;
}

/** Encore en chemin à l'instant `now` ? */
export function isWalking(m: Motion, now: number): boolean {
  return m.path !== null && now - m.start < m.ms;
}

/**
 * Nouvelle place : trajet par la grille depuis la chaise de l'ancienne place (ou depuis le point
 * atteint, si l'IA marchait encore), en contournant les cases des collègues immobiles (`avoid`) s'il
 * existe un tel chemin ; placement immédiat sans animation (mouvement réduit, pause) ou sans chemin.
 * `grid` : la grille du décor dessiné (`NOEL_GRID` avec les sapins de Noël).
 */
export function moveTo(m: Motion | undefined, spot: Spot, now: number, animate: boolean, avoid: ReadonlyArray<Spot> = [], grid = GRID): Motion {
  if (!m) return { spot, path: null, start: now, ms: 0 };
  // Même place : rien ne change, sauf une marche en cours quand l'animation s'arrête (pause) : elle finit.
  if (m.spot.x === spot.x && m.spot.y === spot.y) return animate || !m.path ? m : { ...m, path: null };
  const placed: Motion = { spot, path: null, start: now, ms: 0 };
  if (!animate) return placed;
  let from: Pt[], cell: [number, number];
  if (isWalking(m, now)) {
    const p = poseAt(m, false, now);
    from = [[p.x, p.y]];
    cell = nearestCell(p.x, p.y);
  } else {
    cell = seatCell(m.spot);
    from = [];
  }
  const [gx, gy] = seatCell(spot);
  // Cases où notre dessin (16 × 24) recouvrirait celui d'un collègue immobile, et sa propre case.
  const taken = new Set<number>();
  for (const o of avoid) {
    const [sx, sy] = seatCell(o);
    taken.add(sy * GRID.width + sx);
    for (let cy = 0; cy < GRID.height; cy++) for (let cx = 0; cx < GRID.width; cx++) {
      const [ax, ay] = anchor([cx, cy]);
      if (Math.abs(ax - o.x) < 16 && Math.abs(ay - o.y) < 24) taken.add(cy * GRID.width + cx);
    }
  }
  const around = taken.size ? { ...grid, isWalkable: (x: number, y: number) => grid.isWalkable(x, y) && !taken.has(y * GRID.width + x) } : grid;
  const cells = findPath(around, { x: cell[0], y: cell[1] }, { x: gx, y: gy }) ?? findPath(grid, { x: cell[0], y: cell[1] }, { x: gx, y: gy });
  if (!cells) return placed;
  const path = [...from, anchor(cell), ...cells.map((c) => anchor([c.x, c.y]))];
  const len = pathLength(path);
  if (len === 0) return placed;
  return { spot, path, start: now, ms: Math.min((len / WALK_PX_PER_S) * 1000, WALK_MAX_MS) };
}

/** Pose à l'instant `now` (`null` : scène figée, personnage à sa place). */
export function poseAt(m: Motion, typing: boolean, now: number | null): Pose2D {
  if (now === null) return still(m.spot, false, 0);
  if (!m.path || !isWalking(m, now)) return still(m.spot, typing, now);
  const pts = m.path;
  const walked = (Math.max(0, now - m.start) / m.ms) * pathLength(pts);
  let d = walked;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    const seg = Math.hypot(x1 - x0, y1 - y0);
    if (d <= seg && seg > 0) {
      const k = d / seg;
      // Axe dominant : vers le haut, de dos ; sinon de face (le profil arrive avec les personnages v3).
      const pose = Math.abs(y1 - y0) > Math.abs(x1 - x0) && y1 < y0 ? "back" : "front";
      const frame = STEPS[Math.floor(walked / STEP_PX) % STEPS.length];
      return { x: x0 + (x1 - x0) * k, y: y0 + (y1 - y0) * k, pose, frame, seated: false, walking: true };
    }
    d -= seg;
  }
  return still(m.spot, typing, now);
}
