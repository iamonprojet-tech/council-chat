import assert from "node:assert/strict";
import { test } from "node:test";
import { rememberKnown } from "./bureau_links.ts";
import { poseAt } from "./bureau_actor.ts";
import { CHEF_SPOT, DESKS, SCENE_H, SCENE_W, assignSpots, deskSpot, isDelivery, prints, parisClock, parisParts, pct, seasonOf, spriteBounds, spriteBox, still } from "./office_scene.ts";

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

test("pose immobile : assis, frappe au clavier seulement en travail, debout sinon", () => {
  const desk = deskSpot("claude");
  assert.equal(still(desk, false, 0).frame, 3);
  assert.deepEqual([0, 260, 520, 780].map((t) => still(desk, true, t).frame), [4, 6, 7, 4], "frappe en 3 images");
  const library = deskSpot("grok");
  assert.deepEqual([0, 900, 1800].map((t) => still(library, true, t).frame), [8, 9, 8], "lecture en 2 images");
  assert.equal(still(library, false, 900).frame, 0);
  assert.equal(poseAt({ spot: library, path: null, start: 0, ms: 0 }, true, null).frame, 0, "mouvement réduit : ni lecture ni frappe");
  assert.equal(still({ ...desk, seated: false }, true, 0).frame, 0);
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
  // Run agentique piloté par une mission : il termine avant la vérification et la revue, ce n'est pas la livraison.
  assert.equal(isDelivery({ type: "agentic.run", runId: "enfant", status: "done" }, new Set(["enfant"])), false);
  assert.equal(isDelivery({ type: "agentic.run", runId: "autonome", status: "done" }, new Set(["enfant"])), true);
  assert.equal(isDelivery({ type: "engine.run", runId: "m", status: "done" }, new Set(["m"])), true, "la mission livre");
  assert.equal(isDelivery({ type: "routine.run", routineId: "x", runId: "y", status: "done" } as never), false);
});

test("imprimante : la livraison d'un autre projet n'imprime pas ; la vue « Tous » imprime toujours ; un run déjà retiré des listes actives reste connu", () => {
  const row = (id: string, projectId?: string) => ({ id, goal: "", model: "", status: "running", iterations: 0, toolCalls: 0, updatedAt: null, agentIds: [], ...(projectId ? { projectId } : {}) });
  const known = {
    agentic: [row("a-A", "A"), row("a-B", "B"), row("a-sans")],
    engine: [{ id: "m-A", goal: "", status: "executing", phase: null, agenticRunId: "enfant", updatedAt: null, agentIds: [], projectId: "A" }],
    workflows: [{ id: "w-B", title: "", status: "running", steps: [], current: 0, agentIds: [], projectIds: ["B"] }],
  };
  const retained = rememberKnown(known, { agentic: [], engine: [], workflows: [] });
  assert.deepEqual(retained, known, "les fins restent attribuées après retrait des trois listes");
  const done = (type: string, id: string) => (type === "workflow.update" ? { type, workflowId: id, status: "done" } : { type, runId: id, status: "done" }) as never;
  for (const [e, inA, inB] of [[done("agentic.run", "a-A"), true, false], [done("agentic.run", "a-B"), false, true], [done("workflow.update", "w-B"), false, true], [done("engine.run", "m-A"), true, false]] as const) {
    assert.equal(prints(e, retained, null), true, "vue Tous : imprime toujours");
    assert.equal(prints(e, retained, "A"), inA, `projet A, ${JSON.stringify(e)}`);
    assert.equal(prints(e, retained, "B"), inB, `projet B, ${JSON.stringify(e)}`);
  }
  assert.equal(prints(done("agentic.run", "a-sans"), known, "A"), false, "projet inconnu : seulement en vue Tous");
  assert.equal(prints(done("agentic.run", "a-sans"), known, null), true);
  assert.equal(prints(done("agentic.run", "enfant"), known, null), false, "run piloté : la mission livre");
  assert.equal(prints({ type: "agentic.run", runId: "a-A", status: "running" }, known, "A"), false);
});

test("attente à la porte : figures et plaques de nom ne se touchent pas pour 2 et 3 IA (enveloppe des plaques Claude/Gemini/Codex à 390 px : 64 × 24 unités)", () => {
  const keys = ["claude", "gemini", "codex"] as const;
  const boxes = (n: number) => [...assignSpots(keys.slice(0, n).map((key) => ({ key, place: "waiting" as const }))).values()].map((spot) => {
    const { below } = spriteBox(spot, still(spot, false, 0));
    return [spriteBounds(spot, 24), { x: spot.x + 8 - 32, y: spot.y + below, w: 64, h: 24 }];
  });
  const hit = (a: { x: number; y: number; w: number; h: number }, b: typeof a): boolean => a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;
  for (const n of [2, 3]) {
    const all = boxes(n);
    all.forEach((mine, i) => all.slice(i + 1).forEach((other, j) => mine.forEach((a) => other.forEach((b) => assert.ok(!hit(a, b), `${n} IA : ${i} et ${i + 1 + j} se touchent`)))));
    all.flat().forEach((b) => assert.ok(b.x >= 0 && b.x + b.w <= SCENE_W, "dans la scène"));
  }
});

test("rectangle dessiné : 18 de large, tête à y - 9, pieds conservés même assis", () => {
  assert.deepEqual(spriteBounds({ x: 104, y: 158 }, 24), { x: 103, y: 149, w: 18, h: 33 });
  assert.deepEqual(spriteBounds({ x: 100.6, y: 150.3 }, 18), { x: 100, y: 141, w: 18, h: 27 });
});
