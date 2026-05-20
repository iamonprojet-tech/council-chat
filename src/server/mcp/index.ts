// Bootstrap des MCP servers de boby.
// Importé par le serveur Fastify au démarrage pour enregistrer
// tous les MCP servers disponibles.
//
// Stratégie : on enregistre TOUS les servers connus. Le filtrage
// "qui peut être utilisé par qui" se fait par MCPProjectPolicy
// (allowedServers), pas ici. healthCheck() permet à l'UI de
// distinguer "configuré" de "absent".

import { registerMCPServer } from "./registry.ts";
import { DuckDuckGoMCPServer } from "./duckduckgo.ts";
import { BraveSearchMCPServer } from "./brave.ts";
import { PerplexityMCPServer } from "./perplexity.ts";

/**
 * Enregistre tous les MCP servers. Appelé une fois au démarrage.
 *
 * Note Perplexity : oublié dans le bootstrap initial (signalé par Bibi
 * pendant la nuit du 2026-05-20). Maintenant inclus — defaultDisabled
 * donc inerte tant que MCPProjectPolicy.enabledTools n'opte pas
 * explicitement via "perplexity:ask".
 */
export function bootstrapMCPServers(): void {
  registerMCPServer(new DuckDuckGoMCPServer());
  registerMCPServer(new BraveSearchMCPServer());
  registerMCPServer(new PerplexityMCPServer());
}
