import assert from "node:assert/strict";
import { test } from "node:test";
import { DESKS, deskSpot, still } from "./office_scene.ts";
import { FADE_IN_S, FADE_OUT_S, HIDDEN_BUBBLE, LINGER_S, THINKING, bubbleBusy, bubbleFloor, bubbleText, bubbleTo, clampRect, resolveBubbleOverlaps, stepBubble, type Bubble, type BubbleContent, type Rect } from "./bureau_bubbles.ts";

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

test("bornage dans la scène ; anti-chevauchement : la plus basse reste, les autres montent ; stable", () => {
  assert.deepEqual(clampRect({ x: -20, y: -5, w: 40, h: 10 }, 528, 368), { x: 1, y: 1, w: 40, h: 10 });
  assert.deepEqual(clampRect({ x: 520, y: 400, w: 40, h: 10 }, 528, 368), { x: 487, y: 357, w: 40, h: 10 });
  const overlaps = (rs: Rect[], lifts: number[]): number => {
    const at = rs.map((r, i) => ({ ...r, y: r.y - lifts[i] }));
    let n = 0;
    at.forEach((a, i) => at.slice(i + 1).forEach((b) => { if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) n++; }));
    return n;
  };
  const rs = [{ x: 10, y: 50, w: 60, h: 10 }, { x: 40, y: 55, w: 60, h: 10 }, { x: 200, y: 50, w: 30, h: 10 }];
  assert.deepEqual(resolveBubbleOverlaps(rs), [7, 0, 0]);
  assert.deepEqual(resolveBubbleOverlaps(rs), resolveBubbleOverlaps(rs));
  assert.deepEqual(resolveBubbleOverlaps([rs[0]]), [0]);
  const pile = Array.from({ length: 7 }, (_, i) => ({ x: 100 + i, y: 200, w: 50, h: 9 }));
  assert.equal(overlaps(pile, resolveBubbleOverlaps(pile)), 0);
  // Rangée du haut : les bulles ne sortent pas de la scène, elles descendent au lieu de monter.
  const top = Array.from({ length: 4 }, (_, i) => ({ x: 100 + i * 5, y: 3, w: 50, h: 9 }));
  const lifts = resolveBubbleOverlaps(top);
  assert.deepEqual([overlaps(top, lifts), top.every((r, i) => r.y - lifts[i] >= 1)], [0, true]);
});

test("au poste, la bulle se pose au-dessus de l'écran ; ailleurs, au-dessus de la tête (point de contrôle 1)", () => {
  for (const key of ["claude", "kimi"] as const) {
    const s = deskSpot(key);
    assert.equal(bubbleFloor(s, still(s, true, 0)), DESKS[s.desk as number][1] - 9);
  }
  const walking = { x: 100, y: 150, pose: "front", frame: 1, seated: false, walking: true } as const;
  assert.equal(bubbleFloor(deskSpot("claude"), walking), 150);
});

test("anti-chevauchement : les plaques de nom sont des obstacles fixes", () => {
  const plate = { x: 100, y: 120, w: 30, h: 8 };
  const bubble = { x: 95, y: 115, w: 60, h: 10 };
  // La bulle monte au-dessus de la plaque, qui ne bouge pas.
  assert.deepEqual(resolveBubbleOverlaps([bubble], 2, 1, [plate]), [bubble.y - (plate.y - bubble.h - 2)]);
  assert.deepEqual(resolveBubbleOverlaps([bubble], 2, 1, []), [0]);
  // Sans place au-dessus, elle descend sous la plaque.
  assert.deepEqual(resolveBubbleOverlaps([{ ...bubble, y: 5 }], 2, 1, [{ ...plate, y: 6 }]), [5 - (6 + 8 + 2)]);
});
