// Estimation du coût d'un tour AVANT de l'envoyer (audit ticket unique
// 2026-08-10, P2 #38).
//
// Le cockpit ne disait jamais ce qu'un envoi allait coûter. En mode débat ou
// discussion, un seul Entrée déclenche des dizaines d'appels : c'est exactement
// le mécanisme qui a mené une session à 1 989 505 tokens (#48). L'estimation
// est volontairement grossière — elle sert à distinguer « quelques centimes »
// de « plus d'un dollar », pas à facturer.

// Prix API standard hors cache/outils, vérifiés le 17/10/2026. Aucun tarif pour les alias.
export const MODEL_PRICE_SOURCE = "https://platform.claude.com/docs/en/about-claude/pricing";
export const MODEL_PRICE_DATE = "2026-10-17";
const CLAUDE_RATES: Record<string, { input: number; output: number }> = {
  "claude-opus-5-5": { input: 4 / 1e6, output: 20 / 1e6 },
  "claude-sonnet-5-5": { input: 2 / 1e6, output: 10 / 1e6 },
};
import { MODE_LABEL } from "./modes.ts";
import type { Mode } from "./types.ts";

/** Longueur moyenne d'une réponse d'agent, en tokens. Ordre de grandeur. */
const OUTPUT_TOKENS_PER_CALL = 700;
const CHARS_PER_TOKEN = 4;

export interface TurnEstimateInput {
  models?: Record<string, string>;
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
  usd: number | null;
  subscription?: boolean;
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
  const subscription = input.participantIds.some(id => ["claude", "codex", "gemini", "kimi"].includes(id));
  const rates = input.participantIds.map(id => {
    const model = input.models?.[id];
    return id === "claude" && model && Object.hasOwn(CLAUDE_RATES, model) ? CLAUDE_RATES[model] : null;
  });
  // Routeur, juge et auditeurs peuvent différer des participants : pas de faux total.
  if (["boby", "boss", "projet", "debate", "agentique"].includes(input.mode) || rates.some(r => r === null)) return { calls, usd: null, subscription };
  const avgIn = rates.reduce((a, r) => a + r!.input, 0) / rates.length;
  const avgOut = rates.reduce((a, r) => a + r!.output, 0) / rates.length;
  const usd = calls * (inputTokens * avgIn + OUTPUT_TOKENS_PER_CALL * avgOut);
  return { calls, usd, subscription };
}

/**
 * Seuil au-delà duquel un envoi demande confirmation. Volontairement bas : le
 * but est d'attraper le tour qui part à 30 appels sans que personne l'ait voulu,
 * pas de commenter chaque message.
 */
export const CONFIRM_ABOVE_USD = 0.1;

// Ancienne équipe Claude/Codex/Gemini/Kimi : 700 × (15+10+5+4)/4 / 1e6 = 0,00595 USD/appel.
// 0,10 / 0,00595 arrondi au supérieur = 17 ; seuil de volume, pas un prix ni une garantie de budget.
const CONFIRM_UNKNOWN_AT_CALLS = 17;

export function needsCostConfirmation(estimate: TurnEstimate): boolean {
  return estimate.usd === null ? estimate.calls >= CONFIRM_UNKNOWN_AT_CALLS : estimate.usd >= CONFIRM_ABOVE_USD;
}

/** Cible à confirmer avant qu'un mode Projet ne dépense le moindre appel council. */
export function describeEngineTarget(projectName: string | null | undefined): string {
  return projectName
    ? `Le travail se fera dans le projet existant « ${projectName} ». Vérifiez que c'est bien le bon.`
    : "Un nouveau projet sera créé pour ce travail. Aucun projet existant ne sera touché.";
}

/** Phrase affichée dans la confirmation. */
export function describeEstimate(estimate: TurnEstimate, mode: Mode): string {
  const cost = estimate.usd === null ? "un coût inconnu" : `un repère API estimé à environ ${estimate.usd.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;
  const billing = estimate.subscription ? " Abonnement/quota ou API : coût facturé inconnu." : "";
  if (mode === "projet") {
    // Dit en clair : pas de « appels de modèle », de « quota » ni de « moteur ».
    const plan = estimate.calls > 1
      ? `Les IA vont d'abord préparer un plan (${estimate.calls} réponses)`
      : "Une IA va d'abord préparer un plan";
    const price = estimate.usd === null
      ? (estimate.subscription ? "Avec vos abonnements, le coût exact n'est pas connu d'avance." : "Le coût n'est pas connu d'avance.")
      : `Repère de coût du plan : ${cost.replace("un repère API estimé à ", "")}${estimate.subscription ? ", ou une part de vos abonnements" : ""}.`;
    return (
      `${plan}, puis l'une d'elles réalisera le travail et les autres le reliront. ` +
      `C'est le mode qui consomme le plus. ${price}\n\n` +
      `Rien n'est écrit dans un projet sans votre accord. Lancer la construction ?`
    );
  }
  return (
    `Ce tour en mode « ${MODE_LABEL[mode]} » va déclencher ${estimate.calls} appel${estimate.calls > 1 ? "s" : ""} ` +
    `de modèle, pour ${cost}.${billing}\n\n` +
    `Envoyer quand même ?`
  );
}
