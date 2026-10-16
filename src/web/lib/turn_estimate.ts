// Estimation du coût d'un tour AVANT de l'envoyer (audit ticket unique
// 2026-08-10, P2 #38).
//
// Le cockpit ne disait jamais ce qu'un envoi allait coûter. En mode débat ou
// discussion, un seul Entrée déclenche des dizaines d'appels : c'est exactement
// le mécanisme qui a mené une session à 1 989 505 tokens (#48). L'estimation
// est volontairement grossière — elle sert à distinguer « quelques centimes »
// de « plus d'un dollar », pas à facturer.

import { AGENT_RATES, FALLBACK_RATE } from "./pricing.ts";
import { MODE_LABEL } from "./modes.ts";
import type { Mode } from "./types.ts";

/** Longueur moyenne d'une réponse d'agent, en tokens. Ordre de grandeur. */
const OUTPUT_TOKENS_PER_CALL = 700;
const CHARS_PER_TOKEN = 4;

export interface TurnEstimateInput {
  mode: Mode;
  /** Ids des connecteurs qui vont répondre. */
  participantIds: string[];
  /** Plafond total de prises de parole en mode discussion. */
  maxRounds: number;
  /** Longueur du prompt saisi. */
  promptChars: number;
  /** Longueur de l'historique déjà accumulé, renvoyé à CHAQUE appel. */
  historyChars: number;
}

export interface TurnEstimate {
  /** Nombre d'appels de modèle que ce tour va déclencher. */
  calls: number;
  usd: number;
}

/**
 * Appels déclenchés par un tour, par mode. Un mode inconnu retombe sur « une
 * passe par participant » : sous-estimer vaut mieux qu'inventer un multiplicateur.
 */
export function callsForTurn(mode: Mode, participants: number, maxRounds: number): number {
  if (participants <= 0) return 0;
  switch (mode) {
    // 3 tours contradictoires, plus la synthèse du juge.
    case "debate":
      return participants * 3 + 1;
    // Les IA se répondent en boucle, sous un plafond total choisi par l'humain.
    case "discussion":
      return Math.max(1, maxRounds);
    // Routeur Boby, puis une passe par participant hérité.
    case "boby":
      return participants + 1;
    // Un chef propose, les autres auditent, puis une synthèse.
    case "boss":
      return participants + 1;
    // Planner moteur : chef + jusqu'à 2 audits + consolidation du chef dès
    // qu'un audit existe. L'exécution agentique et la revue viennent ensuite.
    case "projet": {
      const auditors = Math.min(Math.max(participants - 1, 0), 2);
      return 1 + auditors + (auditors > 0 ? 1 : 0);
    }
    default:
      return participants;
  }
}

export function estimateTurnCost(input: TurnEstimateInput): TurnEstimate {
  const discussionGateCalls =
    input.mode === "discussion" &&
    input.participantIds.includes("claude") &&
    input.participantIds.includes("codex")
      ? 2
      : 0;
  const calls =
    callsForTurn(input.mode, input.participantIds.length, input.maxRounds) +
    discussionGateCalls;
  if (calls === 0) return { calls: 0, usd: 0 };

  const inputTokens = (input.historyChars + input.promptChars) / CHARS_PER_TOKEN;
  // Tarif moyen des participants : le tour est réparti entre eux.
  const rates = input.participantIds.map((id) => AGENT_RATES[id] ?? FALLBACK_RATE);
  const avgIn = rates.reduce((a, r) => a + r.input, 0) / rates.length;
  const avgOut = rates.reduce((a, r) => a + r.output, 0) / rates.length;

  const usd = calls * (inputTokens * avgIn + OUTPUT_TOKENS_PER_CALL * avgOut);
  return { calls, usd };
}

/**
 * Seuil au-delà duquel un envoi demande confirmation. Volontairement bas : le
 * but est d'attraper le tour qui part à 30 appels sans que personne l'ait voulu,
 * pas de commenter chaque message.
 */
export const CONFIRM_ABOVE_USD = 0.1;

export function needsCostConfirmation(estimate: TurnEstimate): boolean {
  return estimate.usd >= CONFIRM_ABOVE_USD;
}

/** Cible à confirmer avant qu'un mode Projet ne dépense le moindre appel council. */
export function describeEngineTarget(projectName: string | null | undefined): string {
  return projectName
    ? `Cible d'exécution : projet existant « ${projectName} ». Vérifiez que c'est bien le bon projet.`
    : "Cible d'exécution : nouveau projet créé automatiquement. Aucun projet existant ne sera réutilisé.";
}

/** Phrase affichée dans la confirmation. */
export function describeEstimate(estimate: TurnEstimate, mode: Mode): string {
  if (mode === "projet") {
    return (
      `La planification du projet va déclencher ${estimate.calls} appel${estimate.calls > 1 ? "s" : ""} ` +
      `de modèle, pour un coût estimé à environ ${estimate.usd.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $. ` +
      `L'exécution agentique et la revue ajouteront ensuite des appels variables, plafonnés par le moteur.\n\n` +
      `Envoyer quand même ?`
    );
  }
  return (
    `Ce tour en mode « ${MODE_LABEL[mode]} » va déclencher ${estimate.calls} appel${estimate.calls > 1 ? "s" : ""} ` +
    `de modèle, pour un coût estimé à environ ${estimate.usd.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $.\n\n` +
    `Envoyer quand même ?`
  );
}
