import assert from "node:assert/strict";
import { test } from "node:test";
import { drawScene, type Ctx, type DrawAgent, type SceneConfig } from "./office_draw.ts";
import { person } from "./pixel_avatars.ts";

/** Faux contexte 2D : compte les rectangles et retient leurs couleurs. */
function fakeCtx(): Ctx & { rects: number; colors: Set<string>; images: number } {
  const ctx = {
    rects: 0, colors: new Set<string>(), images: 0,
    fillStyle: "" as unknown, globalAlpha: 1, globalCompositeOperation: "source-over", imageSmoothingEnabled: true,
    fillRect() { ctx.rects++; if (typeof ctx.fillStyle === "string") ctx.colors.add(ctx.fillStyle); },
    clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, rect() {}, clip() {}, save() {}, restore() {},
    createRadialGradient: () => ({ addColorStop() {} }),
    drawImage() { ctx.images++; },
  };
  return ctx as unknown as Ctx & { rects: number; colors: Set<string>; images: number };
}

const agent = (over: Partial<DrawAgent> = {}): DrawAgent => ({
  id: "claude", color: "#B8862E", sprite: (p, f) => person("claude", p, f), x: 58, y: 220, pose: "back", frame: 4, h: 18,
  chairBack: true, mug: false, hourglass: false, selected: false, dim: false, ...over,
});
const cfg = (over: Partial<SceneConfig> = {}): SceneConfig => ({
  night: false, season: null, screens: ["doc", null, null, null, null, null], occupied: [0], meetSouth: [], agents: [agent()], ...over,
});

test("jour : pièces, mobilier et personnages, sans voile du soir", () => {
  const ctx = fakeCtx();
  let layers = 0;
  drawScene(ctx, cfg(), 1000, () => { layers++; return { ctx: fakeCtx(), image: {} as CanvasImageSource }; });
  assert.ok(ctx.rects > 1000);
  assert.equal(layers, 0);
  assert.equal(ctx.imageSmoothingEnabled, false);
  assert.ok(ctx.colors.has("#c9963e"), "le haut de Claude est dessiné");
  assert.equal(ctx.globalCompositeOperation, "source-over");
});

test("soir : un voile hors écran, lumières des lampes et des écrans allumés", () => {
  const ctx = fakeCtx();
  const layer = fakeCtx();
  drawScene(ctx, cfg({ night: true }), null, () => ({ ctx: layer, image: {} as CanvasImageSource }));
  assert.equal(ctx.images, 1);
  assert.ok(layer.rects > 7);
  assert.ok(ctx.colors.has("#ffe2ad"), "suspensions allumées");
});

test("saisons, accessoires d'état, sélection et silhouette inconnue", () => {
  const plain = fakeCtx();
  drawScene(plain, cfg(), 0, () => ({ ctx: fakeCtx(), image: {} as CanvasImageSource }));
  const halloween = fakeCtx();
  drawScene(halloween, cfg({ season: "halloween" }), 0, () => ({ ctx: fakeCtx(), image: {} as CanvasImageSource }));
  assert.ok(halloween.colors.has("#e07b2a") && !plain.colors.has("#e07b2a"));
  const noel = fakeCtx();
  drawScene(noel, cfg({ season: "noel" }), null, () => ({ ctx: fakeCtx(), image: {} as CanvasImageSource }));
  assert.ok(noel.colors.has("#2f6b3a"));
  const states = fakeCtx();
  drawScene(states, cfg({
    meetSouth: [206],
    agents: [agent({ mug: true, chairBack: false, selected: true }), agent({ id: "x", hourglass: true, dim: true, y: 100 })],
  }), 900, () => ({ ctx: fakeCtx(), image: {} as CanvasImageSource }));
  assert.ok(states.colors.has("#6e4630"), "tasse de café");
  assert.ok(states.colors.has("#e6c07a"), "sablier");
  const frozen = fakeCtx();
  drawScene(frozen, cfg({ agents: [agent({ mug: true })] }), null, () => ({ ctx: fakeCtx(), image: {} as CanvasImageSource }));
  assert.ok(frozen.rects < states.rects);
});
