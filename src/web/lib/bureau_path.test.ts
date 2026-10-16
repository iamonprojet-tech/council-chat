import assert from "node:assert/strict";
import { test } from "node:test";
import { findPath, type Walkable } from "./bureau_path.ts";

// 5 × 4 : un mur en colonne 2, ouvert seulement en bas.
const map = (open: (x: number, y: number) => boolean): Walkable => ({
  width: 5, height: 4, isWalkable: (x, y) => x >= 0 && y >= 0 && x < 5 && y < 4 && open(x, y),
});

test("chemin en largeur : le plus court, 4 directions, contourne le mur", () => {
  const p = findPath(map((x, y) => x !== 2 || y === 3), { x: 0, y: 0 }, { x: 4, y: 0 });
  assert.ok(p);
  assert.equal(p.length, 10);
  assert.deepEqual(p.at(-1), { x: 4, y: 0 });
  assert.ok(p.some((q) => q.x === 2 && q.y === 3), "passe par l'ouverture");
  let prev = { x: 0, y: 0 };
  for (const q of p) {
    assert.equal(Math.abs(q.x - prev.x) + Math.abs(q.y - prev.y), 1, "un pas d'une case, sans diagonale");
    prev = q;
  }
});

test("sur place : chemin vide ; cible bloquée ou inaccessible : aucun chemin", () => {
  const open = map(() => true);
  assert.deepEqual(findPath(open, { x: 1, y: 1 }, { x: 1, y: 1 }), []);
  assert.equal(findPath(map((x) => x !== 4), { x: 0, y: 0 }, { x: 4, y: 0 }), null);
  assert.equal(findPath(map((x) => x !== 2), { x: 0, y: 0 }, { x: 4, y: 0 }), null);
});
