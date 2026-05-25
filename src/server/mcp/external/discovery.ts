import { MCPExternalClient, type MCPToolDefinition } from "./client.ts";
import {
  decryptMcpExternalAuthToken,
  deleteMcpExternalServerTools,
  getMcpExternalServer,
  normalizeMcpExternalId,
  setMcpExternalServerStatus,
  toMcpExternalServerId,
} from "./registry_table.ts";
import { upsertEntry, type ToolCapability, type ToolCategory, type RiskLevel } from "../gateway/tools_registry.ts";

const CONFIRM_NAME_RE = /(create|delete|update|deploy|send|post|write|publish)/i;

export interface DiscoverToolsResult {
  server_id: `mcp:${string}`;
  tools_count: number;
  tool_ids: string[];
}

export async function discoverTools(server_id: string): Promise<DiscoverToolsResult> {
  const shortId = normalizeMcpExternalId(server_id);
  const server = getMcpExternalServer(shortId);
  if (!server) throw new Error(`MCP external server not found: ${server_id}`);
  if (server.install_status === "disabled") {
    throw new Error(`MCP external server disabled: ${server_id}`);
  }

  const client = new MCPExternalClient({
    transport: server.transport,
    endpoint: server.endpoint,
    authToken: decryptMcpExternalAuthToken(server),
  });

  try {
    const conn = await client.connect();
    if (!conn.ok) throw new Error(conn.error ?? "connect failed");
    const tools = await client.list_tools();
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
      toolIds.push(toolId);
    }
    setMcpExternalServerStatus(shortId, "ready", {
      tools_count: toolIds.length,
      touchLastSeen: true,
    });
    return { server_id: mcpServerId, tools_count: toolIds.length, tool_ids: toolIds };
  } catch (err) {
    setMcpExternalServerStatus(shortId, "failed", { touchLastSeen: true });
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

export function requiresConfirmForTool(tool: MCPToolDefinition): boolean {
  if (tool.annotations?.destructiveHint === true) return true;
  return CONFIRM_NAME_RE.test(tool.name);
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
