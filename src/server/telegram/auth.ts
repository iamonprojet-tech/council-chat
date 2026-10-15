// Whitelist d'autorisation Telegram.
//
// Modèle ultra-simple : un set fixe de chat_id autorisés, lu une seule fois
// au démarrage depuis TELEGRAM_ALLOWED_CHAT_IDS (CSV). Tout message reçu
// d'un chat inconnu est silencieusement ignoré (pas de réponse — on évite
// de signaler que le bot existe à un attaquant qui aurait deviné le @handle).

import { insertAuditEvent } from "../db.ts";

let allowed: Set<number> | null = null;

export function loadAllowedChatIds(env: NodeJS.ProcessEnv = process.env): Set<number> {
  const raw = env.TELEGRAM_ALLOWED_CHAT_IDS ?? "";
  const ids = raw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n));
  allowed = new Set(ids);
  return allowed;
}

export function getAllowedChatIds(): Set<number> {
  if (allowed === null) loadAllowedChatIds();
  return allowed ?? new Set();
}

/**
 * `true` si le chat_id est dans la whitelist. Loggue en audit chaque rejet
 * (un attaquant qui devine le @handle apparaît dans l'audit).
 */
export function isChatAllowed(chatId: number, context: string): boolean {
  const set = getAllowedChatIds();
  if (set.has(chatId)) return true;
  insertAuditEvent("telegram.unauthorized", "system", {
    chat_id: chatId,
    context,
  });
  return false;
}

/** Pour les tests : reset le cache de whitelist. */
export function _resetAllowedChatIds(): void {
  allowed = null;
  allowedUsers = undefined;
}

// --- Autorisation au niveau UTILISATEUR (callbacks décisionnels) -----------
// isChatAllowed authentifie le CHAT. En chat de GROUPE, TOUT membre peut cliquer
// un bouton d'approbation → escalade (fix audit). On exige donc une autorisation
// au niveau de l'utilisateur pour les actions décisionnelles (approve/reject).
//   undefined = pas encore chargé ; null = env non défini.
let allowedUsers: Set<number> | null | undefined;

export function loadAllowedUserIds(env: NodeJS.ProcessEnv = process.env): Set<number> | null {
  const raw = env.TELEGRAM_ALLOWED_USER_IDS ?? "";
  if (!raw.trim()) {
    allowedUsers = null;
    return null;
  }
  allowedUsers = new Set(
    raw.split(/[,\s]+/).filter(Boolean).map((s) => Number(s.trim())).filter((n) => Number.isInteger(n)),
  );
  return allowedUsers;
}

function getAllowedUserIds(): Set<number> | null {
  if (allowedUsers === undefined) loadAllowedUserIds();
  return allowedUsers ?? null;
}

/**
 * `true` si l'utilisateur peut prendre une décision (approve/reject) depuis ce chat.
 *  - TELEGRAM_ALLOWED_USER_IDS défini → cb.from.id doit y figurer.
 *  - sinon (fail-closed sur les groupes) → on n'autorise QUE les chats privés
 *    (chat.type === "private") dont l'expéditeur est le titulaire
 *    (from.id === chat.id, chat déjà authentifié par isChatAllowed). Un chat de
 *    groupe whitelisté ne suffit alors PAS.
 * Loggue chaque rejet en audit.
 */
export function isApprovalActorAllowed(opts: { chatType: string; userId: number; chatId: number; context?: string }): boolean {
  const users = getAllowedUserIds();
  const ok = users ? users.has(opts.userId) : opts.chatType === "private" && opts.userId === opts.chatId;
  if (!ok) {
    insertAuditEvent("telegram.unauthorized", "system", {
      chat_id: opts.chatId,
      user_id: opts.userId,
      chat_type: opts.chatType,
      context: opts.context ?? "callback_actor",
    });
  }
  return ok;
}

/**
 * S.6 — contrôle central de l'expéditeur, appliqué à TOUT update (message,
 * commande, réponse à une question, bouton) avant la moindre action : chat
 * autorisé ET expéditeur identifié et autorisé. Sans identité configurée
 * (TELEGRAM_ALLOWED_CHAT_IDS vide), tout est refusé.
 */
export function isSenderAllowed(opts: {
  chatId: number;
  chatType: string;
  userId: number | undefined;
  context: string;
}): boolean {
  if (!isChatAllowed(opts.chatId, opts.context)) return false;
  if (opts.userId === undefined) {
    insertAuditEvent("telegram.unauthorized", "system", { chat_id: opts.chatId, context: "no_sender" });
    return false;
  }
  return isApprovalActorAllowed({ ...opts, userId: opts.userId });
}
