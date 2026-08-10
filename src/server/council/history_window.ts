// Fenêtre glissante sur l'historique de conversation (audit ticket unique
// 2026-08-10, #48).
//
// LE problème d'origine du ticket : une session a atteint 1 989 505 tokens
// contre 1 000 000 au plafond. La cause n'est pas un message géant, c'est que
// `historyTurns()` renvoyait TOUT l'historique, et que cet historique repart
// en entier à CHAQUE appel de modèle — multiplié par le nombre de
// participants et de tours (le débat multiplie par 7).
//
// Trois mécanismes, dans cet ordre :
//   1. les tours démesurés (bulles de runs agentiques / moteur, qui accumulent
//      une ligne par appel d'outil) sont coupés en tête et en queue ;
//   2. au-delà de `keepRecentTurns`, les tours anciens sont condensés en UN
//      seul tour de résumé ;
//   3. si le budget n'est toujours pas tenu, on retire les tours les plus
//      anciens jusqu'à ce qu'il le soit.
//
// Le résumé est EXTRACTIF, pas généré par un modèle : résumer par LLM à chaque
// tour ajouterait un appel facturé à chaque envoi — ironique pour un dispositif
// de maîtrise du coût — et rendrait la fonction non déterministe, donc
// intestable. On garde qui a dit quoi et la première phrase de chaque tour.

import type { ChatTurn } from "../connectors/types.ts";

export interface HistoryWindowOptions {
  /** Budget total de l'historique, en caractères (~4 caractères par token). */
  maxChars: number;
  /** Nombre de tours récents conservés intégralement. */
  keepRecentTurns: number;
  /** Au-delà, un tour est coupé en son milieu. */
  maxTurnChars: number;
}

export const DEFAULT_WINDOW: HistoryWindowOptions = {
  maxChars: 120_000,
  keepRecentTurns: 12,
  maxTurnChars: 6_000,
};

/**
 * Plafond par mode. Ce n'est pas une préférence esthétique : l'historique
 * repart une fois PAR APPEL, et le nombre d'appels dépend du mode. Un débat à
 * 7 agents sur 3 tours, c'est 22 appels — le même historique 22 fois. Les
 * modes qui se déploient en éventail ont donc un budget par appel plus serré.
 */
export const MODE_WINDOW: Record<string, HistoryWindowOptions> = {
  debate: { maxChars: 40_000, keepRecentTurns: 8, maxTurnChars: 4_000 },
  discussion: { maxChars: 60_000, keepRecentTurns: 10, maxTurnChars: 4_000 },
  boss: { maxChars: 80_000, keepRecentTurns: 10, maxTurnChars: 5_000 },
};

/**
 * Fenêtre applicable à un mode. `override` est la valeur brute du réglage
 * `context.window` (JSON `{ "<mode>": { maxChars, ... } }`) : configurable
 * sans redéploiement, et sans jamais faire échouer un tour si elle est
 * illisible — dans ce cas on retombe sur les valeurs par défaut.
 */
export function windowForMode(mode: string, override?: string | null): HistoryWindowOptions {
  const base = MODE_WINDOW[mode] ?? DEFAULT_WINDOW;
  if (!override) return base;
  try {
    const parsed = JSON.parse(override) as Record<string, Partial<HistoryWindowOptions>>;
    const pour = parsed?.[mode];
    if (!pour) return base;
    const fusion = { ...base, ...pour };
    // Une valeur absurde (0, négative, non numérique) rendrait l'historique
    // vide sans que personne comprenne pourquoi.
    const valide = (n: unknown, def: number): number =>
      typeof n === "number" && Number.isFinite(n) && n > 0 ? n : def;
    return {
      maxChars: valide(fusion.maxChars, base.maxChars),
      keepRecentTurns: valide(fusion.keepRecentTurns, base.keepRecentTurns),
      maxTurnChars: valide(fusion.maxTurnChars, base.maxTurnChars),
    };
  } catch {
    return base;
  }
}

/** Première phrase utile d'un tour, pour le résumé extractif. */
function firstSentence(content: string, max = 160): string {
  const plat = content.replace(/\s+/g, " ").trim();
  if (plat.length <= max) return plat;
  const coupe = plat.slice(0, max);
  const dernierEspace = coupe.lastIndexOf(" ");
  return `${dernierEspace > max * 0.6 ? coupe.slice(0, dernierEspace) : coupe}…`;
}

/**
 * Coupe un tour trop long en gardant le début ET la fin : sur une bulle de run,
 * le début porte l'objectif et la fin le résultat — c'est le ventre (la liste
 * des appels d'outils) qui ne sert à rien au modèle suivant.
 */
export function truncateTurn(turn: ChatTurn, maxTurnChars: number): ChatTurn {
  if (turn.content.length <= maxTurnChars) return turn;
  const garde = Math.floor((maxTurnChars - 80) / 2);
  if (garde <= 0) return { ...turn, content: turn.content.slice(0, maxTurnChars) };
  const coupes = turn.content.length - garde * 2;
  return {
    ...turn,
    content:
      `${turn.content.slice(0, garde)}\n\n` +
      `[… ${coupes} caractères coupés — trace complète consultable dans le cockpit …]\n\n` +
      `${turn.content.slice(-garde)}`,
  };
}

/**
 * Condense des tours anciens en un unique tour de contexte.
 *
 * `maxLines` borne le résumé lui-même : sans cette borne, condenser 500 tours
 * produit un « résumé » de plusieurs dizaines de milliers de caractères, et le
 * plafond ne peut plus être tenu. On garde les tours les plus RÉCENTS des
 * anciens, et on dit combien ont été omis plutôt que de les taire.
 */
export function summarizeTurns(turns: ChatTurn[], maxLines = 40): ChatTurn | null {
  if (turns.length === 0) return null;
  const gardes = turns.slice(-maxLines);
  const omis = turns.length - gardes.length;
  const lignes = gardes.map((t) => `- ${t.name} : ${firstSentence(t.content)}`);
  const entete =
    `Résumé des ${turns.length} tours précédents de cette conversation ` +
    `(condensés pour tenir dans la fenêtre de contexte)` +
    (omis > 0 ? `, dont ${omis} plus anciens omis` : "") +
    " :";
  return { role: "user", name: "Résumé", content: `${entete}\n${lignes.join("\n")}` };
}

function totalChars(turns: ChatTurn[]): number {
  return turns.reduce((n, t) => n + t.content.length, 0);
}

/**
 * Applique la fenêtre. Ne renvoie JAMAIS plus de `maxChars` caractères, sauf
 * si un seul tour récent dépasse déjà le budget à lui seul — auquel cas on
 * garde ce tour coupé plutôt que de renvoyer un historique vide.
 */
export function buildHistoryWindow(
  turns: ChatTurn[],
  opts: HistoryWindowOptions = DEFAULT_WINDOW,
): ChatTurn[] {
  const coupes = turns.map((t) => truncateTurn(t, opts.maxTurnChars));
  if (totalChars(coupes) <= opts.maxChars && coupes.length <= opts.keepRecentTurns) {
    return coupes;
  }

  const recents = coupes.slice(-opts.keepRecentTurns);
  const anciens = coupes.slice(0, Math.max(0, coupes.length - opts.keepRecentTurns));
  // Le résumé ne peut pas manger plus du tiers du budget : il doit rester de
  // la place pour les tours récents, qui portent la question en cours.
  const brut = summarizeTurns(anciens);
  const resume = brut ? truncateTurn(brut, Math.floor(opts.maxChars / 3)) : null;

  let fenetre = resume ? [resume, ...recents] : [...recents];
  // Toujours trop gros : on retire les plus anciens des tours récents. Le
  // résumé reste en tête — c'est lui qui porte le fil de la conversation.
  while (fenetre.length > 1 && totalChars(fenetre) > opts.maxChars) {
    fenetre = resume ? [resume, ...fenetre.slice(2)] : fenetre.slice(1);
  }
  return fenetre;
}
