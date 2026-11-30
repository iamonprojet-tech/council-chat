import assert from "node:assert/strict";
import { test } from "node:test";
import { drawScene, pixelScale, sceneCache, sceneFps, type Ctx, type DrawAgent, type SceneCache, type SceneConfig } from "./office_draw.ts";
import { sprite } from "./pixel_composer.ts";
import { DEFAULT_AVATAR, avatarFigure } from "./user_avatar.ts";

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
  translate(x: number, y: number): void { this.ops.push(`T${x},${y}`); }
  rotate(): void {}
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
  id: "claude", color: "#B8862E", sprite: (p, f) => sprite("claude", p, f), x: 58, y: 220, pose: "back", frame: 4, h: 18,
  chairBack: true, mug: false, hourglass: false, selected: false, dim: false, ...over,
});
const cfg = (over: Partial<SceneConfig> = {}): SceneConfig => ({
  night: false, season: null, screens: ["doc", null, null, null, null, null], occupied: [0], meetSouth: [], printing: null, agents: [agent()], ...over,
});
/** Le scénario du labo : deux IA au travail, une à votre porte, une en pause café, une en réunion, vous. */
const lab = (over: Partial<SceneConfig> = {}): SceneConfig => cfg({
  screens: ["doc", null, null, "doc", null, null], occupied: [0, 2, 3], meetSouth: [236],
  agents: [
    agent(),
    agent({ id: "codex", color: "#4F6D8F", sprite: (p, f) => sprite("codex", p, f), x: 278, frame: 3 }),
    agent({ id: "kimi", color: "#8E4F7C", sprite: (p, f) => sprite("kimi", p, f), x: 58, y: 296 }),
    agent({ id: "gemini", color: "#2F8077", sprite: (p, f) => sprite("gemini", p, f), x: 104, y: 158, pose: "front", frame: 0, h: 24, chairBack: false, hourglass: true }),
    agent({ id: "deepseek", color: "#5560A8", sprite: (p, f) => sprite("deepseek", p, f), x: 412, y: 82, pose: "front", frame: 3, h: 16, chairBack: false, mug: true }),
    agent({ id: "grok", color: "#55555F", sprite: (p, f) => sprite("grok", p, f), x: 236, y: 104, frame: 3 }),
    agent({ id: "vous:{}", color: "#C4714F", sprite: (p, f) => avatarFigure(DEFAULT_AVATAR, p, f), x: 64, y: 62, pose: "front", frame: 3, h: 15, chairBack: false }),
  ],
  ...over,
});

test("jour : pièces, mobilier et personnages, sans voile du soir", () => {
  const main = new Fake();
  const c = cache();
  const out = frame(main, c, cfg(), 1000);
  assert.ok((out.match(/[RT]-?\d/g) ?? []).length > 1000, "carte du bureau : tuiles et rectangles");
  assert.equal(c.veil, null);
  assert.equal(main.imageSmoothingEnabled, false);
  assert.match(out, /#c9963e/i, "le haut de Claude est dessiné");
  assert.equal(main.globalCompositeOperation, "source-over");
});

test("soir : un voile hors écran, lumières des lampes et des écrans allumés", () => {
  const c = cache();
  const out = frame(new Fake(), c, cfg({ night: true }), null);
  assert.ok(c.veil !== null && (c.veil.layer.ctx as unknown as Fake).ops.length > 7);
  assert.ok(out.includes("rgba(16,14,28,0.7)"), "voile recopié");
  assert.ok(out.includes("#ffe2ad"), "suspensions allumées");
});

test("saisons, accessoires d'état, sélection et silhouette inconnue", () => {
  const draw = (over: Partial<SceneConfig>, t: number | null): string => frame(new Fake(), cache(), cfg(over), t);
  assert.ok(draw({ season: "halloween" }, 0).includes("#e07b2a") && !draw({}, 0).includes("#e07b2a"));
  assert.ok(draw({ season: "noel" }, null).includes("#2f6b3a"));
  const states = draw({ meetSouth: [206], agents: [agent({ mug: true, chairBack: false, selected: true }), agent({ id: "x", hourglass: true, dim: true, y: 100 })] }, 900);
  assert.ok(states.includes("#6e4630"), "tasse de café");
  assert.ok(states.includes("#e6c07a"), "sablier");
  assert.ok(states.includes("|0.45|"), "silhouette estompée");
  // L'anneau de sélection est dans le DOM (`.v2-oring`) : aucune image de plus sur la toile.
  assert.ok(!states.includes("\nI52,212|"), "pas d'anneau sur la toile");
  const mug = { agents: [agent({ mug: true })] };
  assert.ok(!draw(mug, null).includes("rgba(255,255,255,.8)") && draw(mug, 900).includes("rgba(255,255,255,.8)"), "vapeur seulement animée");
});

test("le cache ne change jamais l'image : chaque image égale un rendu sans cache", () => {
  const steps: Array<[SceneConfig, number | null]> = [
    [lab(), 1000], [lab(), 1000], [lab(), 1100], [lab(), 1300], [lab(), 1900],
    [lab({ screens: [null, null, null, "doc", null, null] }), 1950], [lab({ screens: [null, null, null, "doc", null, null], occupied: [2, 3] }), 2000],
    [lab({ screens: [null, null, null, "doc", null, null], occupied: [2, 3], meetSouth: [] }), 2000],
    [lab({ night: true }), 2100], [lab({ night: true }), 2600], [lab({ night: true, season: "halloween" }), 2700],
    [lab({ season: "noel" }), 3000], [lab({ season: "noel" }), 3600], [lab({ season: "noel" }), 3700],
    [lab({ agents: lab().agents.map((a, i) => (i === 0 ? { ...a, selected: true } : i === 1 ? { ...a, dim: true } : a)) }), 4000],
    [lab({ agents: lab().agents.map((a) => (a.id === "codex" ? { ...a, selected: true } : a)) }), 4000],
    [lab({ agents: lab().agents.map((a) => (a.id.startsWith("vous") ? { ...a, id: "vous:{\"hair\":2}", sprite: (p, f) => avatarFigure({ ...DEFAULT_AVATAR, hair: 2 }, p, f) } : a)) }), 4000],
    [lab({ agents: lab().agents.map((a) => (a.id === "kimi" ? { ...a, x: 120.4, y: 262, pose: "front", frame: 1, h: 24, chairBack: false } : a)) }), 4030],
    [lab(), null], [lab(), null], [lab({ night: true }), null],
  ];
  const main = new Fake();
  const c = cache();
  let shown = "";
  for (const [i, [config, t]] of steps.entries()) {
    const got = frame(main, c, config, t);
    if (got) shown = got;
    assert.equal(shown, frame(new Fake(), cache(), config, t), `image ${i}`);
  }
});

test("par image : au plus 300 appels de dessin, fond pré-rendu une seule fois, rien si rien ne change", () => {
  const main = new Fake();
  const c = cache();
  frame(main, c, lab(), 1000);
  const bg = c.bg?.layer.ctx as unknown as Fake;
  assert.ok(bg.calls > 1000, `fond : ${bg.calls} tuiles et rectangles`);
  const unknown = lab({ agents: lab().agents.map((a) => ({ ...a, dim: true })) });
  for (const [config, t] of [[lab(), 1300], [unknown, 1350], [lab({ night: true }), 1400], [lab({ season: "noel" }), 2000]] as const) {
    const before = main.calls;
    frame(main, c, config, t);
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

test("enveloppes : par-dessus la lumière, 16 en vol au plus sous 300 appels, une image par position", () => {
  const main = new Fake();
  const c = cache();
  frame(main, c, lab({ night: true, season: "noel" }), 1000);
  const ring = { x: 200, y: 120, rot: 0, alpha: 0.5, ring: 9, kind: "accord" } as const;
  const before = main.calls;
  frame(main, c, lab({ night: true, season: "noel", envelopes: Array.from({ length: 16 }, () => ring) }), 1000);
  assert.ok(main.calls - before <= 300, `${main.calls - before} appels`);
  const fly = frame(main, c, lab({ night: true, season: "noel", envelopes: [{ ...ring, ring: null, kind: "livraison" }] }), 1000);
  assert.match(fly.split("\n").slice(-2).join(";"), /^T200,120;I-7,-5\|0\.5\|[^[]*\[.*#86b795/, "dernière chose dessinée, verte");
  assert.equal(frame(main, c, lab({ night: true, season: "noel" }), 1000).length > 0, true, "l'enveloppe partie, l'image est refaite");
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

test("stagiaires : un dessin recopié par sous-tâche, de la couleur de son IA, budget tenu", () => {
  const interns = [0, 1, 2, 3, 4, 5].map((i) => ({ x: 40 + i * 50, y: 230, color: i % 2 ? "#4F6D8F" : "#B8862E" }));
  const main = new Fake();
  const c = cache();
  frame(main, c, lab(), 1000);
  const before = main.calls;
  const out = frame(main, c, lab({ interns }), 1300);
  assert.ok(main.calls - before <= 300, `${main.calls - before} appels`);
  assert.equal((out.match(/^I\d+,230\|/gm) ?? []).length, 6, "un dessin par stagiaire");
  assert.ok(out.includes("#4F6D8F") && out.includes("#5d4a3e"), "couleur de l'IA, cheveux");
  assert.equal(frame(new Fake(), cache(), lab({ interns }), 1300), out, "rendu identique sans cache");
  assert.equal(frame(main, c, lab({ interns }), 1310), "", "rien ne change : rien n'est redessiné");
});

test("mini-personnages : le vrai dessin de l'IA, réduit, qui tape au clavier ; immobile hors du temps", () => {
  const interns = [{ x: 539, y: 71, color: "#B8862E", id: "claude", sprite: (po: Parameters<typeof sprite>[1], fr: Parameters<typeof sprite>[2]) => sprite("claude", po, fr) }];
  const draw = (t: number | null): string => frame(new Fake(), cache(), lab({ interns }), t);
  assert.ok(/^I539,71\|/m.test(draw(1300)), "dessiné à sa place");
  assert.notEqual(draw(1300), draw(1300 + 260), "il tape : l'image change");
  assert.equal(draw(null), draw(null), "figé : toujours la même image");
});

test("signaux au poste : écran par famille d'outil, halo qui respire, glyphes et confettis par-dessus la lumière ; figés hors du temps", () => {
  const draw = (over: Partial<SceneConfig>, t: number | null, c = cache(), main = new Fake()): string => frame(main, c, cfg(over), t);
  // Écran sans outil connu : allumé, immobile (aucune image nouvelle) ; frappe et lecture : animés.
  for (const [screen, moves] of [["doc", false], ["frappe", true], ["lecture", true]] as const) {
    const c = cache(), main = new Fake();
    draw({ screens: [screen, null, null, null, null, null] }, 1000, c, main);
    assert.equal(draw({ screens: [screen, null, null, null, null, null] }, 1900, c, main) !== "", moves, screen);
  }
  assert.ok(draw({ screens: ["frappe", null, null, null, null, null] }, 0) !== draw({ screens: ["lecture", null, null, null, null, null] }, 0));
  const breathing = { agents: [agent({ breathe: true })] };
  assert.notEqual(draw(breathing, 0), draw(breathing, 300), "le halo respire");
  assert.equal(draw(breathing, null), draw({}, null), "figé : le halo immobile");
  const night = (over: Partial<DrawAgent>, t: number | null): string => draw({ night: true, agents: [agent(over)] }, t);
  for (const g of ["attente", "freine", "arret", "rangement", "etincelle"] as const) {
    const out = night({ glyph: g }, null);
    assert.ok(out.lastIndexOf("rgba(16,14,28,0.7)") < out.lastIndexOf("R"), `${g} par-dessus le voile du soir`);
    assert.notEqual(out, night({}, null), g);
  }
  const cheer = night({ cheer: 400 }, 1000);
  assert.ok(["#6b7a36", "#4f6d8f"].every((c) => cheer.includes(`${c}|`)), "confettis");
  assert.equal(night({ cheer: 400 }, null), night({}, null), "figé : aucun confetti");
});

test("arrêt par le garde-fou : glyphe immobile, aucune image nouvelle", () => {
  const c = cache(), main = new Fake(), still = cfg({ screens: [null, null, null, null, null, null], agents: [agent({ glyph: "arret" })] });
  frame(main, c, still, 1000);
  assert.equal(frame(main, c, still, 1900), "");
});

test("budget : toutes les IA avec signaux, au plus 300 appels de dessin par image", () => {
  const main = new Fake();
  const c = cache();
  const glyphs = ["attente", "freine", "arret", "rangement", "etincelle"] as const;
  const busy = lab({ screens: ["frappe", null, "lecture", "doc", null, null], agents: lab().agents.map((a, i) => ({ ...a, breathe: true, glyph: glyphs[i % 5], cheer: i < 3 ? 500 : undefined })) });
  frame(main, c, busy, 1000);
  const before = main.calls;
  frame(main, c, busy, 1100);
  assert.ok(main.calls - before <= 300, `${main.calls - before} appels`);
});
