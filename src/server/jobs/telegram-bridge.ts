// Bridge pipeline ↔ Telegram bot.
//
// Connecte :
// - Pipeline hook onAwaitingApproval(jobId, intent) → requestApproval
//   (envoie un message Telegram avec boutons inline approve/reject).
// - Callback approval (côté handlers.ts / approvals.ts) → appendRunEvent
//   pour faire la transition AWAITING_APPROVAL → ROUTED ou → CANCELLED.
//
// Les approvals créées par ce bridge stockent le jobId dans le subject
// (préfixe "job:") et dans payloadJson via createApproval — on récupère
// le jobId depuis l'approval au moment du callback.
//
// IMPORTANT : ce module n'attache PAS le handler de callback automatiquement.
// Il expose `onApprovalDecided(approvalId, decision)` que index.ts doit
// brancher après le decideApproval natif des handlers Telegram.

import { getApproval } from "../telegram/approvals.ts";
import { notifyInfo, requestApproval } from "../telegram/notify.ts";
import {
  IllegalTransitionError,
  type JobState,
} from "./state-machine.ts";
import { appendRunEvent, getJob } from "./store.ts";
import { pushAndOpenPR } from "./deploy.ts";

const JOB_ID_PREFIX = "boby-job:";
const DEPLOY_ID_PREFIX = "boby-deploy:";

/**
 * Hook pipeline → Telegram. À passer à createPipeline({ onAwaitingApproval }).
 *
 * Envoie une requête d'approval Bibi via Telegram avec un summary court
 * de l'intent. Le jobId est encodé dans le subject pour pouvoir
 * récupérer le job au moment de la décision.
 */
export async function sendApprovalToTelegram(
  jobId: string,
  intent: unknown,
): Promise<void> {
  const summary = summarizeIntent(intent);
  // requestApproval crée elle-même l'approval via createApproval (extends
  // CreateApprovalInput) ET l'envoie sur Telegram. On encode le jobId dans
  // le subject pour pouvoir le retrouver dans onApprovalDecided.
  const ok = await requestApproval({
    kind: "boby.job.gate",
    ref_id: jobId,
    subject: `${JOB_ID_PREFIX}${jobId}`,
    payload: { job_id: jobId, intent_summary: summary },
    details: `Job ${shortJobId(jobId)}\n\n${summary}`,
  });
  if (!ok) {
    // Si Telegram n'a pas pu envoyer (token absent, chat down...), on
    // logge mais on ne casse pas le pipeline. L'approval reste en DB
    // et Bibi peut la voir via /approvals.
    console.warn(
      `[telegram-bridge] requestApproval failed pour job ${jobId} — approval reste en pending`,
    );
  }
}

/**
 * Hook pipeline → Telegram pour le 2e approval (deploy gate). Envoyé
 * quand le job entre en PATCH_READY → AWAITING_DEPLOY_APPROVAL.
 *
 * Le subject utilise un préfixe distinct (`boby-deploy:`) pour qu'on
 * sache au moment de la décision qu'il s'agit du 2e approval (et
 * qu'il faut ouvrir une PR + DONE, pas avancer vers WORKTREE_READY).
 */
export async function sendPatchApprovalToTelegram(
  jobId: string,
  intent: unknown,
  diff: string,
  agentSummary = "",
): Promise<void> {
  const summary = summarizeIntent(intent);
  const diffPreview = previewDiff(diff);
  const agentTail = previewAgentSummary(agentSummary);
  const detailsParts = [
    `Patch prêt pour ${shortJobId(jobId)}`,
    "",
    `Intent: ${summary}`,
  ];
  if (agentTail) {
    detailsParts.push("", "Résumé claude:", agentTail);
  }
  detailsParts.push("", "Diff:", diffPreview);
  const ok = await requestApproval({
    kind: "boby.deploy.gate",
    ref_id: jobId,
    subject: `${DEPLOY_ID_PREFIX}${jobId}`,
    payload: {
      job_id: jobId,
      intent_summary: summary,
      diff_bytes: diff.length,
      agent_summary_bytes: agentSummary.length,
    },
    details: detailsParts.join("\n"),
  });
  if (!ok) {
    console.warn(
      `[telegram-bridge] requestApproval (deploy gate) failed pour job ${jobId}`,
    );
  }
}

/**
 * Hook callback Telegram → pipeline. À appeler après `decideApproval`
 * dans handlers.ts.
 *
 * Si l'approval correspond à un job pipeline (subject préfixé), avance
 * le job dans le state machine :
 *  - approve → ROUTED
 *  - reject  → CANCELLED
 *  - defer   → FROZEN
 *
 * Retourne true si une transition a été tentée (qu'elle ait réussi ou
 * échoué), false si l'approval n'était pas un job pipeline.
 */
export function onApprovalDecided(
  approvalId: string,
  decision: "approve" | "reject" | "defer",
): boolean {
  const approval = getApproval(approvalId);
  if (!approval) return false;

  // Détection : 1er approval (plan) vs 2e approval (deploy gate)
  const deployJobId = extractDeployJobIdFromSubject(approval.subject);
  if (deployJobId) {
    return handleDeployDecision(deployJobId, decision, approvalId);
  }

  const jobId = extractJobIdFromSubject(approval.subject);
  if (!jobId) return false;
  const job = getJob(jobId);
  if (!job) {
    console.warn(
      `[telegram-bridge] approval ${approvalId} → job ${jobId} introuvable, skip`,
    );
    return false;
  }
  const target: JobState =
    decision === "approve" ? "ROUTED" : decision === "reject" ? "CANCELLED" : "FROZEN";
  try {
    appendRunEvent(jobId, target, {
      via: "telegram-approval",
      approval_id: approvalId,
      decision,
    });
  } catch (err) {
    if (err instanceof IllegalTransitionError) {
      // Job a peut-être déjà été décidé par une autre voie. On logge mais
      // ne propage pas — la décision Telegram doit être idempotente.
      console.warn(
        // nosemgrep: javascript.lang.security.audit.unsafe-formatstring.unsafe-formatstring -- template literal de log interne (jobId + états de transition internes), pas de format string contrôlée par un attaquant.
        `[telegram-bridge] transition refusée pour ${jobId} (${err.from} → ${err.to}):`,
        (err as Error).message,
      );
      return true;
    }
    throw err;
  }
  return true;
}

/**
 * 2e approval (deploy gate) :
 *   - approve → push branch + open PR + transition DONE
 *   - reject  → CANCELLED
 *   - defer   → FROZEN (Bibi peut reprendre plus tard via /jobs)
 */
function handleDeployDecision(
  jobId: string,
  decision: "approve" | "reject" | "defer",
  approvalId: string,
): boolean {
  const job = getJob(jobId);
  if (!job) {
    console.warn(
      `[telegram-bridge] deploy approval ${approvalId} → job ${jobId} introuvable, skip`,
    );
    return false;
  }

  if (decision === "reject") {
    safeAppend(jobId, "CANCELLED", { via: "telegram-deploy-reject", approval_id: approvalId });
    return true;
  }
  if (decision === "defer") {
    safeAppend(jobId, "FROZEN", { via: "telegram-deploy-defer", approval_id: approvalId });
    return true;
  }

  // approve : on tente push + open PR, puis DONE
  try {
    const worktreePath = process.env.BOBY_WORKTREE_DIR
      ? `${process.env.BOBY_WORKTREE_DIR}/${jobId}`
      : `/var/lib/boby/worktrees/${jobId}`;
    const branch = `feat/job-${jobId}`;
    const result = pushAndOpenPR({
      jobId,
      worktreePath,
      branch,
      intent: job.intent,
    });
    safeAppend(jobId, "DONE", {
      via: "telegram-deploy-approve",
      approval_id: approvalId,
      pr_url: result.prUrl,
      commit_sha: result.commitSha,
    });
    // Notifie Bibi : PR ouverte (sinon il doit aller voir sur GitHub
    // pour savoir si ça a marché). Best-effort : silent fail si
    // Telegram indispo.
    void notifyInfo(
      `✅ Job ${shortJobId(jobId)} livré.\n${result.prUrl}`,
    );
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(
      // nosemgrep: javascript.lang.security.audit.unsafe-formatstring.unsafe-formatstring -- template literal de log interne (jobId interne), pas de format string contrôlée par un attaquant.
      `[telegram-bridge] deploy approve échoué pour ${jobId}, le job reste en AWAITING_DEPLOY_APPROVAL:`,
      err,
    );
    void notifyInfo(
      `⚠️ Job ${shortJobId(jobId)} : push/open PR a échoué.\n${msg.slice(0, 500)}\n\nLe job reste en AWAITING_DEPLOY_APPROVAL — tu peux retry ou /jobs voir l'état.`,
    );
    // Ne fait PAS la transition — on laisse Bibi retry ou cancel
    // manuellement. Le job reste dans son état actuel.
    return true;
  }
}

function safeAppend(jobId: string, to: JobState, payload: Record<string, unknown>): void {
  try {
    appendRunEvent(jobId, to, payload);
  } catch (err) {
    if (err instanceof IllegalTransitionError) {
      console.warn(
        `[telegram-bridge] transition refusée pour ${jobId} (${err.from} → ${err.to})`,
      );
      return;
    }
    throw err;
  }
}

// --- Helpers --------------------------------------------------------------

function extractJobIdFromSubject(subject: string): string | null {
  if (!subject.startsWith(JOB_ID_PREFIX)) return null;
  return subject.slice(JOB_ID_PREFIX.length);
}

function extractDeployJobIdFromSubject(subject: string): string | null {
  if (!subject.startsWith(DEPLOY_ID_PREFIX)) return null;
  return subject.slice(DEPLOY_ID_PREFIX.length);
}

function previewDiff(diff: string, maxBytes = 2 * 1024): string {
  if (diff.length === 0) return "(diff vide)";
  if (diff.length <= maxBytes) return diff;
  return diff.slice(0, maxBytes) + `\n…(tronqué, ${diff.length - maxBytes} bytes en plus)`;
}

/**
 * Garde le dernier paragraphe du résumé claude (le "résumé final" qu'on
 * lui demande d'écrire dans agent-builder.wrapPromptForWorktree). Cap à
 * ~500 bytes pour que le 2e approval reste lisible sur mobile.
 */
function previewAgentSummary(s: string, maxBytes = 500): string {
  if (!s) return "";
  const trimmed = s.trim();
  if (!trimmed) return "";
  if (trimmed.length <= maxBytes) return trimmed;
  return "…" + trimmed.slice(-maxBytes);
}

function shortJobId(jobId: string): string {
  // UUIDs sont longs ; pour le subject Telegram on garde 8 chars.
  return jobId.length > 8 ? jobId.slice(0, 8) : jobId;
}

function summarizeIntent(intent: unknown): string {
  if (typeof intent === "string") {
    return intent.length > 500 ? `${intent.slice(0, 497)}...` : intent;
  }
  try {
    const j = JSON.stringify(intent);
    return j.length > 500 ? `${j.slice(0, 497)}...` : j;
  } catch {
    return "(intent non-sérialisable)";
  }
}
