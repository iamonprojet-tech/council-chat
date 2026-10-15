// Avatars pixel art des IA (interface v2), portés de la maquette validée
// (design-v2/assets/pixel.js) : personnages dessinés pixel par pixel sur une
// grille de 16 × 24, contour automatique, ombrage à droite. Aucun asset externe.

export type Cell = string | null;
export type Grid = Cell[][];
export type Pose = "front" | "back" | "side";
/** 0 debout, 1 et 2 marche, 3 assis (sans jambes), 4 frappe au clavier. */
export type Frame = 0 | 1 | 2 | 3 | 4;

export const OUT = "#2a2320";

export type Style = "bun" | "short" | "twobuns" | "curly" | "bob" | "beanie" | "curlylong" | "pixie";
type Accessory = "glasses" | "headphones" | "beard" | "overalls";

export interface Look {
  name: string;
  color: string;
  skin: string; skinS: string;
  hair: string; hairS: string;
  top: string; topS: string;
  pants: string; shoes: string;
  style: Style;
  hat?: string; hatS?: string;
  acc: Accessory[];
}

// Chaque IA a sa silhouette, sa couleur et un détail qui la distingue.
export const LOOKS = {
  claude:   { name: "Claude",    color: "#B8862E", skin: "#E8B796", skinS: "#CF9A78", hair: "#8A4A2A", hairS: "#6E3A20", top: "#C9963E", topS: "#A87A2C", pants: "#4A4038", shoes: "#2E2724", style: "bun", acc: ["glasses"] },
  codex:    { name: "Codex",     color: "#4F6D8F", skin: "#C68E68", skinS: "#A9764F", hair: "#2B2522", hairS: "#1C1816", top: "#4F6D8F", topS: "#3E5674", pants: "#35363C", shoes: "#1F1F22", style: "short", acc: ["headphones"] },
  gemini:   { name: "Gemini",    color: "#2F8077", skin: "#F0C9A8", skinS: "#D9AE8B", hair: "#1F1B22", hairS: "#141116", top: "#2F8077", topS: "#246459", pants: "#3E3A44", shoes: "#25222A", style: "twobuns", acc: [] },
  deepseek: { name: "DeepSeek",  color: "#5560A8", skin: "#A8704E", skinS: "#8C5B3D", hair: "#9A948C", hairS: "#7D7770", top: "#5560A8", topS: "#434C8A", pants: "#3A3630", shoes: "#24211D", style: "curly", acc: ["beard"] },
  kimi:     { name: "Kimi",      color: "#8E4F7C", skin: "#EAC0A0", skinS: "#D2A483", hair: "#D9B266", hairS: "#B8913F", top: "#8E4F7C", topS: "#733E64", pants: "#3B3540", shoes: "#26222A", style: "bob", acc: [] },
  grok:     { name: "Grok",      color: "#55555F", skin: "#C9926C", skinS: "#AD7A56", hair: "#3A3634", hairS: "#262321", top: "#55555F", topS: "#43434B", pants: "#2C2C31", shoes: "#1B1B1E", style: "short", acc: ["beard"] },
  locale:   { name: "IA locale", color: "#6B7A36", skin: "#D9A27E", skinS: "#BF8763", hair: "#5A3A28", hairS: "#452C1E", top: "#8A6440", topS: "#6E4F32", pants: "#6E4F32", shoes: "#2E2420", style: "beanie", hat: "#6B7A36", hatS: "#56632A", acc: ["overalls"] },
} satisfies Record<string, Look>;

export type LookKey = keyof typeof LOOKS;

export const grid = (w: number, h: number): Grid => Array.from({ length: h }, () => Array<Cell>(w).fill(null));

export function rect(g: Grid, x: number, y: number, w: number, h: number, c: Cell): void {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (g[j] && i >= 0 && i < g[0].length) g[j][i] = c;
}

export function px(g: Grid, x: number, y: number, c: Cell): void {
  if (g[y] && x >= 0 && x < g[0].length) g[y][x] = c;
}

/** Contour : toute case vide qui touche une case pleine prend la couleur `c`. */
export function outline(g: Grid, c: string = OUT): Grid {
  const h = g.length, w = g[0].length, o = grid(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (g[y][x]) { o[y][x] = g[y][x]; continue; }
    if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => g[y + dy]?.[x + dx])) o[y][x] = c;
  }
  return o;
}

function hair(g: Grid, L: Look, back: boolean): void {
  const H = L.hair, S = L.hairS;
  const full = (): void => { rect(g, 4, 2, 8, 9, H); rect(g, 11, 3, 1, 8, S); };
  switch (L.style) {
    case "bun":
      rect(g, 6, 0, 4, 2, H); px(g, 9, 0, S); px(g, 9, 1, S);
      if (back) { full(); px(g, 7, 9, S); px(g, 8, 9, S); break; }
      rect(g, 4, 2, 8, 2, H); rect(g, 4, 4, 2, 1, H); rect(g, 10, 4, 2, 1, S); rect(g, 4, 5, 1, 4, H); rect(g, 11, 5, 1, 4, S); px(g, 11, 2, S); px(g, 11, 3, S);
      break;
    case "short":
      if (back) { rect(g, 4, 2, 8, 8, H); rect(g, 11, 3, 1, 7, S); break; }
      rect(g, 4, 2, 8, 2, H); rect(g, 5, 4, 4, 1, H); rect(g, 4, 4, 1, 2, H); rect(g, 11, 3, 1, 3, S);
      break;
    case "twobuns":
      rect(g, 2, 1, 3, 3, H); rect(g, 11, 1, 3, 3, S);
      if (back) { full(); break; }
      rect(g, 4, 2, 8, 2, H); rect(g, 4, 4, 1, 5, H); rect(g, 11, 4, 1, 5, S); rect(g, 5, 4, 2, 1, H); px(g, 10, 4, S);
      break;
    case "curly":
      [4, 6, 8, 10].forEach((x) => px(g, x, 1, H)); px(g, 11, 1, S);
      if (back) { rect(g, 3, 2, 10, 8, H); rect(g, 12, 3, 1, 7, S); px(g, 5, 4, S); px(g, 8, 6, S); px(g, 10, 3, S); break; }
      rect(g, 4, 2, 8, 2, H); rect(g, 3, 3, 1, 4, H); rect(g, 12, 3, 1, 4, S); px(g, 5, 4, H); px(g, 7, 4, H); px(g, 9, 4, H); px(g, 10, 4, S);
      break;
    case "bob":
      if (back) { rect(g, 3, 2, 10, 9, H); rect(g, 12, 3, 1, 8, S); rect(g, 3, 10, 10, 1, S); break; }
      rect(g, 4, 2, 8, 2, H); rect(g, 5, 4, 6, 1, H); rect(g, 3, 3, 2, 8, H); rect(g, 11, 3, 2, 8, S); px(g, 5, 5, H); px(g, 10, 5, S);
      break;
    case "beanie":
      px(g, 7, 0, L.hatS!); px(g, 8, 0, L.hatS!);
      rect(g, 4, 1, 8, 3, L.hat!); rect(g, 11, 1, 1, 3, L.hatS!); rect(g, 4, 4, 8, 1, L.hatS!);
      if (back) { rect(g, 4, 5, 8, 5, H); rect(g, 11, 5, 1, 5, S); break; }
      px(g, 4, 5, H); px(g, 11, 5, S);
      break;
    case "curlylong":
      if (back) { rect(g, 2, 1, 12, 12, H); rect(g, 12, 2, 2, 11, S); [3, 6, 9].forEach((x) => px(g, x, 12, null)); px(g, 5, 4, S); px(g, 9, 7, S); break; }
      rect(g, 3, 1, 10, 3, H); rect(g, 12, 1, 1, 3, S); px(g, 2, 2, H); px(g, 13, 2, S);
      rect(g, 2, 3, 2, 10, H); rect(g, 12, 3, 2, 10, S); rect(g, 4, 4, 3, 1, H); px(g, 9, 4, H); px(g, 10, 4, S); px(g, 11, 4, S);
      [2, 13].forEach((x) => px(g, x, 12, null));
      break;
    case "pixie":
      if (back) { rect(g, 4, 2, 8, 8, H); rect(g, 11, 3, 1, 7, S); break; }
      rect(g, 4, 2, 8, 2, H); rect(g, 4, 4, 4, 1, H); rect(g, 4, 5, 1, 2, H); rect(g, 11, 3, 1, 3, S); px(g, 10, 4, S);
      break;
  }
}

/** Personnage entier, contour compris. */
export function person(key: LookKey, pose: Pose, frame: Frame): Grid {
  return figure(LOOKS[key], pose, frame, (g) => {
    if (key === "claude") { px(g, 7, 12, "#efe3cf"); px(g, 8, 12, "#efe3cf"); rect(g, 7, 13, 2, 4, "#efe3cf"); }
    if (key === "kimi") { px(g, 7, 12, "#f2e6dc"); px(g, 8, 12, "#f2e6dc"); }
  });
}

/** Personnage d'après une apparence ; `detail` dessine le col, de face seulement. */
export function figure(L: Look, pose: Pose, frame: Frame, detail?: (g: Grid) => void): Grid {
  const g = grid(16, 24);
  const back = pose === "back";
  // tête
  rect(g, 5, 4, 6, 7, L.skin); rect(g, 10, 5, 1, 6, L.skinS);
  px(g, 4, 7, L.skin); px(g, 11, 7, L.skinS);
  rect(g, 7, 11, 2, 1, L.skinS);
  // corps
  rect(g, 5, 12, 6, 6, L.top); rect(g, 10, 12, 1, 6, L.topS);
  rect(g, 4, 13, 1, 4, L.top); rect(g, 11, 13, 1, 4, L.topS);
  const typing = frame === 4;
  if (!typing) { px(g, 4, 17, L.skin); px(g, 11, 17, L.skinS); }
  if (L.acc.includes("overalls") && !back) { rect(g, 6, 13, 4, 5, L.pants); px(g, 6, 12, L.pants); px(g, 9, 12, L.pants); px(g, 7, 14, "#c9a46a"); }
  if (detail && !back) detail(g);
  if (frame !== 3 && frame !== 4) {
    rect(g, 5, 18, 6, 1, L.pants);
    const lift = frame === 1 ? [0, 1] : frame === 2 ? [1, 0] : [0, 0];
    rect(g, 5, 19, 2, 2 - lift[0], L.pants); rect(g, 9, 19, 2, 2 - lift[1], L.pants);
    rect(g, 5, 21 - lift[0], 2, 1, L.shoes); rect(g, 9, 21 - lift[1], 2, 1, L.shoes);
  }
  // visage
  if (!back) {
    px(g, 6, 7, OUT); px(g, 9, 7, OUT);
    px(g, 7, 9, L.skinS); px(g, 8, 9, L.skinS);
    if (L.acc.includes("glasses")) { const f = "#6b5446"; [5, 6, 7, 8, 9, 10].forEach((x) => px(g, x, 6, f)); px(g, 5, 7, f); px(g, 7, 7, f); px(g, 8, 7, f); px(g, 10, 7, f); px(g, 6, 7, OUT); px(g, 9, 7, OUT); }
    if (L.acc.includes("beard")) { rect(g, 5, 9, 6, 2, L.hair); rect(g, 10, 9, 1, 2, L.hairS); px(g, 7, 9, L.skinS); px(g, 8, 9, L.skinS); }
  }
  hair(g, L, back);
  if (L.acc.includes("headphones")) { rect(g, 4, 1, 8, 1, "#5a5f68"); rect(g, 3, 2, 1, 4, "#5a5f68"); rect(g, 12, 2, 1, 4, "#454a52"); rect(g, 3, 6, 1, 3, "#c9573a"); rect(g, 12, 6, 1, 3, "#a8452d"); }
  if (typing) { rect(g, 4, 13, 1, 3, L.top); rect(g, 11, 13, 1, 3, L.topS); }
  return outline(g);
}

/** Portrait (tête et épaules, 14 × 15) pour les avatars de l'interface. */
export function portrait(key: LookKey): Grid {
  return person(key, "front", 3).slice(0, 15).map((row) => row.slice(1, 15));
}

/** Plages horizontales d'une même couleur : un `<rect>` par plage. */
export function runs(g: Grid): Array<{ x: number; y: number; w: number; fill: string }> {
  const out: Array<{ x: number; y: number; w: number; fill: string }> = [];
  g.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const fill = row[x];
      if (!fill) { x++; continue; }
      let n = 1;
      while (x + n < row.length && row[x + n] === fill) n++;
      out.push({ x, y, w: n, fill });
      x += n;
    }
  });
  return out;
}

/** Connecteur boby → personnage. `null` : aucun personnage, on garde le logo. */
export function lookFor(connectorId: string): LookKey | null {
  const id = connectorId.replace(/_api$/, "");
  if (id === "ollama" || id === "boby-local") return "locale";
  return Object.hasOwn(LOOKS, id) ? (id as LookKey) : null;
}
