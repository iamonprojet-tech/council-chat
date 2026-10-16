import assert from "node:assert/strict";
import { test } from "node:test";
import { ENVELOPE_COLOR, MAX_FLYING, drawEnvelope, envelopeAt, envelopePixels, launch, type Envelope } from "./bureau_envelope.ts";
import type { Ctx } from "./office_draw.ts";

const from = { x: 100, y: 100 };
const one = (to: { x: number; y: number }): Envelope => launch([], from, to, "relais", 0)[0];

test("durée = distance / 230 px/s, bornée à 0,8-2 s", () => {
  assert.equal(one({ x: 330, y: 100 }).duration, 1);
  assert.equal(one({ x: 110, y: 100 }).duration, 0.8);
  assert.equal(one({ x: 900, y: 100 }).duration, 2);
});

test("trajectoire : départ et arrivée exacts, arc de 38 px au milieu, accélération puis freinage, anneau de 0,34 s", () => {
  const e = one({ x: 330, y: 100 });
  assert.deepEqual([envelopeAt(e, 0)?.x, envelopeAt(e, 0)?.y, envelopeAt(e, 0)?.alpha], [100, 100, 0]);
  assert.equal(envelopeAt(e, 500)?.y, 62, "sommet de l'arc");
  assert.equal(envelopeAt(e, 500)?.x, 215);
  // Accélération puis freinage : premier quart plus lent que le deuxième.
  assert.ok((envelopeAt(e, 250)?.x as number) - 100 < 215 - (envelopeAt(e, 250)?.x as number));
  assert.ok(Math.abs(envelopeAt(e, 300)?.rot as number) <= 0.12);
  const ring = envelopeAt(e, 1_000);
  assert.deepEqual([ring?.x, ring?.y, ring?.ring, ring?.alpha], [330, 100, 3, 1]);
  assert.equal(envelopeAt(e, 1_339)?.ring !== null, true);
  assert.equal(envelopeAt(e, 1_340), null, "jouée : rien");
});

test("16 en vol au plus", () => {
  let list: Envelope[] = [];
  for (let i = 0; i < 20; i++) list = launch(list, from, { x: 300, y: 200 }, "debat", i);
  assert.equal(list.length, MAX_FLYING);
});

test("dessin : un appel en vol, 12 points pour l'anneau ; couleur de la sorte de lien", () => {
  const calls: string[] = [];
  const ctx = { globalAlpha: 1, fillStyle: "", save: () => calls.push("save"), restore: () => calls.push("restore"), translate: () => {}, rotate: () => {},
    drawImage: () => calls.push("image"), fillRect: () => calls.push("rect") } as unknown as Ctx;
  const e = one({ x: 330, y: 100 });
  drawEnvelope(ctx, envelopeAt(e, 300)!, {} as CanvasImageSource);
  assert.deepEqual(calls, ["save", "image", "restore"]);
  calls.length = 0;
  drawEnvelope(ctx, envelopeAt(e, 1_100)!, {} as CanvasImageSource);
  assert.equal(calls.filter((c) => c === "rect").length, 12);
  assert.equal(ctx.globalAlpha, 1);
  const fills: string[] = [];
  envelopePixels((_x, _y, _w, _h, c) => fills.push(c), "accord");
  assert.ok(fills.includes(ENVELOPE_COLOR.accord));
});
