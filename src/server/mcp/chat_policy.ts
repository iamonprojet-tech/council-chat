// Policy par défaut pour les appels MCP issus du contexte CHAT
// (orchestrator, debate, eval harness) — par opposition au contexte
// EXECUTOR (workorder validé, projet allowlisté).
//
// Le chat boby a besoin d'appeler des outils web pour répondre aux
// questions de Bibi. Sans policy explicite, le pipeline security
// refuserait tout. Cette policy système autorise les outils web
// essentiels avec un budget plafonné configurable via env.
//
// Suite à audit Codex 2026-05-21 (PR #13 round 2) : sans cette policy,
// PerplexityChatConnector bypassait le security layer → risque de coût
// runaway.

import type { MCPProjectPolicy } from "./types.ts";

/** Pseudo-projet utilisé pour les appels chat (non lié à un vrai projet utilisateur). */
export const CHAT_SYSTEM_PROJECT_ID = "__chat-system__";

function envNum(key: string, fallback: number): number {
  const raw = process.env[key];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * Policy système pour les appels MCP issus du chat. Lue à chaque appel
 * (pas mise en cache) pour que les changements d'env soient pris en compte
 * au redémarrage.
 *
 * Configurable via :
 *   CHAT_MCP_ALLOWED_SERVERS=duckduckgo,brave-search,perplexity (CSV)
 *   CHAT_MCP_ENABLED_TOOLS=perplexity:ask (CSV, requis pour defaultDisabled)
 *   CHAT_MCP_MAX_CALLS_PER_HOUR=60
 *   CHAT_MCP_MAX_USD_PER_DAY=1.0
 */
export function getChatSystemPolicy(): MCPProjectPolicy {
  const defaultAllowed = ["duckduckgo", "brave-search", "perplexity"];
  const allowedServers = (process.env.CHAT_MCP_ALLOWED_SERVERS || defaultAllowed.join(","))
    .split(",").map((s) => s.trim()).filter(Boolean);
  // Par défaut Perplexity (defaultDisabled) est opt-in explicite pour
  // ne pas avoir de surprise de facture sans config Bibi.
  const enabledTools = (process.env.CHAT_MCP_ENABLED_TOOLS || "perplexity:ask")
    .split(",").map((s) => s.trim()).filter(Boolean);
  return {
    projectId: CHAT_SYSTEM_PROJECT_ID,
    allowedServers,
    blockedTools: [],
    enabledTools,
    maxCallsPerHour: envNum("CHAT_MCP_MAX_CALLS_PER_HOUR", 60),
    maxUsdPerDay: envNum("CHAT_MCP_MAX_USD_PER_DAY", 1.0),
  };
}
