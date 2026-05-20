// Moteur du Policy Engine — Phase 1 A2/A3.
//
// Évalue un WorkOrder contre les règles configurées et renvoie un
// verdict selon le niveau d'Autopilot du projet :
//
//   L0 : ne renvoie JAMAIS auto-approve → toujours ask-human ou refuse
//   L1 : pareil que L0 (l'auto-draft est géré ailleurs, pas ici)
//   L2 : auto-approve si AUCUNE règle block ET AUCUNE warn ET risk=low
//        ET scope raisonnable
//   L3 : pareil que L2 + autorise medium-risk si autres conditions OK
//        (mais le merge final reste manuel — c'est exec qui est auto)
//   L4 : auto-approve dès que AUCUNE block (warn tolérées hors topics
//        "never auto" — auth/crypto/payment/etc.)
//
// Une règle "block" empêche TOUJOURS l'auto-approve, à TOUS les niveaux.
// C'est le filet de sécurité non négociable.
import type { WorkOrder } from "../workorder.ts";
import { DEFAULT_RULES } from "./rules.ts";
import type {
  AutopilotLevel,
  PolicyEvaluation,
  PolicyRule,
  PolicyRuleHit,
  PolicyVerdict,
} from "./types.ts";

export interface EvaluateOpts {
  level?: AutopilotLevel;
  /** Permet d'injecter des règles supplémentaires (ex: par projet). */
  extraRules?: PolicyRule[];
  /** Désactiver certaines règles par id (à utiliser avec prudence). */
  disabledRuleIds?: string[];
}

/**
 * Évalue un work order et retourne un verdict.
 * Le verdict est calculé en deux temps : (1) on agrège les hits par
 * sévérité, (2) on applique la logique de niveau d'autopilot.
 */
export function evaluateWorkOrder(
  wo: WorkOrder,
  opts: EvaluateOpts = {},
): PolicyEvaluation {
  const level = opts.level ?? "L1";
  const disabled = new Set(opts.disabledRuleIds ?? []);
  const rules = [
    ...DEFAULT_RULES.filter((r) => !disabled.has(r.id)),
    ...(opts.extraRules ?? []),
  ];

  const hits: PolicyRuleHit[] = [];
  for (const rule of rules) {
    const reasons = rule.evaluate(wo);
    for (const reason of reasons) {
      hits.push({ ruleId: rule.id, severity: rule.severity, reason });
    }
  }

  const verdict = computeVerdict(level, hits, wo);

  return {
    workOrderGoal: wo.goal,
    level,
    rulesEvaluated: rules.length,
    hits,
    verdict,
  };
}

function computeVerdict(
  level: AutopilotLevel,
  hits: PolicyRuleHit[],
  wo: WorkOrder,
): PolicyVerdict {
  const blocks = hits.filter((h) => h.severity === "block");
  const warns = hits.filter((h) => h.severity === "warn");

  // Filet de sécurité : une règle "block" → refus immédiat, peu importe le niveau.
  if (blocks.length > 0) {
    return {
      decision: "refuse",
      reasons: blocks.map((b) => `[${b.ruleId}] ${b.reason}`),
      blockingRules: [...new Set(blocks.map((b) => b.ruleId))],
    };
  }

  // L0 / L1 : on ne décide jamais auto, même sans hit.
  if (level === "L0" || level === "L1") {
    return {
      decision: "ask-human",
      reasons: warns.length > 0
        ? warns.map((w) => `[${w.ruleId}] ${w.reason}`)
        : [`niveau ${level} : approbation humaine requise par défaut`],
      level,
    };
  }

  // L2 : strict — auto seulement si aucune warn ET risk_level low ET scope raisonnable.
  if (level === "L2") {
    const scope = wo.files_to_create.length + wo.files_to_modify.length;
    if (warns.length === 0 && wo.risk_level === "low" && scope <= 5) {
      return {
        decision: "auto-approve",
        reasons: [`L2 : low-risk, ${scope} fichiers, aucun warn`],
      };
    }
    return {
      decision: "ask-human",
      reasons: warns.length > 0
        ? warns.map((w) => `[${w.ruleId}] ${w.reason}`)
        : [`L2 : conditions non remplies (risk=${wo.risk_level}, scope=${scope})`],
      level,
    };
  }

  // L3 : autorise medium-risk si pas de warn critique sur topic "never auto".
  if (level === "L3") {
    const scope = wo.files_to_create.length + wo.files_to_modify.length;
    const neverAutoHit = warns.some((w) => w.ruleId === "warn-never-auto-topic");
    if (
      !neverAutoHit &&
      wo.risk_level !== "high" &&
      scope <= 10 &&
      warns.length <= 1
    ) {
      return {
        decision: "auto-approve",
        reasons: [
          `L3 : risk=${wo.risk_level}, ${scope} fichiers, ${warns.length} warn(s) non critique(s)`,
        ],
      };
    }
    return {
      decision: "ask-human",
      reasons: warns.map((w) => `[${w.ruleId}] ${w.reason}`),
      level,
    };
  }

  // L4 : auto dès que pas de block et pas de topic "never auto".
  if (level === "L4") {
    const neverAutoHit = warns.some((w) => w.ruleId === "warn-never-auto-topic");
    if (!neverAutoHit && wo.risk_level !== "high") {
      return {
        decision: "auto-approve",
        reasons: [`L4 : risk=${wo.risk_level}, ${warns.length} warn(s) tolérées`],
      };
    }
    return {
      decision: "ask-human",
      reasons: warns.map((w) => `[${w.ruleId}] ${w.reason}`),
      level,
    };
  }

  // Fallback (ne devrait pas arriver)
  return {
    decision: "ask-human",
    reasons: [`niveau inconnu, fallback en ask-human`],
    level,
  };
}
