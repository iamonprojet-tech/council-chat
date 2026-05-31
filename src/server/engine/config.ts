// Boby builder — flag d'activation du moteur multi-IA générique (mode 'projet').
// Module neutre (juste un read de setting), pas d'import fastify, pour que
// l'orchestrateur puisse gater sans cycle. Calqué sur agentic/config.ts.

import { getSetting } from "../db.ts";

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
 * Telegram = canal OS : un TASK classifié route vers le moteur (au lieu du
 * pipeline de jobs legacy) si ce flag est ON. Défaut OFF (legacy préservé) tant
 * que le flux Telegram→moteur n'est pas vérifié E2E depuis le tél de Bibi.
 */
export function isEngineTelegramEnabled(): boolean {
  return getSetting("engine.telegram.enabled") === "true";
}
