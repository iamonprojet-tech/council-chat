// Boby builder — flag d'activation du moteur multi-IA générique (mode 'projet').
// Module neutre (juste un read de setting), pas d'import fastify, pour que
// l'orchestrateur puisse gater sans cycle. Calqué sur agentic/config.ts.

import { db, getSetting } from "../db.ts";

export type EngineContinuityMode = "off" | "shadow" | "enforce" | "canary";

export interface EngineContinuityPolicy {
  mode: EngineContinuityMode;
  enforce: boolean;
  shadow: boolean;
}

/** Le mode 'projet' route vers le moteur seulement si ce flag est ON (défaut OFF). */
export function isEngineEnabled(): boolean {
  return getSetting("engine.enabled") === "true";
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
  return getSetting("engine.plan_approval.enabled") === "true";
}

/** Mode runtime V3.29 : valeur absente ou inconnue = OFF, sans fallback implicite. */
export function getEngineContinuityMode(): EngineContinuityMode {
  const value = process.env.BOBY_CONTINUITY_MODE;
  return value === "shadow" || value === "enforce" || value === "canary" ? value : "off";
}

function commaSeparatedSet(value: string | undefined): Set<string> {
  return new Set((value ?? "").split(",").map((item) => item.trim()).filter(Boolean));
}

/** Résout l'autorité du guard sans consulter les tables continuity en mode off. */
export function resolveEngineContinuityPolicy(input: {
  missionId: string;
}): EngineContinuityPolicy {
  const mode = getEngineContinuityMode();
  if (mode === "off") {
    return { mode, enforce: false, shadow: false };
  }
  const active = db.prepare(
    "SELECT project_id FROM continuity_contracts WHERE mission_id=? AND status='ACTIVE'",
  ).get(input.missionId) as { project_id: string } | undefined;
  if (!active) {
    return { mode, enforce: false, shadow: false };
  }
  if (mode === "shadow") {
    return { mode, enforce: false, shadow: true };
  }
  if (mode === "enforce") {
    return { mode, enforce: true, shadow: false };
  }
  const projects = commaSeparatedSet(process.env.BOBY_CONTINUITY_CANARY_PROJECTS);
  const missions = commaSeparatedSet(process.env.BOBY_CONTINUITY_CANARY_MISSIONS);
  return {
    mode,
    enforce: projects.has(active.project_id) && missions.has(input.missionId),
    shadow: false,
  };
}

/**
 * Telegram = canal OS : un TASK classifié route vers le moteur (au lieu du
 * pipeline de jobs legacy) si ce flag est ON. Défaut OFF (legacy préservé) tant
 * que le flux Telegram→moteur n'est pas vérifié E2E depuis le tél de Bibi.
 */
export function isEngineTelegramEnabled(): boolean {
  return getSetting("engine.telegram.enabled") === "true";
}
