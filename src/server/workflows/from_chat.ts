// PR-AGENCY v0.93.0 — Helper : depuis une réponse IA contenant un bloc
// ```workflow```, créer un workflow pending_approval lié à un message chat.
//
// Validation côté serveur :
//   - chaque tool_id doit exister dans tools_registry (rejet si invalide) ;
//   - `requires_confirm` est DÉRIVÉ du registry (l'IA ne décide pas, B2-fix
//     du brief) ;
//   - max 20 steps (déjà cappé par parseWorkflowProposal) ;
//   - payload_sha256 calculé sur les steps canoniques (anti-tampering).
//
// Lié à un message chat via proposal_message_id pour que le bandeau UI
// puisse résoudre la correspondance.

import { parseWorkflowProposal, type WorkflowProposal } from "./proposal.ts";
import { getEntry } from "../mcp/gateway/tools_registry.ts";
import { createWorkflow } from "./store.ts";
import type { WorkflowRow, WorkflowStepSpec } from "./types.ts";
import { appendAudit } from "./audit_log.ts";
import { canAutoApprove, type AutoApproveDecision } from "./auto_approve.ts";
import { isToolSelectableForAgents } from "../mcp/external/callable.ts";
import { db } from "../db.ts";

export interface ProposalAttempt {
  ok: boolean;
  workflow?: WorkflowRow;
  parse_error?: string;
  validation_error?: string;
  /** La même action attend déjà un accord à ce tour : aucune nouvelle demande. */
  twin?: boolean;
  /** Session nuit 28-mai — true si le workflow a été créé en status="planned"
   * directement (auto-approve tier read-only). Le caller doit fire execute(). */
  auto_approved?: boolean;
  /** Décision détaillée (raison + blockers) pour audit/UI. */
  auto_approve_decision?: AutoApproveDecision;
}

/** TTL d'un workflow pending_approval (1h). Configurable plus tard si besoin. */
const PENDING_TTL_MS = 60 * 60 * 1000;

export function tryCreateProposalFromMessage(opts: {
  user_id: string;
  content: string;
  message_id: string;
  conversation_id: string;
  /** IA du registre auteure du message (la seule IA connue d'un workflow proposé). */
  agent_id?: string;
  /** Session nuit 28-mai — si true, le workflow peut être créé direct en
   * status="planned" sans pending_approval, à condition que canAutoApprove(dag)
   * retourne ok=true (100% read-only + risk=low + no requires_confirm).
   * Default false : flow historique pending_approval. */
  enable_auto_approve?: boolean;
}): ProposalAttempt {
  const parsed = parseWorkflowProposal(opts.content);
  if (parsed === null) {
    return { ok: false }; // pas de bloc workflow — réponse informative normale
  }
  if (!parsed.ok) {
    return { ok: false, parse_error: parsed.reason };
  }

  const proposal: WorkflowProposal = parsed.proposal;

  // Validation : tous les tool_id doivent exister dans le registry.
  const missing: string[] = [];
  const unavailable: string[] = [];
  const dag: WorkflowStepSpec[] = [];
  for (const s of proposal.steps) {
    const entry = getEntry(s.tool_id);
    if (!entry) {
      missing.push(s.tool_id);
      continue;
    }
    if (!isToolSelectableForAgents(entry)) {
      unavailable.push(`${s.tool_id} (${entry.install_status})`);
      continue;
    }
    // requires_confirm overridé par registry (B2-fix : IA ne décide pas).
    dag.push({
      index: s.step,
      tool_id: s.tool_id,
      args: s.args,
      depends_on: s.depends_on,
      description: `${proposal.summary} — step ${s.step}`,
      requires_confirm: entry.requires_confirm === true,
    });
  }
  if (missing.length > 0) {
    return {
      ok: false,
      validation_error: `tool_id inconnu(s) dans le registry : ${missing.join(", ")}`,
    };
  }
  if (unavailable.length > 0) {
    return {
      ok: false,
      validation_error: `tool_id non READY dans le registry : ${unavailable.join(", ")}`,
    };
  }

  // Quand plusieurs IA répondent au même message, elles proposent souvent la même action :
  // une seule demande d'accord par tour pour une même suite d'outils.
  const tools = dag.map((s) => s.tool_id).join("\n");
  const sameTurn = db.prepare(
    `SELECT w.dag_json FROM workflows w JOIN messages m ON m.id = w.proposal_message_id
     WHERE m.conversation_id = ? AND w.status = 'pending_approval'
       AND m.rowid > COALESCE((SELECT MAX(rowid) FROM messages WHERE conversation_id = ? AND role = 'user'), 0)`, // ordre d'insertion : deux messages peuvent partager la même milliseconde
  ).all(opts.conversation_id, opts.conversation_id) as unknown as Array<{ dag_json: string }>;
  const twin = sameTurn.some((row) => {
    try { return (JSON.parse(row.dag_json) as WorkflowStepSpec[]).map((s) => s.tool_id).join("\n") === tools; } catch { return false; }
  });
  if (twin) return { ok: false, twin: true, validation_error: "même action déjà proposée à ce tour, en attente d'accord" };

  // Session nuit 28-mai — auto-approve tier (read-only). Si activé ET tous
  // les steps sont safe, on crée le workflow direct en status="planned" (pas
  // de TTL pending_approval, pas d'expires_at). Sinon : flow historique.
  //
  // Auto-approve activé soit :
  //   - explicite : opts.enable_auto_approve === true (orchestrator session nuit)
  //   - global env : BOBY_AUTO_APPROVE_ENABLED === "true" (deployment toggle main)
  // Le merge des 2 patterns rend les 2 styles supportés.
  // Un choix explicite de l'appelant l'emporte : `false` interdit le lancement sans accord, même si le réglage global est allumé.
  const autoApproveEnabled = opts.enable_auto_approve ?? process.env.BOBY_AUTO_APPROVE_ENABLED === "true";
  const aaDecision = autoApproveEnabled
    ? canAutoApprove(dag)
    : { ok: false, reason: "feature disabled (no param, no env)" };
  const autoApproved = aaDecision.ok === true;

  const expiresAt = autoApproved ? null : new Date(Date.now() + PENDING_TTL_MS).toISOString();
  const wf = createWorkflow({
    user_id: opts.user_id,
    title: proposal.summary.slice(0, 200),
    goal: proposal.goal,
    dag,
    initial_status: autoApproved ? "planned" : "pending_approval",
    payload_sha256: proposal.payload_sha256,
    proposal_message_id: opts.message_id,
    expires_at: expiresAt,
    agent_ids: opts.agent_id ? [opts.agent_id] : [],
  });

  appendAudit({
    ts: new Date().toISOString(),
    workflow_id: wf.id,
    kind: "workflow.proposed",
    payload: {
      user_id: opts.user_id,
      conversation_id: opts.conversation_id,
      message_id: opts.message_id,
      goal: proposal.goal,
      summary: proposal.summary,
      n_steps: dag.length,
      hash: proposal.payload_sha256.slice(0, 8),
      expires_at: expiresAt,
    },
  });

  if (autoApproved) {
    appendAudit({
      ts: new Date().toISOString(),
      workflow_id: wf.id,
      kind: "workflow.auto_approved",
      payload: {
        user_id: opts.user_id,
        reason: aaDecision.reason,
        tool_ids: dag.map((s) => s.tool_id),
      },
    });
    // Fire-and-forget execute. execute() est idempotent : si orchestrator
    // (caller-side) appelle aussi execute(wf.id), le 2e call no-op parce
    // que status sera déjà running/done. Pas de double exec donc.
    // Import dynamique pour éviter cycle from_chat → executor → store → from_chat.
    void import("./executor.ts").then((m) => m.execute(wf.id)).catch(() => { /* log silent */ });
  }

  return { ok: true, workflow: wf, auto_approved: autoApproved, auto_approve_decision: aaDecision };
}
