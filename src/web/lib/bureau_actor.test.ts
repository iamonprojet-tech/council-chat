import assert from "node:assert/strict";
import { test } from "node:test";
import { WALK_MAX_MS, WALK_PX_PER_S, isWalking, moveTo, pathLength, poseAt, seatCell, type Motion } from "./bureau_actor.ts";
import { CELL, OBSTACLES, SCENE_H, SCENE_W, assignSpots, deskSpot, spriteBox, still, type Place, type Spot } from "./office_scene.ts";
import type { LookKey } from "./pixel_avatars.ts";

const KEYS: LookKey[] = ["claude", "codex", "gemini", "deepseek", "kimi", "grok", "locale"];
/** Toutes les places de la scène : les postes et chaque place des lieux partagés. */
const PLACES: Spot[] = [
  ...KEYS.map(deskSpot),
  ...(["meeting", "kitchen", "waiting"] as Place[]).flatMap((place) => [...assignSpots(KEYS.map((key) => ({ key, place }))).values()]),
];

/** Les pieds (8 × 8 sous le centre bas du dessin 16 × 24) touchent-ils un mur ou un meuble ? */
function blocked(x: number, y: number): boolean {
  const fx = x + 8 - CELL / 2, fy = y + 24 - CELL;
  if (fx < 0 || fy < 0 || fx + CELL > SCENE_W || fy + CELL > SCENE_H) return true;
  return OBSTACLES.some(([ox, oy, ow, oh]) => fx < ox + ow && ox < fx + CELL && fy < oy + oh && oy < fy + CELL);
}

const walk = (from: Spot, to: Spot): Motion => moveTo(moveTo(undefined, from, 0, true), to, 0, true);

test("aucun chemin ne traverse un meuble ni un mur : toutes les paires de places", () => {
  assert.equal(PLACES.length, 28);
  for (const a of PLACES) for (const b of PLACES) {
    if (a === b || (a.x === b.x && a.y === b.y)) continue;
    const m = walk(a, b);
    assert.ok(m.path && m.path.length >= 2, `chemin de ${a.x},${a.y} à ${b.x},${b.y}`);
    for (let i = 1; i < m.path.length; i++) {
      const [x0, y0] = m.path[i - 1], [x1, y1] = m.path[i];
      assert.ok(x0 === x1 || y0 === y1, "de case en case, sans diagonale");
      const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
      for (let k = 0; k <= n; k++) {
        const x = x0 + ((x1 - x0) * k) / n, y = y0 + ((y1 - y0) * k) / n;
        assert.ok(!blocked(x, y), `${a.x},${a.y} → ${b.x},${b.y} traverse un meuble en ${x},${y}`);
      }
    }
  }
});

test("chaque place debout est sur le sol ; un siège est à moins d'une case de sa chaise", () => {
  for (const s of PLACES) {
    const [cx, cy] = seatCell(s);
    const dx = Math.abs(cx * CELL + CELL / 2 - (s.x + 8)), dy = Math.abs((cy + 1) * CELL - (s.y + 24));
    if (s.seated) assert.ok(Math.hypot(dx, dy) <= 2 * CELL, `siège ${s.x},${s.y} loin de sa chaise`);
    else assert.ok(dx <= CELL / 2 && dy <= CELL, `place ${s.x},${s.y} hors du sol`);
  }
});

test("48 px/s, trajet plafonné à 6 s : au-delà on presse le pas", () => {
  assert.equal(WALK_PX_PER_S, 48);
  assert.equal(WALK_MAX_MS, 6_000);
  const near = walk(deskSpot("claude"), deskSpot("gemini"));
  const len = pathLength(near.path ?? []);
  assert.ok(len < 288);
  assert.ok(Math.abs(near.ms - (len / 48) * 1000) < 1e-6);
  // Au bout d'une seconde : 48 px parcourus (chemin à angles droits, distance de Manhattan).
  const p0 = poseAt(near, false, 0), p1 = poseAt(near, false, 1000);
  assert.ok(Math.abs(Math.abs(p1.x - p0.x) + Math.abs(p1.y - p0.y) - 48) < 1e-6);
  const far = walk(deskSpot("locale"), assignSpots([{ key: "locale", place: "kitchen" }]).get("locale") as Spot);
  assert.ok(pathLength(far.path ?? []) > 288);
  assert.equal(far.ms, WALK_MAX_MS);
  assert.equal(isWalking(far, WALK_MAX_MS - 1), true);
  assert.equal(isWalking(far, WALK_MAX_MS), false);
});

test("direction par axe dominant ; un pas toutes les 8 px ; jambes entières en marche", () => {
  const to = deskSpot("claude");
  const m: Motion = { spot: to, path: [[0, 100], [0, 52], [48, 52], [48, 100]], start: 0, ms: 3_000 };
  const up = poseAt(m, false, 500);
  assert.deepEqual([up.x, up.y, up.pose, up.walking, up.seated], [0, 76, "back", true, false]);
  assert.equal(poseAt(m, false, 1500).pose, "front", "vers la droite : de face (profil : PR 5b)");
  assert.equal(poseAt(m, false, 2500).pose, "front", "vers le bas");
  const frames = [0, 8, 16, 24, 32].map((d) => poseAt(m, false, (d / 48) * 1000 + 1).frame);
  assert.deepEqual(frames, [1, 0, 2, 0, 1]);
  assert.equal(spriteBox(to, up).h, 24);
});

test("pose assise à l'arrivée : la place et ses jambes coupées ; rien en chemin pour l'état", () => {
  const from = deskSpot("codex");
  const to = assignSpots([{ key: "codex", place: "meeting" }]).get("codex") as Spot;
  const m = walk(from, to);
  assert.equal(m.spot, to, "la destination est connue dès le départ");
  assert.deepEqual(poseAt(m, false, m.ms), still(to, false, m.ms));
  assert.equal(spriteBox(to, poseAt(m, false, m.ms)).h, to.crop);
  // Départ : debout sur la case de sa chaise, sans glisser depuis le siège.
  const [cx, cy] = seatCell(from);
  assert.deepEqual(m.path?.[0], [cx * CELL + CELL / 2 - 8, (cy + 1) * CELL - 24]);
});

test("mouvement réduit : placement immédiat ; même place : rien ; demi-tour sans saut", () => {
  const a = deskSpot("claude");
  const b = assignSpots([{ key: "claude", place: "kitchen" }]).get("claude") as Spot;
  const m0 = moveTo(undefined, a, 0, true);
  assert.equal(m0.path, null);
  assert.equal(moveTo(m0, { ...a }, 5, true), m0);
  const jump = moveTo(m0, b, 10, false);
  assert.equal(jump.path, null);
  assert.equal(isWalking(jump, 10), false);
  assert.deepEqual(poseAt(jump, false, 10), still(b, false, 10));
  // Nouvel état en pleine marche : on repart d'où l'on est.
  const go = moveTo(m0, b, 0, true);
  const mid = poseAt(go, false, 1000);
  const back = moveTo(go, a, 1000, true);
  assert.deepEqual(back.path?.[0], [mid.x, mid.y]);
  const now = poseAt(back, false, 1000);
  assert.deepEqual([now.x, now.y], [mid.x, mid.y]);
  assert.deepEqual(poseAt(back, false, null), still(a, false, 0), "scène figée : à sa place");
});
