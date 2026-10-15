// PR-B v0.89.0 — Types des workflows agentic.

import type { CostKind } from "../billing/task_cost.ts";

export interface WorkflowStepSpec {
  /** Position dans le DAG (0-indexed). */
  index: number;
  /** Tool à invoquer, format "server.tool" (registry PR-1). */
  tool_id: string;
  /** Arguments du tool. */
  args: Record<string, unknown>;
  /** Index des steps dont celui-ci dépend (exécution parallèle si vide). */
  depends_on: number[];
  /** Description courte pour audit + UI. */
  description: string;
  /** Si true, requiert confirmation Bibi (destructive / monetary > $5). */
  requires_confirm: boolean;
}

export type WorkflowStatus =
  | "planned"
  | "running"
  | "paused"
  | "done"
  | "failed"
  | "cancelled"
  // PR-AGENCY v0.93.0 — workflow proposé par IA en attente de validation Bibi
  | "pending_approval"
  // TTL pending_approval dépassé (default 1h)
  | "expired";

export type StepStatus = "pending" | "running" | "done" | "failed" | "skipped";

export interface WorkflowRow {
  id: string;
  user_id: string;
  title: string;
  goal: string;
  dag: WorkflowStepSpec[];
  status: WorkflowStatus;
  current_step: number;
  confirm_id: string | null;
  test_mode: boolean;
  cost_usd: number;
  /** Nature de `cost_usd` (`real` | `estimated`) ; null = non mesuré, `cost_usd` (0) ne veut alors rien dire. */
  cost_kind: CostKind | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  // PR-AGENCY v0.93.0 — anti-tampering + TTL + lien chat
  payload_sha256: string | null;
  proposal_message_id: string | null;
  expires_at: string | null;
  /** IA du registre qui a proposé le workflow (vide : sans IA identifiée ; les étapes sont des outils). */
  agent_ids: string[];
}

export interface WorkflowStepRow {
  id: string;
  workflow_id: string;
  step_index: number;
  tool_id: string;
  args: Record<string, unknown>;
  depends_on: number[];
  status: StepStatus;
  result: unknown;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
}

export interface PlanInput {
  user_id: string;
  goal: string;
  test_mode?: boolean;
}

export interface AuditEntry {
  ts: string;
  workflow_id: string;
  kind:
    | "plan"
    | "step.start"
    | "step.done"
    | "step.failed"
    | "checkpoint.request"
    | "checkpoint.approved"
    | "checkpoint.denied"
    | "tool.missing"
    | "tool.suggested"
    | "workflow.done"
    | "workflow.failed"
    | "workflow.cancelled"
    // PR-AGENCY v0.93.0
    | "workflow.proposed"
    | "workflow.approved"
    | "workflow.rejected"
    | "workflow.expired"
    // Session nuit 28-mai — auto-approve tier read-only (convergence avec P1.2 main)
    | "workflow.auto_approved"
    | "step.retry"
    | "safety.blocked";
  payload: Record<string, unknown>;
}
