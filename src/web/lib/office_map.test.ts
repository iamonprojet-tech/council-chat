import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { atlasPixels } from "../../../scripts/bureau-decor.ts";
import { ATLAS_COLS, ATLAS_ROWS, P } from "./office_atlas.ts";
import { FURNITURE, SOLIDS, TILE_LAYERS, ZONES } from "./office_map.ts";
import { moveTo } from "./bureau_actor.ts";
import { CHEF_SPOT, DESKS, GRID, INTERN_SPOTS, assignSpots, deskSpot, type Spot } from "./office_scene.ts";

/** Trajet de marche d'une place à l'autre (grille de la marche, comme dans la scène). */
const route = (a: Spot, b: Spot): Array<readonly [number, number]> => (moveTo(moveTo(undefined, a, 0, false), b, 1, true, [], GRID).path ?? []) as Array<readonly [number, number]>;

const KEYS = ["claude", "codex", "gemini", "deepseek", "kimi", "grok", "locale"] as const;
const at = (place: "meeting" | "kitchen" | "waiting"): Spot[] => KEYS.map((key) => assignSpots(KEYS.map((k) => ({ key: k, place })) ).get(key) as Spot);

test("la carte garde exactement les places, postes et pièces d'avant (marche, bulles et plaques s'y ancrent)", () => {
  assert.deepEqual(DESKS, [[40, 206], [150, 206], [260, 206], [40, 282], [150, 282], [260, 282]]);
  assert.deepEqual(CHEF_SPOT, { x: 64, y: 62, room: "chef", pose: "front", seated: true, crop: 15, tagBelow: 40 });
  assert.deepEqual(KEYS.map(deskSpot), [
    ...[[58, 220, 0], [278, 220, 2], [168, 220, 1], [168, 296, 4], [58, 296, 3]].map(([x, y, desk]) => ({ x, y, room: "open", pose: "back", seated: true, desk })),
    { x: 440, y: 290, room: "library", pose: "front", seated: false }, { x: 278, y: 296, room: "open", pose: "back", seated: true, desk: 5 },
  ]);
  const MX = [206, 236, 266, 290];
  assert.deepEqual(at("meeting"), [
    ...MX.map((x) => ({ x, y: 67, room: "meeting", pose: "front", seated: true, crop: 15 })),
    ...MX.slice(0, 3).map((x) => ({ x, y: 104, room: "meeting", pose: "back", seated: true, south: x })),
  ]);
  assert.deepEqual(at("kitchen"), [
    { x: 412, y: 82, room: "kitchen", pose: "front", seated: true, crop: 16, tagBelow: 31, mug: true },
    ...[[384, 94], [452, 68], [470, 100], [396, 122], [500, 104], [430, 130]].map(([x, y]) => ({ x, y, room: "kitchen", pose: "front", seated: false, mug: true })),
  ]);
  assert.deepEqual(at("waiting"), [
    { x: 104, y: 158, room: "open", pose: "front", seated: false, tagBelow: 26, hourglass: true },
    ...[184, 28, 264, 336, 144, 224].map((x) => ({ x, y: 168, room: "open", pose: "front", seated: false, hourglass: true })),
  ]);
  assert.equal(INTERN_SPOTS.length, 8, "huit postes au bureau des stagiaires");
  // Chaque place a les pieds dans sa pièce.
  for (const s of [...INTERN_SPOTS, CHEF_SPOT, ...KEYS.map(deskSpot), ...at("meeting"), ...at("kitchen"), ...at("waiting")]) {
    const [x, y, w, h] = ZONES.get(s.room) as readonly number[];
    assert.ok(s.x + 8 >= x && s.x + 8 < x + w && s.y + 23 >= y && s.y + 23 < y + h, `${s.room} ${s.x},${s.y}`);
  }
});

test("collision : les places debout sont libres et reliées entre elles (grille de 8 px)", () => {
  const free = (x: number, y: number): boolean => !SOLIDS.some(([ox, oy, ow, oh]) => x < ox + ow && ox < x + 8 && y < oy + oh && oy < y + 8);
  const cell = (s: Spot): [number, number] => [Math.floor((s.x + 4) / 8), Math.floor((s.y + 22) / 8)];
  const standing = [...at("kitchen"), ...at("waiting"), deskSpot("grok")].filter((s) => !s.seated);
  const blocked = standing.filter((s) => !free(...cell(s).map((v) => v * 8) as [number, number]));
  assert.deepEqual(blocked.map((s) => `${s.x},${s.y}`), [], "la rangée d'attente a quitté les écrans des postes (PR de la marche)");
  const seen = new Set<string>();
  const queue = [cell(deskSpot("grok"))];
  while (queue.length) {
    const [cx, cy] = queue.pop() as [number, number];
    if (seen.has(`${cx},${cy}`) || cx < 0 || cy < 0 || cx >= 66 || cy >= 46 || !free(cx * 8, cy * 8)) continue;
    seen.add(`${cx},${cy}`);
    queue.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
  }
  for (const s of standing.filter((s) => !blocked.includes(s))) assert.ok(seen.has(cell(s).join(",")), `${s.x},${s.y} injoignable`);
});

test("les trajets passent les murs par les portes de la carte", () => {
  const spots = [CHEF_SPOT, deskSpot("claude"), deskSpot("grok"), ...at("meeting").slice(0, 5), at("kitchen")[1], at("waiting")[0]];
  const map = JSON.parse(readFileSync(new URL("./office_map.json", import.meta.url), "utf8")) as { layers: Array<{ name: string; objects?: Array<{ name: string; x: number; y: number; width: number; height: number }> }> };
  const furniture = (map.layers.find((l) => l.name === "collision")?.objects ?? []).filter((o) => o.name === "meuble");
  const hit = (x: number, y: number, w: number, h: number): boolean => SOLIDS.some(([ox, oy, ow, oh]) => x < ox + ow && ox < x + w && y < oy + oh && oy < y + h);
  for (const a of spots) for (const b of spots) for (const [x, y] of route(a, b).slice(1, -1)) {
    // Points du trajet = coin haut gauche du dessin : les pieds sont dans la case de 8 px en (x + 4, y + 16).
    assert.ok(!hit(x + 4, y + 16, 8, 8), `${a.room} → ${b.room} : ${x},${y} dans un mur`);
    // Abords des portes (bande des murs et rangée qui la suit) : aucun meuble sur le passage du personnage.
    if (y >= 160 && y < 200) assert.ok(!furniture.some(({ x: ox, y: oy, width: ow, height: oh }) => x + 4 < ox + ow && ox < x + 12 && y + 4 < oy + oh && oy < y + 24), `${a.room} → ${b.room} : ${x},${y} sur un meuble`);
  }
});

test("bibliothèque : la dernière ligne droite vers la place de lecture ne passe sur aucun meuble", () => {
  const pts = route(deskSpot("claude"), deskSpot("grok"));
  const [[x0, y0], [x1, y1]] = pts.slice(-2);
  for (let k = 0; k <= 16; k++) {
    const x = x0 + ((x1 - x0) * k) / 16, y = y0 + ((y1 - y0) * k) / 16;
    assert.ok(!SOLIDS.some(([ox, oy, ow, oh]) => x + 4 < ox + ow && ox < x + 12 && y + 20 < oy + oh && oy < y + 24), `${Math.round(x)},${Math.round(y)}`);
  }
});

test("décor dense : une quarantaine d'objets, trois calques de tuiles qui couvrent toute la scène", () => {
  const objects = new Set(FURNITURE.map((f) => f.name));
  assert.ok(objects.size >= 40, `${objects.size} objets`);
  assert.equal(new Set(TILE_LAYERS[0].map((t) => `${t.x},${t.y}`)).size, 42 * 23, "sol partout");
  assert.ok([...TILE_LAYERS.flat(), ...FURNITURE].every((t) => t.gid >= 1 && t.gid <= ATLAS_COLS * ATLAS_ROWS));
});

test("aucune image tierce : l'atlas est l'œuvre de notre code, dans notre palette", () => {
  // L'image versionnée (pour Tiled) a exactement les pixels que dessine office_atlas.ts.
  const png = readFileSync(new URL("./office_atlas.png", import.meta.url));
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  const chunks: Buffer[] = [];
  for (let o = 8; o < png.length; o += png.readUInt32BE(o) + 12) if (png.toString("latin1", o + 4, o + 8) === "IDAT") chunks.push(png.subarray(o + 8, o + 8 + png.readUInt32BE(o)));
  const raw = inflateSync(Buffer.concat(chunks));
  const rows = Array.from({ length: h }, (_, y) => { assert.equal(raw[y * (w * 4 + 1)], 0); return raw.subarray(y * (w * 4 + 1) + 1, (y + 1) * (w * 4 + 1)); });
  assert.ok(Buffer.concat(rows).equals(atlasPixels()), "office_atlas.png à jour (node scripts/bureau-decor.ts)");
  // Provenance (spec 023 §A.9) : la planche est inscrite avec son empreinte.
  const sha = createHash("sha256").update(png).digest("hex");
  assert.match(readFileSync(new URL("./office_ATTRIBUTION.md", import.meta.url), "utf8"), new RegExp(`office_atlas\\.png.*${sha}`), "office_ATTRIBUTION.md à jour");
  // Chaque pixel opaque de l'atlas est une teinte de notre palette.
  const px = atlasPixels();
  const used = new Set<string>();
  for (let o = 0; o < px.length; o += 4) if (px[o + 3]) used.add(`#${px.subarray(o, o + 3).toString("hex").toUpperCase()}`);
  const pal = new Set<string>(Object.values(P));
  assert.ok(pal.size <= 32 && [...used].every((c) => pal.has(c)), `${used.size} teintes`);
  // Inventaire : la seule image du Bureau est notre atlas, et le code de la scène ne charge aucune image.
  const dir = new URL("./", import.meta.url);
  assert.deepEqual(readdirSync(dir).filter((f) => /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(f)), ["office_atlas.png"]);
  const map = JSON.parse(readFileSync(new URL("./office_map.json", import.meta.url), "utf8")) as { tilesets: Array<{ image: string }> };
  assert.deepEqual(map.tilesets.map((t) => t.image), ["office_atlas.png"]);
  for (const f of ["office_draw.ts", "office_map.ts", "office_scene.ts", "office_atlas.ts", "../components/claude/Bureau.tsx"]) {
    assert.doesNotMatch(readFileSync(new URL(f, dir), "utf8"), /\.(png|jpe?g|gif|webp|avif|svg)["'?]|new Image\(|url\(/i, f);
  }
});
