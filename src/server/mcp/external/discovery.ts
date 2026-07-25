import { MCPExternalClient, type MCPToolDefinition } from "./client.ts";
import { resolveMcpExternalToken } from "./oauth_link.ts";
import {
  deleteMcpExternalServerTools,
  getMcpExternalServer,
  normalizeMcpExternalId,
  setMcpExternalServerStatus,
  toMcpExternalServerId,
} from "./registry_table.ts";
import { upsertEntry, type ToolCapability, type ToolCategory, type RiskLevel } from "../gateway/tools_registry.ts";

// Fix audit final agy : la regex précédente ratait des verbes destructifs.
// Élargie pour couvrir destruction, exécution, exfil, mutations. Un tool
// externe nommé "destroy_all_data" ou "exec_shell" passe désormais bien
// en requires_confirm=true.
// Check-up 25-juillet : la liste couvrait la destruction et la mutation, mais
// pas la DÉPENSE. `mcp:higgsfield.generate_video` et `generate_image` — des
// appels facturés — ressortaient en requires_confirm=0, donc atteignables par
// une boucle autonome sans clic humain. D'où le second groupe : verbes de
// génération média et d'achat.
const CONFIRM_NAME_RE =
  /(create|delete|update|deploy|send|post|write|publish|destroy|remove|drop|wipe|exec|run|eval|kill|purge|terminate|reset|push|merge|release|install|uninstall|revoke|grant|transfer|charge|pay|invoke|spawn|fork|launch|shutdown|stop|start|restart|generate|render|upscale|animate|outpaint|reframe|enhance|dub|synthesize|transcribe|purchase|buy|subscribe|checkout|refund|change)/i;
// Anti-faux-positif : si le tool name commence par un verbe read-only
// reconnu (list_runs, get_published_posts), on revient à confirm=false
// même si une sous-chaîne plus loin match (ex: "_run", "publish_status").
const READ_ONLY_NAME_RE =
  /^(list|get|read|search|fetch|find|query|describe|inspect|preview|view|show|status|ping|health|info|head|check|count|browse)(_|\.|$)/i;

export interface DiscoverToolsResult {
  server_id: `mcp:${string}`;
  tools_count: number;
  tool_ids: string[];
}

export async function discoverTools(
  server_id: string,
  opts: { allowInternalEndpoint?: boolean } = {},
): Promise<DiscoverToolsResult> {
  const shortId = normalizeMcpExternalId(server_id);
  const server = getMcpExternalServer(shortId);
  if (!server) throw new Error(`MCP external server not found: ${server_id}`);
  if (server.install_status === "disabled") {
    throw new Error(`MCP external server disabled: ${server_id}`);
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
  // Fix audit final agy : si le tool annonce readOnlyHint=true OU si son nom
  // commence par un verbe read-only reconnu → on FORCE confirm=false même si
  // le nom contient ailleurs un verbe destructif (anti-faux-positif).
  if (tool.annotations?.readOnlyHint === true) return false;
  if (READ_ONLY_NAME_RE.test(tool.name)) return false;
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
