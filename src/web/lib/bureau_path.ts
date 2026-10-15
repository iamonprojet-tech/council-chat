// Adapté de Munder Difflin (MIT), src/renderer/src/scene/office/pathfinding.ts @ 41f900f (v0.5.5),
// lui-même repris tel quel de shahar061/the-office (ISC), office/engine/pathfinding.ts @ 9a11be7 —
// voir THIRD_PARTY_NOTICES.md. Repris sans changement de logique : chemin en largeur sur une grille
// de cases praticables, 4 directions, sans diagonale. Dans boby, la grille est celle du bureau
// (office_scene.ts, `GRID`). Modifications : cases numérotées dans des tableaux typés et file à curseur (bien plus rapide).

export interface Walkable {
  width: number;
  height: number;
  isWalkable(x: number, y: number): boolean;
}

interface Point {
  x: number;
  y: number;
}

const DIRECTIONS: Point[] = [
  { x: 0, y: -1 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
  { x: 1, y: 0 },
];

export function findPath(map: Walkable, start: Point, goal: Point): Point[] | null {
  if (start.x === goal.x && start.y === goal.y) return [];
  if (!map.isWalkable(goal.x, goal.y)) return null;

  const key = (p: Point) => p.y * map.width + p.x;
  const visited = new Uint8Array(map.width * map.height);
  const parent = new Int32Array(map.width * map.height);
  const queue: Point[] = [start];
  visited[key(start)] = 1;

  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];

    for (const dir of DIRECTIONS) {
      const next: Point = { x: current.x + dir.x, y: current.y + dir.y };
      // Hors grille d'abord : une clé numérique hors grille désignerait une autre case.
      if (!map.isWalkable(next.x, next.y)) continue;
      const nextKey = key(next);
      if (visited[nextKey]) continue;

      visited[nextKey] = 1;
      parent[nextKey] = key(current);

      if (next.x === goal.x && next.y === goal.y) {
        return reconstructPath(parent, key(start), key(goal), map.width);
      }

      queue.push(next);
    }
  }

  return null;
}

function reconstructPath(parent: Int32Array, start: number, goal: number, width: number): Point[] {
  const path: Point[] = [];
  for (let current = goal; current !== start; current = parent[current]) {
    path.unshift({ x: current % width, y: Math.floor(current / width) });
  }
  return path;
}
