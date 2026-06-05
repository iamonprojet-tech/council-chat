// LE CERVEAU (v1) — flags du routeur LLM.
//
// Le cerveau-routeur remplace le keyword-matcher `intent_router.ts` par un vrai
// appel LLM (bootstrap = Claude CLI Max, gratuit) qui décide
// {intent, risk, experts, personas, tools, requires_approval}. Gaté OFF par
// défaut : tant que `brain.router.enabled` !== "true", `route_and_run.ts` garde
// strictement le comportement keyword actuel (réversibilité totale, 0 régression).
//
// Pattern copié sur `engine/config.ts` et `agentic/config.ts` (getSetting DB).

import { getSetting } from "../db.ts";

/**
 * Cerveau-routeur LLM actif ? Défaut OFF (clé absente ⇒ null !== "true").
 * Activation prod : setSetting("brain.router.enabled", "true").
 */
export function isBrainRouterEnabled(): boolean {
  return getSetting("brain.router.enabled") === "true";
}

/**
 * Modèle pilote du routeur. Défaut "opus" = alias "dernier Opus" du CLI Max
 * (claude-opus-4-8, gratuit sur l'abo), cf. `agentic/cli_driver.ts:192`.
 */
export function getBrainModel(): string {
  return (
    getSetting("brain.router.model") ??
    process.env.BOBY_BRAIN_ROUTER_MODEL ??
    "opus"
  );
}

/**
 * Timeout de la classification (ms). Le routing doit être rapide ; défaut 60s
 * (< DEFAULT_TIMEOUT_MS=120s du driver agentique, qui sert aux longues boucles).
 */
export function getBrainTimeoutMs(): number {
  const raw =
    getSetting("brain.router.timeout_ms") ??
    process.env.BOBY_BRAIN_ROUTER_TIMEOUT_MS;
  const v = Number(raw);
  return Number.isFinite(v) && v > 0 ? v : 60_000;
}
