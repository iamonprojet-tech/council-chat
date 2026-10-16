// Le bureau, décor v3 (plan Bureau v3, PR 10) : lecture de la carte Tiled (office_map.json, écrite par nous :
// scripts/bureau-decor.ts) : calques de tuiles, mobilier, collision, places et zones. Format JSON de Tiled,
// carte orthogonale finie, un seul jeu de tuiles (notre atlas) ; les objets-tuiles sont ancrés en bas à gauche.

import MAP from "./office_map.json" with { type: "json" };
import type { Room, Spot } from "./office_scene.ts";

interface TiledObject {
  name: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  gid?: number;
  properties?: Array<{ name: string; value: string | number | boolean }>;
}
interface TiledLayer { name: string; type: string; width?: number; data?: number[]; objects?: TiledObject[] }

const LAYERS = (MAP as { layers: TiledLayer[] }).layers;
export const TILE = MAP.tilewidth;
export const ATLAS_COLUMNS = MAP.tilesets[0].columns;

const group = (name: string): TiledObject[] => LAYERS.find((l) => l.name === name)?.objects ?? [];

/** Une tuile à dessiner : case `gid - 1` de l'atlas, posée en (x, y) haut-gauche. */
export interface TileDraw { gid: number; x: number; y: number }

/** Calques de tuiles, du sol vers le haut (sol, murs, cloisons). */
export const TILE_LAYERS: ReadonlyArray<ReadonlyArray<TileDraw>> = LAYERS.filter((l) => l.type === "tilelayer").map((l) =>
  (l.data ?? []).flatMap((gid, i) => (gid ? [{ gid, x: (i % (l.width ?? 1)) * TILE, y: Math.floor(i / (l.width ?? 1)) * TILE }] : [])));

/** Mobilier, dans l'ordre de dessin de la carte (w, h : taille du bloc posé). */
export const FURNITURE: ReadonlyArray<TileDraw & { name: string; w: number; h: number }> = group("mobilier").map((o) => ({ name: o.name, gid: o.gid ?? 0, x: o.x, y: o.y - o.height, w: o.width, h: o.height }));

/** Ce qui bloque la marche : murs et meubles, [x, y, largeur, hauteur] en px de scène. */
export const SOLIDS: ReadonlyArray<readonly [number, number, number, number]> = group("collision").map((o) => [o.x, o.y, o.width, o.height] as const);

/** Pièces : rectangle de chaque zone. */
export const ZONES: ReadonlyMap<Room, readonly [number, number, number, number]> = new Map(group("zones").map((o) => [o.name as Room, [o.x, o.y, o.width, o.height] as const]));

/** Places de la carte, dans son ordre, par sorte (poste, reunion, cuisine, attente, chef, bibliotheque). */
export function places(type: string): Spot[] {
  return group("places").filter((o) => o.type === type).map((o) => {
    const p = Object.fromEntries((o.properties ?? []).map((q) => [q.name, q.value])) as Record<string, string | number | boolean>;
    return { x: o.x, y: o.y, ...p } as unknown as Spot;
  });
}
