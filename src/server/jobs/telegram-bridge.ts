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
import { requestApproval } from "../telegram/notify.ts";
import {
  IllegalTransitionError,
  type JobState,
} from "./state-machine.ts";
import { appendRunEvent, getJob } from "./store.ts";

const JOB_ID_PREFIX = "boby-job:";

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
        `[telegram-bridge] transition refusée pour ${jobId} (${err.from} → ${err.to}):`,
        (err as Error).message,
      );
      return true;
    }
    throw err;
  }
  return true;
}

// --- Helpers --------------------------------------------------------------

function extractJobIdFromSubject(subject: string): string | null {
  if (!subject.startsWith(JOB_ID_PREFIX)) return null;
  return subject.slice(JOB_ID_PREFIX.length);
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
