// Adapté de Munder Difflin (MIT), src/renderer/src/scene/office/ThoughtBubble.ts et
// OfficeFloor.tsx (resolveBubbleOverlaps) @ 41f900f5a2d3d6035fda99a5a91af952b8a45a1f, et de
// shahar061/the-office (ISC), src/renderer/src/office/characters/ToolBubble.ts
// @ 9a11be793321f19bf07e93a407e2dbaffe6151d7 — voir THIRD_PARTY_NOTICES.md.
//
// Bulles du bureau, logique pure (dessin : élément DOM `.v2-obub`). Ajouts de boby : contenu suivant
// en file pendant l'effacement, mode instantané (mouvement réduit), opacité continue au retour.

import type { BubbleIcon } from "./bureau_live.ts";
import { DESKS, type Pose2D, type Spot } from "./office_scene.ts";

export const FADE_IN_S = 0.15;
export const FADE_OUT_S = 0.3;
export const LINGER_S = 1.2;
export const DOTS_S = 0.45;
/** Texte de la bulle « réfléchit » : remplacé par des points animés. */
export const THINKING = "…";

export type BubbleState = "hidden" | "fading-in" | "visible" | "lingering" | "fading-out";
export interface BubbleContent { text: string; icon: BubbleIcon | null }
/** `next` : contenu montré une fois l'effacement fini ; `t` : temps dans l'état (s) ; `dots` : temps de réflexion (s). */
export interface Bubble { state: BubbleState; content: BubbleContent | null; next: BubbleContent | null; t: number; alpha: number; dots: number }

export const HIDDEN_BUBBLE: Bubble = { state: "hidden", content: null, next: null, t: 0, alpha: 0, dots: 0 };

const sameContent = (a: BubbleContent | null, b: BubbleContent | null): boolean => a === b || (!!a && !!b && a.text === b.text && a.icon === b.icon);

/**
 * Nouveau contenu. `null` : plus rien à dire, la bulle s'efface (après s'être attardée si `after`).
 * `after` : le contenu actuel s'attarde et s'efface d'abord (fin d'une action). `instant` : aucun fondu.
 */
export function bubbleTo(b: Bubble, c: BubbleContent | null, opts: { instant: boolean; after?: boolean }): Bubble {
  if (opts.instant) return c ? { ...HIDDEN_BUBBLE, state: "visible", content: c, alpha: 1 } : HIDDEN_BUBBLE;
  if (c === null) {
    if (b.state !== "visible" && b.state !== "fading-in") return { ...b, next: null };
    // Fin d'une action : elle s'attarde ; un état relu s'efface tout de suite, depuis son opacité.
    return opts.after ? { ...b, state: "lingering", t: 0, next: null } : { ...b, state: "fading-out", t: (1 - b.alpha) * FADE_OUT_S, next: null };
  }
  if (b.state === "hidden") return { ...HIDDEN_BUBBLE, state: "fading-in", content: c };
  if (opts.after && b.state !== "fading-in") {
    if (sameContent(b.content, c)) return { ...b, state: "visible", t: 0, alpha: 1, next: null };
    return b.state === "visible" ? { ...b, state: "lingering", t: 0, next: c } : { ...b, next: c };
  }
  const dots = sameContent(b.content, c) ? b.dots : 0;
  // En train de s'effacer : revient depuis son opacité. Déjà levée : texte remplacé sur place.
  if (b.state === "fading-out") return { ...b, state: "fading-in", content: c, next: null, t: b.alpha * FADE_IN_S, dots };
  return b.state === "fading-in" ? { ...b, content: c, next: null, dots } : { ...b, state: "visible", content: c, next: null, alpha: 1, dots };
}

/** Avance la bulle de `dt` secondes. */
export function stepBubble(b: Bubble, dt: number): Bubble {
  const t = b.t + dt;
  const dots = b.content?.text === THINKING ? b.dots + dt : 0;
  switch (b.state) {
    case "fading-in":
      return t >= FADE_IN_S ? { ...b, state: "visible", t: 0, alpha: 1, dots } : { ...b, t, alpha: t / FADE_IN_S, dots };
    case "lingering":
      return t >= LINGER_S ? { ...b, state: "fading-out", t: 0, dots } : { ...b, t, dots };
    case "fading-out":
      if (t < FADE_OUT_S) return { ...b, t, alpha: 1 - t / FADE_OUT_S, dots };
      return b.next ? { ...HIDDEN_BUBBLE, state: "fading-in", content: b.next } : HIDDEN_BUBBLE;
    default:
      return dots === b.dots ? b : { ...b, dots };
  }
}

/** La bulle change d'elle-même : il faut des images. */
export const bubbleBusy = (b: Bubble): boolean => b.state === "fading-in" || b.state === "lingering" || b.state === "fading-out" || b.content?.text === THINKING;

/** Texte affiché : « . », « .. », « ... » en réflexion (« … » fixe sans animation). */
export function bubbleText(b: Bubble, instant: boolean): string {
  const text = b.content ? b.content.text : "";
  return text !== THINKING || instant ? text : ".".repeat((Math.floor(b.dots / DOTS_S) % 3) + 1);
}

export interface Rect { x: number; y: number; w: number; h: number }

/**
 * Ordonnée sous laquelle la bulle ne descend pas : le haut de l'écran du poste où l'IA est assise
 * (moniteur dessiné 9 px au-dessus du bureau, `desk` dans office_draw.ts), sinon le haut de sa tête.
 */
export const bubbleFloor = (s: Spot, p: Pose2D): number => (!p.walking && s.desk !== undefined ? DESKS[s.desk][1] - 9 : p.y);

/** Bornage dans la scène, façon info-bulle : la bulle glisse vers l'intérieur. */
export const clampRect = (r: Rect, boundsW: number, boundsH: number): Rect => ({
  ...r, x: Math.min(Math.max(r.x, 1), Math.max(1, boundsW - r.w - 1)), y: Math.min(Math.max(r.y, 1), Math.max(1, boundsH - r.h - 1)),
});

/**
 * Anti-chevauchement : les bulles les plus basses (puis les plus à gauche) gardent leur place, les
 * autres montent au-dessus ; ajout de boby : sous le bord `top` de la scène, elles descendent sous
 * la bulle gênante. Calculé depuis les rectangles de base : stable d'une image à l'autre.
 * Renvoie le décalage vers le haut de chaque bulle (négatif : vers le bas), dans l'ordre reçu.
 * Ajout de boby : `fixed` (plaques de nom) sont des obstacles qui ne bougent pas.
 */
export function resolveBubbleOverlaps(rects: Rect[], pad = 2, top = 1, fixed: Rect[] = []): number[] {
  const lifts = rects.map(() => 0);
  const order = rects.map((r, i) => ({ ...r, i })).sort((a, b) => (b.y + b.h) - (a.y + a.h) || a.x - b.x || a.i - b.i);
  const placed: Rect[] = [...fixed];
  for (const it of order) {
    let y = it.y;
    let moved = true, down = false;
    for (let guard = 0; moved && guard < 12; guard++) {
      moved = false;
      for (const p of placed) {
        if (it.x < p.x + p.w + pad && it.x + it.w + pad > p.x && y < p.y + p.h + pad && y + it.h + pad > p.y) {
          down ||= p.y - it.h - pad < top; // une fois descendue, elle ne remonte plus (pas d'oscillation)
          y = down ? p.y + p.h + pad : p.y - it.h - pad;
          moved = true;
        }
      }
    }
    placed.push({ x: it.x, y, w: it.w, h: it.h });
    lifts[it.i] = it.y - y;
  }
  return lifts;
}
