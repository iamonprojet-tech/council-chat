// PR-B v0.89.0 — Checkpoints human-in-the-loop pour workflows.
//
// Wrap PR-1 `human_confirm.ts` pour créer un pending_confirm AVANT
// d'exécuter un step destructive/monetary. Le workflow passe en status
// "paused" et attend que l'utilisateur appelle POST /api/tools/confirm.
//
// Test mode (test_mode=true sur Workflow) → skip checkpoint, log le bypass.

import { createPendingConfirm, getPendingConfirm } from "../mcp/gateway/human_confirm.ts";
import { appendAudit } from "./audit_log.ts";
import type { WorkflowStepSpec } from "./types.ts";

export interface CheckpointResult {
  needs_human: boolean;
  approved: boolean;
  confirm_id: string | null;
  reason: string;
}

export function evaluateCheckpoint(
  workflow_id: string,
  user_id: string,
  step: WorkflowStepSpec,
  test_mode: boolean,
  context?: { server: string; conversationId: string },
  /** false : aucune notification, l'accord vient d'être donné et va être appliqué aussitôt. */
  notify = true,
): CheckpointResult {
  if (!step.requires_confirm) {
    return { needs_human: false, approved: true, confirm_id: null, reason: "no checkpoint required" };
  }
  if (test_mode) {
    appendAudit({
      ts: new Date().toISOString(),
      workflow_id,
      kind: "checkpoint.approved",
      payload: { step_index: step.index, tool_id: step.tool_id, test_mode_bypass: true },
    });
    return { needs_human: false, approved: true, confirm_id: null, reason: "test_mode bypass" };
  }

  const pending = createPendingConfirm({
    user_id,
    tool_id: step.tool_id,
    args: step.args,
    server: context?.server,
    conversationId: context?.conversationId,
    risk_level: "high",
    reason: `workflow step ${step.index} : ${step.description}`,
  }, notify);
  appendAudit({
    ts: new Date().toISOString(),
    workflow_id,
    kind: "checkpoint.request",
    payload: {
      step_index: step.index,
      tool_id: step.tool_id,
      confirm_id: pending.id,
      expires_at: pending.expires_at,
    },
  });
  return {
    needs_human: true,
    approved: false,
    confirm_id: pending.id,
    reason: pending.reason,
  };
}

/**
 * Vérifie si un confirm a été approuvé. Utilisé pour reprendre un workflow paused.
 */
export function isApproved(confirm_id: string, user_id: string): boolean {
  const c = getPendingConfirm(confirm_id);
  if (!c) return false;
  if (c.user_id !== user_id) return false;
  return c.status === "approved";
}

export function isDecided(
  confirm_id: string,
): "approved" | "denied" | "expired" | "pending" | "used" | null {
  const c = getPendingConfirm(confirm_id);
  if (!c) return null;
  return c.status;
}
