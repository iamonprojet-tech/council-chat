// Application d'une décision d'approval, et son rattrapage au démarrage.
//
// POURQUOI CE MODULE EXISTE
// -------------------------
// Le registre `approval_applications` rendait l'écart « décidée mais pas
// appliquée » VISIBLE, mais rien ne le refermait : une ligne `intended` ou
// `failed` ne bougeait qu'au prochain clic humain sur un bouton — bouton que le
// handler venait justement de laisser en place, et qu'un opérateur n'a aucune
// raison de recliquer s'il croit sa décision enregistrée. Pire, une ligne
// `applying` laissée par un process mort n'était plus réclamable du tout : le
// verrou restait fermé pour toujours.
//
// Le chemin d'application est donc UNIQUE — le même pour un clic et pour le
// boot — et le boot le rejoue sur tout ce qui n'est pas `applied`. Une décision
// humaine ne peut plus rester silencieuse : à chaque démarrage, elle est soit
// appliquée, soit refusée avec un motif écrit.
//
// Le rattrapage tourne AVANT `pipeline.start()` : sinon le pipeline
// avancerait des jobs dont la décision humaine n'est pas encore posée.

import { insertAuditEvent } from "../db.ts";
import { getApproval } from "../telegram/approvals.ts";
import type { ApprovalDecision } from "../telegram/approvals.ts";
import { getTelegramClient } from "../telegram/notify.ts";
import type { TelegramClient } from "../telegram/client.ts";
import {
  claimApplicationAttempt,
  getApplication,
  listApplicationsWithLiveKeyboard,
  listUnappliedApplications,
  markApplicationApplied,
  markApplicationFailed,
  matchesRecordedReceipt,
  markKeyboardCleared,
} from "./approval_application.ts";
import {
  describeApprovalAction,
  isDecisionAlreadyApplied,
  onApprovalDecided,
} from "./telegram-bridge.ts";

/** Issue d'une tentative d'application. `ok` ne vaut jamais « peut-être ». */
export interface DecisionApplication {
  ok: boolean;
  /** True si l'effet existait déjà, PROUVÉ sur l'historique du job. */
  alreadyApplied: boolean;
  /** Motif lisible par un humain. Vide si `ok` sans réserve. */
  failure: string;
  /** Code stable pour l'audit. */
  code: "applied" | "already_applied" | "claim_busy" | "refused" | "error" | "unknown_application";
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Applique une décision déjà ENREGISTRÉE (l'approval est consommée, l'intention
 * est durable). Chemin unique du clic et du boot.
 *
 * `includeStale` n'est vrai qu'au boot : rouvrir un `applying` pendant que son
 * détenteur est vivant annulerait l'exclusion que le CAS vient d'obtenir.
 */
export function applyApprovalDecision(
  approvalId: string,
  options: { includeStale?: boolean } = {},
): DecisionApplication {
  const application = getApplication(approvalId);
  if (!application) {
    return {
      ok: false,
      alreadyApplied: false,
      failure: "aucune intention enregistrée pour cette approval",
      code: "unknown_application",
    };
  }
  if (application.state === "applied") {
    return { ok: true, alreadyApplied: true, failure: "", code: "already_applied" };
  }
  const approval = getApproval(approvalId);
  if (!approval) {
    const failure = "approval introuvable";
    markApplicationFailed(approvalId, failure);
    return { ok: false, alreadyApplied: false, failure, code: "error" };
  }

  // 1. L'effet existe-t-il DÉJÀ dans l'historique ? On le demande avant de
  //    prendre quoi que ce soit : c'est le cas d'un crash entre l'écriture de
  //    l'event et son marquage, et il se referme sans rien réappliquer.
  const receiptMatches = matchesRecordedReceipt(approval, application);
  if (receiptMatches && isDecisionAlreadyApplied(approval, application.decision)) {
    markApplicationApplied(approvalId);
    return { ok: true, alreadyApplied: true, failure: "", code: "already_applied" };
  }

  // 2. Verrou exclusif. Un perdant n'est PAS un succès : une autre tentative est
  //    en cours, et annoncer « appliquée » ici serait une supposition.
  if (!claimApplicationAttempt(approvalId, options)) {
    return {
      ok: false,
      alreadyApplied: false,
      failure: "une application de cette décision est déjà en cours",
      code: "claim_busy",
    };
  }

  if (!receiptMatches) {
    const failure = "Le reçu courant diffère de la version enregistrée lors de la décision.";
    markApplicationFailed(approvalId, failure);
    return { ok: false, alreadyApplied: false, failure, code: "refused" };
  }

  // 3. Même pré-validation qu'un premier clic. Sans elle, la reprise serait une
  //    porte dérobée : un `reject` sur un job entre-temps mis en quarantaine
  //    l'annulerait sans revue humaine.
  const verdict = describeApprovalAction(approval, application.decision);
  if (!verdict.ok) {
    markApplicationFailed(approvalId, `${verdict.code}: ${verdict.reason}`);
    return { ok: false, alreadyApplied: false, failure: verdict.reason, code: "refused" };
  }

  try {
    const result = onApprovalDecided(approvalId, application.decision);
    markApplicationApplied(approvalId);
    return {
      ok: true,
      alreadyApplied: result.alreadyApplied,
      failure: "",
      code: result.alreadyApplied ? "already_applied" : "applied",
    };
  } catch (error) {
    const failure = describe(error);
    markApplicationFailed(approvalId, failure);
    return { ok: false, alreadyApplied: false, failure, code: "error" };
  }
}

// --- Clavier inline --------------------------------------------------------

/** Erreurs Telegram qui signifient « il n'y a plus rien à retirer ». */
function isAlreadyGone(message: string): boolean {
  return /message is not modified|message to edit not found|message can't be edited/i.test(message);
}

/**
 * Retire DURABLEMENT le clavier inline d'une approval décidée.
 *
 * Le retrait est un appel réseau : il échoue. L'échec ne doit ni faire échouer
 * l'application (elle a déjà eu lieu), ni être oublié — un clavier vivant sur
 * une approval consommée invite un clic qui ne peut plus rien produire. D'où un
 * fait durable, retenté au clic suivant et à chaque démarrage.
 *
 * `text` fourni → le message est réécrit (retrait du clavier compris) ;
 * sinon seul le clavier est retiré, ce qui est le bon geste pour un rattrapage
 * qui ne connaît pas le texte d'origine.
 *
 * `target` fourni → c'est le message que l'utilisateur vient de cliquer, donc
 * celui qui porte à coup sûr le clavier vivant. Le mapping stocké sur
 * l'approval ne sert qu'au rattrapage, où il n'y a pas de clic sous la main.
 */
export async function clearApprovalKeyboard(
  approvalId: string,
  options: {
    text?: string;
    client?: TelegramClient | null;
    target?: { chatId: number; messageId: number };
  } = {},
): Promise<boolean> {
  const application = getApplication(approvalId);
  if (application?.keyboardCleared === true) return true;
  const approval = getApproval(approvalId);
  if (!approval) return false;
  const chatId = options.target?.chatId ?? approval.tg_chat_id;
  const messageId = options.target?.messageId ?? approval.tg_message_id;
  if (chatId === null || messageId === null) {
    // Aucun message inline connu : il n'y a pas de clavier vivant à retirer, et
    // le rattrapage n'a pas à reprendre cette ligne indéfiniment.
    markKeyboardCleared(approvalId);
    return true;
  }
  const client = options.client === undefined ? getTelegramClient() : options.client;
  if (!client) return false;
  try {
    if (options.text === undefined) {
      await client.editMessageReplyMarkup({ chat_id: chatId, message_id: messageId });
    } else {
      await client.editMessageText({ chat_id: chatId, message_id: messageId, text: options.text });
    }
    markKeyboardCleared(approvalId);
    return true;
  } catch (error) {
    const message = describe(error);
    if (isAlreadyGone(message)) {
      // Le message a disparu, ou porte déjà l'état voulu. Continuer à retenter
      // à chaque boot serait une boucle sans fin sur un fait acquis.
      markKeyboardCleared(approvalId);
      return true;
    }
    return false;
  }
}

// --- Rattrapage au démarrage ----------------------------------------------

export interface ApprovalReconcileReport {
  /** Lignes non `applied` examinées. */
  examined: number;
  /** Décisions effectivement appliquées par ce rattrapage. */
  applied: string[];
  /** Décisions reconnues déjà appliquées (event historique retrouvé). */
  alreadyApplied: string[];
  /** Décisions toujours inapplicables, avec leur motif. */
  refused: Array<{ approvalId: string; reason: string }>;
}

/**
 * Referme, à chaque démarrage, l'écart entre décision et effet.
 *
 * Aucune ligne ne reste `applying` en sortie : soit l'historique prouve
 * l'application, soit la reprise aboutit, soit elle est marquée `failed` avec
 * un motif — c'est-à-dire visible.
 */
export function reconcileApprovalApplicationsAtBoot(): ApprovalReconcileReport {
  const pending = listUnappliedApplications();
  const report: ApprovalReconcileReport = {
    examined: pending.length,
    applied: [],
    alreadyApplied: [],
    refused: [],
  };
  for (const application of pending) {
    const outcome = applyApprovalDecision(application.approvalId, { includeStale: true });
    if (outcome.ok && outcome.alreadyApplied) {
      report.alreadyApplied.push(application.approvalId);
      continue;
    }
    if (outcome.ok) {
      report.applied.push(application.approvalId);
      insertAuditEvent("approval.application_recovered", "system", {
        approval_id: application.approvalId,
        job_id: application.jobId,
        decision: application.decision,
      });
      continue;
    }
    report.refused.push({ approvalId: application.approvalId, reason: outcome.failure });
    insertAuditEvent("approval.application_unresolved", "system", {
      approval_id: application.approvalId,
      job_id: application.jobId,
      decision: application.decision,
      code: outcome.code,
      reason: outcome.failure.slice(0, 300),
    });
  }
  return report;
}

export interface KeyboardCleanupReport {
  examined: number;
  cleared: string[];
  pending: string[];
}

/**
 * Retire les claviers inline restés vivants sur des décisions appliquées.
 * Asynchrone, donc appelé APRÈS `initTelegram` — et toujours avant que le
 * pipeline ne démarre.
 */
export async function clearPendingApprovalKeyboards(
  options: { client?: TelegramClient | null } = {},
): Promise<KeyboardCleanupReport> {
  const live = listApplicationsWithLiveKeyboard();
  const report: KeyboardCleanupReport = { examined: live.length, cleared: [], pending: [] };
  for (const application of live) {
    const cleared = await clearApprovalKeyboard(application.approvalId, options);
    if (cleared) report.cleared.push(application.approvalId);
    else report.pending.push(application.approvalId);
  }
  return report;
}
