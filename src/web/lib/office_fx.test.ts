import assert from "node:assert/strict";
import { test } from "node:test";
import { CHEER_MS, confetti, drawGlyph, halo, type Glyph } from "./office_fx.ts";
import type { Ctx } from "./office_draw.ts";

/** Journal des rectangles dessinés par un glyphe. */
function glyph(g: Glyph, t: number | null): string {
  const ops: string[] = [];
  const ctx = { fillStyle: "", fillRect(x: number, y: number, w: number, h: number) { ops.push(`${x},${y},${w},${h},${this.fillStyle}`); } };
  drawGlyph(ctx as unknown as Ctx, g, 100, 50, t);
  return ops.join(";");
}

test("halo qui respire : période 1,2 s, opacité 0,18 → 0,45, échelle 0,95 → 1,10 ; figé hors du temps", () => {
  const xs = Array.from({ length: 121 }, (_, i) => halo(i * 10));
  assert.ok(Math.abs(halo(0).alpha - halo(1200).alpha) < 1e-9 && Math.abs(halo(300).alpha - halo(1500).alpha) < 1e-9);
  assert.ok(Math.min(...xs.map((h) => h.alpha)) >= 0.18 - 1e-9 && Math.max(...xs.map((h) => h.alpha)) <= 0.45 + 1e-9);
  assert.ok(Math.min(...xs.map((h) => h.scale)) >= 0.95 - 1e-9 && Math.max(...xs.map((h) => h.scale)) <= 1.1 + 1e-9);
  assert.deepEqual(halo(null), halo(null));
});

test("« ! » de l'attente : clignote toutes les 0,4 s ; figé, toujours visible", () => {
  assert.ok(glyph("attente", 0) !== "" && glyph("attente", 450) === "" && glyph("attente", 850) !== "");
  assert.ok(glyph("attente", null) !== "" && glyph("attente", null) === glyph("attente", 0));
});

test("aucun glyphe ne change plus de 6 fois par seconde (aucun clignotement au-delà de 3 Hz)", () => {
  for (const g of ["attente", "freine", "arret", "rangement", "etincelle"] as const) {
    let changes = 0, prev = glyph(g, 0);
    for (let t = 5; t <= 2000; t += 5) { const cur = glyph(g, t); if (cur !== prev) changes++; prev = cur; }
    assert.ok(changes <= 12, `${g} : ${changes} changements en 2 s`);
    assert.ok(glyph(g, null) !== "", `${g} figé reste visible`);
  }
});

test("acclamation : 14 confettis tirés d'une graine, qui retombent puis disparaissent à 1,6 s", () => {
  assert.equal(confetti(7, 0).length, 14);
  assert.deepEqual(confetti(7, 500), confetti(7, 500));
  assert.notDeepEqual(confetti(7, 500), confetti(8, 500));
  const a = confetti(7, 800), b = confetti(7, 1200);
  assert.ok(b.every((p, i) => p.y - a[i].y > -1), "la gravité les ramène vers le bas");
  assert.ok(confetti(7, 1500).every((p) => p.alpha < 1));
  assert.equal(confetti(7, CHEER_MS).length, 0);
});
