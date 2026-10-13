// Boby builder — flag d'activation du moteur multi-IA générique (mode 'projet').
// Module neutre (juste un read de setting), pas d'import fastify, pour que
// l'orchestrateur puisse gater sans cycle. Calqué sur agentic/config.ts.

import { getSetting } from "../db.ts";
import { readBoolSetting } from "../settings.ts";

/** Le mode 'projet' route vers le moteur seulement si ce flag est ON (défaut OFF). */
export function isEngineEnabled(): boolean {
  return readBoolSetting(getSetting("engine.enabled"));
}

/** La revue council (Phase 3) tourne si ce flag est ON (défaut ON). */
export function isEngineReviewEnabled(): boolean {
  const v = getSetting("engine.review.enabled");
  return v === null ? true : v === "true";
}

/**
 * PR#3 (cerveau) — quand ON, le moteur PAUSE après le plan (Phase 1) et attend
 * une approbation humaine du plan avant d'exécuter (filet de gouvernance aligné
 * sur l'audit egress NO-GO). Défaut OFF : le moteur enchaîne comme aujourd'hui
 * (0 régression). L'exécution réelle reste de toute façon gatée par engine.enabled.
 */
export function isEnginePlanApprovalEnabled(): boolean {
  return readBoolSetting(getSetting("engine.plan_approval.enabled"));
}

/**
 * L'auto-audit peut produire un patch sur le propre code de Boby. Même dans un
 * clone isolé, il ne doit jamais démarrer quand le juge humain n'est pas armé.
 * La route consomme ce verdict avant tout provisioning ou appel IA.
 */
export function selfAuditGovernanceError(): string | null {
  if (!isEngineEnabled()) return "moteur désactivé (engine.enabled=false).";
  if (!isEnginePlanApprovalEnabled()) {
    return "juge humain requis : active engine.plan_approval.enabled avant l’auto-audit.";
  }
  return null;
}

/**
 * Telegram = canal OS : un TASK classifié route vers le moteur (au lieu du
 * pipeline de jobs legacy) si ce flag est ON. Défaut OFF (legacy préservé) tant
 * que le flux Telegram→moteur n'est pas vérifié E2E depuis le tél de Bibi.
 */
export function isEngineTelegramEnabled(): boolean {
  return readBoolSetting(getSetting("engine.telegram.enabled"));
}
