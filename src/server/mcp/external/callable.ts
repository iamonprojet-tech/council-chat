import { getEntry, listAll, type ToolRegistryEntry } from "../gateway/tools_registry.ts";
import { mcpExternalDisabledError, mcpExternalRoutesEnabled } from "./kill_switch.ts";
import {
  assertSecureMcpExternalServerAuthTransport,
  getMcpExternalServer,
  hasUsableMcpExternalAuthToken,
  toMcpExternalServerId,
  type MCPExternalServerRow,
} from "./registry_table.ts";

export const MCP_LAST_SEEN_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function isMcpLastSeenFresh(lastSeen: string | null | undefined, nowMs?: number): boolean {
  if (!lastSeen) return false;
  const ts = Date.parse(lastSeen);
  if (!Number.isFinite(ts)) return false;
  const now = nowMs ?? Date.now();
  const age = now - ts;
  return age >= 0 && age <= MCP_LAST_SEEN_MAX_AGE_MS;
}

export function countReadyRegistryToolsForMcpServer(serverId: string): number {
  return listAll().filter((e) => e.server_id === serverId && e.install_status === "ready").length;
}

export function isExternalMcpCallable(ext: MCPExternalServerRow): boolean {
  if (!mcpExternalRoutesEnabled()) return false;
  if (ext.install_status !== "ready") return false;
  if (!isMcpLastSeenFresh(ext.last_seen)) return false;
  if (ext.auth_token_b64 !== null && !hasUsableMcpExternalAuthToken(ext)) return false;
  try {
    assertSecureMcpExternalServerAuthTransport(ext);
  } catch {
    return false;
  }
  return countReadyRegistryToolsForMcpServer(toMcpExternalServerId(ext.id)) >= 1;
}

export function isRegistryEntryCallable(entry: { install_status: string } | null | undefined): boolean {
  return entry?.install_status === "ready";
}

/** Source unique pour les outils proposés aux IA : un MCP externe expiré ou
 * coupé reste visible en admin, mais disparaît des prompts avant tout appel. */
export function isToolSelectableForAgents(entry: ToolRegistryEntry): boolean {
  if (!isRegistryEntryCallable(entry)) return false;
  if (!entry.server_id.startsWith("mcp:")) return true;
  return allowExternalMcpDispatch(entry.tool_id, entry.server_id).ok;
}

export function allowExternalMcpDispatch(
  tool_id: string,
  serverId: string,
): { ok: true } | { ok: false; error: string } {
  const entry = getEntry(tool_id);
  if (!entry) return { ok: false, error: `tool not in registry: ${tool_id}` };
  if (entry.server_id !== serverId) {
    return { ok: false, error: `tool "${tool_id}" is not on server "${serverId}"` };
  }
  if (!isRegistryEntryCallable(entry)) {
    return { ok: false, error: "install_status not callable" };
  }
  const server = getMcpExternalServer(serverId);
  if (!server) return { ok: false, error: `MCP external server not found: ${serverId}` };
  if (!mcpExternalRoutesEnabled()) {
    return { ok: false, error: mcpExternalDisabledError() };
  }
  if (server.install_status !== "ready") {
    return { ok: false, error: `MCP external server ${serverId} status=${server.install_status}` };
  }
  if (!isMcpLastSeenFresh(server.last_seen)) {
    return { ok: false, error: "MCP last_seen stale or missing" };
  }
  if (!isExternalMcpCallable(server)) {
    return { ok: false, error: "MCP external not callable" };
  }
  return { ok: true };
}
