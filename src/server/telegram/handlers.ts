// Dispatch des updates Telegram reçus via long polling.
//
// Commandes supportées en S1 :
//   /start        — message de bienvenue + chat_id (debug)
//   /status       — état système (uptime, active runs, queue)
//   /jobs         — N derniers jobs (avec status)
//   /help         — liste les commandes
//
// Callbacks supportés (boutons inline) :
//   approval:<id>:approve | reject | defer
//
// Tout le reste est ignoré silencieusement (audit log uniquement).

import { hostname } from "node:os";
import {
  db,
  insertAuditEvent,
  listAuditEvents,
} from "../db.ts";
import type { TelegramClient } from "./client.ts";
import { isChatAllowed } from "./auth.ts";
import type { TelegramCallbackQuery, TelegramMessage, TelegramUpdate } from "./types.ts";
import { decideApproval, getApproval, listRecentApprovals } from "./approvals.ts";
import { createJob } from "../jobs/store.ts";
import { onApprovalDecided } from "../jobs/telegram-bridge.ts";

/**
 * Compteur injectable d'active runs (rempli au boot par index.ts pour
 * éviter une dépendance circulaire executor → telegram).
 */
let activeRunCount: () => number = () => 0;
export function setActiveRunCountProvider(fn: () => number): void {
  activeRunCount = fn;
}

const BOOT_TS = Date.now();

export async function handleUpdate(
  update: TelegramUpdate,
  client: TelegramClient,
): Promise<void> {
  try {
    if (update.message) {
      await handleMessage(update.message, client);
    } else if (update.callback_query) {
      await handleCallback(update.callback_query, client);
    }
  } catch (err) {
    insertAuditEvent("telegram.handle_failed", "system", {
      update_id: update.update_id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function handleMessage(
  msg: TelegramMessage,
  client: TelegramClient,
): Promise<void> {
  const chatId = msg.chat.id;
  const text = (msg.text ?? "").trim();
  if (!text) return;
  if (!isChatAllowed(chatId, `message:${text.slice(0, 32)}`)) return;

  insertAuditEvent("telegram.message", "user", {
    chat_id: chatId,
    text_len: text.length,
    command: text.startsWith("/") ? text.split(/\s+/)[0] : null,
  });

  if (text.startsWith("/start")) {
    await client.sendMessage({
      chat_id: chatId,
      text:
        `boby pilote prêt.\n` +
        `chat_id: ${chatId}\n` +
        `host: ${hostname()}\n\n` +
        `Tape /help pour la liste des commandes.`,
    });
    return;
  }

  if (text.startsWith("/help")) {
    await client.sendMessage({
      chat_id: chatId,
      text:
        "Commandes disponibles :\n" +
        "/status — état système\n" +
        "/jobs — derniers jobs en cours\n" +
        "/approvals — approvals en attente\n" +
        "/help — ce message",
    });
    return;
  }

  if (text.startsWith("/status")) {
    const upSec = Math.round((Date.now() - BOOT_TS) / 1000);
    const runs = activeRunCount();
    const pendingApprovals = listRecentApprovals({ status: "pending", limit: 100 }).length;
    await client.sendMessage({
      chat_id: chatId,
      text:
        `boby — ${hostname()}\n` +
        `uptime: ${formatDuration(upSec)}\n` +
        `active runs: ${runs}\n` +
        `pending approvals: ${pendingApprovals}\n` +
        `last audit ts: ${lastAuditTs() ?? "n/a"}`,
    });
    return;
  }

  if (text.startsWith("/jobs")) {
    const rows = db
      .prepare("SELECT id, current_state, created_at FROM jobs ORDER BY created_at DESC LIMIT 10")
      .all() as Array<{ id: string; current_state: string; created_at: string }>;
    const lines = rows.map((r) => {
      const shortId = r.id.slice(0, 8);
      const state = r.current_state;
      const time = r.created_at.slice(11, 19);
      return `${time} [${shortId}] ${state}`;
    });
    await client.sendMessage({
      chat_id: chatId,
      text: lines.length ? lines.join("\n") : "Aucun job trouvé.",
    });
    return;
  }

  if (text.startsWith("/approvals")) {
    const pending = listRecentApprovals({ status: "pending", limit: 5 });
    if (pending.length === 0) {
      await client.sendMessage({ chat_id: chatId, text: "Aucune approval en attente." });
      return;
    }
    for (const a of pending) {
      await client.sendMessage({
        chat_id: chatId,
        text: `Approval ${a.id} — ${a.subject}\nrequested: ${a.created_at}`,
        reply_markup: approvalKeyboard(a.id),
      });
    }
    return;
  }

  // Commande inconnue OU message libre : on accuse réception au lieu
  // d'ignorer en silence (UX Bibi : sinon on a l'impression que le bot
  // est mort). Le vrai bridge "texte libre → agent Claude" arrive en S2.
  if (text.startsWith("/")) {
    await client.sendMessage({
      chat_id: chatId,
      text: `Commande inconnue : ${text.split(/\s+/)[0]}. Tape /help.`,
    });
  } else {
    // Texte libre → nouveau job. Le pipeline boby v3 prend le relais :
    // parse → preflight → plan → AWAITING_APPROVAL (qui te repingera ici
    // avec des boutons inline approve/reject/defer).
    try {
      const { job } = createJob({
        intent: text,
        source: "telegram",
        chat_id: chatId,
      });
      await client.sendMessage({
        chat_id: chatId,
        text:
          `📥 Job ${job.id.slice(0, 8)} créé en PENDING.\n` +
          `Le pipeline t'enverra une approval quand le plan sera prêt.`,
      });
    } catch (err) {
      await client.sendMessage({
        chat_id: chatId,
        text: `❌ Création de job échouée : ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }
}

async function handleCallback(
  cb: TelegramCallbackQuery,
  client: TelegramClient,
): Promise<void> {
  const chatId = cb.message?.chat.id;
  const msgId = cb.message?.message_id;
  if (chatId === undefined || msgId === undefined) {
    await client.answerCallbackQuery({ callback_query_id: cb.id, text: "Contexte manquant" });
    return;
  }
  if (!isChatAllowed(chatId, "callback")) {
    // On répond quand même au callback pour que Telegram cesse de retransmettre.
    await client.answerCallbackQuery({ callback_query_id: cb.id });
    return;
  }
  const data = cb.data ?? "";
  const parsed = parseApprovalCallback(data);
  if (!parsed) {
    await client.answerCallbackQuery({
      callback_query_id: cb.id,
      text: "Callback inconnu",
    });
    return;
  }

  const approval = getApproval(parsed.approvalId);
  if (!approval) {
    await client.answerCallbackQuery({
      callback_query_id: cb.id,
      text: "Approval introuvable",
      show_alert: true,
    });
    return;
  }
  if (approval.status !== "pending") {
    await client.answerCallbackQuery({
      callback_query_id: cb.id,
      text: `Déjà décidée (${approval.status})`,
      show_alert: true,
    });
    return;
  }

  const ok = decideApproval(parsed.approvalId, parsed.decision, {
    actor: `telegram:${cb.from.id}`,
  });
  if (!ok) {
    await client.answerCallbackQuery({
      callback_query_id: cb.id,
      text: "Conflit (déjà décidée)",
      show_alert: true,
    });
    return;
  }
  // Câblage pipeline : si l'approval correspond à un job boby (subject
  // préfixé "boby-job:"), avance le state machine.
  try {
    onApprovalDecided(parsed.approvalId, parsed.decision);
  } catch (err) {
    insertAuditEvent("telegram.bridge_failed", "system", {
      approval_id: parsed.approvalId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // Met à jour le message d'origine : enlève les boutons + affiche la décision.
  await client.editMessageText({
    chat_id: chatId,
    message_id: msgId,
    text:
      `Approval ${parsed.approvalId} — ${approval.subject}\n` +
      `décision: ${parsed.decision.toUpperCase()} par ${cb.from.username ?? cb.from.id}`,
  });
  await client.answerCallbackQuery({
    callback_query_id: cb.id,
    text: `${parsed.decision} enregistré`,
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type ApprovalDecision = "approve" | "reject" | "defer";

function parseApprovalCallback(
  data: string,
): { approvalId: string; decision: ApprovalDecision } | null {
  // Format : approval:<id>:approve|reject|defer
  const m = /^approval:([A-Za-z0-9_-]{1,64}):(approve|reject|defer)$/.exec(data);
  if (!m) return null;
  return { approvalId: m[1], decision: m[2] as ApprovalDecision };
}

export function approvalKeyboard(approvalId: string) {
  return {
    inline_keyboard: [
      [
        { text: "✅ Approve", callback_data: `approval:${approvalId}:approve` },
        { text: "❌ Reject", callback_data: `approval:${approvalId}:reject` },
        { text: "⏸ Defer", callback_data: `approval:${approvalId}:defer` },
      ],
    ],
  };
}

function formatDuration(sec: number): string {
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m${sec % 60}s`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${h}h${m}m`;
}

function lastAuditTs(): string | null {
  const evts = listAuditEvents(1);
  return evts[0]?.ts ?? null;
}
