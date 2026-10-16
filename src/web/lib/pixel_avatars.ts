// Avatars pixel art des IA (interface v2), portés de la maquette validée
// (design-v2/assets/pixel.js) : couleurs, coiffure et signes de chaque IA. Le
// dessin (18 × 32) est fait par lib/pixel_composer.ts. Aucun asset externe.

export type Cell = string | null;
export type Grid = Cell[][];
export type Pose = "front" | "back" | "side";
/** 0 debout, 1 et 2 marche, 3 assis (sans jambes), 4, 6 et 7 frappe au clavier, 5 rebond de la marche, 8 et 9 lecture. */
export type Frame = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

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
