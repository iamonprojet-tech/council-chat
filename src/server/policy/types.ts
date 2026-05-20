// Types du Policy Engine — Phase 1 A2/A3 (COUNCIL_STRATEGY_v0.3).
//
// Le Policy Engine évalue un work order contre un jeu de règles et
// renvoie un verdict : auto-approve, ask-human, refuse. Combiné avec
// les Autopilot Levels L0-L4, il permet de déléguer l'approbation
// répétitive tout en gardant un human-in-the-loop sur les seuils
// rouges (secrets, prod, suppression, paiements).

import type { WorkOrder } from "../workorder.ts";

/**
 * Niveau d'autonomie configurable par projet.
 *
 * Plus le niveau est élevé, plus boby décide seul.
 * L0 = conseil only (jamais d'action) ; L4 = quasi-autonome (mais
 * jamais sur les patterns rouges).
 */
export type AutopilotLevel = "L0" | "L1" | "L2" | "L3" | "L4";

export const AUTOPILOT_DESCRIPTIONS: Record<AutopilotLevel, string> = {
  L0: "Conseil seulement — aucune action, juste suggestions",
  L1: "Auto-draft work order — génération auto, attente approval humain",
  L2: "Auto-exec low-risk — exécution auto sur tâches diff < 300 lignes, tests passent, fichiers non sensibles",
  L3: "Tests + review + PR auto — pipeline complet sauf merge",
  L4: "Merge auto — uniquement si toutes les règles Policy Engine passent ET catégorie low-risk",
};

/** Verdict du Policy Engine pour un work order donné. */
export type PolicyVerdict =
  | { decision: "auto-approve"; reasons: string[] }
  | { decision: "ask-human"; reasons: string[]; level?: AutopilotLevel }
  | { decision: "refuse"; reasons: string[]; blockingRules: string[] };

/** Sévérité d'un déclenchement de règle. */
export type RuleSeverity = "info" | "warn" | "block";

/**
 * Une règle d'évaluation. Elle inspecte un WorkOrder et renvoie
 * une liste de "hits" (chaque hit = un déclenchement de la règle).
 * Une règle "block" empêche l'auto-approve même au plus haut niveau.
 */
export interface PolicyRule {
  id: string;
  /** Description humaine de ce que la règle vérifie. */
  description: string;
  /** Sévérité : "block" = jamais auto, "warn" = ask-human, "info" = log only. */
  severity: RuleSeverity;
  /** Évalue la règle. Retourne les raisons textuelles si déclenchée, sinon []. */
  evaluate: (wo: WorkOrder) => string[];
}

/** Résultat d'une évaluation : tous les hits par règle. */
export interface PolicyEvaluation {
  workOrderGoal: string;
  level: AutopilotLevel;
  rulesEvaluated: number;
  hits: PolicyRuleHit[];
  verdict: PolicyVerdict;
  /**
   * Ids de règles "block-*" que l'appelant a tenté de désactiver via
   * `disabledRuleIds`. Ces tentatives sont SILENCIEUSEMENT IGNORÉES
   * (filet rouge non négociable) mais signalées ici pour audit.
   * Suite à audit Codex 2026-05-20.
   */
  protectedRulesAttempted: string[];
}

export interface PolicyRuleHit {
  ruleId: string;
  severity: RuleSeverity;
  reason: string;
}
