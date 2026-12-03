// Types partagés côté frontend (miroir de src/server/protocol.ts + modèle DB).
import type { ProviderQuota } from "../../server/usage/quotas.ts";
import type { Mission } from "../../server/mission/types.ts";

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
  archived_at?: string | null;
  assistant_id?: string | null;
}

export interface Project {
  id: string;
  name: string;
  root_path: string | null;
  color: string;
  archived_at?: string | null;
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
  server_id?: `mcp:${string}`;
  name: string;
  transport: "http" | "stdio";
  endpoint: string;
  has_auth_token?: boolean;
  // Union RÉELLE du serveur (cf server/mcp/external/registry_table.ts). Le type
  // déclarait "pending | installed | error", trois valeurs que le backend
  // n'émet jamais : le badge de statut retombait donc sur la valeur brute
  // (« failed » en anglais, couleur ambre) — audit UI 2026-08-10, P2 #15.
  install_status: "ready" | "pending" | "failed" | "disabled";
  tools_count: number;
  /** Preuve runtime calculée côté serveur ; false interdit READY et l'inventaire. */
  runtime_ready?: boolean;
  /** Dernier contact réussi. null = jamais joint depuis l'enregistrement. */
  last_seen?: string | null;
  /** Cause du dernier échec de test/connexion (P1 #24). */
  last_error?: string | null;
  /** Échec d'activation adapter : interdit d'afficher READY. */
  adapter_error?: string | null;
  tools?: Array<{ name: string; description?: string }>;
}

export interface McpExternalServerList {
  ok: true;
  servers: McpServer[];
}

export interface ToolRegistryItem {
  id: string;
  server_id: string;
  name: string;
  description: string;
  status: "ready" | "pending";
  adapter_error?: string | null;
  credential_only?: boolean;
  verified?: boolean;
}

export interface ProjectTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  available: boolean;
  unavailable_tools: string[];
  ask_for: Array<{
    name: string;
    label: string;
    type: "text" | "textarea" | "select" | "number";
    options?: string[];
    required: boolean;
  }>;
}

export interface ProjectV2 extends Project {
  repo_path?: string | null;
  status: "idle" | "planning" | "building" | "review" | "deployed" | "completed" | "failed" | "cancelled";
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
  available: boolean;
  authenticated: boolean | null;
  inference_tested: boolean;
  failed: boolean;
  tested_at?: string;
  /** Explication en français simple, avec l'action à faire. */
  reason?: string;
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
  /** Une demande explicite est possible ; ne certifie pas une réponse récente. */
  request_ready?: boolean;
  /** Modèles réellement proposés pour cette IA ; absent : un seul modèle. */
  reads_attachments?: boolean;
  /** Voit les images jointes (le fichier lui-même, dans l'atelier). */
  reads_images?: boolean;
  models?: { default: string; recommended: string; options: { id: string; label: string }[] };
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
  | { type: "message.chunk.batch"; messageId: string; delta: string }
  | { type: "message.thinking"; messageId: string; delta: string }
  | { type: "message.done"; messageId: string; status: MsgStatus; thinking?: string | null; meta?: Record<string, unknown>; content?: string }
  /** Métadonnées d'un message complétées après sa fin (demande d'accord créée ou écartée). */
  | { type: "message.meta"; messageId: string; meta: Record<string, unknown> }
  /** `links` (bureau v3) : réponses abouties transmises au début du tour, de leur auteur à qui les reçoit. */
  | { type: "round.start"; round: number; label: string; totalAgents?: number; links?: Array<{ from: string; to: string }> }
  | {
      type: "cooldown";
      connectorId: string;
      connectorName: string;
      reason: string;
      until: number;
    }
  | { type: "error"; message: string; conversationId?: string; detail?: string; clientRequestId?: string; refused?: boolean }
  | { type: "conversation.renamed"; conversationId: string; title: string }
  | { type: "conversation.mode_changed"; conversationId: string; mode: Mode }
  | { type: "conversation.project_bound"; conversationId: string; projectId: string }
  | { type: "turn.complete"; conversationId: string }
  | { type: "discussion.stopped"; conversationId: string }
  | {
      type: "executor.log";
      workOrderId?: string;
      runId: string;
      stream: "stdout" | "stderr" | "sys";
      line: string;
    }
  | {
      type: "executor.status";
      workOrderId?: string;
      runId: string;
      status: "queued" | "running" | "done" | "error";
      exitCode: number | null;
    }
  | {
      // « Confier un projet » : l'état du projet a changé (contrat : server/mission/types.ts).
      type: "mission.updated";
      mission: Mission;
    }
  | {
      // Boby builder — progression du moteur multi-IA (mode 'projet'/'boby').
      type: "engine.phase";
      runId: string;
      phase: "plan" | "execute" | "verify" | "review" | "deliver";
      status: "started" | "done" | "error";
      detail?: string;
      /** Bureau v3 : IA qui mènent la phase (identifiants de connecteur), quand le moteur les connaît. */
      agents?: string[];
    }
  | {
      // Spec 007 — changement de palier du garde-fou gradué (badges, best-effort).
      type: "run.guard";
      surface: "agentic" | "engine";
      runId: string;
      level: "healthy" | "steering" | "constrained" | "stopped";
      reason: string | null;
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
    }
  | {
      // Spec 008 — pont hooks CLI : frontière de hook acceptée (timeline d'outils).
      type: "cli.hook";
      runId: string;
      kind: CliRunKind;
      seq: number;
      ts: string;
      event: string;
      toolName?: string;
      toolUseId?: string;
      decision?: "allow" | "deny";
      reason?: string;
      /** Bureau v3 : IA qui agit (identifiant de connecteur) ; absente si inconnue. */
      agent?: string;
      /** Kind `agentic` : run agentique piloté. */
      parentRunId?: string;
      /** `PreToolUse` : objet court filtré (bureau_object.ts), WebSocket seulement. */
      object?: string;
      /** `PostToolUse` d'un sous-agent lancé en arrière-plan : il travaille encore, jusqu'à `SubagentStop`. */
      background?: true;
    }
  | {
      // Spec 008 — jauge de contexte et coût (statusLine ou `result`).
      type: "cli.context";
      runId: string;
      usedTokens: number;
      windowSize: number;
      usedPct: number;
      costUsd: number | null;
      /** Bureau v3 : IA qui agit (identifiant de connecteur) ; absente si inconnue. */
      agent?: string;
      /** Kind `agentic` : run agentique piloté. */
      parentRunId?: string;
    }
  | {
      // Spec 008 — état du run déduit des hooks.
      type: "cli.state";
      runId: string;
      state: CliRunState;
      sessionId?: string;
      notificationType?: string;
      /** Bureau v3 : IA qui agit (identifiant de connecteur) ; absente si inconnue. */
      agent?: string;
      /** Kind `agentic` : run agentique piloté. */
      parentRunId?: string;
    }
  // Jauges de crédits : nouvel état d'une IA quand son relevé change.
  | {
      // Bureau v3 : début puis fin d'un outil d'un run agentique (jamais `args` ni résultat).
      type: "agentic.tool";
      runId: string;
      agentIds: string[];
      fnName: string;
      phase: "start" | "end";
      /** Seulement à `end`. */
      ok?: boolean;
      at: string;
      /** Seulement à `start` : objet court filtré (bureau_object.ts). */
      object?: string;
    }
  | { type: "quota.update"; provider: ProviderQuota }
  /** Temps réel (serveur live.ts) : transitions, identifiants et statut seulement ; le client relit l'API. */
  | { type: "agentic.run"; runId: string; status: string; missionId?: string }
  /** `agentIds` (bureau v3) : à la création seulement, avant que la relecture ne le connaisse. */
  | { type: "workflow.update"; workflowId: string; status: string; agentIds?: string[] }
  | { type: "engine.run"; runId: string; status: string }
  | { type: "routine.run"; routineId: string; runId: string; status: string }
  | { type: "to_validate.changed" }
  /** L'état des IA vient d'être revérifié : l'écran relit la liste (sinon il gardait celui du lancement). */
  | { type: "connectors.changed" };

export type { ProviderQuota, QuotaWindow, UsageQuotas } from "../../server/usage/quotas.ts";

export type CliRunKind = "executor" | "job" | "reviewer" | "council" | "chat" | "agentic" | "atelier";

export type CliRunState =
  | "started"
  | "working"
  | "waiting_permission"
  | "waiting_human"
  | "compacting"
  | "stopped"
  | "ended";
