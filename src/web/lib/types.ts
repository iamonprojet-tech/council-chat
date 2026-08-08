// Types partagés côté frontend (miroir de src/server/protocol.ts + modèle DB).

export type Mode = "direct" | "group" | "debate" | "discussion" | "boss" | "agentique" | "projet" | "boby";
export type MsgStatus = "pending" | "streaming" | "done" | "error" | "cooldown";

export interface Conversation {
  id: string;
  title: string;
  mode: Mode;
  context_path: string | null;
  project_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface Project {
  id: string;
  name: string;
  root_path: string | null;
  color: string;
}

export interface Message {
  id: string;
  conversation_id: string;
  role: "user" | "assistant" | "judge" | "system";
  author_id: string;
  author_name: string;
  tier: number;
  round: number;
  content: string;
  status: MsgStatus;
  meta: Record<string, unknown>;
  /** PR-UX-V2 — Reasoning/thinking tokens (Claude extended-thinking, OpenAI o-series, …). */
  thinking: string | null;
  created_at: string;
}

export interface McpServer {
  id: string;
  name: string;
  transport: "http" | "stdio";
  endpoint: string;
  install_status: "pending" | "installed" | "error";
  tools_count: number;
  tools?: Array<{ name: string; description?: string }>;
}

export interface ToolRegistryItem {
  id: string;
  server_id: string;
  name: string;
  description: string;
  status: "ready" | "pending";
}

export interface ProjectTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  ask_for: Array<{
    name: string;
    label: string;
    type: "string" | "text" | "select";
    options?: string[];
    required: boolean;
  }>;
}

export interface ProjectV2 extends Project {
  status: "idle" | "planning" | "building" | "review" | "deployed" | "failed";
  template_id: string;
  last_workflow_id: string | null;
  created_at: string;
  progress?: {
    done: number;
    total: number;
  };
}

export interface HealthStatus {
  ok: boolean;
  detail: string;
  needsLogin?: boolean;
  cooldownUntil?: number;
}

export interface ConnectorInfo {
  id: string;
  displayName: string;
  tier: number;
  kind: string;
  experimental: boolean;
  requiresManualLogin: boolean;
  supportsGroupDebate: boolean;
  supportsStreaming: boolean;
  enabled: boolean;
  /** Connecteur interne (mock, grader, etc.) : ne doit jamais apparaître dans le workspace. */
  hideFromCouncil?: boolean;
  /** null = pas encore sondé, false = indisponible, true = prêt. */
  health: HealthStatus | null;
}

export interface WorkOrder {
  project_name: string;
  project_path: string;
  goal: string;
  executor: "claude-code" | "codex" | "gemini";
  tasks: string[];
  constraints: string[];
  files_to_create: string[];
  files_to_modify: string[];
  acceptance_criteria: string[];
  risk_level: "low" | "medium" | "high";
  requires_human_approval: true;
}

export type ServerEvent =
  | { type: "message.created"; message: Message }
  | { type: "message.chunk"; messageId: string; delta: string }
  | { type: "message.chunk.batch"; messageId: string; delta: string }
  | { type: "message.thinking"; messageId: string; delta: string }
  | { type: "message.done"; messageId: string; status: MsgStatus; thinking?: string | null }
  | { type: "round.start"; round: number; label: string }
  | {
      type: "cooldown";
      connectorId: string;
      connectorName: string;
      reason: string;
      until: number;
    }
  | { type: "error"; message: string }
  | { type: "turn.complete"; conversationId: string }
  | { type: "discussion.stopped"; conversationId: string }
  | {
      type: "executor.log";
      runId: string;
      stream: "stdout" | "stderr" | "sys";
      line: string;
    }
  | {
      type: "executor.status";
      runId: string;
      status: "queued" | "running" | "done" | "error";
      exitCode: number | null;
    }
  | {
      // Boby builder — progression du moteur multi-IA (mode 'projet'/'boby').
      type: "engine.phase";
      runId: string;
      phase: "plan" | "execute" | "verify" | "review" | "deliver";
      status: "started" | "done" | "error";
      detail?: string;
    }
  | {
      // LE CERVEAU (v1) — décision du routeur LLM (observabilité du routing live).
      type: "routing.classified";
      mode: "direct" | "debate" | "discussion" | "boss" | "group";
      kind: "answer" | "act";
      risk: "low" | "medium" | "high";
      reason: string;
    }
  | {
      // LE CERVEAU (v1) — action risquée routée mais NON exécutée (filet humain).
      type: "routing.requires_approval";
      intent: string;
      risk: "low" | "medium" | "high";
      reason: string;
    }
  | {
      // GROUNDING deep_search — des sources web ont été injectées avant le council.
      type: "search.grounding";
      conversationId: string;
      sourceCount: number;
      flagged: boolean;
    };
