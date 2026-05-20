// Registre central des serveurs MCP de boby.
// Tout MCP server doit être enregistré ici pour être appelable.

import type { MCPServer, MCPServerId } from "./types.ts";

const registry = new Map<MCPServerId, MCPServer>();

/** Enregistre un MCP server. */
export function registerMCPServer(server: MCPServer): void {
  if (registry.has(server.id)) {
    throw new Error(`MCP server déjà enregistré : ${server.id}`);
  }
  registry.set(server.id, server);
}

/** Récupère un MCP server par id. */
export function getMCPServer(id: MCPServerId): MCPServer | undefined {
  return registry.get(id);
}

/** Liste tous les serveurs MCP enregistrés. */
export function listMCPServers(): MCPServer[] {
  return [...registry.values()];
}

/** Vide le registre — utilisé pour les tests. */
export function _clearMCPRegistry(): void {
  registry.clear();
}
