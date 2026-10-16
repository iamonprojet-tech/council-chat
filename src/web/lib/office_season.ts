// Le bureau, décor de saison (plan Bureau v3, PR 11), logique pure : où poser citrouilles, lanternes et sapins.
// Cases de sol libres lues dans la carte (office_map.json) : ni mur, ni meuble, ni place, ni passage ;
// puis dispersion par « point le plus éloigné », déterministe. Écrit par nous (seule la technique est reprise
// comme idée, aucun code ni dessin d'un autre logiciel).

import { FURNITURE, places, SOLIDS, TILE, TILE_LAYERS } from "./office_map.ts";
import { route, SCENE_W, type Spot } from "./office_scene.ts";

/** Case de la carte (colonne, rangée), en tuiles de 16 px. */
export type Cell = readonly [number, number];
type Box = readonly [number, number, number, number];

const COLS = SCENE_W / TILE;
const hit = (a: Box, b: Box): boolean => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
/** Empreinte stable d'une case : premier point de la dispersion et départage des égalités. */
const hash = ([c, r]: Cell): number => (Math.imul(c + 1, 73_856_093) ^ Math.imul(r + 1, 19_349_663)) >>> 0;

const SPOTS: Spot[] = ["chef", "poste", "bibliotheque", "reunion", "cuisine", "attente"].flatMap(places);
/** Ce qu'aucun décor ne doit couvrir : murs et meubles (sauf les tapis), chaque place et chaque passage entre deux places (sans doublon). */
const BLOCKED: Box[] = [...new Map([
  ...SOLIDS,
  ...FURNITURE.filter((f) => !f.name.startsWith("tapis")).map((f): Box => [f.x, f.y, f.w, f.h]),
  ...SPOTS.map((s): Box => [s.x - 6, s.y - 6, 28, 40]),
  ...SPOTS.flatMap((a) => SPOTS.flatMap((b) => {
    const pts = route(a, b);
    return pts.slice(1).map(([x1, y1], i): Box => {
      const [x0, y0] = pts[i];
      return [Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0) + 16, Math.abs(y1 - y0) + 24];
    });
  })),
].map((x) => [x.join(), x] as const)).values()];

const WALLS = new Set(TILE_LAYERS.slice(1).flatMap((l) => l.map((t) => `${t.x / TILE},${t.y / TILE}`)));
const FLOOR = new Set(TILE_LAYERS[0].map((t) => `${t.x / TILE},${t.y / TILE}`));
const wall = (c: number, r: number): boolean => WALLS.has(`${c},${r}`);
/** Dans l'ouverture d'un mur (porte) : un mur à deux cases au plus de chaque côté, à gauche et à droite ou en haut et en bas. */
const doorway = (c: number, r: number): boolean =>
  ([-1, -2].some((d) => wall(c + d, r)) && [1, 2].some((d) => wall(c + d, r))) || ([-1, -2].some((d) => wall(c, r + d)) && [1, 2].some((d) => wall(c, r + d)));

/** Une case de sol est libre : aucune tuile de mur ni de cloison, pas dans une porte, rien de bloquant dessus. */
function free([c, r]: Cell): boolean {
  if (c < 0 || r < 0 || c >= COLS) return false;
  if (wall(c, r) || doorway(c, r)) return false;
  if (!FLOOR.has(`${c},${r}`)) return false;
  return !BLOCKED.some((b) => hit(b, [c * TILE, r * TILE, TILE, TILE]));
}

/** Cases en haut à gauche d'un bloc libre de `w` × `h` cases. */
export function freeBlocks(w: number, h: number): Cell[] {
  const ok = new Map<string, boolean>();
  const at = (c: number, r: number): boolean => {
    let v = ok.get(`${c},${r}`);
    if (v === undefined) ok.set(`${c},${r}`, (v = free([c, r])));
    return v;
  };
  const out: Cell[] = [];
  const rows = Math.ceil(TILE_LAYERS[0].length / COLS);
  for (let r = 0; r < rows; r++) for (let c = 0; c < COLS; c++) {
    let all = true;
    for (let j = 0; j < h && all; j++) for (let i = 0; i < w && all; i++) all = at(c + i, r + j);
    if (all) out.push([c, r]);
  }
  return out;
}

/**
 * Dispersion « point le plus éloigné » : `n` blocs de `w` × `h` cases parmi `cands`, chacun le plus loin possible
 * de ceux déjà posés (et de `avoid`) ; égalités départagées par l'empreinte de la case. Les blocs ne se chevauchent pas.
 */
export function spread(cands: Cell[], n: number, w = 1, h = 1, avoid: Cell[] = []): Cell[] {
  const chosen: Cell[] = [];
  let left = [...cands].sort((a, b) => hash(a) - hash(b));
  while (chosen.length < n && left.length > 0) {
    const ref = [...avoid, ...chosen];
    let best = left[0], far = -1;
    for (const p of left) {
      const d = ref.length === 0 ? 0 : Math.min(...ref.map(([c, r]) => (c - p[0]) ** 2 + (r - p[1]) ** 2));
      if (d > far) { far = d; best = p; }
    }
    chosen.push(best);
    left = left.filter(([c, r]) => c >= best[0] + w || c + w <= best[0] || r >= best[1] + h || r + h <= best[1]);
  }
  return chosen;
}

/** Décor d'une saison : case de chaque objet posé au sol (un sapin occupe 2 × 2 cases, sa cime dépasse au-dessus). */
export interface SeasonPlan { pumpkins: Cell[]; lanterns: Cell[]; trees: Cell[] }

const one = freeBlocks(1, 1);
const pumpkins = spread(one, 6);
const trees = spread(freeBlocks(2, 2), 2, 2, 2);

/** Calculé une fois : la carte ne change pas. Les lanternes s'écartent des citrouilles ; les paquets suivent les sapins (à leur pied). */
export const SEASON_PLAN: SeasonPlan = {
  pumpkins,
  lanterns: spread(one.filter((c) => !pumpkins.some((p) => p[0] === c[0] && p[1] === c[1])), 4, 1, 1, pumpkins),
  trees,
};

/** Coin haut-gauche en px d'une case. */
export const px = ([c, r]: Cell): readonly [number, number] => [c * TILE, r * TILE];
