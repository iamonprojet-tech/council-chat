// Historique conversationnel pour le bot Telegram.
//
// Stocke les N derniers messages (user + assistant) par chat_id dans
// SQLite et les renvoie pour les injecter en contexte de claude. Sans
// ça, le mode chat de boby est amnésique : "et donc ?" / "continue"
// / "non pas comme ça" n'ont pas de sens car claude ne voit pas le
// message précédent.
//
// Politique de retention :
//   - Garde les `MAX_HISTORY_MESSAGES` derniers messages par chat_id.
//   - Pas de TTL temporel pour S3 — on coupe juste par count (simple
//     et suffisant tant que Bibi est l'unique utilisateur).
//
// Format injecté dans le prompt :
//   "Historique récent (du plus ancien au plus récent) :
//   [Bibi] message1
//   [Boby] reponse1
//   [Bibi] message2
//   ..."

import { randomUUID } from "node:crypto";
import { db } from "../db.ts";

const DEFAULT_LIMIT = 10;
const MAX_HISTORY_MESSAGES = 50;
const MAX_CONTENT_LEN = 2000;

export type ChatRole = "user" | "assistant";

export interface ChatHistoryEntry {
  id: string;
  chatId: number;
  role: ChatRole;
  content: string;
  createdAt: string;
}

/**
 * Stocke un message dans l'historique. Cap le contenu à MAX_CONTENT_LEN
 * pour ne pas exploser la DB si claude répond une énorme réponse.
 */
export function appendChatMessage(
  chatId: number,
  role: ChatRole,
  content: string,
): ChatHistoryEntry {
  const trimmed = content.length > MAX_CONTENT_LEN
    ? content.slice(0, MAX_CONTENT_LEN - 20) + "…[tronqué]"
    : content;
  const entry: ChatHistoryEntry = {
    id: randomUUID(),
    chatId,
    role,
    content: trimmed,
    createdAt: new Date().toISOString(),
  };
  db.prepare(
    "INSERT INTO telegram_chat_history (id, chat_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(entry.id, entry.chatId, entry.role, entry.content, entry.createdAt);

  // Cleanup : on garde uniquement les MAX_HISTORY_MESSAGES derniers
  // messages par chat. Au-delà, on prune les plus anciens. Évite la
  // croissance illimitée de la table.
  db.prepare(
    `DELETE FROM telegram_chat_history
     WHERE chat_id = ?
     AND id NOT IN (
       SELECT id FROM telegram_chat_history
       WHERE chat_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT ?
     )`,
  ).run(chatId, chatId, MAX_HISTORY_MESSAGES);

  return entry;
}

/**
 * Retourne les `limit` derniers messages d'un chat, ordonnés du plus
 * ancien au plus récent (pour injection en prompt dans l'ordre de
 * conversation naturel).
 */
export function getRecentChatMessages(
  chatId: number,
  limit = DEFAULT_LIMIT,
): ChatHistoryEntry[] {
  const rows = db.prepare(
    `SELECT id, chat_id, role, content, created_at
     FROM telegram_chat_history
     WHERE chat_id = ?
     ORDER BY created_at DESC, rowid DESC
     LIMIT ?`,
  ).all(chatId, limit) as Array<{
    id: string;
    chat_id: number;
    role: ChatRole;
    content: string;
    created_at: string;
  }>;
  return rows
    .reverse()
    .map((r) => ({
      id: r.id,
      chatId: r.chat_id,
      role: r.role,
      content: r.content,
      createdAt: r.created_at,
    }));
}

/**
 * Formate l'historique pour injection dans le prompt claude. Renvoie
 * chaîne vide si pas d'historique.
 */
export function formatHistoryForPrompt(
  history: readonly ChatHistoryEntry[],
): string {
  if (history.length === 0) return "";
  const lines: string[] = [
    "Historique récent (du plus ancien au plus récent) :",
    "",
  ];
  for (const entry of history) {
    const label = entry.role === "user" ? "Bibi" : "Boby";
    lines.push(`[${label}] ${entry.content}`);
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * Reset l'historique d'un chat — utile pour /reset ou tests.
 */
export function clearChatHistory(chatId: number): number {
  const res = db
    .prepare("DELETE FROM telegram_chat_history WHERE chat_id = ?")
    .run(chatId);
  return Number(res.changes ?? 0);
}
