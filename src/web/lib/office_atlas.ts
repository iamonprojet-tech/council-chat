// Le bureau, décor v3 (plan Bureau v3, PR 10) : atlas de tuiles 16 × 16 dessiné par notre code, dans notre
// palette terracotta. Aucune image tierce : chaque pixel de l'atlas sort des fonctions ci-dessous. Sols, murs
// et mobilier ; le mobilier occupe un bloc de tuiles posé au pixel près par la carte Tiled (office_map.json,
// produite avec l'image de l'atlas par scripts/bureau-decor.ts). Fichier d'art : coordonnées locales au bloc.

/** Palette du décor : 31 teintes, celles de la palette maîtresse du plan v3 plus trois de l'ancien décor (pierre, moquette). */
export const P = {
  ink: "#2A2320", mon: "#3B3A40", rim: "#4A3D35", wood: "#5A4030", grey: "#55555F",
  paper: "#FFFDF8", cream: "#F6EFE4", wallTop: "#EFE7DA", stone: "#E6DDCF", wallFace: "#DCCFBD", wallS: "#CBBCA7", base: "#B9A690",
  oak: "#CAA06E", oak2: "#C19563", oakL: "#AD8253", deskF: "#A87A48",
  terra: "#B5512F", terraS: "#9F4528", terraD: "#6E2C17", tom: "#C4714F",
  leaf: "#5E8C4A", leaf2: "#47703A", glass: "#CFE3EA", scr: "#A9D0DE",
  gold: "#B8862E", blue: "#4F6D8F", teal: "#2F8077", olive: "#6B7A36", plum: "#8E4F7C", sage: "#9AA287", sage2: "#939B80",
} as const;

export type Paint = (x: number, y: number, w: number, h: number, c: string) => void;

export interface Block {
  name: string;
  /** Taille dessinée (px) ; le bloc occupe ceil(w/16) × ceil(h/16) tuiles. */
  w: number;
  h: number;
  /** Bloque la marche sur toute sa surface dessinée (faux : tapis, chaises, objets muraux, sols). */
  solid: boolean;
  paint: (R: Paint) => void;
}

const BOOKS = [P.terra, P.olive, P.gold, P.blue, P.plum, P.teal, P.oak, P.wood];
const b = (name: string, w: number, h: number, solid: boolean, paint: (R: Paint) => void): Block => ({ name, w, h, solid, paint });

// ── Sols et murs (une tuile chacun ; le transparent laisse voir le calque du dessous) ──
const TILES: Block[] = [
  b("sol-pierre-a", 16, 16, false, (R) => { R(0, 0, 16, 16, P.stone); R(0, 15, 16, 1, P.wallFace); R(15, 0, 1, 16, P.wallFace); }),
  b("sol-pierre-b", 16, 16, false, (R) => { R(0, 0, 16, 16, P.stone); R(0, 15, 16, 1, P.wallFace); R(15, 0, 1, 16, P.wallFace); R(5, 4, 1, 1, P.wallFace); R(10, 9, 2, 1, P.wallFace); }),
  // Lames longues : un seul joint par tuile au plus, jamais aligné d'une rangée à l'autre.
  ...[[5, -1], [-1, 11], [-1, -1]].map(([j0, j1], v) => b(`sol-parquet-${"abc"[v]}`, 16, 16, false, (R) => {
    R(0, 0, 16, 8, P.oak); R(0, 8, 16, 8, P.oak2); R(0, 7, 16, 1, P.oakL); R(0, 15, 16, 1, P.oakL);
    if (j0 >= 0) R(j0, 0, 1, 7, P.oakL);
    if (j1 >= 0) R(j1, 8, 1, 7, P.oakL);
  })),
  b("sol-moquette", 16, 16, false, (R) => { for (let y = 0; y < 16; y += 4) for (let x = 0; x < 16; x += 4) R(x, y, 4, 4, (x + y) % 8 ? P.sage : P.sage2); }),
  ...[P.tom, P.oakL].map((alt, v) => b(`sol-tomette-${"ab"[v]}`, 16, 16, false, (R) => {
    R(0, 0, 16, 16, P.terraS);
    for (const [x, y] of [[0, 0], [8, 0], [0, 8], [8, 8]]) R(x, y, 7, 7, (x + y) % 16 === (v ? 8 : 0) ? alt : P.tom);
  })),
  b("mur-haut-0", 16, 16, false, (R) => { R(0, 0, 16, 4, P.rim); R(0, 4, 16, 2, P.wallS); R(0, 6, 16, 10, P.wallFace); }),
  b("mur-haut-1", 16, 16, false, (R) => { R(0, 0, 16, 12, P.wallFace); R(0, 12, 16, 4, P.base); }),
  b("mur-h-0", 16, 16, false, (R) => { R(0, 0, 16, 6, P.wallTop); R(0, 6, 16, 1, P.wallS); R(0, 7, 16, 9, P.wallFace); }),
  b("mur-h-1", 16, 16, false, (R) => { R(0, 0, 16, 2, P.wallFace); R(0, 2, 16, 6, P.base); }),
  ...([["g", 0, 0], ["g-haut", 0, 4], ["d", 8, 0]] as const).map(([n, x, y0]) => b(`mur-v-${n}`, 16, 16, false, (R) => {
    R(x, y0, 8, 16 - y0, P.wallTop); R(x, y0, 1, 16 - y0, P.wallS); R(x + 7, y0, 1, 16 - y0, P.wallS);
  })),
  b("mur-v-d-bas", 16, 16, false, (R) => { R(8, 0, 8, 8, P.wallTop); R(8, 0, 1, 8, P.wallS); R(15, 0, 1, 8, P.wallS); R(0, 8, 16, 8, P.rim); }),
  b("bord-g", 16, 16, false, (R) => R(0, 0, 6, 16, P.rim)),
  b("bord-d", 16, 16, false, (R) => R(10, 0, 6, 16, P.rim)),
  b("bord-b", 16, 16, false, (R) => R(0, 8, 16, 8, P.rim)),
  b("bord-bg", 16, 16, false, (R) => { R(0, 0, 6, 16, P.rim); R(0, 8, 16, 8, P.rim); }),
  b("bord-bd", 16, 16, false, (R) => { R(10, 0, 6, 16, P.rim); R(0, 8, 16, 8, P.rim); }),
];

// ── Petits motifs réutilisés ──
const plantA = (R: Paint): void => {
  R(2, 12, 10, 9, P.terra); R(2, 12, 10, 2, P.terraS); R(9, 14, 3, 7, P.terraS);
  R(5, 2, 4, 10, P.leaf); R(1, 5, 4, 6, P.leaf2); R(9, 4, 4, 7, P.leaf2); R(3, 8, 3, 4, P.leaf); R(6, 0, 2, 3, P.leaf2);
};
const rug = (w: number, h: number) => (R: Paint): void => { R(0, 0, w, h, P.terra); R(3, 3, w - 6, h - 6, P.cream); R(6, 6, w - 12, 1, P.wallFace); R(6, h - 7, w - 12, 1, P.wallFace); };
const mug = (R: Paint, x: number, y: number): void => { R(x, y, 5, 6, P.cream); R(x + 1, y + 1, 3, 3, P.terraD); };
const paper = (R: Paint, x: number, y: number): void => { R(x, y, 9, 7, P.paper); R(x + 1, y + 2, 6, 1, P.wallS); R(x + 1, y + 4, 5, 1, P.wallS); };
const shelfBooks = (R: Paint, w: number, rows: number, top: number, seed: number): void => {
  for (let r = 0; r < rows; r++) {
    R(2, top + r * 12, w - 4, 2, P.wood);
    for (let bx = 4; bx < w - 6;) {
      const bw = 3 + ((bx * 7 + r * 5 + seed) % 3), bh = 8 - ((bx + r + seed) % 3);
      R(bx, top + r * 12 - bh, bw, bh, BOOKS[(bx + r * 3 + seed) % 8]);
      bx += bw + 1;
    }
  }
};

// ── Mobilier et objets ──
const FURNITURE: Block[] = [
  b("poste", 54, 35, true, (R) => {
    R(2, 32, 52, 3, P.wallFace);
    R(0, 8, 54, 24, P.wood); R(1, 9, 52, 18, P.oak); R(1, 27, 52, 4, P.deskF); R(3, 11, 1, 14, P.oak2);
    R(17, 0, 22, 16, P.mon); R(19, 2, 18, 11, P.grey); R(26, 16, 4, 2, P.mon);
    R(19, 19, 18, 4, P.grey); R(20, 20, 16, 2, P.wallS);
    paper(R, 5, 13); mug(R, 43, 13);
  }),
  b("bureau-chef", 76, 34, true, (R) => {
    R(0, 8, 76, 26, P.wood); R(1, 9, 74, 20, P.oak); R(1, 29, 74, 4, P.deskF); R(3, 11, 1, 16, P.oak2);
    R(52, 2, 18, 12, P.mon); R(54, 4, 14, 7, P.grey); R(59, 14, 4, 2, P.mon);
    R(8, 4, 3, 10, P.wood); R(4, 0, 10, 5, P.gold); R(5, 1, 8, 2, P.cream);
    R(28, 16, 14, 9, P.paper); R(30, 18, 9, 1, P.wallS); R(30, 20, 7, 1, P.wallS); mug(R, 46, 17);
  }),
  b("credence-chef", 24, 12, true, (R) => { R(0, 0, 24, 12, P.ink); R(1, 1, 22, 10, P.wood); R(11, 3, 2, 6, P.oakL); }),
  b("chaise-visiteur", 22, 14, false, (R) => { R(0, 0, 22, 14, P.ink); R(1, 1, 20, 12, P.terra); R(1, 9, 20, 4, P.terraS); }),
  b("tapis-chef", 96, 50, false, rug(96, 50)),
  b("tapis-biblio", 112, 74, false, rug(112, 74)),
  b("bibliotheque-chef", 10, 34, true, (R) => { R(0, 0, 10, 34, P.wood); R(1, 1, 8, 32, P.deskF); for (let i = 0; i < 4; i++) R(2, 3 + i * 8, 6, 5, BOOKS[(i + 2) % 8]); }),
  b("classeur", 18, 26, true, (R) => {
    R(0, 0, 18, 26, P.rim); R(1, 1, 16, 24, P.wallS);
    for (let i = 0; i < 3; i++) { R(1, 8 + i * 8, 16, 1, P.base); R(7, 4 + i * 8, 4, 1, P.grey); }
  }),
  b("cadre", 16, 12, false, (R) => { R(0, 0, 16, 12, P.deskF); R(1, 1, 14, 10, P.glass); R(10, 2, 3, 3, P.gold); R(1, 7, 14, 4, P.olive); R(3, 6, 6, 2, P.leaf2); }),
  b("horloge", 12, 12, false, (R) => {
    R(1, 0, 10, 12, P.rim); R(0, 1, 12, 10, P.rim); R(1, 1, 10, 10, P.paper);
    R(5, 1, 2, 1, P.wallS); R(5, 10, 2, 1, P.wallS); R(1, 5, 1, 2, P.wallS); R(10, 5, 1, 2, P.wallS);
  }),
  b("table-reunion", 116, 36, true, (R) => {
    R(0, 0, 116, 36, P.wood); R(1, 1, 114, 32, P.oak); R(1, 33, 114, 2, P.deskF); R(4, 4, 108, 1, P.oak2);
    paper(R, 18, 12); paper(R, 90, 16); mug(R, 54, 10);
    R(70, 8, 5, 8, P.glass); R(71, 7, 3, 1, P.scr);
  }),
  b("tableau-blanc", 54, 20, false, (R) => {
    R(0, 0, 54, 20, P.mon); R(2, 2, 50, 16, P.paper);
    R(6, 5, 22, 2, P.terra); R(6, 9, 40, 1, P.blue); R(6, 12, 32, 1, P.blue); R(38, 5, 10, 7, P.olive);
  }),
  b("paperboard", 16, 30, true, (R) => {
    R(2, 22, 1, 8, P.ink); R(13, 22, 1, 8, P.ink); R(7, 22, 2, 6, P.ink);
    R(0, 0, 16, 22, P.mon); R(1, 1, 14, 20, P.paper); R(3, 4, 8, 1, P.terra); R(3, 7, 10, 1, P.teal); R(3, 10, 6, 1, P.teal); R(3, 14, 9, 3, P.gold);
  }),
  b("desserte", 22, 30, true, (R) => {
    R(0, 6, 22, 24, P.wood); R(1, 7, 20, 18, P.oak); R(1, 25, 20, 4, P.deskF); R(10, 14, 2, 4, P.oakL);
    R(3, 1, 5, 7, P.glass); R(4, 0, 3, 1, P.scr); mug(R, 11, 3); R(17, 4, 3, 4, P.cream);
  }),
  b("comptoir", 104, 26, true, (R) => {
    R(0, 4, 104, 22, P.wood); R(1, 5, 102, 18, P.wallTop); R(1, 23, 102, 3, P.base);
    R(6, 0, 16, 20, P.mon); R(8, 3, 12, 7, P.grey); R(12, 12, 4, 4, P.ink);
    R(30, 8, 26, 12, P.wallS); R(32, 10, 22, 8, P.scr); R(42, 3, 2, 6, P.grey);
    R(68, 10, 10, 9, P.terra); R(70, 7, 6, 3, P.terraS);
    R(86, 11, 4, 6, P.paper); R(92, 11, 4, 6, P.gold);
  }),
  b("frigo", 34, 56, true, (R) => {
    R(0, 0, 34, 56, P.grey); R(1, 1, 32, 54, P.cream); R(1, 26, 32, 1, P.wallS);
    R(28, 8, 2, 12, P.base); R(28, 32, 2, 14, P.base); R(12, 5, 8, 6, P.gold); R(20, 10, 6, 5, P.scr); R(8, 30, 7, 6, P.terra);
  }),
  b("table-cuisine", 28, 12, true, (R) => {
    R(2, 0, 24, 12, P.wood); R(0, 2, 28, 8, P.wood); R(3, 1, 22, 10, P.oak); R(1, 3, 26, 6, P.oak); R(3, 9, 22, 2, P.deskF);
  }),
  b("tabouret", 12, 10, false, (R) => { R(0, 0, 12, 10, P.ink); R(1, 1, 10, 8, P.terra); R(1, 7, 10, 2, P.terraS); }),
  b("poubelles", 14, 16, true, (R) => {
    R(0, 2, 6, 14, P.ink); R(1, 3, 4, 12, P.teal); R(0, 0, 6, 3, P.teal);
    R(8, 2, 6, 14, P.ink); R(9, 3, 4, 12, P.grey); R(8, 0, 6, 3, P.grey);
  }),
  b("etagere-tasses", 28, 10, false, (R) => {
    R(0, 8, 28, 2, P.deskF);
    for (const [x, c] of [[2, P.terra], [8, P.paper], [14, P.teal], [20, P.gold]] as const) { R(x, 3, 5, 5, c); R(x + 5, 4, 1, 3, c); }
  }),
  b("fontaine", 14, 30, true, (R) => { R(0, 4, 14, 26, P.wallS); R(2, 0, 10, 8, P.scr); R(3, 1, 8, 4, P.glass); R(5, 18, 4, 2, P.blue); R(0, 28, 14, 2, P.base); }),
  b("imprimante", 28, 18, true, (R) => {
    R(0, 2, 28, 16, P.ink); R(1, 3, 26, 14, P.wallS); R(1, 3, 26, 4, P.base);
    R(3, 0, 22, 3, P.paper); R(4, 9, 20, 2, P.mon); R(21, 13, 3, 2, P.teal);
  }),
  b("banc", 48, 16, true, (R) => { R(0, 12, 48, 4, P.wood); R(6, 0, 36, 12, P.terra); R(8, 2, 32, 8, P.tom); }),
  b("tableau-travaux", 62, 20, false, (R) => {
    R(0, 0, 62, 20, P.base); R(1, 1, 60, 18, P.paper);
    for (const [cx, c, n] of [[4, P.gold, 3], [23, P.scr, 2], [42, P.sage, 4]] as const) for (let i = 0; i < n; i++) R(cx + (i % 2) * 8, 3 + Math.floor(i / 2) * 6, 7, 5, c);
    R(22, 2, 1, 16, P.wallFace); R(41, 2, 1, 16, P.wallFace);
  }),
  b("affiche", 18, 14, false, (R) => { R(0, 0, 18, 14, P.ink); R(1, 1, 16, 12, P.cream); R(10, 3, 4, 4, P.terra); R(1, 9, 16, 4, P.terraS); R(3, 7, 7, 2, P.tom); }),
  b("porte-manteau", 14, 32, true, (R) => {
    R(6, 2, 2, 28, P.wood); R(2, 30, 10, 2, P.wood); R(3, 2, 8, 2, P.wood);
    R(1, 4, 5, 12, P.terra); R(1, 4, 5, 2, P.terraS); R(9, 4, 3, 9, P.teal);
  }),
  b("cartons", 22, 20, true, (R) => {
    R(0, 8, 22, 12, P.deskF); R(1, 9, 20, 10, P.oak2); R(10, 9, 2, 10, P.cream);
    R(4, 0, 14, 9, P.deskF); R(5, 1, 12, 7, P.oak); R(10, 1, 2, 7, P.cream);
  }),
  b("corbeille", 10, 12, true, (R) => {
    R(0, 3, 10, 9, P.rim); R(1, 4, 8, 7, P.wallS); R(1, 4, 8, 1, P.base); R(3, 6, 1, 4, P.base); R(6, 6, 1, 4, P.base);
    R(2, 0, 4, 4, P.paper); R(5, 1, 3, 3, P.cream);
  }),
  b("rayonnage", 44, 22, true, (R) => {
    R(0, 0, 44, 22, P.wood); R(2, 2, 40, 18, P.deskF);
    for (let i = 0; i < 9; i++) R(4 + i * 4, 6 + (i % 3), 3, 12 - (i % 3), BOOKS[(i * 3) % 8]);
  }),
  b("armoire", 22, 32, true, (R) => {
    R(0, 0, 22, 32, P.wood); R(1, 1, 20, 30, P.oak2); R(11, 1, 1, 30, P.wood); R(8, 14, 2, 4, P.gold); R(13, 14, 2, 4, P.gold);
  }),
  b("plante-a", 14, 21, true, plantA),
  b("plante-b", 16, 28, true, (R) => {
    R(3, 19, 10, 9, P.cream); R(3, 19, 10, 2, P.wallS); R(10, 21, 3, 7, P.wallS); R(7, 10, 2, 9, P.wood);
    R(3, 0, 10, 8, P.leaf); R(0, 4, 6, 8, P.leaf2); R(10, 3, 6, 9, P.leaf2); R(5, 6, 6, 7, P.leaf); R(6, 1, 3, 2, P.leaf2);
  }),
  b("plante-c", 10, 14, true, (R) => { R(1, 8, 8, 6, P.terraS); R(1, 8, 8, 1, P.terraD); R(4, 0, 3, 8, P.olive); R(1, 3, 3, 2, P.olive); R(1, 2, 1, 2, P.olive); R(7, 4, 2, 2, P.olive); R(5, 0, 1, 1, P.tom); }),
  b("etagere", 42, 57, true, (R) => { R(0, 0, 42, 54, P.wood); R(2, 2, 38, 50, P.deskF); R(0, 54, 42, 3, P.oakL); shelfBooks(R, 42, 4, 13, 0); }),
  b("fauteuil", 24, 24, true, (R) => { R(0, 0, 24, 24, P.terraD); R(2, 4, 20, 18, P.terra); R(2, 0, 20, 5, P.terraS); }),
  b("lampadaire", 14, 36, true, (R) => {
    R(6, 9, 2, 25, P.wood); R(3, 34, 8, 2, P.wood);
    R(3, 0, 8, 1, P.gold); R(2, 1, 10, 3, P.gold); R(1, 4, 12, 3, P.gold); R(0, 7, 14, 2, P.gold); R(3, 1, 8, 2, P.cream); R(2, 4, 10, 3, P.cream);
  }),
  b("table-basse", 18, 12, true, (R) => { R(0, 0, 18, 12, P.wood); R(1, 1, 16, 9, P.oak); R(4, 2, 6, 4, P.paper); }),
  b("chariot", 18, 22, true, (R) => {
    R(0, 2, 18, 16, P.wood); R(1, 3, 16, 14, P.deskF); R(2, 9, 14, 1, P.wood); R(0, 18, 18, 2, P.wood); R(2, 20, 3, 2, P.ink); R(13, 20, 3, 2, P.ink);
    for (let i = 0; i < 4; i++) { R(3 + i * 3, 4, 2, 5, BOOKS[i + 1]); R(3 + i * 3, 11, 2, 6, BOOKS[i + 4]); }
  }),
  b("pouf", 14, 10, false, (R) => { R(0, 1, 14, 9, P.ink); R(1, 0, 12, 9, P.teal); R(1, 6, 12, 3, P.blue); }),
  b("pile-livres", 14, 12, true, (R) => { R(0, 8, 14, 4, P.blue); R(1, 4, 12, 4, P.terra); R(2, 0, 10, 4, P.olive); R(2, 9, 10, 1, P.paper); R(3, 5, 8, 1, P.paper); }),
];

export const BLOCKS: ReadonlyArray<Block> = [...TILES, ...FURNITURE];

/** Largeur de l'atlas, en tuiles. */
export const ATLAS_COLS = 16;

export interface Packed { block: Block; col: number; row: number; cols: number; rows: number }

/** Rangement des blocs dans l'atlas, ligne par ligne (toujours le même). */
export const PACKED: ReadonlyArray<Packed> = (() => {
  const out: Packed[] = [];
  let col = 0, row = 0, shelf = 0;
  for (const block of BLOCKS) {
    const cols = Math.ceil(block.w / 16), rows = Math.ceil(block.h / 16);
    if (col + cols > ATLAS_COLS) { col = 0; row += shelf; shelf = 0; }
    out.push({ block, col, row, cols, rows });
    col += cols;
    shelf = Math.max(shelf, rows);
  }
  return out;
})();

export const ATLAS_ROWS = Math.max(...PACKED.map((p) => p.row + p.rows));

/** Dessine tout l'atlas (ATLAS_COLS × ATLAS_ROWS tuiles de 16 px) avec `R`. */
export function paintAtlas(R: Paint): void {
  for (const p of PACKED) p.block.paint((x, y, w, h, c) => R(p.col * 16 + x, p.row * 16 + y, w, h, c));
}
