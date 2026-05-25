// Client REST minimal vers le backend local.
import type { ConnectorInfo, Conversation, Message, WorkOrder } from "./types.ts";

// Lecture tolérante : ne jette jamais sur une réponse non-JSON ou une
// erreur HTTP — renvoie un objet { error } que l'UI sait afficher.
async function readJson<T>(r: Response): Promise<T> {
  const text = await r.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    return { error: `Réponse non-JSON du serveur (HTTP ${r.status})` } as T;
  }
}
async function jget<T>(url: string): Promise<T> {
  return readJson<T>(await fetch(url, { credentials: "same-origin" }));
}
async function jpost<T>(url: string, body?: unknown, idemKey?: string): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (idemKey) headers["idempotency-key"] = idemKey;
  return readJson<T>(
    await fetch(url, {
      method: "POST",
      headers,
      credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

// Génération d'Idempotency-Key côté client pour les actions critiques.
function newIdemKey(): string {
  return (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).slice(0, 48);
}

export interface GenerateResult {
  ok: boolean;
  workOrder?: WorkOrder;
  row?: { id: string; status: string };
  errors?: string[];
  raw?: string;
}

export interface StartResult {
  ok: boolean;
  run?: { id: string; executor: string; project_path: string };
  error?: string;
}

export interface Settings {
  tier2Enabled: boolean;
  allowedRoots: string[];
  ollamaModel: string;
  autoVerify: boolean;
  port: number;
}

export const api = {
  // --- Auth ---
  whoami: () =>
    jget<{ authenticated: boolean; sessionId?: string; expiresAt?: string }>("/api/auth/whoami"),
  login: (token: string) =>
    jpost<{ ok: boolean; error?: string }>("/api/auth/login", { token }),
  logout: () => jpost<{ ok: boolean }>("/api/auth/logout"),
  audit: () => jget<{ events: Array<{ id: string; ts: string; kind: string; actor: string; payload: Record<string, unknown> }> }>("/api/audit"),

  connectors: () =>
    jget<{ connectors: ConnectorInfo[]; tier2Enabled: boolean }>("/api/connectors"),
  connectorHealth: (id: string) =>
    jpost<ConnectorInfo>(`/api/connectors/${id}/health`),
  killSwitch: (id: string, killed: boolean) =>
    jpost<{ ok: boolean }>(`/api/connectors/${id}/killswitch`, { killed }),

  createConversation: (title: string, mode: string, projectId?: string | null) =>
    jpost<{ id: string }>("/api/conversations", { title, mode, projectId }),
  listConversations: () =>
    jget<{ conversations: Conversation[] }>("/api/conversations"),

  listProjects: () =>
    jget<{
      projects: Array<{
        id: string;
        name: string;
        root_path: string | null;
        color: string;
        created_at: string;
        updated_at: string;
        archived_at: string | null;
      }>;
    }>("/api/projects"),
  createProject: (name: string, rootPath?: string | null, color?: string) =>
    jpost<{
      id: string;
      name: string;
      root_path: string | null;
      color: string;
    }>("/api/projects", { name, rootPath, color }),
  archiveProject: (id: string) =>
    jpost<{ ok: boolean }>(`/api/projects/${id}/archive`),
  conversation: (id: string) =>
    jget<{ conversation: unknown; messages: Message[] }>(`/api/conversations/${id}`),
  setContext: (conversationId: string, path: string | null) =>
    jpost<{ ok: boolean; contextPath: string | null; error?: string }>(
      `/api/conversations/${conversationId}/context`,
      { path },
    ),

  generateWorkOrder: (body: {
    conversationId: string;
    projectPath?: string;
    executor?: string;
    connectorId?: string;
  }) => jpost<GenerateResult>("/api/workorder", body),
  decideWorkOrder: (id: string, decision: "approved" | "rejected") =>
    jpost<{ ok: boolean }>(`/api/workorder/${id}/decision`, { decision }, newIdemKey()),
  runExecutor: (workOrderId: string) =>
    jpost<StartResult>("/api/executor/run", { workOrderId }, newIdemKey()),
  cancelExecutor: (runId: string) =>
    jpost<{ ok: boolean; error?: string }>("/api/executor/cancel", { runId }, newIdemKey()),

  settings: () => jget<Settings>("/api/settings"),
  addAllowedRoot: (path: string) =>
    jpost<{ ok: boolean; allowedRoots: string[] }>("/api/settings/allowed-root", { path }),
  setAutoVerify: (enabled: boolean) =>
    jpost<{ ok: boolean; autoVerify: boolean }>("/api/settings/auto-verify", { enabled }),

  // --- MCP (web search etc.) ---
  // Aligné sur le vrai contrat src/server/mcp/types.ts MCPToolCallResult.
  mcpServers: () =>
    jget<{
      servers: Array<{
        id: string;
        displayName: string;
        description?: string;
        tools: Array<{ name: string; description?: string; category?: string; risk?: string; defaultDisabled?: boolean }>;
        health: { ok: boolean; detail?: string };
      }>;
    }>("/api/mcp/servers"),
  
  // Codex MCP servers management
  listMcpServers: () => jget<{ servers: import("./types.ts").McpServer[] }>("/api/mcp/servers"),
  addMcpServer: (body: { name: string; transport: "http" | "stdio"; endpoint: string; auth_token?: string }) =>
    jpost<{ ok: boolean; server: import("./types.ts").McpServer }>("/api/mcp/servers", body),
  testMcpServer: (id: string) => jpost<{ ok: boolean; health: { ok: boolean; detail?: string } }>(`/api/mcp/servers/${id}/test`),
  refreshMcpTools: (id: string) => jpost<{ ok: boolean; tools_count: number }>(`/api/mcp/servers/${id}/refresh`),
  deleteMcpServer: async (id: string) =>
    readJson<{ ok: boolean }>(await fetch(`/api/mcp/servers/${id}`, { method: "DELETE", credentials: "same-origin" })),

  // Legacy API keys — fix cross-audit Codex : on liste TOUT le registry,
  // l'UI filtre par install_status pour montrer ready ET pending.
  listTools: () => jget<{ tools: import("./types.ts").ToolRegistryItem[] }>("/api/tools/registry"),
  listPendingTools: () => jget<{ tools: import("./types.ts").ToolRegistryItem[] }>("/api/tools/registry?status=pending"),
  setToolCredential: (service_name: string, field_name: string, value: string) =>
    jpost<{ ok: boolean }>("/api/tools/credentials", { service_name, field_name, value }),
  testToolService: (service_name: string) => jpost<{ ok: boolean; detail?: string }>(`/api/tools/test/${service_name}`),

  // Kimi Projects lifecycle
  listProjectTemplates: () => jget<{ templates: import("./types.ts").ProjectTemplate[] }>("/api/projects/templates"),
  launchProject: (template_id: string, inputs: Record<string, string>) =>
    jpost<{ ok: boolean; project_id: string }>("/api/projects/launch", { template_id, inputs }),
  resumeProject: (id: string) => jpost<{ ok: boolean }>(`/api/projects/lifecycle/${id}/resume`),

  mcpCall: (serverId: string, toolName: string, params: Record<string, unknown>, estimatedCostUsd?: number) =>
    jpost<{
      ok: boolean;
      content: unknown;
      error?: string;
      latencyMs?: number;
      estimatedCostUsd?: number;
      sanitized?: boolean;
      sanitizationWarnings?: string[];
    }>("/api/mcp/call", { serverId, toolName, params, estimatedCostUsd }, newIdemKey()),

  // Connectors Marketplace
  marketplace: () => jget<{ ok: boolean; marketplace: any[] }>("/api/connectors/marketplace"),
  installMarketplaceConnector: (id: string, body: { api_key?: string; mcp_url?: string }) =>
    jpost<{ ok: boolean; message?: string }>("/api/connectors/marketplace/install/" + id, body),
};
