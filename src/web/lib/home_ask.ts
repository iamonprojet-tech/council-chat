// Accueil v2 : ce qu'une nouvelle demande va coûter, et s'il faut le confirmer,
// AVANT l'envoi direct. Mêmes règles que le composer de Discuter (Composer.tsx) :
// même estimation, même seuil, même phrase ; le mode Projet confirme toujours sa cible.

import { routeCost } from "./discuter_v2.ts";
import { describeEngineTarget, describeEstimate, estimateTurnCost, needsCostConfirmation } from "./turn_estimate.ts";
import type { Mode } from "./types.ts";

/** Réglages qu'utilisera l'envoi : ceux du composer d'une nouvelle conversation. */
export interface AskSettings {
  models?: Record<string, string>;
  mode: Mode;
  participantIds: string[];
  maxRounds: number;
  projectName: string | null;
}

export interface AskPreview {
  /** Toujours affiché sous la barre dès qu'il y a du texte. */
  cost: string;
  /** Phrase de confirmation, ou null si l'envoi part au premier Entrée. */
  confirm: string | null;
}

export const UNKNOWN_COST_CONFIRM =
  "Le coût de cette demande est inconnu : les IA qui vont répondre ne sont pas encore connues.\n\nEnvoyer quand même ?";

export function previewAsk(text: string, s: AskSettings): AskPreview {
  // Nouvelle conversation : aucun historique renvoyé avec le prompt.
  const input = { models: s.models, mode: s.mode, participantIds: s.participantIds, maxRounds: s.maxRounds, promptChars: text.trim().length, historyChars: 0 };
  const cost = routeCost(input);
  if (cost === null) return { cost: "coût estimé : inconnu", confirm: UNKNOWN_COST_CONFIRM };
  const estimate = estimateTurnCost(input);
  const projet = s.mode === "projet";
  const confirm = needsCostConfirmation(estimate) || projet
    ? `${describeEstimate(estimate, s.mode)}${projet ? `\n\n${describeEngineTarget(s.projectName)}` : ""}`
    : null;
  return { cost: `coût estimé : ${cost}`, confirm };
}
