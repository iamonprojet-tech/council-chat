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
//        "never auto" — auth/crypto/payment/etc.) ET scope <= L4_MAX_FILES
//
// Une règle "block" empêche TOUJOURS l'auto-approve, à TOUS les niveaux.
// C'est le filet de sécurité non négociable.
//
// Suite à cross-review 2026-05-20 (audit Codex + Gemini) :
//  - `disabledRuleIds` NE PEUT PAS désactiver les règles "block-*"
//    (filet rouge intouchable, sinon un appelant compromis bypass tout)
//  - L4 a un cap dur sur le scope (L4_MAX_FILES = 20)
//  - Le risk_level peut être OVERRIDÉ à "high" si un fichier sensible
//    est touché (évite qu'une IA déclare "low" pour bypasser)
import type { WorkOrder } from "../workorder.ts";
import { DEFAULT_RULES } from "./rules.ts";
import { SENSITIVE_PATH_PATTERNS, matchAnyPath } from "./patterns.ts";
import type {
  AutopilotLevel,
  PolicyEvaluation,
  PolicyRule,
  PolicyRuleHit,
  PolicyVerdict,
} from "./types.ts";

/** Cap dur sur le nombre de fichiers touchés en L4. */
const L4_MAX_FILES = 20;

/**
 * Préfixes de règles NON désactivables via `disabledRuleIds`.
 * C'est le filet rouge — toujours appliqué.
 */
const PROTECTED_RULE_PREFIXES = ["block-"];

export interface EvaluateOpts {
  level?: AutopilotLevel;
  /** Permet d'injecter des règles supplémentaires (ex: par projet). */
  extraRules?: PolicyRule[];
  /**
   * Désactive des règles par id (à utiliser avec prudence).
   * IMPORTANT : les règles dont l'id commence par "block-" sont
   * NON désactivables (filet rouge). Toute tentative est silencieusement
   * ignorée mais signalée dans evaluation.protectedRulesAttempted.
   */
  disabledRuleIds?: string[];
}

/**
 * Calcule le risk_level effectif. Si un fichier sensible est touché,
 * on force "high" même si l'IA a déclaré "low" — évite le bypass par
 * auto-déclaration trompeuse (faille Gemini 2026-05-20).
 */
export function effectiveRiskLevel(wo: WorkOrder): WorkOrder["risk_level"] {
  const allPaths = [...wo.files_to_create, ...wo.files_to_modify];
  for (const p of allPaths) {
    if (matchAnyPath(SENSITIVE_PATH_PATTERNS, p).length > 0) {
      return "high";
    }
  }
  return wo.risk_level;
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

  // Filet rouge : on filtre `disabledRuleIds` pour exclure les règles
  // protégées (block-*). Le filet de sécurité est non-négociable.
  const requested = opts.disabledRuleIds ?? [];
  const protectedAttempted = requested.filter((id) =>
    PROTECTED_RULE_PREFIXES.some((prefix) => id.startsWith(prefix)),
  );
  const safelyDisabled = new Set(
    requested.filter((id) =>
      !PROTECTED_RULE_PREFIXES.some((prefix) => id.startsWith(prefix)),
    ),
  );

  const rules = [
    ...DEFAULT_RULES.filter((r) => !safelyDisabled.has(r.id)),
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
    protectedRulesAttempted: protectedAttempted,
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

  // Risk effectif : override forcé si fichier sensible (évite bypass IA).
  const effectiveRisk = effectiveRiskLevel(wo);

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

  // L2 : strict — auto seulement si aucune warn ET risk EFFECTIF low ET scope raisonnable.
  if (level === "L2") {
    const scope = wo.files_to_create.length + wo.files_to_modify.length;
    if (warns.length === 0 && effectiveRisk === "low" && scope <= 5) {
      return {
        decision: "auto-approve",
        reasons: [`L2 : low-risk, ${scope} fichiers, aucun warn`],
      };
    }
    return {
      decision: "ask-human",
      reasons: warns.length > 0
        ? warns.map((w) => `[${w.ruleId}] ${w.reason}`)
        : [`L2 : conditions non remplies (risk=${effectiveRisk}, scope=${scope})`],
      level,
    };
  }

  // L3 : autorise medium-risk si pas de warn critique sur topic "never auto".
  if (level === "L3") {
    const scope = wo.files_to_create.length + wo.files_to_modify.length;
    const neverAutoHit = warns.some((w) => w.ruleId === "warn-never-auto-topic");
    if (
      !neverAutoHit &&
      effectiveRisk !== "high" &&
      scope <= 10 &&
      warns.length <= 1
    ) {
      return {
        decision: "auto-approve",
        reasons: [
          `L3 : risk=${effectiveRisk}, ${scope} fichiers, ${warns.length} warn(s) non critique(s)`,
        ],
      };
    }
    return {
      decision: "ask-human",
      reasons: warns.map((w) => `[${w.ruleId}] ${w.reason}`),
      level,
    };
  }

  // L4 : auto dès que pas de block, pas de topic "never auto", scope <= L4_MAX_FILES.
  if (level === "L4") {
    const scope = wo.files_to_create.length + wo.files_to_modify.length;
    const neverAutoHit = warns.some((w) => w.ruleId === "warn-never-auto-topic");
    if (
      !neverAutoHit &&
      effectiveRisk !== "high" &&
      scope <= L4_MAX_FILES
    ) {
      return {
        decision: "auto-approve",
        reasons: [
          `L4 : risk=${effectiveRisk}, ${scope}/${L4_MAX_FILES} fichiers, ${warns.length} warn(s) tolérées`,
        ],
      };
    }
    return {
      decision: "ask-human",
      reasons: warns.length > 0
        ? warns.map((w) => `[${w.ruleId}] ${w.reason}`)
        : [`L4 : scope dépassé (${scope} > ${L4_MAX_FILES}) ou risk effectif high`],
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
