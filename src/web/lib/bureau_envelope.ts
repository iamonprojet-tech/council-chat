// Adapté de munder-difflin (MIT), src/renderer/src/scene/office/MessageEnvelope.ts @ 41f900f — voir THIRD_PARTY_NOTICES.md
// Le bureau v3 : une enveloppe vole d'une IA à une autre (ou vers « Vous ») sur un lien réel
// (bureau_links.ts), puis un anneau marque l'arrivée. Calcul gardé : durée = distance / 230 px/s
// bornée à 0,8-2 s, accélération puis freinage, arc de 38 px, balancement de ± 0,12 rad, fondus de
// 0,14 s et 0,22 s, anneau de 0,34 s. Changé : Pixi `Graphics` → dessin canvas au pixel, notre palette,
// fonctions pures (aucun état métier n'attend une enveloppe).

import type { Ctx } from "./office_draw.ts";

export type LinkKind = "relais" | "debat" | "accord" | "livraison";

/** Couleurs de la toile seulement : relais ciel, débat ocre, accord corail, livraison verte. */
export const ENVELOPE_COLOR: Record<LinkKind, string> = { relais: "#a9d0de", debat: "#d9b266", accord: "#e08476", livraison: "#86b795" };
const OUTLINE = "#4a3d35";
const RING = "#f6e7b8";

const ARC_LIFT = 38;
const SPEED = 230;
const MIN_DURATION = 0.8;
const MAX_DURATION = 2;
const FADE_IN = 0.14;
const FADE_OUT = 0.22;
const BURST = 0.34;
/** Au-delà, une nouvelle enveloppe ne part pas (le lien reste dans la liste et les panneaux). */
export const MAX_FLYING = 16;
export const ENVELOPE_W = 14;
export const ENVELOPE_H = 10;

/** Enveloppe lancée à `born` (ms) ; positions en pixels de la scène. */
export interface Envelope { sx: number; sy: number; ex: number; ey: number; duration: number; born: number; kind: LinkKind }
/** Une image : en vol (`ring` nul) ou anneau d'arrivée de rayon `ring`. */
export interface EnvelopeFrame { x: number; y: number; rot: number; alpha: number; ring: number | null; kind: LinkKind }

const easeInOut = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

/** Ajoute une enveloppe de `from` à `to`, sauf si 16 sont déjà en vol. */
export function launch(flying: Envelope[], from: { x: number; y: number }, to: { x: number; y: number }, kind: LinkKind, now: number): Envelope[] {
  if (flying.length >= MAX_FLYING) return flying;
  const duration = Math.min(MAX_DURATION, Math.max(MIN_DURATION, Math.hypot(to.x - from.x, to.y - from.y) / SPEED));
  return [...flying, { sx: from.x, sy: from.y, ex: to.x, ey: to.y, duration, born: now, kind }];
}

/** Image de l'enveloppe à `now` (ms), ou `null` une fois l'anneau joué. */
export function envelopeAt(e: Envelope, now: number): EnvelopeFrame | null {
  const el = Math.max(0, (now - e.born) / 1000);
  if (el < e.duration) {
    const t = el / e.duration;
    const k = easeInOut(t);
    // Arc : on interpole les extrémités et on soulève le milieu.
    const x = e.sx + (e.ex - e.sx) * k;
    const y = e.sy + (e.ey - e.sy) * k - ARC_LIFT * Math.sin(Math.PI * k);
    const fadeOut = t > 1 - FADE_OUT / e.duration ? Math.max(0, (1 - t) / (FADE_OUT / e.duration)) : 1;
    return { x: Math.round(x), y: Math.round(y), rot: Math.sin(el * 6) * 0.12, alpha: Math.min(Math.min(el / FADE_IN, 1), fadeOut), ring: null, kind: e.kind };
  }
  const bt = (el - e.duration) / BURST;
  return bt >= 1 ? null : { x: Math.round(e.ex), y: Math.round(e.ey), rot: 0, alpha: 1 - bt, ring: 3 + bt * 12, kind: e.kind };
}

/** L'enveloppe au pixel (14 × 10, contour encre, rabat en chevron), dessinée une fois dans un tampon. */
export function envelopePixels(R: (x: number, y: number, w: number, h: number, c: string) => void, kind: LinkKind): void {
  R(0, 0, ENVELOPE_W, ENVELOPE_H, OUTLINE);
  R(1, 1, ENVELOPE_W - 2, ENVELOPE_H - 2, ENVELOPE_COLOR[kind]);
  for (let i = 1; i <= 6; i++) { R(i, i, 1, 1, OUTLINE); R(ENVELOPE_W - 1 - i, i, 1, 1, OUTLINE); }
}

/** Une image : le tampon tourné (plus proche voisin, un appel), ou l'anneau en 12 points de 2 px. */
export function drawEnvelope(ctx: Ctx, f: EnvelopeFrame, stamp: CanvasImageSource): void {
  ctx.globalAlpha = f.alpha;
  if (f.ring === null) {
    ctx.save();
    ctx.translate(f.x, f.y);
    ctx.rotate(f.rot);
    ctx.drawImage(stamp, -ENVELOPE_W / 2, -ENVELOPE_H / 2);
    ctx.restore();
  } else {
    ctx.fillStyle = RING;
    for (let i = 0; i < 12; i++) ctx.fillRect(Math.round(f.x + Math.cos((i * Math.PI) / 6) * f.ring) - 1, Math.round(f.y + Math.sin((i * Math.PI) / 6) * f.ring) - 1, 2, 2);
  }
  ctx.globalAlpha = 1;
}
