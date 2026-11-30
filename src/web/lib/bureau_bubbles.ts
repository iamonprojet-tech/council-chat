// Adapté de Munder Difflin (MIT), src/renderer/src/scene/office/ThoughtBubble.ts et
// OfficeFloor.tsx (resolveBubbleOverlaps) @ 41f900f5a2d3d6035fda99a5a91af952b8a45a1f, et de
// shahar061/the-office (ISC), src/renderer/src/office/characters/ToolBubble.ts
// @ 9a11be793321f19bf07e93a407e2dbaffe6151d7 — voir THIRD_PARTY_NOTICES.md.
//
// Bulles du bureau, logique pure (dessin : élément DOM `.v2-obub`). Ajouts de boby : contenu suivant
// en file pendant l'effacement, mode instantané (mouvement réduit), opacité continue au retour.

import { actionIcon, actionText, type BubbleIcon, type LiveAction } from "./bureau_live.ts";
import type { AgentSignals } from "./bureau_signals.ts";
import type { AgentView } from "./bureau_state.ts";
import { DESKS, spriteBounds, type Pose2D, type Spot } from "./office_scene.ts";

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

/** Seule une action finie s'attarde : une attente ou un état relu ne doit pas survivre à ce qui le contredit. */
const lingers = (c: BubbleContent | null): boolean => !!c && c.icon !== null && c.icon !== "attendre";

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
    return opts.after && lingers(b.content) ? { ...b, state: "lingering", t: 0, next: null } : { ...b, state: "fading-out", t: (1 - b.alpha) * FADE_OUT_S, next: null };
  }
  if (b.state === "hidden") return { ...HIDDEN_BUBBLE, state: "fading-in", content: c };
  if (opts.after && b.state !== "fading-in" && (sameContent(b.content, c) || lingers(b.content))) {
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
export const bubbleFloor = (s: Spot, p: Pose2D): number => (!p.walking && s.desk !== undefined ? DESKS[s.desk][1] - 9 : spriteBounds(p, 24).y);

/** Bornage dans la scène, façon info-bulle : la bulle glisse vers l'intérieur. */
export const clampRect = (r: Rect, boundsW: number, boundsH: number): Rect => ({
  ...r, x: Math.min(Math.max(r.x, 1), Math.max(1, boundsW - r.w - 1)), y: Math.min(Math.max(r.y, 1), Math.max(1, boundsH - r.h - 1)),
});

export interface BubbleAsk { w: number; h: number; /** abscisse du personnage */ x: number; /** bas de la zone libre : haut de l'écran du poste, ou de la tête */ floor: number }
const hit = (a: Rect, b: Rect, pad: number): boolean => a.x < b.x + b.w + pad && a.x + a.w + pad > b.x && a.y < b.y + b.h + pad && a.y + a.h + pad > b.y;

/**
 * Place les bulles sans chevauchement : sur aucun obstacle (plaques, têtes et corps des personnages, « +n »),
 * sur aucune autre bulle, dans la scène, toujours au-dessus de `floor` (donc jamais sur la tête de son personnage).
 * Chaque bulle essaie sa place d'origine, puis glisse de côté en restant au-dessus de son personnage, puis monte
 * d'une bulle au plus ; sinon `null` (son texte reste dans « Qui fait quoi » et l'info-bulle). Les plus basses
 * (puis les plus à gauche) passent d'abord : résultat stable d'une image à l'autre. Dans l'ordre reçu.
 */
export function placeBubbles(asks: BubbleAsk[], boundsW: number, boundsH: number, obstacles: Rect[], pad = 2): Array<Rect | null> {
  const out: Array<Rect | null> = asks.map(() => null);
  const placed: Rect[] = [...obstacles];
  const order = asks.map((_, i) => i).sort((a, b) => (asks[b].floor - asks[a].floor) || (asks[a].x - asks[b].x) || a - b);
  for (const i of order) {
    const { w, h, x, floor } = asks[i];
    const slide = Math.max(0, Math.floor(w / 2) - 3);
    let best: { r: Rect; cost: number } | null = null;
    for (const lift of [0, 1]) for (let step = 0; step <= slide; step += 2) for (const dx of step ? [step, -step] : [0]) {
      const r = clampRect({ x: x - w / 2 + dx, y: floor - h * 1.33 - lift * (h + pad), w, h }, boundsW, boundsH);
      const cost = lift * 1000 + Math.abs(dx);
      if (r.y + r.h <= floor && (!best || cost < best.cost) && !placed.some((p) => hit(r, p, pad))) best = { r, cost };
    }
    if (best) { out[i] = best.r; placed.push(best.r); }
  }
  return out;
}

export const WAIT_VERBS = new Set(["feuvert", "question"]);
export const sceneWait = (a: AgentView, act: LiveAction | undefined): boolean => (act ? WAIT_VERBS.has(act.verb) : a.status === "waiting");
/** Garde-fou dit en clair (bulle, liste, description de la scène) : le glyphe seul ne suffit pas. */
export const guardText = (sg: AgentSignals | undefined): string | null => (sg?.glyph === "arret" ? "garde-fou : travail arrêté" : sg?.glyph === "freine" ? "garde-fou : travail freiné" : null);

/**
 * Ce que dit la bulle d'une IA. Une attente d'accord passe avant tout ; puis « livré », le garde-fou, l'action en
 * cours (dont « a terminé, à relire »), l'état relu. Au repos ou d'état inconnu, rien (un texte creux n'apprend rien ;
 * la liste le dit). `named` : plusieurs IA attendent, chaque attente porte le nom de son IA.
 */
export function sceneContent(a: AgentView, act: LiveAction | undefined, sg: AgentSignals | undefined, named = false, subs = 0): BubbleContent | null {
  const wait = sceneWait(a, act);
  const who = (text: string): string => (wait && named ? `${a.name} ${text}` : text);
  if (!wait && sg?.cheer != null) return { text: "livré", icon: "livrer" };
  const guard = wait ? null : guardText(sg);
  if (guard) return { text: guard, icon: null };
  // Sa réponse est finie mais ses sous-agents travaillent encore : « a terminé » serait faux.
  if (act?.verb === "termine" && subs > 0) return { text: `suit ${subs} sous-agent${subs > 1 ? "s" : ""}`, icon: "attendre" };
  if (act) return { text: who(actionText(act)), icon: actionIcon(act) };
  return a.status === "idle" || a.status === "unknown" ? null : { text: who(a.bubble), icon: null };
}
