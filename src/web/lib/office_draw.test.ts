import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { drawScene, pixelScale, sceneCache, sceneFps, type Ctx, type DrawAgent, type SceneCache, type SceneConfig } from "./office_draw.ts";
import { person } from "./pixel_avatars.ts";

/**
 * Faux contexte 2D qui journalise chaque appel de dessin avec l'état du contexte. Un calque recopié
 * par `drawImage` est déplié dans le journal : deux rendus au journal identique donnent la même image.
 */
class Fake {
  ops: string[] = [];
  calls = 0;
  fillStyle: unknown = "#000";
  globalAlpha = 1;
  globalCompositeOperation = "source-over";
  imageSmoothingEnabled = true;
  private path: string[] = [];
  private clips: string[] = [];
  private saved: string[][] = [];
  readonly w: number;
  readonly h: number;
  constructor(w = 528, h = 368) { this.w = w; this.h = h; }
  private state(): string {
    const f = this.fillStyle as string | { desc: string };
    return `${typeof f === "string" ? f : f.desc}|${this.globalAlpha}|${this.globalCompositeOperation}|${this.clips.join("+")}`;
  }
  private full(x: number, y: number, w: number, h: number): boolean {
    return x <= 0 && y <= 0 && x + w >= this.w && y + h >= this.h && this.clips.length === 0 && this.globalCompositeOperation === "source-over";
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.calls++;
    // Un aplat opaque qui couvre tout efface ce qui était dessous.
    if (this.full(x, y, w, h) && this.globalAlpha === 1 && /^#/.test(String(this.fillStyle))) this.ops = [];
    this.ops.push(`R${x},${y},${w},${h}|${this.state()}`);
  }
  clearRect(x: number, y: number, w: number, h: number): void {
    this.calls++;
    if (this.full(x, y, w, h)) this.ops = [];
    this.ops.push(`C${x},${y},${w},${h}`);
  }
  beginPath(): void { this.path = []; }
  rect(x: number, y: number, w: number, h: number): void { this.path.push(`${x},${y},${w},${h}`); }
  moveTo(x: number, y: number): void { this.path.push(`m${x},${y}`); }
  lineTo(x: number, y: number): void { this.path.push(`l${x},${y}`); }
  closePath(): void {}
  fill(): void { this.calls++; this.ops.push(`F${this.path.join(" ")}|${this.state()}`); }
  clip(): void { this.clips.push(this.path.join(" ")); }
  save(): void { this.saved.push([...this.clips]); }
  restore(): void { this.clips = this.saved.pop() ?? []; }
  createRadialGradient(...a: number[]): { desc: string; addColorStop: (o: number, c: string) => void } {
    const g = { desc: `G${a.join(",")}`, addColorStop: (o: number, c: string) => { g.desc += `;${o}:${c}`; } };
    return g;
  }
  drawImage(img: Fake, ...a: number[]): void {
    this.calls++;
    // Une tuile de l'atlas (forme à 9 arguments) : source et destination suffisent, l'atlas ne change jamais.
    if (a.length === 8) { this.ops.push(`T${a.join(",")}`); return; }
    this.ops.push(`I${a[0]},${a[1]}|${this.globalAlpha}|${this.globalCompositeOperation}|${this.clips.join("+")}[${img.ops.join(";")}]`);
  }
}

const cache = (): SceneCache => sceneCache((w, h) => { const f = new Fake(w, h); return { ctx: f as unknown as Ctx, image: f as unknown as CanvasImageSource }; });

/** Une image ; renvoie le journal déplié de ce qu'elle a dessiné (vide si elle n'a rien redessiné). */
function frame(main: Fake, c: SceneCache, cfg: SceneConfig, t: number | null): string {
  const from = main.ops.length;
  drawScene(main as unknown as Ctx, cfg, t, c);
  return main.ops.slice(from).join("\n");
}

const agent = (over: Partial<DrawAgent> = {}): DrawAgent => ({
  id: "claude", color: "#B8862E", sprite: (p, f) => person("claude", p, f), x: 58, y: 220, pose: "back", frame: 4, h: 18,
  chairBack: true, mug: false, hourglass: false, selected: false, dim: false, ...over,
});
/** Heure de Paris figée (le moment du jour vient de l'horloge) : 13 h, 23 h, 8 h 20 et 19 h le 16 octobre ; Halloween la nuit. */
const DAY = "2026-10-16T13:00:00+02:00", NIGHT = "2026-10-16T23:00:00+02:00", DAWN = "2026-10-16T08:20:00+02:00", DUSK = "2026-10-16T19:00:00+02:00";
const HALLOWEEN_NIGHT = "2026-10-28T22:00:00+01:00";
const at = (t: TestContext, iso: string): void => t.mock.timers.enable({ apis: ["Date"], now: Date.parse(iso) });
const cfg = (over: Partial<SceneConfig> = {}): SceneConfig => ({
  season: null, screens: ["doc", null, null, null, null, null], occupied: [0], meetSouth: [], printing: null, agents: [agent()], ...over,
});
/** Le scénario du labo : deux IA au travail, une à votre porte, une en pause café, une en réunion, vous. */
const lab = (over: Partial<SceneConfig> = {}): SceneConfig => cfg({
  screens: ["doc", null, null, "doc", null, null], occupied: [0, 2, 3], meetSouth: [236],
  agents: [
    agent(),
    agent({ id: "codex", color: "#4F6D8F", sprite: (p, f) => person("codex", p, f), x: 278, frame: 3 }),
    agent({ id: "kimi", color: "#8E4F7C", sprite: (p, f) => person("kimi", p, f), x: 58, y: 296 }),
    agent({ id: "gemini", color: "#2F8077", sprite: (p, f) => person("gemini", p, f), x: 104, y: 158, pose: "front", frame: 0, h: 24, chairBack: false, hourglass: true }),
    agent({ id: "deepseek", color: "#5560A8", sprite: (p, f) => person("deepseek", p, f), x: 412, y: 82, pose: "front", frame: 3, h: 16, chairBack: false, mug: true }),
    agent({ id: "grok", color: "#55555F", sprite: (p, f) => person("grok", p, f), x: 236, y: 104, frame: 3 }),
    agent({ id: "vous:{}", color: "#C4714F", sprite: (p, f) => person("locale", p, f), x: 64, y: 62, pose: "front", frame: 3, h: 15, chairBack: false }),
  ],
  ...over,
});

test("jour : pièces, mobilier et personnages, ni voile, ni lueur, ni dégradé", (t) => {
  at(t, DAY);
  const main = new Fake();
  const c = cache();
  const out = frame(main, c, cfg(), 1000);
  assert.ok((out.match(/[RT]-?\d/g) ?? []).length > 1000, "carte du bureau : tuiles et rectangles");
  assert.equal(c.veil, null);
  assert.ok(!out.includes("G") && !out.includes("#ffe2ad"), "lampes éteintes, aucun dégradé");
  assert.ok(!out.includes("|soft-light|") && !out.includes("|lighter|"));
  assert.equal(main.imageSmoothingEnabled, false);
  assert.match(out, /#C9963E/, "le haut de Claude est dessiné");
  assert.equal(main.globalCompositeOperation, "source-over");
});

test("nuit, aube, crépuscule : voile propre au moment, percé et éclairé d'anneaux quantifiés, sans dégradé", (t) => {
  for (const [iso, veil] of [[NIGHT, "rgba(16,14,28,0.6)"], [DAWN, "rgba(120,70,90,0.18)"], [DUSK, "rgba(60,30,70,0.38)"]] as const) {
    at(t, iso);
    const c = cache();
    const out = frame(new Fake(), c, cfg(), null);
    const v = (c.veil?.layer.ctx as unknown as Fake).ops.join("\n");
    assert.ok(out.includes(veil), `voile recopié (${iso})`);
    assert.ok((v.match(/rgba\(0,0,0,0\.16\)\|1\|destination-out/g) ?? []).length >= 6 * 10, "trouées en 6 anneaux par source");
    assert.ok(!out.includes("G"), "aucun dégradé : chaque anneau a une seule opacité");
    assert.ok(!out.includes("|lighter|"), "aucune addition de lumière : un sol éclairé n'est jamais plus clair que le jour");
    assert.ok(out.includes("#ffe2ad"), "suspensions allumées");
    t.mock.timers.reset();
  }
});

test("calque lumière : refait au changement de moment seulement, pas à chaque image ni à chaque tranche identique", (t) => {
  at(t, NIGHT);
  const c = cache();
  const main = new Fake();
  frame(main, c, lab({ season: "noel" }), 1000);
  const veil = c.veil?.layer.ctx as unknown as Fake;
  const calls = veil.calls;
  frame(main, c, lab({ season: "noel" }), 1700);
  t.mock.timers.setTime(Date.parse(NIGHT) + 15 * 60_000);
  frame(main, c, lab({ season: "noel" }), 2400);
  assert.equal(veil.calls, calls, "même moment : calque gardé");
  t.mock.timers.setTime(Date.parse("2026-10-17T08:15:00+02:00"));
  frame(main, c, lab({ season: "noel" }), 3100);
  assert.ok(veil.calls > calls, "l'aube arrive : calque refait");
});

test("lanternes d'Halloween : allumées hors du jour, leur lueur scintille ; figées sans animation ; éteintes le jour, sans image", (t) => {
  at(t, HALLOWEEN_NIGHT);
  const glow = (out: string): string[] => out.split("\n").filter((o) => o.includes("rgba(255,150,60,0.08)"));
  const seen = new Set<string>();
  for (let ms = 0; ms < 3_000; ms += 83) seen.add(glow(frame(new Fake(), cache(), cfg({ season: "halloween" }), ms)).join());
  assert.ok(seen.size > 1, "l'intensité change avec le temps");
  assert.ok(glow(frame(new Fake(), cache(), cfg({ season: "halloween" }), null)).length >= 4, "mouvement réduit : lueur fixe");
  t.mock.timers.setTime(Date.parse("2026-10-28T13:00:00+01:00"));
  const main = new Fake();
  const c = cache();
  assert.equal(glow(frame(main, c, cfg({ season: "halloween", screens: [null, null, null, null, null, null] }), 1000)).length, 0);
  assert.equal(frame(main, c, cfg({ season: "halloween", screens: [null, null, null, null, null, null] }), 1500), "", "le jour, rien ne scintille : aucune image");
});

test("saisons, accessoires d'état, sélection et silhouette inconnue", (t) => {
  at(t, DAY);
  const draw = (over: Partial<SceneConfig>, t: number | null): string => frame(new Fake(), cache(), cfg(over), t);
  assert.ok(draw({ season: "halloween" }, 0).includes("#e07b2a") && !draw({}, 0).includes("#e07b2a"));
  assert.ok(draw({ season: "noel" }, null).includes("#2f6b3a"));
  const states = draw({ meetSouth: [206], agents: [agent({ mug: true, chairBack: false, selected: true }), agent({ id: "x", hourglass: true, dim: true, y: 100 })] }, 900);
  assert.ok(states.includes("#6e4630"), "tasse de café");
  assert.ok(states.includes("#e6c07a"), "sablier");
  assert.ok(states.includes("|0.45|"), "silhouette estompée");
  const mug = { agents: [agent({ mug: true })] };
  assert.ok(!draw(mug, null).includes("rgba(255,255,255,.8)") && draw(mug, 900).includes("rgba(255,255,255,.8)"), "vapeur seulement animée");
});

test("le cache ne change jamais l'image : chaque image égale un rendu sans cache", (t) => {
  at(t, DAY);
  const steps: Array<[SceneConfig, number | null, string?]> = [
    [lab(), 1000], [lab(), 1000], [lab(), 1100], [lab(), 1300], [lab(), 1900],
    [lab({ screens: [null, null, null, "doc", null, null] }), 1950], [lab({ screens: [null, null, null, "doc", null, null], occupied: [2, 3] }), 2000],
    [lab({ screens: [null, null, null, "doc", null, null], occupied: [2, 3], meetSouth: [] }), 2000],
    [lab(), 2100, NIGHT], [lab(), 2600, NIGHT], [lab({ season: "halloween" }), 2700, HALLOWEEN_NIGHT], [lab({ season: "halloween" }), 3300, HALLOWEEN_NIGHT],
    [lab(), 2800, DUSK], [lab(), 2900, DAY],
    [lab({ season: "noel" }), 3000], [lab({ season: "noel" }), 3600], [lab({ season: "noel" }), 3700],
    [lab({ agents: lab().agents.map((a, i) => (i === 0 ? { ...a, selected: true } : i === 1 ? { ...a, dim: true } : a)) }), 4000],
    [lab({ agents: lab().agents.map((a) => (a.id === "codex" ? { ...a, selected: true } : a)) }), 4000],
    [lab({ agents: lab().agents.map((a) => (a.id.startsWith("vous") ? { ...a, id: "vous:{\"hair\":2}", sprite: (p, f) => person("kimi", p, f) } : a)) }), 4000],
    [lab({ agents: lab().agents.map((a) => (a.id === "kimi" ? { ...a, x: 120.4, y: 262, pose: "front", frame: 1, h: 24, chairBack: false } : a)) }), 4030],
    [lab(), null], [lab(), null], [lab(), null, NIGHT], [lab({ season: "halloween" }), null, HALLOWEEN_NIGHT],
  ];
  const main = new Fake();
  const c = cache();
  let shown = "";
  for (const [i, [config, ms, iso]] of steps.entries()) {
    t.mock.timers.setTime(Date.parse(iso ?? DAY));
    const got = frame(main, c, config, ms);
    if (got) shown = got;
    assert.equal(shown, frame(new Fake(), cache(), config, ms), `image ${i}`);
  }
});

test("par image : au plus 300 appels de dessin, fond pré-rendu une seule fois, rien si rien ne change", (t) => {
  at(t, DAY);
  const main = new Fake();
  const c = cache();
  frame(main, c, lab(), 1000);
  const bg = c.bg?.layer.ctx as unknown as Fake;
  assert.ok(bg.calls > 1000, `fond : ${bg.calls} tuiles et rectangles`);
  const unknown = lab({ agents: lab().agents.map((a) => ({ ...a, dim: true })) });
  for (const [config, ms, iso] of [[lab(), 1300, DAY], [unknown, 1350, DAY], [lab(), 1400, NIGHT], [lab({ season: "halloween" }), 1450, HALLOWEEN_NIGHT], [lab({ season: "noel" }), 2000, DAY]] as const) {
    t.mock.timers.setTime(Date.parse(iso));
    const before = main.calls;
    frame(main, c, config, ms);
    assert.ok(main.calls - before <= 300, `${main.calls - before} appels`);
  }
  const before = main.calls;
  const bgBefore = bg.calls;
  frame(main, c, lab({ season: "noel" }), 2000);
  frame(main, c, lab({ season: "noel" }), 2010);
  assert.equal(main.calls, before, "même image : rien n'est redessiné");
  frame(main, c, lab({ season: "noel" }), 2500);
  assert.ok(main.calls > before, "la guirlande change : nouvelle image");
  assert.equal(bg.calls, bgBefore, "le fond n'est pas redessiné pour une guirlande");
});

test("imprimante : une feuille seulement après une livraison réelle, figée en mouvement réduit ; horloge à l'heure de Paris", (t) => {
  const draw = (over: Partial<SceneConfig>, time: number | null): string => frame(new Fake(), cache(), cfg(over), time);
  const sheet = "R336,241,16,";
  assert.ok(!draw({}, 1000).includes(sheet), "aucune livraison : imprimante immobile");
  assert.ok(draw({ printing: 1000 }, 1000).includes(`${sheet}2|`), "livraison : la feuille commence à sortir");
  assert.ok(!draw({ printing: 1000 }, null).includes(sheet), "mouvement réduit : imprimante figée");
  // Une seule feuille par livraison, depuis son début : elle avance, puis reste sortie.
  assert.deepEqual([1000, 1400, 1800, 2200, 3300].map((t) => draw({ printing: 1000 }, t).includes(`${sheet}${2 + Math.min(3, Math.floor((t - 1000) / 400)) * 2}|`)), [true, true, true, true, true]);
  assert.ok(draw({ printing: 5000 }, 5000).includes(`${sheet}2|`), "nouvelle livraison : nouvelle feuille");
  const main = new Fake();
  const c = cache();
  frame(main, c, cfg({ printing: 1000 }), 1000);
  assert.notEqual(frame(main, c, cfg({ printing: 1000 }), 1250), "", "le voyant clignote");
  // 14 h 05 puis 14 h 06 à Paris (12 h UTC le 16 octobre) : l'aiguille bouge, rien d'autre à redessiner.
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 9, 16, 12, 5) });
  const clock = new Fake();
  const cc = cache();
  const first = frame(clock, cc, cfg(), null);
  assert.equal(frame(clock, cc, cfg(), null), "", "même minute : rien n'est redessiné");
  t.mock.timers.tick(60_000);
  const next = frame(clock, cc, cfg(), null);
  assert.ok(first.includes("I108,10") && next !== "" && next !== first, "nouvelle minute : aiguilles déplacées");
});

test("cadence : 30 images/s en marche, 12 pour la micro-vie, 0 sinon ; échelle entière à partir de 2", () => {
  assert.equal(sceneFps(false, true, true), 30);
  assert.equal(sceneFps(false, false, true), 12);
  assert.equal(sceneFps(false, false, false), 0);
  assert.equal(sceneFps(true, true, true), 0);
  assert.deepEqual([1, 1.25, 1.99, 2, 2.625, 3].map(pixelScale), [1, 1, 1, 2, 2, 3]);
});
