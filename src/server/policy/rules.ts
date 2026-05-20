// Règles par défaut du Policy Engine.
// L'ordre n'a pas d'importance — toutes les règles sont évaluées et
// agrégées.
import type { WorkOrder } from "../workorder.ts";
import {
  NEVER_AUTO_TOPICS,
  SENSITIVE_PATH_PATTERNS,
  SENSITIVE_TOPIC_PATTERNS,
  matchAny,
  matchAnyPath,
} from "./patterns.ts";
import type { PolicyRule } from "./types.ts";

/**
 * Concat tous les champs texte du WO en une string pour matching.
 *
 * Note : acceptance_criteria EXCLU pour les règles "block-sensitive-topics"
 * et "warn-never-auto-topic" — sinon faux positif si un critère
 * dit "ne PAS toucher à prod" (audit Codex 2026-05-20).
 * Reste inclus pour info-no-acceptance qui ne dépend pas du contenu.
 */
function woIntentBlob(wo: WorkOrder): string {
  return [wo.goal, ...wo.tasks, ...wo.constraints].join("\n");
}

/** Toutes les paths listées (création + modification). */
function woAllPaths(wo: WorkOrder): string[] {
  return [...wo.files_to_create, ...wo.files_to_modify];
}

export const DEFAULT_RULES: PolicyRule[] = [
  {
    id: "block-sensitive-paths",
    description:
      "Bloque tout WO touchant des fichiers sensibles (.env, credentials, " +
      "clés SSH, fichiers de secrets). NON DÉSACTIVABLE via disabledRuleIds.",
    severity: "block",
    evaluate(wo) {
      const reasons: string[] = [];
      for (const p of woAllPaths(wo)) {
        // matchAnyPath normalise (slash, lowercase) → résiste aux paths
        // Windows et aux variations de casse.
        const m = matchAnyPath(SENSITIVE_PATH_PATTERNS, p);
        if (m.length) {
          reasons.push(`chemin sensible : ${p} (motif ${m.join(", ")})`);
        }
      }
      return reasons;
    },
  },

  {
    id: "block-sensitive-topics",
    description:
      "Bloque les WO portant sur des sujets sensibles (suppression, prod, " +
      "déploiement, paiement, secrets) dans le goal/tasks/constraints.",
    severity: "block",
    evaluate(wo) {
      const blob = woIntentBlob(wo);
      const m = matchAny(SENSITIVE_TOPIC_PATTERNS, blob);
      return m.map((hit) => `sujet sensible détecté : "${hit}"`);
    },
  },

  {
    id: "warn-high-risk",
    description: "Warn si risk_level = high.",
    severity: "warn",
    evaluate(wo) {
      return wo.risk_level === "high"
        ? [`risk_level = high déclaré par le WO`]
        : [];
    },
  },

  {
    id: "warn-medium-risk",
    description: "Warn si risk_level = medium (auto-approve permis à L4 seulement).",
    severity: "warn",
    evaluate(wo) {
      return wo.risk_level === "medium"
        ? [`risk_level = medium`]
        : [];
    },
  },

  {
    id: "warn-large-scope",
    description: "Warn si > 10 fichiers touchés (à modifier ou créer).",
    severity: "warn",
    evaluate(wo) {
      const total = wo.files_to_create.length + wo.files_to_modify.length;
      return total > 10
        ? [`scope large : ${total} fichiers touchés`]
        : [];
    },
  },

  {
    id: "warn-many-tasks",
    description: "Warn si > 15 tâches dans le WO (probable scope creep).",
    severity: "warn",
    evaluate(wo) {
      return wo.tasks.length > 15
        ? [`scope creep probable : ${wo.tasks.length} tâches`]
        : [];
    },
  },

  {
    id: "warn-never-auto-topic",
    description:
      "Warn si goal/tasks mentionnent un sujet jamais auto-mergeable " +
      "(auth, oauth, jwt, session, login, permissions, rbac, crypto, " +
      "security, payment, migration, deploy).",
    severity: "warn",
    evaluate(wo) {
      const blob = woIntentBlob(wo);
      const m = matchAny(NEVER_AUTO_TOPICS, blob);
      return m.map((hit) => `topic 'jamais auto-merge' : "${hit}"`);
    },
  },

  {
    id: "info-no-acceptance",
    description: "Info si aucun critère d'acceptation (devrait être bloqué par le schéma, mais double check).",
    severity: "info",
    evaluate(wo) {
      return wo.acceptance_criteria.length === 0
        ? ["aucun critère d'acceptation"]
        : [];
    },
  },
];
