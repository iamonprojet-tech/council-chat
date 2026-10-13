// Activation des serveurs d'outils pour la conversation d'un run agentique.
//
// Extrait de `routes.ts` (audit UI 2026-08-10, P1 #12) : le tour agentique
// lancé depuis le chat (`orchestrator_glue.ts`) en a besoin lui aussi, et il ne
// doit pas importer le module de routes Fastify pour ça.

import { listKnownServers, setServerStateForConv } from "../mcp/gateway/gateway.ts";
import { isSkillsAgentWriteEnabled } from "../skills/config.ts";

// Scopes accordés à la conv d'un run agentique : LECTURE (recherche web, lecture
// FS/GitHub/Gmail, browser read, LLM local) + fs:write (confiné au workspace
// per-conv). Volontairement SANS les scopes d'écriture externe (gh:write,
// gmail:write, dev:write, sandbox:exec, media:*) — un run autonome ne doit pas
// muter l'extérieur par simple grant ; ces outils échouent sur scope (défaut sûr).
export const AGENTIC_READ_SCOPES: readonly string[] = [
  "web:read",
  "web:search",
  "fs:read",
  "fs:write",
  "gh:read",
  "browser:read",
  "gmail:read",
  "llm:local",
];

// Serveurs JAMAIS auto-activés pour une boucle autonome : exécution de code
// (e2b, e2b_sandbox) et interaction navigateur (browser_agent). Certains de leurs
// outils ont des required_scopes vides → une fois le serveur activé, le gate de
// scope ne les retient plus, et un run autonome pourrait exécuter du code / piloter
// un navigateur sans clic Bibi (cross-review grok). On les laisse désactivés :
// Bibi les active explicitement pour la conv s'il le veut.
export const AGENTIC_EXCLUDED_SERVERS: ReadonlySet<string> = new Set([
  "e2b",
  "e2b_sandbox",
  "browser_agent",
]);

/**
 * Active les serveurs gateway (hors exec/navigateur) + accorde les scopes LECTURE
 * pour la conversation d'un run agentique. Sans ça, la conv fraîche (agentic:<uuid>)
 * n'a aucun serveur activé → safetyVerdict refuse tous les appels d'outils. Les
 * écritures externes échouent sur scope (défaut sûr) ; les vrais gates restent
 * (requires_confirm, ASI01, patterns d'args). fs:write est confiné au workspace
 * per-conv.
 */
export function enableAgenticToolServers(conversation_id: string): void {
  // Spec 009 — `skills.create` / `skills.edit` exigent `skills:write`. Le scope n'est
  // accordé que si la gate `skills.agent_write.enabled` est ON au démarrage du run ;
  // la gate (relue à chaque appel par l'adapter) et `requires_confirm` restent.
  const skillsWrite = isSkillsAgentWriteEnabled();
  for (const server of listKnownServers()) {
    if (AGENTIC_EXCLUDED_SERVERS.has(server)) continue;
    const grantedScopes = [...AGENTIC_READ_SCOPES];
    if (server === "skills_local" && skillsWrite) grantedScopes.push("skills:write");
    setServerStateForConv(conversation_id, server, { enabled: true, grantedScopes });
  }
}
