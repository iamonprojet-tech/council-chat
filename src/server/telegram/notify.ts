// Notifier de haut niveau pour les autres modules de boby (executor,
// orchestrator, sandbox, etc.).
//
// Trois API principales :
//  - notifyInfo(text)              : info simple, pas d'interaction
//  - requestApproval(...)          : crée une approval + envoie le message
//                                     avec boutons inline, retourne l'objet
//                                     approval (l'appelant peut poll son
//                                     status via getApproval())
//  - notifyJobUpdate(...)          : met à jour un message déjà envoyé
//                                     (status d'un job qui change)
//
// L'envoi est best-effort : si Telegram tombe ou que le module n'est pas
// configuré, on audit et on continue. Le canal principal de pilotage Bibi
// est Telegram mais boby ne doit PAS bloquer si Telegram est down.

import { insertAuditEvent } from "../db.ts";
import { log } from "../logger.ts";
import { getAllowedChatIds } from "./auth.ts";
import {
  attachTelegramMessage,
  createApproval,
  decideApproval,
  ensureApproval,
  getApproval,
  type Approval,
  type CreateApprovalInput,
} from "./approvals.ts";
import { auditTelegramSend, type TelegramClient } from "./client.ts";
import { approvalKeyboard, sendPlanReview, questionCopyText, questionKeyboard, questionMessageText } from "./handlers.ts";
import type { Question } from "../questions/store.ts";

/** Référence vers le client courant (injectée au boot par index.ts). */
let currentClient: TelegramClient | null = null;

export function setTelegramClient(client: TelegramClient | null): void {
  currentClient = client;
}

export function getTelegramClient(): TelegramClient | null {
  return currentClient;
}

export function isTelegramReady(): boolean {
  return currentClient !== null && getAllowedChatIds().size > 0;
}

/**
 * Envoie un message informatif à TOUS les chat_id whitelistés.
 * Best-effort : retourne true si AU MOINS un envoi a réussi.
 */
export async function notifyInfo(text: string): Promise<boolean> {
  const client = currentClient;
  if (!client) return false;
  const targets = [...getAllowedChatIds()];
  if (targets.length === 0) return false;

  let success = false;
  for (const chatId of targets) {
    try {
      await client.sendMessage({ chat_id: chatId, text });
      auditTelegramSend(chatId, "info");
      success = true;
    } catch (err) {
      insertAuditEvent("telegram.send_failed", "system", {
        chat_id: chatId,
        kind: "info",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return success;
}

export interface RequestApprovalInput extends CreateApprovalInput {
  /**
   * Texte additionnel mis dans le message Telegram (au-delà du subject).
   * Markdown plain (pas MarkdownV2 : on évite l'enfer de l'escape).
   */
  details?: string;
}

export interface DurableApprovalInput extends RequestApprovalInput {
  id: string;
}

/**
 * Gate durable/rejouable. L'approval est persistée même si Telegram est
 * absent, et un nouvel appel ne crée ni nouvelle décision ni nouveau bouton
 * une fois un message attaché. Le pipeline peut donc reprendre l'envoi après
 * un crash sans perdre le reçu déjà inscrit dans son état.
 */
export async function requestDurableApproval(
  input: DurableApprovalInput,
): Promise<Approval> {
  let approval = ensureApproval(input);
  if (approval.status !== "pending" || approval.tg_chat_id !== null) return approval;

  const client = currentClient;
  const targets = [...getAllowedChatIds()];
  if (!client || targets.length === 0) {
    insertAuditEvent("approval.delivery_deferred", "system", {
      approval_id: approval.id,
      reason: client ? "telegram_whitelist_empty" : "telegram_client_absent",
    });
    return approval;
  }

  const fullText =
    `Approval requise — ${approval.id}\n` +
    `${approval.subject}` +
    (input.details ? `\n\n${input.details}` : "");
  let attached = false;
  for (const chatId of targets) {
    try {
      const replyMarkup = attached ? undefined : approvalKeyboard(approval.id);
      const msg = approval.kind === "boby.job.gate"
        ? await sendPlanReview(client, chatId, approval, replyMarkup)
        : await client.sendMessage({ chat_id: chatId, text: fullText, reply_markup: replyMarkup });
      auditTelegramSend(chatId, "approval_request", { approval_id: approval.id });
      if (!attached) {
        attachTelegramMessage(approval.id, chatId, msg.message_id);
        attached = true;
      }
    } catch (err) {
      insertAuditEvent("telegram.send_failed", "system", {
        chat_id: chatId,
        kind: "approval_request",
        approval_id: approval.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  approval = getApproval(approval.id) ?? approval;
  return approval;
}

/**
 * Crée une approval et l'envoie à tous les chat_id whitelistés.
 *
 * Stratégie d'envoi : on n'attache qu'UN seul (chat_id, message_id) à
 * l'approval (le premier qui réussit). Les autres reçoivent une copie
 * "info" sans boutons — l'humain qui clique sur n'importe quel device
 * décide pour tous. Évite la race "2 devices cliquent décisions
 * différentes en même temps".
 */
export async function requestApproval(
  input: RequestApprovalInput,
): Promise<Approval | null> {
  const client = currentClient;
  if (!client) {
    log("event", { msg: "telegram client absent, requestApproval no-op", subject: input.subject });
    return null;
  }
  const targets = [...getAllowedChatIds()];
  if (targets.length === 0) {
    log("event", { msg: "telegram whitelist vide, requestApproval no-op" });
    return null;
  }

  const approval = createApproval(input);
  const fullText =
    `Approval requise — ${approval.id}\n` +
    `${approval.subject}` +
    (input.details ? `\n\n${input.details}` : "");

  let attached = false;
  for (const chatId of targets) {
    try {
      const replyMarkup = attached ? undefined : approvalKeyboard(approval.id);
      const msg = await client.sendMessage({
        chat_id: chatId,
        text: fullText,
        reply_markup: replyMarkup,
      });
      auditTelegramSend(chatId, "approval_request", { approval_id: approval.id });
      if (!attached) {
        attachTelegramMessage(approval.id, chatId, msg.message_id);
        attached = true;
      }
    } catch (err) {
      insertAuditEvent("telegram.send_failed", "system", {
        chat_id: chatId,
        kind: "approval_request",
        approval_id: approval.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Audit Codex P2 : si AUCUN sendMessage n'a réussi (chat_id stale, bot
  // bloqué, Telegram down), retourner pending = piège — un caller qui
  // utilise cette approval comme gate attend une décision qui ne viendra
  // jamais. On marque l'approval expired (système) et on retourne null.
  if (!attached) {
    decideApproval(approval.id, "defer", { actor: "system:undelivered" });
    insertAuditEvent("approval.undelivered", "system", {
      approval_id: approval.id,
      targets_tried: targets.length,
    });
    return null;
  }

  // Renvoie l'objet à jour (peut maintenant avoir tg_chat_id / tg_message_id).
  return getApproval(approval.id);
}

/**
 * Spec 006 — livre une question à tous les chats whitelistés, sans boutons
 * approve/reject : des boutons d'options si elles existent, sinon l'invite
 * « réponds à ce message ». Un seul message est attaché (le premier livré) :
 * c'est lui que Bibi cite pour répondre, et lui seul est reconnu comme cible
 * d'un reply. Les autres chats reçoivent une copie informative, sans clavier
 * ni invite (un reply y suivrait le flux conversationnel). Best-effort : la
 * question existe déjà (cockpit, push) même si Telegram est absent ou en panne.
 */
export async function notifyQuestion(question: Question): Promise<boolean> {
  const client = currentClient;
  const targets = [...getAllowedChatIds()];
  if (!client || targets.length === 0) {
    insertAuditEvent("question.delivery_deferred", "system", {
      question_id: question.id,
      reason: client ? "telegram_whitelist_empty" : "telegram_client_absent",
    });
    return false;
  }
  const text = questionMessageText(question);
  const copy = questionCopyText(question);
  let attached = false;
  for (const chatId of targets) {
    try {
      const msg = await client.sendMessage({
        chat_id: chatId,
        text: attached ? copy : text,
        reply_markup: attached ? undefined : questionKeyboard(question),
      });
      auditTelegramSend(chatId, "question", { question_id: question.id });
      if (!attached) {
        attachTelegramMessage(question.id, chatId, msg.message_id);
        attached = true;
      }
    } catch (err) {
      insertAuditEvent("telegram.send_failed", "system", {
        chat_id: chatId,
        kind: "question",
        question_id: question.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return attached;
}

/**
 * Met à jour le message Telegram d'une approval déjà envoyée (ex: le
 * job est terminé, on enlève les boutons et on affiche le résultat).
 */
export async function notifyApprovalUpdate(
  approval: Approval,
  text: string,
): Promise<boolean> {
  const client = currentClient;
  if (!client || approval.tg_chat_id === null || approval.tg_message_id === null) {
    return false;
  }
  try {
    await client.editMessageText({
      chat_id: approval.tg_chat_id,
      message_id: approval.tg_message_id,
      text,
    });
    auditTelegramSend(approval.tg_chat_id, "approval_update", {
      approval_id: approval.id,
    });
    return true;
  } catch (err) {
    insertAuditEvent("telegram.send_failed", "system", {
      chat_id: approval.tg_chat_id,
      kind: "approval_update",
      approval_id: approval.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

// ---------------------------------------------------------------------------
// MarkdownV2 escape
// ---------------------------------------------------------------------------
// Telegram MarkdownV2 force l'escape de _, *, [, ], (, ), ~, `, >, #, +,
// -, =, |, {, }, ., ! quand ils ne sont pas utilisés pour le formatage.
// On garde l'API simple : escape tout, l'appelant n'a pas à se soucier.
function escapeMd(s: string): string {
  return s.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
}

// Export pour tests.
export { escapeMd as _escapeMdForTest };
