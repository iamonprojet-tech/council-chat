import type { CreateMissionBody, Mission, MissionAnswer, MissionSummary } from "../../server/mission/types.ts";
import type { SearchHit } from "../../server/message_search.ts";
import type { ProjectBuild } from "../../server/projects/builds.ts";
type BuildResponse = { ok: boolean; build: ProjectBuild | null; error?: string; code?: "sandbox_unavailable" };
// Client REST minimal vers le backend local.
import type { ConnectorInfo, Conversation, Message, UsageQuotas, WorkOrder } from "./types.ts";
import type { IaView } from "./ia_add.ts";
import type { CodexConnectionState } from "../../server/connectors/codex_connection.ts";
import { questionsQuery, type HumanQuestion, type HumanQuestionStatus } from "./ask_human.ts";
import type { FeatureState } from "./feature_settings.ts";
import type { Day } from "./my_day.ts";
import type { AgenticRunInput, MissionInput, WorkflowInput } from "./dashboard.ts";
import type { PackErr, PackResult, PacksList } from "./packs.ts";

export type CodexConnectionResult = CodexConnectionState & {
  ok: boolean; error?: string; machine: string; model: string; effort: string; connection_generation?: string;
};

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
export interface RegistryHit { name: string; title: string; description: string; url: string; website_url: string | null; needs_key: boolean }
export const WHOAMI_TIMEOUT_MS = 8_000;
export const USAGE_TIMEOUT_MS = 8_000;
/** Le serveur peut relire Codex (8 s au plus) et les soldes (5 s, en parallèle). */
export const USAGE_QUOTAS_TIMEOUT_MS = 12_000;
export const AUTONOMY_STATUS_TIMEOUT_MS = 3_000;
export const AUTONOMY_HALT_TIMEOUT_MS = 8_000;
/** Lectures de l'accueil : une source lente ne doit pas figer le tableau de bord. */
export const DASHBOARD_TIMEOUT_MS = 8_000;

export interface Assistant {
  id: string;
  name: string;
  role: string;
  connector_id: string;
  notes: string;
  /** 1 = peut lancer une mission du mode Projet depuis sa conversation. */
  can_build: number;
}

export interface MissionDeliveryInfo {
  patchId: string; status: string; verification: string; applied: boolean;
  councilVerdict: string | null; lines: number;
  projectId: string; projectName: string; projectPath: string | null; canApplyUnverified: boolean;
}

// Pas de lecture partagée entre écrans : une lecture demandée après un changement rejoindrait
// une lecture partie avant et rendrait des données périmées (tests e2e « lecture périmée tardive »).
async function jget<T>(url: string, timeoutMs?: number): Promise<T> {
  const signal = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
  try {
    return await readJson<T>(await fetch(url, { credentials: "same-origin", signal }));
  } catch (err) {
    if (timeoutMs && err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      return { error: `délai dépassé après ${timeoutMs} ms`, httpStatus: 504, timed_out: true } as T;
    }
    throw err;
  }
}
async function jpost<T>(url: string, body?: unknown, idemKey?: string, timeoutMs?: number): Promise<T> {
  // Sans corps, on N'ENVOIE PAS `content-type: application/json` : Fastify
  // rejette alors la requête en 400 FST_ERR_CTP_EMPTY_JSON_BODY avant même
  // d'atteindre le handler. C'était la cause des « Test échoué » sur
  // /api/mcp/servers/:id/test et de tous les POST sans payload
  // (logout, health, refresh, resume…) — audit UI 2026-08-10, P0 #5.
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (idemKey) headers["idempotency-key"] = idemKey;
  try {
    return readJson<T>(
      await fetch(url, {
        method: "POST",
        headers,
        credentials: "same-origin",
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
      }),
    );
  } catch (err) {
    if (timeoutMs && err instanceof Error &&
        (err.name === "TimeoutError" || err.name === "AbortError")) {
      return {
        ok: false,
        error: `délai dépassé après ${timeoutMs} ms`,
        httpStatus: 504,
        timed_out: true,
      } as T;
    }
    throw err;
  }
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

async function jdelete<T>(url: string, body: unknown): Promise<T> {
  return readJson<T>(
    await fetch(url, {
      method: "DELETE",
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
export function newIdemKey(): string {
  return (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).slice(0, 48);
}

// Spec 002 — Routines planifiées.
export type RoutineAction =
  | { kind: "council_prompt"; prompt: string; agents: Array<"claude" | "codex"> }
  | { kind: "notify"; text: string }
  /** Demande posée à un assistant personnel ; `conversationId` est posé par le serveur au premier passage. */
  | { kind: "assistant_prompt"; assistantId: string; prompt: string; conversationId?: string };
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
  /** Coût compté par boby pour ce run ; absent ou null = non mesuré. */
  costUsd?: number | null;
  costKind?: "real" | "estimated" | null;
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
  generator?: { id: string; name: string };
  ok: boolean;
  workOrder?: WorkOrder;
  row?: { id: string; status: string; conversation_id: string | null };
  errors?: string[];
  raw?: string;
  error?: string;
  httpStatus?: number;
  timed_out?: boolean;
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
  allowedRoots: string[];
  /** Brouillon de cible des ordres de travail, persisté serveur (P0 #10a). */
  workOrderDraft?: WorkOrderDraft;
  /** Préférences d'affichage persistées serveur (P1 #23). */
  uiPrefs?: { showThinking: boolean; shareThinking: boolean; currency?: string | null };
  autoVerify: boolean;
  /** Ordres de travail sur abonnement, dans une copie isolée sans cage. */
  hostWorktree?: boolean;
  hostWorktreeAvailable?: boolean;
  /** Mode Projet (moteur de missions) allumé. */
  engineEnabled?: boolean;
  /** Courtier d'actions externes allumé ; absent chez un vieux serveur. */
  brokerEnabled?: boolean;
  port: number;
  /** Plafond de contexte par mode, en caractères (#48). */
  contextBudget?: Record<string, number>;
}

export const api = {
  // « Confier un projet » : contrat dans src/server/mission/types.ts.
  createMission: (body: CreateMissionBody & { models?: Record<string, string> }) => jpost<{ mission: Mission }>("/api/missions", body),
  listMissions: () => jget<{ missions: MissionSummary[] }>("/api/missions"),
  getMission: (id: string) => jget<{ mission: Mission }>(`/api/missions/${encodeURIComponent(id)}`),
  stopMission: (id: string) => jpost<{ mission: Mission }>(`/api/missions/${encodeURIComponent(id)}/stop`),
  answerMission: (id: string, answer: MissionAnswer, models?: Record<string, string>) => jpost<{ mission: Mission }>(`/api/missions/${encodeURIComponent(id)}/answer`, { ...answer, models }),
  searchMessages: (query: string) => jget<{ results: SearchHit[] }>(`/api/search?q=${encodeURIComponent(query)}&limit=8`, 8000),
  projectBuildArtifacts: (id: string) => jget<{ ok: boolean; artifacts: Array<Pick<ProjectBuild, "id" | "created_at" | "artifact_bytes">>; error?: string }>(`/api/projects/${encodeURIComponent(id)}/builds/artifacts`),
  latestProjectBuild: (id: string) => jget<BuildResponse>(`/api/projects/${encodeURIComponent(id)}/builds/latest`),
  startProjectBuild: (id: string, requestKey: string) => jpost<BuildResponse>(`/api/projects/${encodeURIComponent(id)}/builds`, { requestKey }),
  stopProjectBuild: (id: string, run: string) => jpost<BuildResponse>(`/api/projects/${encodeURIComponent(id)}/builds/${encodeURIComponent(run)}/stop`),
  deleteProjectBuildArtifact: (id: string, run: string) => jdelete<BuildResponse>(`/api/projects/${encodeURIComponent(id)}/builds/${encodeURIComponent(run)}/artifact`, {}),
  // --- Auth ---
  whoami: async () => {
    try {
      return await jget<{
        authenticated: boolean;
        sessionId?: string;
        expiresAt?: string;
        timed_out?: boolean;
        network_error?: boolean;
        error?: string;
        httpStatus?: number;
      }>("/api/auth/whoami", WHOAMI_TIMEOUT_MS);
    } catch (err) {
      return {
        authenticated: false,
        httpStatus: 0,
        network_error: true,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  },
  login: (token: string) =>
    jpost<{ ok: boolean; error?: string; message?: string }>("/api/auth/login", { token }),
  logout: () => jpost<{ ok: boolean }>("/api/auth/logout"),
  audit: () => jget<{ events: Array<{ id: string; ts: string; kind: string; actor: string; payload: Record<string, unknown> }> }>("/api/audit"),

  connectors: () =>
    jget<{ connectors: ConnectorInfo[] }>("/api/connectors"),
  testConnectors: () =>
    jpost<{ connectors: ConnectorInfo[] }>("/api/connectors/test"),
  iaCatalog: () => jget<{ ias: IaView[] }>("/api/ia/catalog"),
  iaSaveKey: (id: string, key: string) => jpost<{ ok: boolean; error?: string }>(`/api/ia/${encodeURIComponent(id)}/key`, { key }),
  iaRemoveKey: (id: string) => jdelete<{ ok: boolean; error?: string }>(`/api/ia/${encodeURIComponent(id)}/key`, {}),
  connectorHealth: (id: string) =>
    jpost<ConnectorInfo>(`/api/connectors/${id}/health`),
  codexConnection: () => jget<CodexConnectionResult>("/api/connectors/codex/connection", 30_000),
  startCodexConnection: (reconnect = false) => jpost<CodexConnectionResult>("/api/connectors/codex/connection/start", { reconnect }, undefined, 30_000),
  cancelCodexConnection: () => jpost<CodexConnectionResult>("/api/connectors/codex/connection/cancel", undefined, undefined, 30_000),
  killSwitch: (id: string, killed: boolean) =>
    jpost<{ ok: boolean }>(`/api/connectors/${id}/killswitch`, { killed }),

  createConversation: (title: string, mode: string, projectId?: string | null) =>
    jpost<{ id: string }>("/api/conversations", { title, mode, projectId }),
  listConversations: (scope?: "active" | "archived") =>
    jget<{ conversations: Conversation[] }>(scope === undefined ? "/api/conversations" : `/api/conversations?scope=${scope}`),
  usageCosts: (timeoutMs = USAGE_TIMEOUT_MS) =>
    jget<unknown>("/api/usage/costs", timeoutMs),
  /** Arrête une tâche autonome ou une mission ; `confirmed: false` = arrêt demandé, pas encore effectif. */
  stopRun: (kind: "agentic" | "engine", id: string) =>
    jpost<{ ok?: boolean; confirmed?: boolean; error?: string }>(`/api/${kind}/runs/${encodeURIComponent(id)}/stop`),
  /** Plafond quotidien : réglage persistant du serveur (lu par le contrôle de budget). */
  setDailyBudget: (dailyBudgetUsd: number) =>
    jpost<{ ok?: boolean; error?: string }>("/api/usage/budget", { dailyBudgetUsd }),
  /** Jauges « Crédits et abonnements » (lecture seule) ; `quota.update` en WebSocket ensuite. */
  usageQuotas: (timeoutMs = USAGE_QUOTAS_TIMEOUT_MS) =>
    jget<UsageQuotas | { error: string; httpStatus?: number }>("/api/usage/quotas", timeoutMs),
  /** Renomme une conversation (menu ⋯ de la sidebar — P1 #21). */
  renameConversation: (id: string, title: string) =>
    jpatch<{ ok: boolean; error?: string }>(`/api/conversations/${id}`, { title }),
  /** Archive une conversation : elle sort de la liste, rien n'est détruit. */
  archiveConversation: (id: string, archived = true) =>
    jpost<{ ok: boolean; error?: string }>(`/api/conversations/${encodeURIComponent(id)}/archive`, { archived }),
  /** Supprime pour de bon une discussion déjà archivée (messages, fichiers, projet). */
  deleteConversation: (id: string) =>
    jdelete<{ ok: boolean; error?: string }>(`/api/conversations/${encodeURIComponent(id)}`, { confirm: true }),

  /** Repart d'un résumé dans une conversation neuve (#48 / #49). */
  summarizeRestart: (id: string) =>
    jpost<{ ok: boolean; error?: string; conversation?: Conversation }>(
      `/api/conversations/${id}/summarize-restart`,
      {},
    ),
  /** Spec 005 — « Repartir d'ici » : copie le fil jusqu'au message inclus (ou exclu, `before`) dans une conversation neuve. */
  forkConversation: (id: string, messageId: string, before = false) =>
    jpost<{ ok: boolean; error?: string; conversation?: Conversation; copied?: number }>(
      `/api/conversations/${id}/fork`,
      before ? { messageId, before } : { messageId },
    ),

  listProjects: (scope?: "active" | "archived" | "all") =>
    jget<{
      httpStatus?: number;
      projects: Array<{
        id: string;
        name: string;
        root_path: string | null;
        color: string;
        created_at: string;
        updated_at: string;
        archived_at: string | null;
      }>;
    }>(scope === undefined ? "/api/projects" : `/api/projects?scope=${scope}`),
  createProject: (name: string, rootPath?: string | null, color?: string) =>
    jpost<{
      id: string;
      name: string;
      root_path: string | null;
      color: string;
    }>("/api/projects", { name, rootPath, color }),
  archiveProject: (id: string, archived?: boolean) =>
    jpost<{ ok: boolean; error?: string }>(`/api/projects/${id}/archive`, {
      archived: archived ?? true,
    }),
  /** Supprime pour de bon un projet déjà archivé ; `keptFolder` : dossier de l'utilisateur laissé en place. */
  deleteProject: (id: string) =>
    jdelete<{ ok: boolean; error?: string; keptFolder?: string | null }>(`/api/projects/${encodeURIComponent(id)}`, { confirm: true }),
  conversation: (id: string) =>
    jget<{ conversation: Conversation; messages: Message[]; running?: boolean }>(`/api/conversations/${id}`),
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
  }) => jpost<GenerateResult>("/api/workorder", body, undefined, 120_000),
  latestWorkOrder: (conversationId: string) =>
    jget<GenerateResult>(`/api/conversations/${encodeURIComponent(conversationId)}/workorder`, DASHBOARD_TIMEOUT_MS),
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
    jpost<{ ok: boolean; error?: string; httpStatus?: number }>(`/api/workorder/${id}/decision`, { decision }, newIdemKey()),
  projectPatches: (projectId: string) =>
    jget<{ patches: Array<{ id: string; title: string; diff_text: string; status: string; base_ref: string | null; created_at: string; applied_commit_sha?: string | null }> }>(
      `/api/projects/${projectId}/patches`,
    ),
  approvePatch: (patchId: string) =>
    jpost<{ ok: boolean; error?: string }>(`/api/patches/${patchId}/approve`, { reason: "approval UI" }, newIdemKey()),
  // `allowUnverified` : accord explicite pour un travail sans tests ; le serveur l'ignore hors du mode sans cage.
  applyPatch: (patchId: string, allowUnverified = false) =>
    jpost<{ ok: boolean; commitSha?: string; error?: string; detail?: unknown }>(`/api/patches/${patchId}/apply`, allowUnverified ? { allowUnverified: true } : {}, newIdemKey(), 120_000),
  missionDelivery: (runId: string) =>
    jget<{ ok: boolean; delivery: MissionDeliveryInfo | null }>(`/api/engine/runs/${encodeURIComponent(runId)}/delivery`),
  revealProject: (projectId: string) =>
    jpost<{ ok: boolean; path?: string; error?: string }>(`/api/projects/${encodeURIComponent(projectId)}/reveal`, {}),
  setEngineEnabled: (enabled: boolean) =>
    jpost<{ ok: boolean; engineEnabled: boolean }>("/api/settings/engine", { enabled }),
  listAssistants: () => jget<{ assistants: Assistant[] }>("/api/assistants"),
  createAssistant: (fields: { name: string; role: string; connectorId: string }) =>
    jpost<{ ok: boolean; assistant?: Assistant; error?: string }>("/api/assistants", fields),
  /** `expected` : ce que l'écran a lu ; si un champ modifié a changé ailleurs entre-temps, le serveur répond 409 avec l'assistant actuel. */
  updateAssistant: (id: string, fields: { role?: string; notes?: string; canBuild?: boolean; expected?: { role: string; notes: string } }) =>
    jpatch<{ ok: boolean; assistant?: Assistant; error?: string; httpStatus?: number }>(`/api/assistants/${encodeURIComponent(id)}`, fields),
  deleteAssistant: (id: string) => jdel<{ ok: boolean; error?: string }>(`/api/assistants/${encodeURIComponent(id)}`),
  /** Nouvelle conversation liée à l'assistant : le serveur y impose son IA, son rôle et son carnet. */
  talkToAssistant: (id: string) => jpost<Conversation>(`/api/assistants/${encodeURIComponent(id)}/conversations`, {}),
  rejectPatch: (patchId: string) =>
    jpost<{ ok: boolean; error?: string }>(`/api/patches/${patchId}/reject`, { reason: "rejet UI" }, newIdemKey()),
  quarantineWorktree: (jobId: string) =>
    jpost<{ ok: boolean; quarantined?: boolean; quarantinePath?: string; reason?: string; error?: string }>(
      `/api/worktrees/${encodeURIComponent(jobId)}/quarantine`, {}, newIdemKey(), 30_000,
    ),
  runExecutor: (workOrderId: string) =>
    jpost<StartResult>("/api/executor/run", { workOrderId }, newIdemKey(), 30_000),
  cancelExecutor: (runId: string) =>
    jpost<{ ok: boolean; error?: string }>("/api/executor/cancel", { runId }, newIdemKey()),

  settings: () => jget<Settings>("/api/settings"),
  // Kill switch global d'autonomie (autonomy/halt.ts).
  // Délai court : une lecture bloquée ne doit jamais retenir l'arrêt d'urgence.
  autonomyStatus: () =>
    jget<{ ok?: boolean; halted?: boolean; error?: string }>("/api/autonomy/status", AUTONOMY_STATUS_TIMEOUT_MS),
  setAutonomyHalt: async (halt: boolean) => {
    const unconfirmed = halt ? "Arrêt non confirmé. Vérifiez l’état avant de réessayer." : "Levée de l’arrêt non confirmée. Vérifiez l’état avant de réessayer.";
    const result = await jpost<{ ok?: boolean; halted?: boolean; httpStatus?: number }>(
      "/api/autonomy/halt", { halt }, undefined, AUTONOMY_HALT_TIMEOUT_MS,
    ).catch(() => { throw new Error(unconfirmed); });
    if (result?.ok !== true || result.halted !== halt || !result.httpStatus || result.httpStatus < 200 || result.httpStatus >= 300) {
      throw new Error(unconfirmed);
    }
    return { halted: halt };
  },
  addAllowedRoot: (path: string) =>
    jpost<{ ok: boolean; allowedRoots: string[] }>("/api/settings/allowed-root", { path }),
  removeAllowedRoot: (path: string) =>
    jdelete<{ ok: boolean; allowedRoots: string[] }>("/api/settings/allowed-root", { path }),
  setHostWorktree: (enabled: boolean) =>
    jpost<{ ok: boolean; hostWorktree: boolean }>("/api/settings/host-worktree", { enabled }),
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

  // Admin MCP externe : alias exclusif. GET /api/mcp/servers = runtime built-in.
  listMcpServers: () =>
    jget<import("./types.ts").McpExternalServerList>("/api/mcp/external/servers"),
  addMcpServer: (body: { name: string; transport: "http" | "stdio"; endpoint: string; auth_token?: string }) =>
    jpost<{ ok: boolean; server: import("./types.ts").McpServer }>("/api/mcp/external/servers", body),
  probeMcpServer: (endpoint: string) =>
    jpost<{ ok: boolean; mode?: "public" | "oauth" | "key" | "unreachable" | "refused"; error?: string }>("/api/mcp/external/probe", { endpoint }, undefined, 15_000),
  connectMcpServer: (name: string, endpoint: string) =>
    jpost<{ ok: boolean; server_id?: string; authorize_url?: string; error?: string }>("/api/mcp/external/servers/connect", { name, endpoint }, undefined, 20_000),
  searchMcpRegistry: (q: string, cursor?: string) =>
    jget<{ ok: boolean; offline?: boolean; hits?: RegistryHit[]; next_cursor?: string | null }>(
      `/api/mcp/marketplace/registry?q=${encodeURIComponent(q)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, 15_000),
  testMcpServer: (id: string) =>
    jpost<{
      ok: boolean;
      server_id?: string;
      tools_count?: number;
      error?: string;
      elapsed_ms?: number;
      timed_out?: boolean;
      httpStatus?: number;
    }>(`/api/mcp/external/servers/${id}/test`),
  refreshMcpTools: (id: string) =>
    jpost<{ ok: boolean; error?: string; httpStatus?: number; discovery?: { tools_count?: number } }>(
      `/api/mcp/external/servers/${id}/refresh-tools`,
    ),
  deleteMcpServer: async (id: string) =>
    readJson<{ ok: boolean }>(
      await fetch(`/api/mcp/external/servers/${id}`, { method: "DELETE", credentials: "same-origin" }),
    ),

  // Legacy API keys — fix cross-audit Codex : on liste TOUT le registry,
  // l'UI filtre par install_status pour montrer ready ET pending.
  listTools: () => jget<{ tools: import("./types.ts").ToolRegistryItem[] }>("/api/tools/registry"),
  listPendingTools: () => jget<{ tools: import("./types.ts").ToolRegistryItem[] }>("/api/tools/registry?status=pending"),
  setToolCredential: (service_name: string, field_name: string, value: string) =>
    jpost<{ ok: boolean }>("/api/tools/credentials", { service_name, field_name, value }),
  deleteToolCredentials: (service_name: string, field_name?: string) =>
    jdelete<{ ok: boolean; deleted?: number; error?: string; httpStatus?: number }>(
      "/api/tools/credentials",
      field_name ? { service_name, field_name } : { service_name },
    ),
  testToolService: (service_name: string) =>
    jpost<{
      ok: boolean;
      detail?: string;
      error?: string;
      verified?: boolean;
      probe_verified?: boolean;
      httpStatus?: number;
    }>(
      `/api/tools/test/${service_name}`,
    ),

  // Kimi Projects lifecycle
  listProjectTemplates: () => jget<{ templates: import("./types.ts").ProjectTemplate[]; httpStatus?: number }>("/api/projects/templates"),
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
      description?: string | null;
      last_workflow?: { id: string; title: string; status: string; goal: string } | null;
      latest_mission?: {
        id: string;
        status: string;
        phase: string | null;
        error: string | null;
        updated_at: string;
        log: string | null;
        log_truncated: boolean;
      } | null;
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
    jpost<{
      ok: boolean;
      message?: string;
      error?: string;
      adapter_error?: string;
      tools_installed?: number;
      status?: string;
    }>(
      "/api/connectors/marketplace/install/" + id,
      body,
    ),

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

  // Spec 019 — « Ma journée » (lecture seule).
  day: () => jget<Day | Err>("/api/day"),
  // Vivacité du serveur ; `degraded` : une mission gelée (health/degradation.ts).
  health: () => jget<{ ok?: boolean; degraded?: boolean; error?: string }>("/api/health", AUTONOMY_STATUS_TIMEOUT_MS),

  // Spec 019 — packs métier (gate packs.enabled).
  packs: {
    list: () => jget<PacksList | PackErr>("/api/packs"),
    act: (id: string, action: "install" | "uninstall") =>
      jpost<PackResult | PackErr>(`/api/packs/${encodeURIComponent(id)}/${action}`),
  },

  // Spec 006 — Questions à l'humain.
  questions: {
    list: (params: { status?: HumanQuestionStatus; conversationId?: string } = {}) =>
      jget<Ok<{ questions: HumanQuestion[] }> | Err>(`/api/questions${questionsQuery(params)}`),
    answer: (id: string, answer: string) =>
      jpost<Ok<{ question: HumanQuestion; message: Message | null; resumed: boolean }> | Err>(
        `/api/questions/${encodeURIComponent(id)}/answer`,
        { answer },
      ),
    settings: () => jget<Ok<{ enabled: boolean; auto_resume: boolean }> | Err>("/api/questions/settings"),
    setSettings: (patch: { enabled?: boolean; auto_resume?: boolean }) =>
      jpost<Ok<{ enabled: boolean; auto_resume: boolean }> | Err>("/api/questions/settings", patch),
  },

  // Spec 023 — « Le bureau » : lectures brutes, validées par lib/bureau_state.ts.
  bureau: {
    agenticRuns: (status: "running" | "needs_confirm") => jget<unknown>(`/api/agentic/runs?status=${status}&limit=500`),
    agenticRun: (id: string) => jget<unknown>(`/api/agentic/runs/${encodeURIComponent(id)}`),
    engineRuns: () => jget<unknown>("/api/engine/runs?scope=active&limit=500"),
    workflows: () => jget<unknown>("/api/workflows?limit=500"),
    actions: () => jget<unknown>("/api/bureau/actions"),
    cancelWorkflow: (id: string) => jpost<{ ok?: boolean; error?: string }>(`/api/workflows/${encodeURIComponent(id)}/cancel`),
  },

  // Spec 021 — écran « Fonctions » : liste fermée de réglages booléens.
  features: {
    list: () => jget<Ok<{ features: FeatureState[] }> | Err>("/api/settings/features"),
    set: (key: string, value: boolean, confirm: boolean) =>
      jpost<Ok<{ changed: boolean; feature: FeatureState }> | Err>("/api/settings/features", { key, value, confirm }),
  },

  // Accueil en tableau de bord (lecture seule, lib/dashboard.ts).
  agenticRuns: (q: { status?: string; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (q.status) params.set("status", q.status);
    if (q.limit) params.set("limit", String(q.limit));
    const qs = params.toString();
    return jget<Ok<{ runs: AgenticRunInput[]; total: number }> | Err>(`/api/agentic/runs${qs ? `?${qs}` : ""}`, DASHBOARD_TIMEOUT_MS);
  },
  activeEngineRuns: (limit = 50) =>
    jget<Ok<{ runs: MissionInput[] }> | Err>(`/api/engine/runs?scope=active&limit=${limit}`, DASHBOARD_TIMEOUT_MS),
  workflows: (limit = 50) =>
    jget<Ok<{ workflows: WorkflowInput[] }> | Err>(`/api/workflows?limit=${limit}`, DASHBOARD_TIMEOUT_MS),
  // Panneau de détail d'une tâche (lib/dashboard_detail.ts lit les réponses).
  workflow: (id: string) => jget<unknown>(`/api/workflows/${encodeURIComponent(id)}`, DASHBOARD_TIMEOUT_MS),
  agenticRun: (id: string) => jget<unknown>(`/api/agentic/runs/${encodeURIComponent(id)}`, DASHBOARD_TIMEOUT_MS),
  engineRun: (id: string) => jget<unknown>(`/api/engine/runs/${encodeURIComponent(id)}`, DASHBOARD_TIMEOUT_MS),
  /** Seule route d'arrêt existante parmi les tâches de l'accueil. */
  cancelWorkflow: (id: string) =>
    jpost<{ ok: boolean; error?: string }>(`/api/workflows/${encodeURIComponent(id)}/cancel`, undefined, newIdemKey(), DASHBOARD_TIMEOUT_MS),
};
