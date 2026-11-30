import { MCPExternalClient } from "./client.ts";
import { rawToolNameFromRegistryId } from "./discovery.ts";
import { resolveMcpExternalToken } from "./oauth_link.ts";
import { getMcpExternalServer } from "./registry_table.ts";
import { getEntry } from "../gateway/tools_registry.ts";
import type { ToolCallResult } from "../gateway/types.ts";
import { allowExternalMcpDispatch } from "./callable.ts";
import { externalWriteRefusal } from "../../broker/last_point.ts";

export type RecordedMcpExternalDispatch = {
  tool_id: string;
  args: Record<string, unknown>;
  server_id?: string;
  conversationId?: string;
};

let _dispatchAttempts = 0;
const _dispatchCalls: RecordedMcpExternalDispatch[] = [];
let _dispatchMock: ((rec: RecordedMcpExternalDispatch) => ToolCallResult | Promise<ToolCallResult>) | null = null;

export function _mcpExternalDispatchAttempts(): number {
  return _dispatchAttempts;
}

export function _mcpExternalDispatchCalls(): readonly RecordedMcpExternalDispatch[] {
  return _dispatchCalls;
}

export function _setDispatchToMcpExternalForTest(
  mock: ((rec: RecordedMcpExternalDispatch) => ToolCallResult | Promise<ToolCallResult>) | null,
): void {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("MCP external dispatch mock is test-only");
  }
  _dispatchMock = mock;
  _dispatchCalls.length = 0;
}

export function _resetMcpExternalDispatchAttempts(): void {
  _dispatchAttempts = 0;
  _dispatchCalls.length = 0;
}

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
  const allowed = allowExternalMcpDispatch(tool_id, serverId);
  if (!allowed.ok) return { ok: false, error: allowed.error };
  const server = getMcpExternalServer(serverId);
  if (!server) return { ok: false, error: `MCP external server not found: ${serverId}` };
  const recorded: RecordedMcpExternalDispatch = {
    tool_id,
    args,
    server_id: serverId,
    conversationId: ctx.conversationId,
  };
  _dispatchAttempts += 1;
  if (_dispatchMock) {
    // Test-only observability. Never retain production tool arguments here:
    // they can contain credentials or other sensitive payloads.
    _dispatchCalls.push(recorded);
    return _dispatchMock(recorded);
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
    // Spec 025 §5.4 : dernier point après le jeton et la connexion (le réglage a pu changer depuis la gateway).
    const lastPoint = externalWriteRefusal(serverId, tool_id, "mcp_external.dispatch");
    if (lastPoint) return { ok: false, error: lastPoint };
    ctx.onEffectStarted?.();
    return externalToolOutcome(await client.call_tool(rawName, args));
  } catch (err) {
    return { ok: false, error: `MCP external dispatch failed: ${(err as Error).message}` };
  } finally {
    ctx.signal?.removeEventListener("abort", onAbort);
    await client.close();
  }
}

/**
 * Un outil MCP signale son échec DANS un résultat par ailleurs valide (`isError: true`), pas
 * par une erreur de protocole. Sans ce contrôle, l'échec remontait comme un succès et l'IA
 * poursuivait comme si l'action avait eu lieu.
 */
export function externalToolOutcome(result: unknown): { ok: true; data: unknown } | { ok: false; error: string } {
  const r = result as { isError?: unknown; content?: unknown } | null;
  if (r === null || typeof r !== "object" || r.isError !== true) return { ok: true, data: result };
  const detail = Array.isArray(r.content)
    ? r.content.map((c) => (c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : "")).filter(Boolean).join("\n")
    : "";
  return { ok: false, error: `l'outil a signalé une erreur : ${(detail || "sans détail").slice(0, 300)}` };
}
