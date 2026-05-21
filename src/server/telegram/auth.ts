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
}
