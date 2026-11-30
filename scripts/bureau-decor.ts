// Décor du bureau (plan Bureau v3, PR 10) : écrit l'image de l'atlas (office_atlas.png, dessinée par
// src/web/lib/office_atlas.ts) et la carte Tiled (office_map.json) qui décrit le plan actuel du bureau :
// sols, murs, mobilier, collision, places et zones. La carte s'ouvre et se retouche dans Tiled.
// Usage : node scripts/bureau-decor.ts   (réécrit les deux fichiers dans src/web/lib/ ; empreinte de l'atlas
// à reporter dans src/web/lib/office_ATTRIBUTION.md)

import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { ATLAS_COLS, ATLAS_ROWS, PACKED, paintAtlas } from "../src/web/lib/office_atlas.ts";

const DIR = new URL("../src/web/lib/", import.meta.url);
// Les 9 colonnes de droite (33 à 41) sont le bureau des stagiaires.
const COLS = 42, ROWS = 23, W = COLS * 16;

/** Pixels RGBA de l'atlas, sans compression (aussi relus par le test qui prouve l'origine de l'image). */
export function atlasPixels(): Buffer {
  const w = ATLAS_COLS * 16, h = ATLAS_ROWS * 16;
  const px = Buffer.alloc(w * h * 4);
  paintAtlas((x, y, rw, rh, c) => {
    for (let j = y; j < y + rh; j++) for (let i = x; i < x + rw; i++) {
      const o = (j * w + i) * 4;
      px[o] = parseInt(c.slice(1, 3), 16); px[o + 1] = parseInt(c.slice(3, 5), 16); px[o + 2] = parseInt(c.slice(5, 7), 16); px[o + 3] = 255;
    }
  });
  return px;
}

function png(px: Buffer, w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.concat(Array.from({ length: h }, (_, y) => Buffer.concat([Buffer.from([0]), px.subarray(y * w * 4, (y + 1) * w * 4)])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const packed = (name: string) => {
  const p = PACKED.find((q) => q.block.name === name);
  if (!p) throw new Error(`bloc inconnu : ${name}`);
  return p;
};
const gid = (name: string, dc = 0, dr = 0): number => { const p = packed(name); return (p.row + dr) * ATLAS_COLS + p.col + dc + 1; };

// ── Calques de tuiles : sols, murs, cloisons (le plan des pièces d'avant, sur la grille de 16) ──
const grid = (): number[] => new Array(COLS * ROWS).fill(0);
const sol = grid(), murs = grid(), cloisons = grid();
const set = (g: number[], c: number, r: number, name: string): void => { g[r * COLS + c] = gid(name); };
for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
  const parquet = `sol-parquet-${"abc"[(c * 2 + r) % 3]}`;
  if (c >= 33) set(sol, c, r, "sol-moquette");
  else if (r < 10) set(sol, c, r, c < 9 ? parquet : c < 22 ? "sol-moquette" : (c * 7 + r * 3) % 5 ? "sol-tomette-a" : "sol-tomette-b");
  else set(sol, c, r, c >= 24 && r >= 11 ? parquet : (c + r) % 2 ? "sol-pierre-a" : "sol-pierre-b");
}
for (let c = 0; c < COLS; c++) {
  set(murs, c, 0, "mur-haut-0"); set(murs, c, 1, "mur-haut-1");
  // Portes : vers le bureau du chef, la salle de réunion, la cuisine.
  if (c < 33 && ![6, 7, 15, 16, 25, 26].includes(c)) { set(murs, c, 10, "mur-h-0"); set(murs, c, 11, "mur-h-1"); }
}
for (let r = 0; r < ROWS; r++) {
  set(cloisons, 0, r, r === ROWS - 1 ? "bord-bg" : "bord-g");
  set(cloisons, COLS - 1, r, r === ROWS - 1 ? "bord-bd" : "bord-d");
  if (r < 10) { set(cloisons, 9, r, r ? "mur-v-g" : "mur-v-g-haut"); set(cloisons, 22, r, r ? "mur-v-g" : "mur-v-g-haut"); }
  // Cloison de la bibliothèque, porte sur les rangées 16 et 17.
  if (r >= 10 && r !== 16 && r !== 17) set(cloisons, 23, r, r === ROWS - 1 ? "mur-v-d-bas" : "mur-v-d");
  // Cloison du bureau des stagiaires, porte sur les rangées 16 et 17.
  if (r >= 2 && r !== 16 && r !== 17) set(cloisons, 32, r, r === ROWS - 1 ? "mur-v-d-bas" : "mur-v-d");
}
for (let c = 1; c < COLS - 1; c++) if (c !== 23 && c !== 32) set(cloisons, c, ROWS - 1, "bord-b");

// ── Mobilier : [bloc, x, y] coin haut-gauche en px de scène, dans l'ordre de dessin ──
const DESKS = [[40, 206], [150, 206], [260, 206], [40, 282], [150, 282], [260, 282]];
// Postes du bureau des stagiaires (sous-agents et assistants) : hors de DESKS, qui reste aux IA.
const INTERN_DESKS = [56, 132, 208, 300].flatMap((y) => [[538, y], [604, y]]);
const PLACED: Array<[string, number, number]> = [
  ["tapis-chef", 26, 92], ["tapis-biblio", 396, 262],
  ["cadre", 20, 10], ["horloge", 108, 10], ["credence-chef", 60, 58], ["bureau-chef", 34, 68], ["chaise-visiteur", 60, 108],
  ["bibliotheque-chef", 14, 116], ["classeur", 116, 38], ["plante-a", 14, 34], ["plante-a", 122, 126],
  ["tableau-blanc", 226, 7], ["table-reunion", 196, 80], ["paperboard", 166, 88], ["desserte", 324, 72], ["plante-a", 158, 34], ["plante-a", 334, 136],
  ["etagere-tasses", 400, 12], ["comptoir", 366, 30], ["frigo", 480, 18], ["table-cuisine", 406, 98], ["tabouret", 438, 112], ["poubelles", 364, 134], ["plante-a", 504, 136],
  ["tableau-travaux", 286, 163], ["affiche", 180, 164],
  ...DESKS.map(([x, y]): [string, number, number] => ["poste", x - 1, y - 9]),
  ["plante-a", 12, 186], ["porte-manteau", 16, 226], ["fontaine", 350, 186], ["imprimante", 330, 232], ["armoire", 336, 296],
  ["rayonnage", 40, 330], ["plante-b", 100, 324], ["plante-c", 126, 338], ["banc", 160, 344], ["corbeille", 224, 346], ["cartons", 300, 332],
  ["plante-a", 12, 336], ["plante-a", 352, 336],
  ...INTERN_DESKS.map(([x, y]): [string, number, number] => ["poste", x - 1, y - 9]),
  ["tableau-blanc", 572, 7], ["plante-a", 532, 336], ["plante-a", 650, 336],
  ["plante-b", 386, 330], ["etagere", 436, 164], ["etagere", 480, 164], ["chariot", 494, 232], ["lampadaire", 464, 272], ["fauteuil", 486, 296],
  ["table-basse", 424, 322], ["pouf", 468, 318], ["pile-livres", 404, 318], ["plante-a", 504, 338],
];

let nextId = 1;
const counts = new Map<string, number>();
const mobilier: object[] = [];
const solids: Array<[number, number, number, number]> = [];
for (const [name, x, y] of PLACED) {
  const p = packed(name);
  const n = counts.get(name) ?? 0;
  counts.set(name, n + 1);
  // Une tuile par objet Tiled, ancrée en bas à gauche ; toutes les tuiles d'un meuble portent son nom.
  for (let dr = 0; dr < p.rows; dr++) for (let dc = 0; dc < p.cols; dc++) {
    mobilier.push({ id: nextId++, name: `${name}-${n}`, type: "", gid: gid(name, dc, dr), x: x + dc * 16, y: y + (dr + 1) * 16, width: 16, height: 16, rotation: 0, visible: true });
  }
  if (p.block.solid) solids.push([x, y, p.block.w, p.block.h]);
}

// Murs : bordure, mur du haut, cloisons et murs des portes (mêmes ouvertures que les calques).
const WALLS: Array<[number, number, number, number]> = [
  [0, 0, W, 32], [0, 0, 6, 368], [W - 6, 0, 6, 368], [0, 360, W, 8], [520, 0, 8, 256], [520, 288, 8, 80],
  [144, 0, 8, 160], [352, 0, 8, 160], [376, 160, 8, 96], [376, 288, 8, 72],
  [6, 160, 90, 24], [128, 160, 112, 24], [272, 160, 128, 24], [432, 160, 90, 24],
];
const rectObj = (name: string, [x, y, width, height]: readonly number[]) => ({ id: nextId++, name, type: "", x, y, width, height, rotation: 0, visible: true });
const collision = [...WALLS.map((r) => rectObj("mur", r)), ...solids.map((r) => rectObj("meuble", r))];

// ── Places (coordonnées d'avant, inchangées) : coin haut-gauche du personnage ──
type Props = Record<string, string | number | boolean>;
const place = (type: string, x: number, y: number, props: Props) => ({
  id: nextId++, name: type, type, x, y, point: true, rotation: 0, visible: true, width: 0, height: 0,
  properties: Object.entries(props).map(([name, value]) => ({ name, type: typeof value === "number" ? "int" : typeof value === "boolean" ? "bool" : "string", value })),
});
const places = [
  place("chef", 64, 62, { room: "chef", pose: "front", seated: true, crop: 15, tagBelow: 40 }),
  ...DESKS.map(([x, y], i) => place("poste", x + 18, y + 14, { room: "open", pose: "back", seated: true, desk: i })),
  ...INTERN_DESKS.map(([x, y]) => place("stagiaire", x + 18, y + 14, { room: "interns", pose: "back", seated: true })),
  place("bibliotheque", 440, 290, { room: "library", pose: "front", seated: false }),
  ...[206, 236, 266, 290].map((x) => place("reunion", x, 67, { room: "meeting", pose: "front", seated: true, crop: 15 })),
  ...[206, 236, 266, 290].map((x) => place("reunion", x, 104, { room: "meeting", pose: "back", seated: true, south: x })),
  place("cuisine", 412, 82, { room: "kitchen", pose: "front", seated: true, crop: 16, tagBelow: 31, mug: true }),
  ...[[384, 94], [452, 68], [470, 100], [396, 122], [500, 104], [430, 130]].map(([x, y]) => place("cuisine", x, y, { room: "kitchen", pose: "front", seated: false, mug: true })),
  place("attente", 104, 158, { room: "open", pose: "front", seated: false, tagBelow: 26, hourglass: true }),
  // Les premières places séparent les figures et les plaques à 390 px ; les deux dernières restent intercalées.
  ...[184, 28, 264, 336, 144, 224].map((x) => place("attente", x, 168, { room: "open", pose: "front", seated: false, hourglass: true })),
];
const zones = ([["chef", [6, 32, 138, 128]], ["meeting", [152, 32, 200, 128]], ["kitchen", [360, 32, 162, 128]], ["open", [6, 160, 370, 200]], ["library", [384, 184, 138, 176]], ["interns", [528, 32, 138, 328]]] as const)
  .map(([n, r]) => rectObj(n, r));

const tileLayer = (id: number, name: string, data: number[]) => ({ id, name, type: "tilelayer", x: 0, y: 0, width: COLS, height: ROWS, opacity: 1, visible: true, data });
const objLayer = (id: number, name: string, objects: object[], visible = true) => ({ id, name, type: "objectgroup", draworder: "index", x: 0, y: 0, opacity: 1, visible, objects });
const map = {
  type: "map", version: "1.10", tiledversion: "1.12.2", orientation: "orthogonal", renderorder: "right-down", infinite: false,
  width: COLS, height: ROWS, tilewidth: 16, tileheight: 16, backgroundcolor: "#4a3d35", compressionlevel: -1,
  nextlayerid: 8, nextobjectid: nextId,
  tilesets: [{
    firstgid: 1, name: "bureau", image: "office_atlas.png", imagewidth: ATLAS_COLS * 16, imageheight: ATLAS_ROWS * 16,
    tilewidth: 16, tileheight: 16, tilecount: ATLAS_COLS * ATLAS_ROWS, columns: ATLAS_COLS, margin: 0, spacing: 0,
  }],
  layers: [
    tileLayer(1, "sol", sol), tileLayer(2, "murs", murs), tileLayer(3, "cloisons", cloisons),
    objLayer(4, "mobilier", mobilier), objLayer(5, "collision", collision, false), objLayer(6, "places", places, false), objLayer(7, "zones", zones, false),
  ],
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const image = png(atlasPixels(), ATLAS_COLS * 16, ATLAS_ROWS * 16);
  writeFileSync(new URL("office_atlas.png", DIR), image);
  writeFileSync(new URL("office_map.json", DIR), `${JSON.stringify(map)}\n`);
  console.log(`empreinte à reporter dans src/web/lib/office_ATTRIBUTION.md : ${createHash("sha256").update(image).digest("hex")}`);
  console.log(`atlas ${ATLAS_COLS}×${ATLAS_ROWS} tuiles, ${new Set(PLACED.map((p) => p[0])).size} sortes d'objets, ${PLACED.length} objets posés`);
}
