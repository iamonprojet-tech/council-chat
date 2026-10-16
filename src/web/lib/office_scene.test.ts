import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CHEF_SPOT, DESKS, SCENE_H, SCENE_W, WALK_MS, assignSpots, deskSpot, isDelivery, isWalking, moveTo, parisClock, parisParts, pct, poseAt, route,
  routeLength, seasonOf, spriteBox, still, walkAt, type Spot,
} from "./office_scene.ts";

test("chaque IA a son poste fixe ; Grok lit à la bibliothèque", () => {
  assert.deepEqual(deskSpot("claude"), { x: DESKS[0][0] + 18, y: DESKS[0][1] + 14, room: "open", pose: "back", seated: true, desk: 0 });
  assert.equal(deskSpot("locale").desk, 5);
  assert.equal(deskSpot("grok").room, "library");
});

test("placement par état : poste, salle de réunion, porte du chef, cuisine", () => {
  const spots = assignSpots([
    { key: "claude", place: "desk" }, { key: "codex", place: "meeting" }, { key: "kimi", place: "meeting" },
    { key: "gemini", place: "waiting" }, { key: "deepseek", place: "kitchen" },
  ]);
  assert.equal(spots.get("claude")?.room, "open");
  assert.deepEqual([spots.get("codex")?.x, spots.get("codex")?.y], [206, 67]);
  assert.deepEqual([spots.get("kimi")?.x, spots.get("kimi")?.y], [236, 67]);
  assert.equal(spots.get("gemini")?.hourglass, true);
  assert.deepEqual([spots.get("gemini")?.x, spots.get("gemini")?.y], [104, 158]);
  assert.equal(spots.get("deepseek")?.mug, true);
  assert.equal(spots.get("deepseek")?.room, "kitchen");
});

test("une place par personnage dans chaque lieu ; la rangée sud masque sa chaise", () => {
  const keys = ["claude", "codex", "gemini", "deepseek", "kimi", "grok", "locale"] as const;
  const meet = assignSpots(keys.map((key) => ({ key, place: "meeting" as const })));
  assert.equal(meet.get("kimi")?.south, 206);
  assert.equal(meet.get("grok")?.pose, "back");
  const kitchen = assignSpots(keys.map((key) => ({ key, place: "kitchen" as const })));
  assert.ok(keys.every((k) => kitchen.get(k)?.room === "kitchen" && kitchen.get(k)?.mug));
  assert.equal(new Set(keys.map((k) => `${kitchen.get(k)?.x},${kitchen.get(k)?.y}`)).size, keys.length);
  const waiting = assignSpots(keys.map((key) => ({ key, place: "waiting" as const })));
  assert.ok(keys.every((k) => waiting.get(k)?.hourglass));
  assert.equal(new Set(keys.map((k) => `${waiting.get(k)?.x},${waiting.get(k)?.y}`)).size, keys.length);
});

test("aucun déplacement sans changement d'état : qui reste dans le lieu garde sa place", () => {
  const first = assignSpots([{ key: "codex", place: "meeting" }, { key: "kimi", place: "meeting" }]);
  const prev = new Map([...first].map(([k, spot]) => [k, { place: "meeting" as const, spot }]));
  // Codex quitte la réunion : Kimi ne glisse pas sur sa chaise.
  const next = assignSpots([{ key: "codex", place: "desk" }, { key: "kimi", place: "meeting" }], prev);
  assert.deepEqual(next.get("kimi"), first.get("kimi"));
  // Un nouveau venu prend la première place libre.
  const again = assignSpots([{ key: "claude", place: "meeting" }, { key: "kimi", place: "meeting" }], prev);
  assert.deepEqual([again.get("claude")?.x, again.get("claude")?.y], [206, 67]);
});

test("trajets : par les portes et le couloir, direct dans une même pièce", () => {
  const desk = deskSpot("claude");
  const kitchen = assignSpots([{ key: "deepseek", place: "kitchen" }]).get("deepseek") as Spot;
  const r = route(desk, kitchen);
  assert.deepEqual(r[0], [desk.x, desk.y]);
  assert.deepEqual(r.at(-1), [kitchen.x, kitchen.y]);
  assert.ok(r.some(([x, y]) => x === 416 && y === 178), "passe la porte de la cuisine");
  const north = assignSpots([{ key: "codex", place: "meeting" }]).get("codex") as Spot;
  assert.ok(route(desk, north).some(([, y]) => y === 56), "contourne la table par le nord");
  const chef = route(desk, { ...CHEF_SPOT });
  assert.ok(chef.some(([x, y]) => x === 112 && y === 176));
  assert.equal(route(kitchen, { ...kitchen, x: 384 }).length, 2);
  assert.ok(route(desk, deskSpot("grok")).some(([x]) => x === 392));
  assert.ok(routeLength(r) > 0);
});

test("marche : position interpolée, pas alternés, arrivée à la pose de la place", () => {
  const to = deskSpot("claude");
  const pts: Array<readonly [number, number]> = [[0, 100], [0, 0], [100, 0]];
  // 200 px parcourus en WALK_MS : 10 px = 1/20 du trajet.
  const up = walkAt(pts, to, WALK_MS / 20);
  assert.equal(up.walking, true);
  assert.equal(up.pose, "back");
  assert.ok(Math.abs(up.y - 90) < 1e-9);
  const right = walkAt(pts, to, (WALK_MS * 3) / 4);
  assert.equal(right.pose, "front");
  assert.ok([1, 2].includes(right.frame));
  assert.deepEqual(walkAt(pts, to, 1e9), still(to, false, 0));
});

test("marche : durée bornée et brève, quelle que soit la distance", () => {
  assert.ok(WALK_MS >= 300 && WALK_MS <= 500);
  const to = deskSpot("claude");
  for (const pts of [[[0, 0], [10, 0]], [[0, 0], [600, 0], [600, 300]]] as Array<Array<readonly [number, number]>>) {
    assert.equal(walkAt(pts, to, WALK_MS - 1).walking, true);
    assert.deepEqual(walkAt(pts, to, WALK_MS + 1), still(to, false, 0));
  }
  const m = moveTo(moveTo(undefined, to, 0, true), assignSpots([{ key: "claude", place: "kitchen" }]).get("claude") as Spot, 1000, true);
  assert.equal(isWalking(m, 1000 + WALK_MS - 1), true);
  assert.equal(isWalking(m, 1000 + WALK_MS), false);
});

test("pose immobile : assis, frappe au clavier seulement en travail, debout sinon", () => {
  const desk = deskSpot("claude");
  assert.equal(still(desk, false, 0).frame, 3);
  assert.equal(still(desk, true, 0).frame, 4);
  assert.equal(still(desk, true, 260).frame, 3);
  assert.equal(still({ ...desk, seated: false }, true, 0).frame, 0);
});

test("mouvement : saut sans animation, marche avec, rien si la place ne change pas", () => {
  const a = deskSpot("claude");
  const b = assignSpots([{ key: "claude", place: "kitchen" }]).get("claude") as Spot;
  const m0 = moveTo(undefined, a, 0, true);
  assert.equal(m0.path, null);
  assert.equal(moveTo(m0, { ...a }, 5, true), m0);
  const jump = moveTo(m0, b, 10, false);
  assert.equal(jump.path, null);
  const walk = moveTo(m0, b, 10, true);
  assert.ok(walk.path);
  assert.equal(poseAt(walk, false, 20).walking, true);
  assert.equal(poseAt(walk, false, 1e9).walking, false);
  assert.equal(isWalking(walk, 20), true);
  assert.equal(isWalking(walk, 1e9), false, "arrivé : plus de rendu de marche");
  assert.equal(isWalking(m0, 20), false);
  assert.deepEqual(poseAt(walk, true, null), still(b, false, 0));
  assert.equal(poseAt(m0, true, 0).frame, 4);
});

test("boîte du personnage : coupe sous la table, étiquette sous la chaise", () => {
  const desk = deskSpot("claude");
  assert.deepEqual(spriteBox(desk, still(desk, false, 0)), { h: 18, below: 27 });
  assert.deepEqual(spriteBox(CHEF_SPOT, still(CHEF_SPOT, false, 0)), { h: 15, below: 40 });
  const standing = { ...desk, seated: false, pose: "front" as const };
  assert.deepEqual(spriteBox(standing, still(standing, false, 0)), { h: 24, below: 25 });
  assert.deepEqual(pct(SCENE_W / 2, SCENE_H), { left: "50%", top: "100%" });
});

test("saisons à l'heure de Paris : Halloween du 24 au 31 octobre, Noël en décembre", () => {
  assert.equal(seasonOf(new Date("2026-10-23T21:59:00Z")), null); // 23 h 59 à Paris
  assert.equal(seasonOf(new Date("2026-10-23T22:00:00Z")), "halloween"); // minuit le 24 à Paris
  assert.equal(seasonOf(new Date("2026-10-31T22:59:00Z")), "halloween"); // 23 h 59 le 31 (heure d'hiver)
  assert.equal(seasonOf(new Date("2026-10-31T23:00:00Z")), null); // 1er novembre à Paris
  assert.equal(seasonOf(new Date("2026-11-30T23:00:00Z")), "noel");
  assert.equal(seasonOf(new Date("2026-12-31T22:59:00Z")), "noel");
  assert.equal(seasonOf(new Date("2026-12-31T23:00:00Z")), null);
  assert.deepEqual(parisParts(new Date("2026-07-14T10:05:00Z")), { month: 7, day: 14, hour: 12, minute: 5 });
  assert.equal(parisClock(new Date("2026-01-15T17:05:00Z")), "18 h 05");
});

test("livraison réelle : seul un run, une mission ou un workflow terminé fait imprimer", () => {
  assert.equal(isDelivery({ type: "agentic.run", runId: "r", status: "done" }), true);
  assert.equal(isDelivery({ type: "engine.run", runId: "m", status: "done" }), true);
  assert.equal(isDelivery({ type: "workflow.update", workflowId: "w", status: "done" }), true);
  assert.equal(isDelivery({ type: "agentic.run", runId: "r", status: "running" }), false);
  assert.equal(isDelivery({ type: "engine.run", runId: "m", status: "aborted" }), false);
  assert.equal(isDelivery({ type: "routine.run", routineId: "x", runId: "y", status: "done" } as never), false);
});
