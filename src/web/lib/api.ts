// Client REST minimal vers le backend local.
import type { Attachment, ConnectorInfo, Message, WorkOrder } from "./types.ts";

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
async function jput<T>(url: string, body?: unknown): Promise<T> {
  return readJson<T>(
    await fetch(url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}
async function jdelete<T>(url: string): Promise<T> {
  return readJson<T>(
    await fetch(url, { method: "DELETE", credentials: "same-origin" }),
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
  mobileAccess?: {
    bindHost: string;
    remoteEnabled: boolean;
    publicUrl: string | null;
    urls: Array<{
      label: string;
      url: string;
      kind: "public" | "tailscale" | "lan" | "other";
    }>;
  };
}

export interface ConversationPreview {
  id: string;
  title: string;
  mode: string;
  project_id: string | null;
  context_path: string | null;
  created_at: string;
  updated_at: string;
  last_message_preview: string | null;
  last_message_role: string | null;
  last_message_at: string | null;
  message_count: number;
}

export interface ActiveRunSummary {
  id: string;
  work_order_id: string;
  executor: string;
  project_path: string;
  status: "queued" | "running";
  conversation_id: string | null;
  conversation_title: string | null;
  project_id: string | null;
  started_at: string | null;
  created_at: string;
}

export interface PendingWorkOrderSummary {
  id: string;
  conversation_id: string | null;
  conversation_title: string | null;
  project_id: string | null;
  status: "draft" | "approved";
  payload: string;
  created_at: string;
  decided_at: string | null;
}

export interface DashboardStats {
  conversations: number;
  messages: number;
  runs_total: number;
  runs_24h: number;
  work_orders_open: number;
}

export interface DashboardData {
  project: {
    id: string;
    name: string;
    root_path: string | null;
    color: string;
    created_at: string;
    updated_at: string;
    archived_at: string | null;
  } | null;
  recentConversations: ConversationPreview[];
  activeRuns: ActiveRunSummary[];
  pendingWorkOrders: PendingWorkOrderSummary[];
  connectors: ConnectorInfo[];
  stats: DashboardStats;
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

  /**
   * Liste les conversations. `projectId` :
   *  - undefined → toutes les conversations
   *  - "none"    → uniquement celles sans projet
   *  - string id → uniquement celles du projet ciblé
   * `preview: true` enrichit chaque ligne avec last_message_preview et
   * message_count (pour la sidebar).
   */
  listConversations: (
    opts: { projectId?: string | "none"; preview?: boolean } = {},
  ) => {
    const params = new URLSearchParams();
    if (opts.projectId !== undefined) params.set("projectId", opts.projectId);
    if (opts.preview) params.set("preview", "1");
    const qs = params.toString();
    return jget<{ conversations: ConversationPreview[] }>(
      `/api/conversations${qs ? "?" + qs : ""}`,
    );
  },
  renameConversation: (id: string, title: string) =>
    jput<{ ok: boolean; conversation?: ConversationPreview; error?: string }>(
      `/api/conversations/${id}`,
      { title },
    ),
  deleteConversation: (id: string) =>
    jdelete<{ ok: boolean; error?: string }>(`/api/conversations/${id}`),
  dashboard: (projectId?: string | null) => {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
    return jget<DashboardData>(`/api/dashboard${qs}`);
  },

  // ---- Attachments ----
  uploadAttachments: async (conversationId: string, files: File[]) => {
    const form = new FormData();
    for (const f of files) form.append("file", f, f.name);
    const res = await fetch(`/api/conversations/${conversationId}/attachments`, {
      method: "POST",
      credentials: "same-origin",
      body: form,
    });
    const text = await res.text();
    try {
      return JSON.parse(text) as {
        attachments?: Attachment[];
        errors?: { filename: string; error: string }[];
        maxSizeBytes?: number;
        error?: string;
      };
    } catch {
      return { error: `Réponse non-JSON du serveur (HTTP ${res.status})` };
    }
  },
  listAttachments: (conversationId: string) =>
    jget<{ attachments: Attachment[]; error?: string }>(
      `/api/conversations/${conversationId}/attachments`,
    ),
  deleteAttachment: (id: string) =>
    jdelete<{ ok: boolean; error?: string }>(`/api/attachments/${id}`),
  attachmentUrl: (id: string, inline = true) =>
    `/api/attachments/${id}${inline ? "?inline=1" : ""}`,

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
};
