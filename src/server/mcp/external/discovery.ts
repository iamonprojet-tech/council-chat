import { MCPExternalClient, type MCPToolDefinition } from "./client.ts";
import { resolveMcpExternalToken } from "./oauth_link.ts";
import {
  assertSecureMcpExternalServerAuthTransport,
  deleteMcpExternalServerTools,
  getMcpExternalServer,
  normalizeMcpExternalId,
  setMcpExternalServerStatus,
  toMcpExternalServerId,
} from "./registry_table.ts";
import { upsertEntry, type ToolCapability, type ToolCategory, type RiskLevel } from "../gateway/tools_registry.ts";
import { mcpExternalDisabledError, mcpExternalRoutesEnabled } from "./kill_switch.ts";
import { saveToolSchema } from "./tool_schemas.ts";

/** Message d'échec de découverte, borné ; une erreur muette reste vide. */
function discoveryErrorText(err: unknown): string {
  const message = (err as Error).message;
  if (message === undefined || message === null) return "";
  return String(message).slice(0, 500);
}

export interface DiscoverToolsResult {
  server_id: `mcp:${string}`;
  tools_count: number;
  tool_ids: string[];
}

/**
 * Remplace autoritativement l'inventaire d'un serveur par la dernière liste
 * observée. Toute entrée absente est révoquée avant que la fraîcheur du serveur
 * soit renouvelée, y compris pour une liste vide.
 */
export function reconcileDiscoveredTools(
  server_id: string,
  tools: MCPToolDefinition[],
): DiscoverToolsResult {
  const shortId = normalizeMcpExternalId(server_id);
  deleteMcpExternalServerTools(shortId);
  const mcpServerId = toMcpExternalServerId(shortId);
  const toolIds: string[] = [];
  for (const tool of tools) {
    const toolId = toolRegistryId(mcpServerId, tool.name);
    const requiresConfirm = requiresConfirmForTool(tool);
    upsertEntry({
      tool_id: toolId,
      server_id: mcpServerId,
      description: tool.description ?? `MCP external tool ${tool.name}`,
      required_scopes: [],
      category: categoryForTool(tool),
      capabilities: capabilitiesForTool(tool, requiresConfirm),
      tags: tagsForTool(shortId, tool),
      source: "manual",
      install_status: "ready",
      risk_level: riskForTool(tool, requiresConfirm),
      requires_confirm: requiresConfirm,
    });
    saveToolSchema(toolId, mcpServerId, tool.inputSchema);
    toolIds.push(toolId);
  }
  if (toolIds.length === 0) {
    setMcpExternalServerStatus(shortId, "pending", {
      tools_count: 0,
      touchLastSeen: true,
      lastError: "aucun outil découvert",
    });
    return { server_id: mcpServerId, tools_count: 0, tool_ids: [] };
  }
  setMcpExternalServerStatus(shortId, "ready", {
    tools_count: toolIds.length,
    touchLastSeen: true,
    lastError: null,
  });
  return { server_id: mcpServerId, tools_count: toolIds.length, tool_ids: toolIds };
}

export async function discoverTools(
  server_id: string,
  /** `keepOnFailure` : revérification de fond — un échec ne retire ni les outils ni l'état « prêt ». */
  opts: { allowInternalEndpoint?: boolean; keepOnFailure?: boolean } = {},
): Promise<DiscoverToolsResult> {
  if (!mcpExternalRoutesEnabled()) {
    throw new Error(mcpExternalDisabledError());
  }
  const shortId = normalizeMcpExternalId(server_id);
  const server = getMcpExternalServer(shortId);
  if (!server) throw new Error(`MCP external server not found: ${server_id}`);
  if (server.install_status === "disabled") {
    throw new Error(`MCP external server disabled: ${server_id}`);
  }

  try {
    assertSecureMcpExternalServerAuthTransport(server);
  } catch (err) {
    deleteMcpExternalServerTools(shortId);
    setMcpExternalServerStatus(shortId, "failed", {
      tools_count: 0,
      touchLastSeen: false,
      lastError: discoveryErrorText(err),
    });
    throw err;
  }

  const client = new MCPExternalClient({
    transport: server.transport,
    endpoint: server.endpoint,
    authToken: await resolveMcpExternalToken(server),
    allowInternalEndpoint: opts.allowInternalEndpoint,
  });

  try {
    const conn = await client.connect();
    if (!conn.ok) throw new Error(conn.error ?? "connect failed");
    const tools = await client.list_tools();
    return reconcileDiscoveredTools(shortId, tools);
  } catch (err) {
    if (opts.keepOnFailure) throw err;
    deleteMcpExternalServerTools(shortId);
    setMcpExternalServerStatus(shortId, "failed", {
      tools_count: 0,
      touchLastSeen: true,
      lastError: discoveryErrorText(err),
    });
    throw err;
  } finally {
    await client.close();
  }
}

export function toolRegistryId(serverId: `mcp:${string}`, toolName: string): string {
  return `${serverId}.${toolName}`;
}

export function rawToolNameFromRegistryId(serverId: string, toolId: string): string {
  const prefix = `${serverId}.`;
  return toolId.startsWith(prefix) ? toolId.slice(prefix.length) : toolId;
}

export function requiresConfirmForTool(_tool: MCPToolDefinition): boolean {
  // P0 : aucune annotation tierce (readOnlyHint, etc.) ne peut lever
  // l'approbation. Pas d'allowlist locale prouvée → tous les outils
  // MCP externes exigent une confirmation humaine.
  return true;
}

function capabilitiesForTool(
  tool: MCPToolDefinition,
  requiresConfirm: boolean,
): ToolCapability[] {
  const capabilities = new Set<ToolCapability>();
  if (tool.annotations?.readOnlyHint === true && !requiresConfirm) {
    capabilities.add("external_read");
  } else if (requiresConfirm) {
    capabilities.add("external_write");
  } else {
    capabilities.add("external_read");
  }
  if (tool.annotations?.destructiveHint === true) capabilities.add("irreversible");
  return Array.from(capabilities);
}

function riskForTool(tool: MCPToolDefinition, requiresConfirm: boolean): RiskLevel {
  if (tool.annotations?.destructiveHint === true) return "high";
  return requiresConfirm ? "medium" : "low";
}

function categoryForTool(tool: MCPToolDefinition): ToolCategory {
  const name = tool.name.toLowerCase();
  if (/(search|find|lookup|query)/.test(name)) return "search";
  if (/(send|post|message|email|slack|telegram)/.test(name)) return "comms";
  if (/(deploy|build|log|server|vercel|infra)/.test(name)) return "infra";
  if (/(file|git|repo|code|issue|linear)/.test(name)) return "dev";
  if (/(invoice|customer|payment|crm)/.test(name)) return "business";
  return "automation";
}

function tagsForTool(serverId: string, tool: MCPToolDefinition): string[] {
  const tokens = tool.name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1);
  return Array.from(new Set(["mcp", serverId, ...tokens]));
}
