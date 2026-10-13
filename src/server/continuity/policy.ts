import { db } from "../db.ts";

export type EngineContinuityMode = "off" | "shadow" | "enforce" | "canary";

export interface EngineContinuityPolicy {
  mode: EngineContinuityMode;
  enforce: boolean;
  shadow: boolean;
}

export type MissionIdentityBadge = "OFF" | "CANDIDATE" | "CONTRACT_ACTIVE";

const LEGACY_ENGINE_CONVERSATION_PREFIX = "engine:";

/** Mode runtime V3.29 : valeur absente ou inconnue = OFF, sans fallback implicite. */
export function getEngineContinuityMode(): EngineContinuityMode {
  const value = process.env.BOBY_CONTINUITY_MODE;
  return value === "shadow" || value === "enforce" || value === "canary" ? value : "off";
}

function commaSeparatedSet(value: string | undefined): Set<string> {
  return new Set((value ?? "").split(",").map((item) => item.trim()).filter(Boolean));
}

/**
 * Compatibilité explicite du chemin legacy : `conversation_id` préfixé `engine:`
 * identifie encore une mission Continuity. Tout autre préfixe est ignoré.
 */
export function legacyEngineConversationMissionId(
  conversationId: string | null | undefined,
): string | null {
  if (typeof conversationId !== "string" || !conversationId.startsWith(LEGACY_ENGINE_CONVERSATION_PREFIX)) {
    return null;
  }
  const missionId = conversationId.slice(LEGACY_ENGINE_CONVERSATION_PREFIX.length);
  return missionId.length > 0 ? missionId : null;
}

export const CONTINUITY_IDENTITY_MISMATCH =
  "continuity: typed mission_id conflicts with legacy engine conversation";

export type ContinuityMissionIdResolution =
  | { ok: true; mission_id: string | null }
  | { ok: false; reason: typeof CONTINUITY_IDENTITY_MISMATCH };

/**
 * Identité typée, ou chemin legacy `engine:` si l'autre est absente.
 * Les deux présentes et différentes : refus, aucun fallback.
 */
export function resolveContinuityMissionId(input: {
  mission_id?: string | null;
  conversation_id?: string | null;
}): ContinuityMissionIdResolution {
  const typed = typeof input.mission_id === "string" && input.mission_id.length > 0
    ? input.mission_id
    : null;
  const legacy = legacyEngineConversationMissionId(input.conversation_id);
  if (typed !== null && legacy !== null && typed !== legacy) {
    return { ok: false, reason: CONTINUITY_IDENTITY_MISMATCH };
  }
  return { ok: true, mission_id: typed ?? legacy };
}

function hasActiveMissionContract(missionId: string): { project_id: string } | undefined {
  return db.prepare(
    "SELECT project_id FROM continuity_contracts WHERE mission_id=? AND status='ACTIVE'",
  ).get(missionId) as { project_id: string } | undefined;
}

/** Résout l'autorité du guard sans consulter les tables continuity en mode off. */
export function resolveEngineContinuityPolicy(input: {
  missionId: string;
}): EngineContinuityPolicy {
  const mode = getEngineContinuityMode();
  if (mode === "off") {
    return { mode, enforce: false, shadow: false };
  }
  const active = hasActiveMissionContract(input.missionId);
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
 * Badge factuel d'identité/politique. Mode OFF → OFF sans lookup.
 * Jamais VERIFIED : ce lot n'émet que OFF / CANDIDATE / CONTRACT_ACTIVE.
 */
export function resolveMissionIdentityBadge(input: {
  mission_id?: string | null;
  conversation_id?: string | null;
}): MissionIdentityBadge {
  if (getEngineContinuityMode() === "off") return "OFF";
  const resolved = resolveContinuityMissionId(input);
  if (!resolved.ok || !resolved.mission_id) return "OFF";
  return hasActiveMissionContract(resolved.mission_id) ? "CONTRACT_ACTIVE" : "CANDIDATE";
}

export function withMissionIdentityBadge<T extends { id: string }>(
  run: T,
): T & { identity_badge: MissionIdentityBadge } {
  return {
    ...run,
    identity_badge: resolveMissionIdentityBadge({ mission_id: run.id }),
  };
}
