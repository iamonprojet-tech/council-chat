// Adapté de Munder Difflin (MIT), src/renderer/src/scene/office/Character.ts @ 41f900f (glyphes
// l. 733-766, halo l. 566-579, acclamation l. 383-406 et 644-664), lui-même adapté de
// shahar061/the-office (ISC), src/renderer/src/office/characters/Character.ts @ 9a11be7 — voir
// THIRD_PARTY_NOTICES.md. Changements : `Graphics.rect().fill()` → `fillRect` sur Canvas 2D, palette
// de boby, confettis tirés d'une graine (même acclamation = même dessin), rythmes sous 3 Hz, et
// `t = null` (pause, mouvement réduit) : tout figé, glyphes visibles, aucun confetti.

import type { Ctx } from "./office_draw.ts";

/** Signal à côté de la tête d'une IA : attente d'accord, garde-fou (freiné, arrêté), rangement de la mémoire, travail fini. */
export type Glyph = "attente" | "freine" | "arret" | "rangement" | "etincelle";

// Encres d'au moins 3:1 sur le fond crème de la pastille.
const INK = { bord: "#2a2320", fond: "#fbf7ef", attente: "#c2412b", freine: "#a8461f", freineOff: "#8f8270", arret: "#8f2a1a", rangement: "#8e4f7c", etincelle: "#8a5a0b" };
const CONFETTI = ["#e6c07a", "#2f8077", "#6b7a36", "#4f6d8f", "#8e4f7c"];
export const CHEER_MS = 1_600;

/** Halo de travail qui respire (période 1,2 s) ; figé : opacité et taille du halo immobile. */
export function halo(t: number | null): { alpha: number; scale: number } {
  if (t === null) return { alpha: 0.28, scale: 1 };
  const p = (Math.sin(((t / 1000) * Math.PI) / 0.6) + 1) / 2;
  return { alpha: 0.18 + 0.27 * p, scale: 0.95 + 0.15 * p };
}

/**
 * Dessine le glyphe dans une pastille de 10 × 11 (fond crème, bord sombre, lisible de jour comme de nuit),
 * coin haut-gauche en (`x`, `y`) ; `t` en ms, `null` = figé.
 */
export function drawGlyph(ctx: Ctx, g: Glyph, x: number, y: number, t: number | null): void {
  const s = t === null ? null : t / 1000;
  // « ! » qui clignote : pastille 0,4 s visible, 0,4 s cachée (1,25 Hz).
  if (g === "attente" && s !== null && Math.floor(s / 0.4) % 2 === 1) return;
  const R = (dx: number, dy: number, w: number, h: number, c: string): void => {
    ctx.fillStyle = c; ctx.fillRect(Math.round(x + dx), Math.round(y + dy), Math.round(w), Math.round(h));
  };
  R(0, 0, 10, 11, INK.bord); R(1, 1, 8, 9, INK.fond);
  if (g === "attente") {
    R(4, 2, 2, 4, INK.attente); R(4, 7, 2, 2, INK.attente);
  } else if (g === "arret") {
    R(2, 3, 6, 6, INK.arret); R(3, 5, 4, 2, INK.fond); // sens interdit : travail arrêté par le garde-fou
  } else if (g === "etincelle") {
    const k = 1 + Math.round(((s === null ? 1 : Math.sin(s * 6)) + 1)); // 1 à 3 px, moins d'un battement par seconde
    R(4, 5 - k, 2, 2 + 2 * k, INK.etincelle); R(4 - k, 5, 2 + 2 * k, 2, INK.etincelle);
  } else if (g === "rangement") {
    // Carton qui se tasse : la mémoire est rangée (compactage).
    const k = 2 + 2 * Math.round((s === null ? 0 : Math.sin(s * 4)) + 1);
    R(5 - k / 2, 10 - k, k, k, INK.rangement);
  } else {
    // Garde-fou qui freine : anneau de quatre points, un seul allumé, qui tourne (un tour par seconde).
    const lit = s === null ? 0 : Math.floor(s * 4) % 4;
    [[4, 2], [6, 5], [4, 8], [2, 5]].forEach(([dx, dy], i) => R(dx, dy, 2, 2, i === lit ? INK.freine : INK.freineOff));
  }
}

/** Tirage reproductible (mulberry32). */
function rand(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 14 confettis à `ms` depuis le début de l'acclamation (relatifs au haut de la tête, jaillis de côté sous la bulle) ; rien après 1,6 s. */
export function confetti(seed: number, ms: number): Array<{ x: number; y: number; c: string; alpha: number }> {
  if (ms >= CHEER_MS) return [];
  const r = rand(seed), t = ms / 1000;
  const alpha = Math.max(0, Math.min(1, (1.45 - t) / 0.5));
  return Array.from({ length: 14 }, (_, i) => {
    const x0 = (r() - 0.5) * 8, y0 = 8 - r() * 4, vx = (r() < 0.5 ? -1 : 1) * (14 + r() * 30), vy = -18 - r() * 22;
    return { x: x0 + vx * t, y: y0 + vy * t + 55 * t * t, c: CONFETTI[i % CONFETTI.length], alpha };
  });
}
