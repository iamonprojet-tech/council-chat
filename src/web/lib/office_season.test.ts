import assert from "node:assert/strict";
import { test } from "node:test";
import { FURNITURE, places, SOLIDS, TILE } from "./office_map.ts";
import { route } from "./office_scene.ts";
import { freeBlocks, SEASON_PLAN, spread, type Cell } from "./office_season.ts";

type Box = readonly [number, number, number, number];
const hit = (a: Box, b: Box): boolean => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];

test("dispersion « point le plus éloigné » : déterministe, chaque objet le plus loin des autres, sans chevauchement", () => {
  const line: Cell[] = Array.from({ length: 10 }, (_, i) => [i, 0] as const);
  assert.deepEqual(spread(line, 1, 1, 1, [[0, 0]]), [[9, 0]]);
  const two = spread(line, 3);
  assert.deepEqual(two, spread([...line].reverse(), 3), "même résultat quel que soit l'ordre des candidats");
  assert.equal(new Set(two.map(String)).size, 3);
  // Le deuxième est le plus éloigné du premier.
  const far = Math.max(...line.map(([c]) => Math.abs(c - two[0][0])));
  assert.equal(Math.abs(two[1][0] - two[0][0]), far);
  // Blocs de 2 cases : [0,0] et [1,0] se chevauchent, un seul des deux est posé.
  assert.equal(spread([[0, 0], [1, 0], [5, 0]], 3, 2, 1).length, 2);
});

test("décor de saison : 6 citrouilles, 4 lanternes, 2 sapins, rien sur un mur, un meuble, une place ou un passage", () => {
  assert.deepEqual([SEASON_PLAN.pumpkins.length, SEASON_PLAN.lanterns.length, SEASON_PLAN.trees.length], [6, 4, 2]);
  const spots = ["chef", "poste", "bibliotheque", "reunion", "cuisine", "attente"].flatMap(places);
  const passages: Box[] = spots.flatMap((a) => spots.flatMap((b) => {
    const pts = route(a, b);
    return pts.slice(1).map(([x1, y1], i): Box => [Math.min(pts[i][0], x1), Math.min(pts[i][1], y1), Math.abs(x1 - pts[i][0]) + 16, Math.abs(y1 - pts[i][1]) + 24]);
  }));
  const items: Box[] = [
    ...[...SEASON_PLAN.pumpkins, ...SEASON_PLAN.lanterns].map(([c, r]): Box => [c * TILE, r * TILE, TILE, TILE]),
    ...SEASON_PLAN.trees.map(([c, r]): Box => [c * TILE, r * TILE, 2 * TILE, 2 * TILE]),
  ];
  // Ouvertures des murs (portes) : aucune case d'une ouverture, même hors du trajet suivi.
  const doors: Box[] = [[96, 160, 32, 32], [240, 160, 32, 32], [400, 160, 32, 32]];
  for (const it of items) {
    assert.ok(!doors.some((d) => hit(d, it)), `porte sous ${it}`);
    assert.ok(!SOLIDS.some((s) => hit(s, it)), `mur ou meuble sous ${it}`);
    assert.ok(!FURNITURE.some((f) => !f.name.startsWith("tapis") && hit([f.x, f.y, f.w, f.h], it)), `objet sous ${it}`);
    assert.ok(!spots.some((s) => hit([s.x, s.y, 16, 26], it)), `place sous ${it}`);
    assert.ok(!passages.some((p) => hit(p, it)), `passage sous ${it}`);
  }
  // Halloween (citrouilles et lanternes) et Noël (sapins) ne sont jamais affichés ensemble.
  const halloween = items.slice(0, 10), noel = items.slice(10);
  for (const season of [halloween, noel]) for (const [i, a] of season.entries()) for (const b of season.slice(i + 1)) assert.ok(!hit(a, b), "deux objets au même endroit");
  assert.ok(freeBlocks(1, 1).length >= 10);
});
