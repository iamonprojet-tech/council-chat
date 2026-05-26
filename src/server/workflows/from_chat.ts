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
import { createWorkflow, findRecentPendingProposal, findRecentWorkflowByPayload } from "./store.ts";
import type { WorkflowRow, WorkflowStepSpec } from "./types.ts";
import { appendAudit } from "./audit_log.ts";
import { execute } from "./executor.ts";
import { detect as detectAsi01 } from "../safety/asi01_detector.ts";
import { log } from "../logger.ts";

// PR-V101 Bug 1 — fenêtre de dédup : si le council multi-IA propose
// plusieurs workflows pour la même demande user, on prend le premier
// et on ignore les suivants dans cette fenêtre.
const DEDUP_WINDOW_MS = 30_000;

export interface ProposalAttempt {
  ok: boolean;
  workflow?: WorkflowRow;
  parse_error?: string;
  validation_error?: string;
}

/** TTL d'un workflow pending_approval (1h). Configurable plus tard si besoin. */
const PENDING_TTL_MS = 60 * 60 * 1000;

function isAutoApproveEnabled(): boolean {
  // Fix cross-audit Codex : OPT-IN par défaut (false). L'auto-approve est un
  // changement de comportement majeur (bypass UI approval) qui doit être
  // explicitement activé, sinon régression silencieuse en prod.
  return process.env.BOBY_AUTO_APPROVE_ENABLED === "true";
}

export function tryCreateProposalFromMessage(opts: {
  user_id: string;
  content: string;
  message_id: string;
  conversation_id: string;
}): ProposalAttempt {
  const parsed = parseWorkflowProposal(opts.content);
  if (parsed === null) {
    return { ok: false }; // pas de bloc workflow — réponse informative normale
  }
  if (!parsed.ok) {
    return { ok: false, parse_error: parsed.reason };
  }

  const proposal: WorkflowProposal = parsed.proposal;

  // PR-V101 Bug 1 — Dédup council multi-IA : si un workflow avec le même
  // payload_sha256 existe déjà pour ce user dans la fenêtre de dédup, on
  // le retourne au lieu d'en créer un nouveau. Évite la cascade de N
  // workflows quand le council débat sur une seule demande.
  //
  // PR-V101.2 — dédup par payload_sha256 au lieu de goal : les IAs varient
  // leur formulation ("Lire h1 de" vs "...sur" vs "...via extension") mais
  // le hash sur les steps canoniques (tool_id + args) est identique.
  const existingByPayload = findRecentWorkflowByPayload(
    opts.user_id,
    proposal.payload_sha256,
    DEDUP_WINDOW_MS,
  );
  if (existingByPayload) {
    log("workflow.proposal.deduped", {
      existing_id: existingByPayload.id,
      existing_status: existingByPayload.status,
      payload_sha256: proposal.payload_sha256.slice(0, 16),
      message_id: opts.message_id,
      via: "payload_sha256",
    });
    return { ok: true, workflow: existingByPayload };
  }
  // Fallback ancien : dédup par goal exact pour les workflows pre-v101.2
  // qui n'ont pas de payload_sha256 stocké correctement.
  const existing = findRecentPendingProposal(opts.user_id, proposal.goal, DEDUP_WINDOW_MS);
  if (existing) {
    log("workflow.proposal.deduped", {
      existing_id: existing.id,
      goal: proposal.goal.slice(0, 80),
      message_id: opts.message_id,
      via: "goal",
    });
    return { ok: true, workflow: existing };
  }

  // Validation : tous les tool_id doivent exister dans le registry.
  const missing: string[] = [];
  const dag: WorkflowStepSpec[] = [];
  for (const s of proposal.steps) {
    const entry = getEntry(s.tool_id);
    if (!entry) {
      missing.push(s.tool_id);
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

  // P1.2 — Auto-approve si tous les steps sont low-risk + requires_confirm=false + ASI01 ok.
  let autoApprove = false;
  let asiLevel = "none";
  if (isAutoApproveEnabled()) {
    const allLowRisk = dag.every((s) => {
      const entry = getEntry(s.tool_id);
      return entry && entry.risk_level === "low" && entry.requires_confirm === false;
    });
    // Fix cross-audit Codex : "ASI01 clean" = level === "none" UNIQUEMENT.
    // level === "low" signifie qu'un pattern a déjà été détecté ; on ne
    // peut pas bypasser l'approbation humaine sur du contenu suspect.
    const asiPayload = `${proposal.goal}\n${proposal.summary}\n${dag.map((s) => JSON.stringify(s.args)).join("\n")}`;
    const asiVerdict = detectAsi01(asiPayload);
    asiLevel = asiVerdict.level;
    const asiOk = asiVerdict.level === "none";
    autoApprove = allLowRisk && asiOk;
  }

  // PR-V101 — Auto-approve TOUJOURS pour les workflows qui n'utilisent que
  // des tools `extension.*` : le consent par site est déjà géré côté Chrome
  // dans le side panel boby-bridge (popup explicite par action avec scope
  // site). Double approbation UI boby + side panel = friction inutile et
  // source de bugs (boutons absents, TTL expiré). Le consent extension est
  // plus fin et reste obligatoire pour chaque action sensible.
  const allExtensionOnly = dag.length > 0 && dag.every((s) => s.tool_id.startsWith("extension."));
  if (allExtensionOnly) {
    autoApprove = true;
  }

  const expiresAt = new Date(Date.now() + PENDING_TTL_MS).toISOString();
  const wf = createWorkflow({
    user_id: opts.user_id,
    title: proposal.summary.slice(0, 200),
    goal: proposal.goal,
    dag,
    initial_status: autoApprove ? "planned" : "pending_approval",
    payload_sha256: proposal.payload_sha256,
    proposal_message_id: opts.message_id,
    expires_at: expiresAt,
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

  if (autoApprove) {
    appendAudit({
      ts: new Date().toISOString(),
      workflow_id: wf.id,
      kind: "workflow.auto_approved",
      payload: {
        user_id: opts.user_id,
        conversation_id: opts.conversation_id,
        message_id: opts.message_id,
        goal: proposal.goal,
        summary: proposal.summary,
        n_steps: dag.length,
        hash: proposal.payload_sha256.slice(0, 8),
        asi_level: asiLevel,
      },
    });
    // Fire-and-forget : l'executor déroule le workflow sans attendre l'UI.
    // Fix cross-audit Codex : on log l'erreur sinon diagnostic perdu.
    execute(wf.id).catch((err) => {
      log("event", {
        msg: "autoapprove.execute.error",
        workflow_id: wf.id,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  return { ok: true, workflow: wf };
}
