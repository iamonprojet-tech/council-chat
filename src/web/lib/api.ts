// Client REST minimal vers le backend local.
import type { ConnectorInfo, Conversation, Message, WorkOrder } from "./types.ts";

// Lecture tolérante : ne jette jamais sur une réponse non-JSON ou une
// erreur HTTP — renvoie un objet { error } que l'UI sait afficher.
async function readJson<T>(r: Response): Promise<T> {
  const text = await r.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: `Réponse non-JSON du serveur (HTTP ${r.status})`, httpStatus: r.status } as T;
  }
  // Le code HTTP était perdu ici : l'UI ne pouvait afficher que « Test
  // échoué », sans le distinguer d'un 404, d'un 502 ou d'un timeout
  // (audit UI 2026-08-10, P4 #23). On l'attache à la réponse.
  if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
    (parsed as Record<string, unknown>).httpStatus = r.status;
  }
  return parsed as T;
}
async function jget<T>(url: string): Promise<T> {
  return readJson<T>(await fetch(url, { credentials: "same-origin" }));
}
async function jpost<T>(url: string, body?: unknown, idemKey?: string): Promise<T> {
  // Sans corps, on N'ENVOIE PAS `content-type: application/json` : Fastify
  // rejette alors la requête en 400 FST_ERR_CTP_EMPTY_JSON_BODY avant même
  // d'atteindre le handler. C'était la cause des « Test échoué » sur
  // /api/mcp/servers/:id/test et de tous les POST sans payload
  // (logout, health, refresh, resume…) — audit UI 2026-08-10, P0 #5.
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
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

async function jpatch<T>(url: string, body: unknown): Promise<T> {
  return readJson<T>(
    await fetch(url, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
    }),
  );
}

async function jdel<T>(url: string): Promise<T> {
  return readJson<T>(await fetch(url, { method: "DELETE", credentials: "same-origin" }));
}

// Génération d'Idempotency-Key côté client pour les actions critiques.
function newIdemKey(): string {
  return (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).slice(0, 48);
}

// Spec 002 — Routines planifiées.
export type RoutineAction =
  | { kind: "council_prompt"; prompt: string; agents: Array<"claude" | "codex"> }
  | { kind: "notify"; text: string };
export interface Routine {
  id: string;
  name: string;
  cron: string;
  tz: string;
  action: RoutineAction;
  deliverTelegram: boolean;
  deliverPush: boolean;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface RoutineRun {
  id: string;
  routineId: string;
  trigger: "schedule" | "manual";
  status: "running" | "ok" | "error" | "skipped";
  startedAt: string;
  finishedAt: string | null;
  output: string | null;
  error: string | null;
}
export interface RoutineCreate {
  name: string;
  cron: string;
  tz?: string;
  action: RoutineAction;
  deliver?: { telegram?: boolean; push?: boolean };
  enabled?: boolean;
}
type Ok<T> = { ok: true } & T;
type Err = { ok: false; error: string };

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

export interface WorkOrderDraft {
  projectPath: string;
  executor: string;
}

export interface Settings {
  tier2Enabled: boolean;
  allowedRoots: string[];
  /** Brouillon de cible des ordres de travail, persisté serveur (P0 #10a). */
  workOrderDraft?: WorkOrderDraft;
  /** Préférences d'affichage persistées serveur (P1 #23). */
  uiPrefs?: { showThinking: boolean; shareThinking: boolean };
  ollamaModel: string;
  autoVerify: boolean;
  port: number;
  /** Plafond de contexte par mode, en caractères (#48). */
  contextBudget?: Record<string, number>;
}

export const api = {
  // --- Auth ---
  whoami: () =>
    jget<{ authenticated: boolean; sessionId?: string; expiresAt?: string }>("/api/auth/whoami"),
  login: (token: string) =>
    jpost<{ ok: boolean; error?: string; message?: string }>("/api/auth/login", { token }),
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
  /** Renomme une conversation (menu ⋯ de la sidebar — P1 #21). */
  renameConversation: (id: string, title: string) =>
    jpatch<{ ok: boolean; error?: string }>(`/api/conversations/${id}`, { title }),
  /** Archive une conversation : elle sort de la liste, rien n'est détruit. */
  archiveConversation: (id: string, archived = true) =>
    jpost<{ ok: boolean; error?: string }>(`/api/conversations/${id}/archive`, { archived }),

  /** Repart d'un résumé dans une conversation neuve (#48 / #49). */
  summarizeRestart: (id: string) =>
    jpost<{ ok: boolean; error?: string; conversation?: Conversation }>(
      `/api/conversations/${id}/summarize-restart`,
      {},
    ),
  /** Spec 005 — « Repartir d'ici » : copie le fil jusqu'au message inclus dans une conversation neuve. */
  forkConversation: (id: string, messageId: string) =>
    jpost<{ ok: boolean; error?: string; conversation?: Conversation; copied?: number }>(
      `/api/conversations/${id}/fork`,
      { messageId },
    ),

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
    isolation?: "host" | "sandbox";
  }) => jpost<GenerateResult>("/api/workorder", body),
  /** Diff RÉEL produit par un run sandbox, en attente de décision. */
  sandboxResult: (runId: string) =>
    jget<{
      ok: boolean;
      error?: string;
      sandbox?: {
        branch: { name: string; worktreePath: string; originalBranch: string };
        diff: string;
        truncated: boolean;
        stats: { additions: number; deletions: number; filesChanged: number };
        files: string[];
        decision: "applied" | "discarded" | null;
      };
    }>(`/api/executor/runs/${runId}/sandbox`),
  decideSandbox: (runId: string, decision: "apply" | "discard") =>
    jpost<{ ok: boolean; error?: string }>(
      `/api/executor/runs/${runId}/sandbox/decide`,
      { decision },
      newIdemKey(),
    ),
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
  saveWorkOrderDraft: (draft: WorkOrderDraft) =>
    jpost<{ ok: boolean; workOrderDraft: WorkOrderDraft }>(
      "/api/settings/workorder-draft",
      draft,
    ),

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
  // Forme RÉELLE renvoyée par le serveur (cf mcp/external/routes.ts). Le type
  // annonçait `{ health: { ok, detail } }`, un objet que le backend n'a jamais
  // envoyé : lire `res.health.detail` levait une TypeError et le toast de
  // succès ne s'affichait jamais (audit UI 2026-08-10, P4 #23).
  testMcpServer: (id: string) =>
    jpost<{
      ok: boolean;
      server_id?: string;
      tools_count?: number;
      error?: string;
      elapsed_ms?: number;
      timed_out?: boolean;
      httpStatus?: number;
    }>(`/api/mcp/servers/${id}/test`),
  // Le chemin appelé était `/refresh`, la route s'appelle `/refresh-tools` :
  // le bouton « Actualiser » partait en 404 sans rien dire.
  refreshMcpTools: (id: string) =>
    jpost<{ ok: boolean; error?: string; httpStatus?: number; discovery?: { count?: number } }>(
      `/api/mcp/servers/${id}/refresh-tools`,
    ),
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
  // `name` est OBLIGATOIRE côté serveur : l'omettre renvoyait un 400
  // « template_id et name sont requis » que l'UI avalait en silence
  // (audit UI 2026-08-10, P0/P1 #11).
  launchProject: (template_id: string, name: string, inputs: Record<string, string>) =>
    jpost<{ ok: boolean; error?: string; project?: import("./types.ts").ProjectV2 }>(
      "/api/projects/launch",
      { template_id, name, inputs },
    ),
  resumeProject: (id: string) =>
    jpost<{ ok: boolean; error?: string }>(`/api/projects/lifecycle/${id}/resume`),
  getProjectStatus: (id: string) =>
    jget<{
      ok: boolean;
      error?: string;
      project?: import("./types.ts").ProjectV2;
      last_workflow?: { id: string; title: string; status: string; goal: string } | null;
      steps_progress?: { total: number; done: number; failed: number };
    }>(`/api/projects/lifecycle/${id}`),
  getWorkflowSteps: (id: string) =>
    jget<{
      ok: boolean;
      error?: string;
      steps?: Array<{
        id: string;
        step_index: number;
        tool_id: string;
        status: string;
        error: string | null;
      }>;
    }>(`/api/workflows/${id}/steps`),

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

  // Spec 002 — Routines planifiées
  routines: {
    list: () => jget<Ok<{ enabled: boolean; routines: Routine[] }> | Err>("/api/routines"),
    create: (body: RoutineCreate) => jpost<Ok<{ routine: Routine }> | Err>("/api/routines", body),
    update: (id: string, patch: Partial<RoutineCreate>) =>
      jpatch<Ok<{ routine: Routine }> | Err>(`/api/routines/${id}`, patch),
    remove: (id: string) => jdel<Ok<object> | Err>(`/api/routines/${id}`),
    run: (id: string) => jpost<Ok<{ run: RoutineRun }> | Err>(`/api/routines/${id}/run`),
    runs: (id: string) => jget<Ok<{ runs: RoutineRun[] }> | Err>(`/api/routines/${id}/runs`),
    preview: (cron: string, tz?: string) => jpost<Ok<{ next: string[] }> | Err>("/api/routines/preview", { cron, tz }),
    setEnabled: (enabled: boolean) => jpost<Ok<{ enabled: boolean }> | Err>("/api/routines/enabled", { enabled }),
  },
};
