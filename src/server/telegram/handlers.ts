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
  insertAuditEvent,
  listAuditEvents,
} from "../db.ts";
import type { TelegramClient } from "./client.ts";
import { isChatAllowed, isApprovalActorAllowed } from "./auth.ts";
import type { TelegramCallbackQuery, TelegramMessage, TelegramUpdate } from "./types.ts";
import { decideApproval, getApproval, listRecentApprovals } from "./approvals.ts";
import { createJob, listJobEvents, listRecentJobs } from "../jobs/store.ts";
import { onApprovalDecided } from "../jobs/telegram-bridge.ts";
import { handleConversationalMessage } from "./conversational.ts";
import { handleCouncilCommand } from "./council.ts";
import { clearChatHistory } from "./history.ts";
import { getDailyBudgetBreakdown } from "../billing/budget.ts";
import { listRoutines } from "../routines/store.ts";
import { isRoutinesEnabled } from "../routines/scheduler.ts";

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
        "/budget — coût agent aujourd'hui vs cap\n" +
        "/council <question> — lance claude + codex en parallèle\n" +
        "/routines — routines planifiées et prochains passages\n" +
        "/reset — efface l'historique conversationnel\n" +
        "/help — ce message\n\n" +
        "Sinon, écris-moi normalement : je distingue chat (réponse direct) et task (création de job avec approval).",
    });
    return;
  }

  if (text.startsWith("/budget")) {
    const b = getDailyBudgetBreakdown();
    const lines: string[] = [
      `Budget ${b.dayKey}`,
      `total : $${b.totalUsd.toFixed(3)} / $${b.budgetUsd.toFixed(2)}`,
      "",
    ];
    if (b.rows.length === 0) {
      lines.push("(aucun call aujourd'hui)");
    } else {
      for (const r of b.rows) {
        lines.push(`${r.agent} ${r.kind} : ${r.count}× = $${r.estimatedUsd.toFixed(3)}`);
      }
    }
    await client.sendMessage({ chat_id: chatId, text: lines.join("\n") });
    return;
  }

  if (text.startsWith("/council")) {
    const question = text.slice("/council".length).trim();
    await handleCouncilCommand(question, chatId, client);
    return;
  }

  if (text.startsWith("/reset")) {
    const removed = clearChatHistory(chatId);
    await client.sendMessage({
      chat_id: chatId,
      text: `Historique effacé (${removed} messages). Nouveau contexte vierge.`,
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
    // Fix audit Gemini P3 nuit 22-mai : passer par listRecentJobs du store
    // au lieu du SQL direct, pour découpler la couche Telegram du schéma.
    const recent = listRecentJobs(10);
    const lines = recent.map((j) => {
      const shortId = j.id.slice(0, 8);
      const time = j.createdAt.slice(11, 19);
      // Pour les DONE : trouve l'URL de la PR dans le payload du dernier
      // event (déposé par handleDeployDecision après gh pr create).
      let suffix = "";
      if (j.currentState === "DONE") {
        const url = findPrUrlFromEvents(j.id);
        if (url) suffix = `\n   ${url}`;
      }
      return `${time} [${shortId}] ${j.currentState}${suffix}`;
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

  // Spec 002 — routines planifiées : liste + prochain passage (heure de Paris).
  if (text.startsWith("/routines")) {
    const routines = listRoutines();
    const lines: string[] = [`⏰ Routines (${isRoutinesEnabled() ? "actives" : "désactivées"})`, ""];
    if (routines.length === 0) {
      lines.push("(aucune routine — crée-les depuis le cockpit, panneau Routines)");
    } else {
      for (const r of routines) {
        const next = r.enabled && r.nextRunAt
          ? new Date(r.nextRunAt).toLocaleString("fr-FR", { timeZone: r.tz, dateStyle: "short", timeStyle: "short" })
          : "suspendue";
        lines.push(`• ${r.name} — ${r.cron} — prochain : ${next}`);
      }
    }
    await client.sendMessage({ chat_id: chatId, text: lines.join("\n") });
    return;
  }

  // Commande slash inconnue : on accuse réception (sinon UX "bot mort").
  if (text.startsWith("/")) {
    await client.sendMessage({
      chat_id: chatId,
      text: `Commande inconnue : ${text.split(/\s+/)[0]}. Tape /help.`,
    });
    return;
  }

  // Texte libre → classifier claude (chat ou task).
  // Si task → createJob (flow approval classique).
  // Si chat → réponse direct sur Telegram.
  // Le module conversational gère le fallback (job par défaut) si claude
  // est indisponible — Bibi ne perd jamais un message.
  await handleConversationalMessage(text, chatId, client);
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
  // Autorisation au niveau UTILISATEUR (fix audit IDOR/escalade) : isChatAllowed
  // n'authentifie que le chat ; dans un groupe whitelisté, tout membre pourrait
  // approuver. On exige que l'acteur soit autorisé (TELEGRAM_ALLOWED_USER_IDS, ou
  // à défaut chat privé uniquement).
  if (!isApprovalActorAllowed({ chatType: cb.message?.chat.type ?? "", userId: cb.from.id, chatId })) {
    await client.answerCallbackQuery({ callback_query_id: cb.id, text: "Non autorisé", show_alert: true });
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

/**
 * Cherche l'URL de la PR dans le payload des events d'un job DONE.
 * Renvoie null si pas trouvé (job qui n'est pas passé par le deploy
 * gate Telegram, ou erreur de parsing).
 */
function findPrUrlFromEvents(jobId: string): string | null {
  try {
    const events = listJobEvents(jobId);
    for (let i = events.length - 1; i >= 0; i--) {
      const payload = events[i]?.payload as Record<string, unknown> | null;
      const url = payload?.pr_url;
      if (typeof url === "string" && url.startsWith("http")) return url;
    }
  } catch {
    /* best-effort */
  }
  return null;
}
