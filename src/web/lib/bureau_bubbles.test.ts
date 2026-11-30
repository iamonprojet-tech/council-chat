import assert from "node:assert/strict";
import { test } from "node:test";
import type { LiveAction } from "./bureau_live.ts";
import type { AgentSignals } from "./bureau_signals.ts";
import type { AgentView } from "./bureau_state.ts";
import { DESKS, assignSpots, deskSpot, still } from "./office_scene.ts";
import { FADE_IN_S, FADE_OUT_S, HIDDEN_BUBBLE, LINGER_S, THINKING, bubbleBusy, bubbleFloor, bubbleText, bubbleTo, clampRect, placeBubbles, sceneContent, stepBubble, type Bubble, type BubbleContent, type Rect } from "./bureau_bubbles.ts";

const A = { text: "lit rapport.pdf", icon: "lire" as const };
const B = { text: "aucune tâche suivie", icon: null };
const anim = { instant: false };
const run = (b: Bubble, seconds: number, dt = 1 / 60): Bubble => {
  let x = b;
  for (let t = 0; t < seconds - 1e-9; t += dt) x = stepBubble(x, dt);
  return x;
};
const up = (c: BubbleContent = A): Bubble => run(bubbleTo(HIDDEN_BUBBLE, c, anim), 0.2);

test("apparition en 0,15 s, texte remplacé sur place sans nouveau fondu", () => {
  let b = bubbleTo(HIDDEN_BUBBLE, A, anim);
  assert.deepEqual([b.state, b.alpha], ["fading-in", 0]);
  assert.ok(Math.abs(stepBubble(b, FADE_IN_S / 2).alpha - 0.5) < 1e-9);
  b = stepBubble(b, FADE_IN_S);
  assert.deepEqual([b.state, bubbleBusy(b)], ["visible", false]);
  assert.deepEqual([bubbleTo(b, B, anim).state, bubbleTo(b, B, anim).alpha], ["visible", 1]);
});

test("fin d'action : attente 1,2 s, fondu 0,3 s, puis l'état suivant apparaît ; une action coupe l'attente", () => {
  let b = bubbleTo(up(), B, { instant: false, after: true });
  assert.deepEqual([b.state, b.content], ["lingering", A]);
  b = run(b, LINGER_S - 0.05);
  assert.deepEqual([b.state, b.alpha], ["lingering", 1]);
  b = run(b, 0.1 + FADE_OUT_S / 2);
  assert.ok(b.state === "fading-out" && b.alpha > 0.3 && b.alpha < 0.8, String(b.alpha));
  b = run(b, FADE_OUT_S);
  assert.deepEqual([b.content, b.state === "fading-in" || b.state === "visible"], [B, true]);
  b = bubbleTo(bubbleTo(up(), B, { instant: false, after: true }), { text: "modifie devis.md", icon: "ecrire" }, anim);
  assert.deepEqual([b.state, b.content?.text], ["visible", "modifie devis.md"]);
});

test("plus rien à dire : la bulle s'efface ; revient depuis son opacité", () => {
  const ended = { instant: false, after: true };
  assert.equal(run(bubbleTo(up(), null, ended), LINGER_S + FADE_OUT_S + 0.05), HIDDEN_BUBBLE);
  // Un état relu (pas une action) ne s'attarde pas : il s'efface tout de suite (point de contrôle 1).
  assert.deepEqual([bubbleTo(up(), null, anim).state, run(bubbleTo(up(), null, anim), FADE_OUT_S + 0.05)], ["fading-out", HIDDEN_BUBBLE]);
  const half = run(bubbleTo(up(), null, ended), LINGER_S + FADE_OUT_S / 2);
  const b = bubbleTo(half, A, anim);
  assert.equal(b.state, "fading-in");
  assert.ok(Math.abs(stepBubble(b, 0).alpha - half.alpha) < 0.02);
});

test("« … » : un, deux, trois points, 0,45 s chacun ; fixe et sans fondu en mouvement réduit", () => {
  const still = bubbleTo(HIDDEN_BUBBLE, { text: THINKING, icon: "reflechir" }, { instant: true });
  assert.deepEqual([still.state, still.alpha, bubbleText(still, true), bubbleTo(still, null, { instant: true })], ["visible", 1, THINKING, HIDDEN_BUBBLE]);
  let b = up({ text: THINKING, icon: "reflechir" });
  assert.equal(bubbleBusy(b), true);
  const seen = [bubbleText(b, false)];
  for (const dt of [0.3, 0.45, 0.45]) seen.push(bubbleText((b = run(b, dt)), false));
  assert.deepEqual(seen, [".", "..", "...", "."]);
});

test("bornage dans la scène", () => {
  assert.deepEqual(clampRect({ x: -20, y: -5, w: 40, h: 10 }, 528, 368), { x: 1, y: 1, w: 40, h: 10 });
  assert.deepEqual(clampRect({ x: 520, y: 400, w: 40, h: 10 }, 528, 368), { x: 487, y: 357, w: 40, h: 10 });
});

const hits = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
/** Invariants de toute disposition : dans la scène, au-dessus du `floor`, sur aucun obstacle ni autre bulle. */
function assertSound(asks: Array<{ w: number; h: number; x: number; floor: number }>, spots: Array<Rect | null>, obstacles: Rect[]): void {
  const shown = spots.flatMap((r, i) => (r ? [{ r, ask: asks[i] }] : []));
  shown.forEach(({ r, ask }, i) => {
    assert.ok(r.x >= 1 && r.y >= 1 && r.x + r.w <= 527 && r.y + r.h <= 367, "dans la scène");
    assert.ok(r.y + r.h <= ask.floor, "jamais sous le haut de la tête ou de l'écran");
    assert.ok(r.x <= ask.x && r.x + r.w >= ask.x, "reste au-dessus de son personnage");
    for (const o of obstacles) assert.ok(!hits(r, o), "pas sur un obstacle");
    shown.slice(i + 1).forEach((q) => assert.ok(!hits(r, q.r), "pas sur une autre bulle"));
  });
}
/** Personnage dont le haut de la tête est à `y` : tête et corps sont des obstacles pour toutes les bulles. */
const headOf = (x: number, y: number): Rect => ({ x: x - 8, y, w: 16, h: 22 });

test("placeBubbles : une, deux, trois et cinq bulles proches ne se chevauchent pas et ne coiffent aucune tête", () => {
  const b = (x: number, floor = 150) => ({ w: 60, h: 10, x, floor });
  for (const xs of [[100], [100, 120], [100, 120, 140], [100, 110, 120, 130, 140]]) {
    const asks = xs.map((x) => b(x));
    const heads = xs.map((x) => headOf(x, 150));
    const spots = placeBubbles(asks, 528, 368, heads);
    assertSound(asks, spots, heads);
    assert.ok(spots[0], "la première bulle a toujours sa place");
    assert.deepEqual(placeBubbles(asks, 528, 368, heads), spots, "stable d'une image à l'autre");
  }
  // Seule : exactement à sa place d'origine, centrée au-dessus de son personnage.
  assert.deepEqual(placeBubbles([b(100)], 528, 368, [headOf(100, 150)]), [{ x: 70, y: 150 - 13.3, w: 60, h: 10 }]);
});

test("placeBubbles : au bord de la scène la bulle est bornée ; sans place, elle disparaît plutôt que de coiffer une tête", () => {
  const left = { w: 60, h: 10, x: 4, floor: 150 }, right = { w: 60, h: 10, x: 526, floor: 150 };
  const spots = placeBubbles([left, right], 528, 368, []);
  assertSound([left, right], spots, []);
  assert.ok(spots[0] && spots[1]);
  // Haut de la scène : pas la place d'une bulle au-dessus de la tête.
  assert.deepEqual(placeBubbles([{ w: 60, h: 10, x: 100, floor: 8 }], 528, 368, []), [null]);
  // Un mur d'obstacles sur toute la largeur et sur deux hauteurs de bulle : rien n'est posé.
  assert.deepEqual(placeBubbles([{ w: 60, h: 10, x: 100, floor: 150 }], 528, 368, [{ x: 0, y: 100, w: 528, h: 60 }]), [null]);
});

test("placeBubbles : les plaques sont des obstacles fixes, la bulle monte au-dessus", () => {
  const plate = { x: 70, y: 140, w: 60, h: 8 };
  const [r] = placeBubbles([{ w: 60, h: 10, x: 100, floor: 150 }], 528, 368, [plate]);
  assert.ok(r && !hits(r, plate) && r.y + r.h <= 150);
});

const view = (over: Partial<AgentView>): AgentView => ({ key: "claude", look: "claude", name: "Claude", connectorId: "claude", status: "working", place: "desk", bubble: "écrit", line: "", tasks: [], resumeAt: null, stale: false, ...over } as AgentView);
const live = (verb: LiveAction["verb"], object?: string): LiveAction => ({ verb, source: "tool", run: "r", at: 0, ...(object ? { object } : {}) });
const sig = (over: Partial<AgentSignals>): AgentSignals => ({ screen: null, glyph: null, cheer: null, halted: [], ...over });

test("sceneContent : un état inconnu ou au repos n'affiche rien (pas de texte creux)", () => {
  assert.equal(sceneContent(view({ status: "unknown", bubble: "état inconnu" }), undefined, undefined), null);
  assert.equal(sceneContent(view({ status: "idle", bubble: "au repos" }), undefined, undefined), null);
  assert.deepEqual(sceneContent(view({}), undefined, undefined), { text: "écrit", icon: null });
});

test("sceneContent : fin d'action « a terminé, à relire » ; « livré » et garde-fou gardent leur priorité", () => {
  assert.deepEqual(sceneContent(view({}), live("termine"), undefined), { text: "a terminé, à relire", icon: "livrer" });
  assert.deepEqual(sceneContent(view({}), live("termine"), sig({ cheer: 5 })), { text: "livré", icon: "livrer" });
  assert.deepEqual(sceneContent(view({}), live("termine"), undefined, false, 2), { text: "suit 2 sous-agents", icon: "attendre" }, "réponse finie, sous-agents encore au travail");
  assert.deepEqual(sceneContent(view({}), live("termine"), undefined, false, 1), { text: "suit 1 sous-agent", icon: "attendre" });
  assert.equal(sceneContent(view({}), live("lire", "devis.pdf"), sig({ glyph: "arret" }))?.text, "garde-fou : travail arrêté");
});

test("sceneContent : plusieurs IA attendent un accord, chaque bulle porte le nom de son IA ; une seule, sans nom", () => {
  const a = view({ name: "Gemini", key: "gemini" });
  assert.equal(sceneContent(a, live("feuvert"), undefined, false)?.text, "attend votre feu vert");
  assert.equal(sceneContent(a, live("feuvert"), undefined, true)?.text, "Gemini attend votre feu vert");
  assert.equal(sceneContent(a, live("question"), undefined, true)?.text, "Gemini a une question pour vous");
  assert.equal(sceneContent(view({ status: "waiting", bubble: "attend votre accord" }), undefined, undefined, true)?.text, "Claude attend votre accord");
  // Une action ordinaire ne prend jamais le nom, même quand d'autres IA attendent.
  assert.equal(sceneContent(a, live("lire", "a.md"), undefined, true)?.text, "lit a.md");
});

test("bulle : seule une action finie s'attarde ; une attente ou un état relu s'efface ou se remplace tout de suite", () => {
  const ended = { instant: false, after: true };
  const WAIT: BubbleContent = { text: "attend votre feu vert", icon: "attendre" };
  const STATE: BubbleContent = { text: "répond", icon: null };
  // L'accord est donné : « attend votre feu vert » ne survit pas, la bulle s'efface tout de suite.
  assert.equal(bubbleTo(up(WAIT), null, ended).state, "fading-out");
  assert.equal(bubbleTo(up(STATE), null, ended).state, "fading-out");
  assert.equal(bubbleTo(up(A), null, ended).state, "lingering");
  // Nouveau contenu : l'état relu est remplacé sur place, sans attendre 1,2 s derrière une attente périmée.
  const next = bubbleTo(up(WAIT), A, ended);
  assert.deepEqual([next.state, next.content, next.next], ["visible", A, null]);
  const kept = bubbleTo(up(A), B, ended);
  assert.deepEqual([kept.state, kept.content, kept.next], ["lingering", A, B]);
});

test("au poste, la bulle se pose au-dessus de l'écran ; ailleurs, au-dessus de la tête (point de contrôle 1)", () => {
  for (const key of ["claude", "kimi"] as const) {
    const s = deskSpot(key);
    assert.equal(bubbleFloor(s, still(s, true, 0)), DESKS[s.desk as number][1] - 9);
  }
  const walking = { x: 100, y: 150, pose: "front", frame: 1, seated: false, walking: true } as const;
  assert.equal(bubbleFloor(deskSpot("claude"), walking), 141);
});

test("porte : la bulle reste au-dessus du sprite dessiné 9 unités plus haut", () => {
  const s = assignSpots([{ key: "claude", place: "waiting" }]).get("claude")!;
  const p = still(s, false, 0);
  const [bubble] = placeBubbles([{ x: p.x + 8, floor: bubbleFloor(s, p), w: 80, h: 12 }], 528, 368, []);
  assert.ok(bubble);
  assert.ok(bubble.y + bubble.h < p.y - 9, "ne couvre jamais le sommet réel de la tête");
});
