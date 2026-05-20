// Types partagés côté frontend (miroir de src/server/protocol.ts + modèle DB).

export type AttachmentKind = "image" | "pdf" | "text";

export interface Attachment {
  id: string;
  conversation_id: string;
  message_id: string | null;
  filename: string;
  storage_path: string;
  kind: AttachmentKind;
  mimetype: string;
  size_bytes: number;
  text_excerpt: string | null;
  created_at: string;
}

export type Mode = "direct" | "group" | "debate" | "discussion";
export type MsgStatus = "pending" | "streaming" | "done" | "error" | "cooldown";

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
  created_at: string;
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
  health: HealthStatus | null;
}

export interface WorkOrder {
  project_name: string;
  project_path: string;
  goal: string;
  executor: "claude-code" | "codex";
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
  | { type: "message.done"; messageId: string; status: MsgStatus }
  | {
      type: "message.replaced";
      messageId: string;
      content: string;
      meta?: Record<string, unknown>;
    }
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
    };
