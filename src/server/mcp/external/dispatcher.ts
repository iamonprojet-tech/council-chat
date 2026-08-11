import { MCPExternalClient } from "./client.ts";
import { rawToolNameFromRegistryId } from "./discovery.ts";
import { resolveMcpExternalToken } from "./oauth_link.ts";
import { getMcpExternalServer } from "./registry_table.ts";
import { getEntry } from "../gateway/tools_registry.ts";
import type { ToolCallResult } from "../gateway/types.ts";

export interface MCPExternalDispatchContext {
  server_id?: string;
  conversationId?: string;
  /** Si fourni, un abort ferme le client (tue le child stdio) → appel annulé. */
  signal?: AbortSignal;
  /** Marque l'entrée dans l'appel outil réel, après validation et connexion. */
  onEffectStarted?: () => void;
}

export async function dispatchToMcpExternal(
  tool_id: string,
  args: Record<string, unknown>,
  ctx: MCPExternalDispatchContext = {},
): Promise<ToolCallResult> {
  const entry = getEntry(tool_id);
  if (!entry) return { ok: false, error: `tool not in registry: ${tool_id}` };
  const serverId = ctx.server_id ?? entry.server_id;
  if (!serverId.startsWith("mcp:")) {
    return { ok: false, error: `tool "${tool_id}" is not an external MCP tool` };
  }
  const server = getMcpExternalServer(serverId);
  if (!server) return { ok: false, error: `MCP external server not found: ${serverId}` };
  if (server.install_status !== "ready") {
    return { ok: false, error: `MCP external server ${serverId} status=${server.install_status}` };
  }
  const client = new MCPExternalClient({
    transport: server.transport,
    endpoint: server.endpoint,
    authToken: await resolveMcpExternalToken(server),
  });
  // Annulation : un abort ferme le client (kill du child stdio + reject des
  // requêtes en vol) → l'appel ne traîne plus en arrière-plan jusqu'à son propre
  // timeout sur un tour stoppé (audit Codex).
  if (ctx.signal?.aborted) return { ok: false, error: "aborted" };
  const onAbort = (): void => {
    void client.close();
  };
  ctx.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const conn = await client.connect();
    if (!conn.ok) return { ok: false, error: `connect failed: ${conn.error ?? "unknown"}` };
    const rawName = rawToolNameFromRegistryId(serverId, tool_id);
    if (!rawName) return { ok: false, error: `empty external MCP tool name: ${tool_id}` };
    ctx.onEffectStarted?.();
    const result = await client.call_tool(rawName, args);
    return { ok: true, data: result };
  } catch (err) {
    return { ok: false, error: `MCP external dispatch failed: ${(err as Error).message}` };
  } finally {
    ctx.signal?.removeEventListener("abort", onAbort);
    await client.close();
  }
}
