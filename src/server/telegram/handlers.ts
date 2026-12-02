// Dispatch des updates Telegram reçus via long polling.
//
// Commandes supportées en S1 :
//   /start        — message de bienvenue + chat_id (debug)
//   /status       — état système (uptime, active runs, queue)
//   /jobs         — N derniers jobs (avec status)
//   /resume <id>  — reprend explicitement un job FROZEN
//   /halt         — pose le kill switch global d'autonomie
//   /resume       — (sans argument, halt posé) lève le kill switch
//   /help         — liste les commandes
//
// Callbacks supportés (boutons inline) :
//   approval:<id>:approve | reject | defer
//   q:<id>:<index>        — spec 006 : option choisie pour une question
//
// Spec 006 : un texte envoyé en RÉPONSE (reply) au message d'une question
// ouverte est la réponse de Bibi ; tout autre texte suit le flux normal.
//
// Tout le reste est ignoré silencieusement (audit log uniquement).

import { hostname } from "node:os";
import {
  insertAuditEvent,
  listAuditEvents,
} from "../db.ts";
import type { TelegramClient } from "./client.ts";
import { isApprovalActorAllowed, isSenderAllowed } from "./auth.ts";
import type { InlineKeyboardMarkup, TelegramCallbackQuery, TelegramMessage, TelegramUpdate } from "./types.ts";
import { decideApproval, getApproval, listRecentApprovals, moveTelegramOrigin, type Approval } from "./approvals.ts";
import {
  createJob,
  getJob,
  listJobEvents,
  listRecentJobs,
  resumeFrozenJob,
} from "../jobs/store.ts";
import { describeApprovalAction } from "../jobs/telegram-bridge.ts";
import {
  approvalReceiptKey,
  getApplication,
  recordApplicationIntent,
} from "../jobs/approval_application.ts";
import {
  applyApprovalDecision,
  clearApprovalKeyboard,
} from "../jobs/approval_reconcile.ts";
import { invalidateDegradationCache } from "../health/degradation.ts";
import { clearAllAdvanceState, revokeQuarantineAck } from "../jobs/quarantine.ts";
import { handleConversationalMessage } from "./conversational.ts";
import { handleCouncilCommand } from "./council.ts";
import { clearChatHistory } from "./history.ts";
import { getDailyBudgetBreakdown } from "../billing/budget.ts";
import { listRoutines } from "../routines/store.ts";
import { isRoutinesEnabled } from "../routines/scheduler.ts";
import { isAutonomyHalted, setAutonomyHalt } from "../autonomy/halt.ts";
import {
  QUESTION_KIND,
  answerQuestion,
  findQuestionByTelegramMessage,
  getQuestion,
  type Question,
} from "../questions/store.ts";

/**
 * Compteur injectable d'active runs (rempli au boot par index.ts pour
 * éviter une dépendance circulaire executor → telegram).
 */
let activeRunCount: () => number = () => 0;
export function setActiveRunCountProvider(fn: () => number): void {
  activeRunCount = fn;
}

const BOOT_TS = Date.now();

/** @username du bot (getMe au démarrage) : reconnaît « /halt@<bot> » en groupe. */
let botUsername: string | null = null;
export function setBotUsername(username: string | null): void {
  botUsername = username;
}

/**
 * Commandes du kill switch (/halt, /resume sans argument) : le poller les
 * traite sans attendre les updates précédents encore en cours (classificateur,
 * council : jusqu'à 120 s), et entre elles dans l'ordre de réception — une
 * reprise ancienne ne peut donc pas annuler un arrêt plus récent.
 */
export function isAutonomyControlUpdate(update: TelegramUpdate): boolean {
  const command = commandForThisBot((update.message?.text ?? "").trim());
  return command === "/halt" || command === "/resume";
}

/**
 * Commande seule, suffixe « @<bot> » retiré s'il désigne CE bot. Une commande
 * adressée à un autre bot est rendue telle quelle (donc non reconnue).
 */
function commandForThisBot(text: string): string {
  const match = /^(\/[a-z]+)@(\w+)$/i.exec(text);
  if (!match) return text;
  return botUsername && match[2]!.toLowerCase() === botUsername.toLowerCase() ? match[1]! : text;
}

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
  // S.6 — expéditeur vérifié avant toute commande, réponse ou texte libre ;
  // refus silencieux (audité sans le texte du message).
  if (!isSenderAllowed({ chatId, chatType: msg.chat.type, userId: msg.from?.id, context: "message" })) return;

  insertAuditEvent("telegram.message", "user", {
    chat_id: chatId,
    text_len: text.length,
    command: text.startsWith("/") ? text.split(/\s+/)[0] : null,
  });

  // Kill switch global d'autonomie (autonomy/halt.ts). Décision de l'acteur :
  // même contrôle que les approbations ; setAutonomyHalt audite la pose et la
  // levée. « /resume » seul ne lève le halt que s'il est posé : sinon il garde
  // son sens de reprise de job (rappel d'usage).
  // Traité AVANT les réponses aux questions : un /halt envoyé en reply à une
  // question doit arrêter, pas devenir la réponse.
  const command = commandForThisBot(text);
  const isHaltCommand = command === "/halt";
  if (isHaltCommand || command === "/resume") {
    // Accusés non attendus : le poller traite ces commandes hors file, un envoi
    // Telegram lent ne doit pas retarder le kill switch suivant.
    const ack = (body: string): void => {
      client.sendMessage({ chat_id: chatId, text: body }).catch((err: unknown) => {
        insertAuditEvent("telegram.send_failed", "system", {
          chat_id: chatId,
          kind: "autonomy.halt",
          error: err instanceof Error ? err.message : String(err),
        });
      });
    };
    if (!isHaltCommand && !isAutonomyHalted()) {
      ack("Usage : /resume <id complet ou préfixe unique>");
      return;
    }
    if (
      !msg.from ||
      !isApprovalActorAllowed({ chatType: msg.chat.type, userId: msg.from.id, chatId })
    ) {
      ack("Commande non autorisée.");
      return;
    }
    setAutonomyHalt(isHaltCommand, `telegram:${msg.from.id}`);
    ack(isHaltCommand
      ? "Autonomie suspendue : aucun nouveau run autonome ne démarre. /resume pour lever."
      : "Autonomie rétablie.");
    return;
  }

  // Spec 006 — réponse à une question de boby : seulement en reply au message
  // de la question ; sinon le texte suit le flux conversationnel inchangé.
  if (msg.reply_to_message && (await answerQuestionFromReply(msg, text, client))) return;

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
        "/resume <id> — reprendre un job FROZEN avec de nouvelles approvals\n" +
        "/halt — arrêt d'urgence : suspend toute l'autonomie\n" +
        "/resume — lever l'arrêt d'urgence (sans argument)\n" +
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
    const pendingApprovals = listRecentApprovals({ status: "pending", limit: 100, excludeKind: QUESTION_KIND }).length;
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

  if (text.startsWith("/resume")) {
    const match = /^\/resume\s+([A-Za-z0-9_-]{4,128})$/.exec(text);
    if (!match) {
      await client.sendMessage({
        chat_id: chatId,
        text: "Usage : /resume <id complet ou préfixe unique>",
      });
      return;
    }
    if (
      !msg.from ||
      !isApprovalActorAllowed({
        chatType: msg.chat.type,
        userId: msg.from.id,
        chatId,
      })
    ) {
      await client.sendMessage({ chat_id: chatId, text: "Reprise non autorisée." });
      return;
    }
    const token = match[1]!;
    let job = getJob(token);
    if (!job) {
      const matches = listRecentJobs(200).filter((candidate) =>
        candidate.id.startsWith(token)
      );
      if (matches.length !== 1) {
        await client.sendMessage({
          chat_id: chatId,
          text: matches.length === 0
            ? "Job introuvable."
            : "Préfixe ambigu : utilise l'id complet.",
        });
        return;
      }
      job = matches[0]!;
    }
    resumeFrozenJob(job.id, `telegram:${msg.from.id}`);
    await client.sendMessage({
      chat_id: chatId,
      text: `Job ${job.id.slice(0, 8)} repris en PENDING. Une nouvelle approval sera créée.`,
    });
    return;
  }

  if (text.startsWith("/approvals")) {
    // Spec 006 — une question n'est pas une décision approve/reject : elle se
    // répond au message d'origine ou dans le cockpit. Écartée AVANT la limite :
    // filtrée après, cinq questions récentes masquaient une vraie décision.
    const pending = listRecentApprovals({ status: "pending", limit: 5, excludeKind: QUESTION_KIND });
    if (pending.length === 0) {
      await client.sendMessage({ chat_id: chatId, text: "Aucune approval en attente." });
      return;
    }
    for (const a of pending) {
      if (a.kind === "boby.job.gate" && !describeApprovalAction(a, "approve").ok) {
        await client.sendMessage({ chat_id: chatId, text: `Plan ${a.id} périmé ou indisponible. Attendez la demande actualisée.` });
        continue;
      }
      const sentMsg = a.kind === "boby.job.gate"
        ? await sendPlanReview(client, chatId, a, approvalKeyboard(a.id))
        : await client.sendMessage({
          chat_id: chatId,
          text: `Approval ${a.id} — ${a.subject}\nrequested: ${a.created_at}`,
          reply_markup: approvalKeyboard(a.id),
        });
      // S.6 — ce message devient l'origine des boutons de l'approval ; l'ancien
      // clavier, désormais refusé, est retiré. Décidée entre-temps : c'est le
      // nouveau clavier, sans origine, qui est retiré (best-effort).
      const moved = moveTelegramOrigin(a.id, chatId, sentMsg.message_id);
      const stale = moved ? { chat_id: a.tg_chat_id, message_id: a.tg_message_id } : { chat_id: chatId, message_id: sentMsg.message_id };
      if (stale.chat_id !== null && stale.message_id !== null) {
        await client.editMessageReplyMarkup({ chat_id: stale.chat_id, message_id: stale.message_id }).catch(() => undefined);
      }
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
  // S.6 — chat ET acteur autorisés (dans un groupe whitelisté, tout membre
  // pourrait sinon cliquer). On répond quand même au callback pour que Telegram
  // cesse de retransmettre.
  if (!isSenderAllowed({ chatId, chatType: cb.message?.chat.type ?? "", userId: cb.from.id, context: "callback" })) {
    await client.answerCallbackQuery({ callback_query_id: cb.id, text: "Non autorisé", show_alert: true });
    return;
  }
  const data = cb.data ?? "";
  // Spec 006 — option choisie pour une question ouverte.
  const questionChoice = parseQuestionCallback(data);
  if (questionChoice) {
    await handleQuestionCallback(questionChoice, cb, client);
    return;
  }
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
  if (!(await isCallbackFromOriginMessage(approval, cb, client))) return;
  if (approval.status !== "pending") {
    // Une approval consommée n'est PAS forcément une approval appliquée : entre
    // `decideApproval` et la transition du job il y a deux transactions, donc
    // une fenêtre de crash. L'état durable de réconciliation dit laquelle des
    // deux situations on a sous les yeux — et rattrape la mauvaise, une fois.
    await reconcileDecidedApproval(approval, parsed.decision, cb.id, client, {
      chatId,
      messageId: msgId,
    });
    return;
  }

  // PRÉ-VALIDATION, avant toute écriture. Rien n'est consommé si la décision
  // ne peut pas s'appliquer : l'approval reste `pending`, les boutons restent
  // en place, et l'utilisateur reçoit la raison exacte.
  const verdict = describeApprovalAction(approval, parsed.decision);
  if (!verdict.ok) {
    insertAuditEvent("telegram.approval_refused", `telegram:${cb.from.id}`, {
      approval_id: parsed.approvalId,
      decision: parsed.decision,
      code: verdict.code,
      job_id: verdict.jobId,
    });
    await client.answerCallbackQuery({
      callback_query_id: cb.id,
      text: `Refusé : ${verdict.reason}`,
      show_alert: true,
    });
    return;
  }

  // INTENTION DURABLE, écrite AVANT de consommer l'approval. C'est elle qui
  // rend l'application rattrapable : sans elle, un crash — ou un simple refus —
  // laissait une approval brûlée que plus rien ne pouvait rejouer.
  try {
    recordApplicationIntent({
      approvalId: parsed.approvalId,
      decision: parsed.decision,
      jobId: verdict.jobId,
      target: verdict.target,
      receiptKey: approvalReceiptKey(approval),
    });
  } catch (err) {
    insertAuditEvent("telegram.approval_refused", `telegram:${cb.from.id}`, {
      approval_id: parsed.approvalId,
      decision: parsed.decision,
      code: "application_conflict",
      job_id: verdict.jobId,
    });
    await client.answerCallbackQuery({
      callback_query_id: cb.id,
      text: `Refusé : ${(err instanceof Error ? err.message : String(err)).slice(0, 150)}`,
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

  // Application. Un échec ici n'est plus avalé : ni les boutons ne sont
  // retirés, ni « enregistré » n'est annoncé — et l'échec est DURABLE, donc
  // rattrapable au clic suivant comme au prochain démarrage.
  const applied = applyApprovalDecision(parsed.approvalId);
  if (!applied.ok) {
    insertAuditEvent("telegram.bridge_failed", "system", {
      approval_id: parsed.approvalId,
      job_id: verdict.jobId,
      decision: parsed.decision,
      code: applied.code,
      error: applied.failure,
    });
    await client.answerCallbackQuery({
      callback_query_id: cb.id,
      text: `Décision enregistrée mais NON appliquée : ${applied.failure.slice(0, 120)}`,
      show_alert: true,
    });
    return;
  }

  // Succès : le clavier est retiré, et son retrait est un FAIT DURABLE. Un
  // échec réseau ici ne remet pas l'application en cause — mais il ne doit pas
  // non plus laisser un clavier vivant sur une approval consommée, donc il est
  // annoncé et retenté (clic suivant, ou rattrapage au démarrage).
  const cleared = await clearApprovalKeyboard(parsed.approvalId, {
    client,
    target: { chatId, messageId: msgId },
    text:
      `Approval ${parsed.approvalId} — ${approval.subject}\n` +
      `décision: ${parsed.decision.toUpperCase()} par ${cb.from.username ?? cb.from.id}`,
  });
  await client.answerCallbackQuery({
    callback_query_id: cb.id,
    text: cleared
      ? `${parsed.decision} enregistré`
      : `${parsed.decision} appliqué — clavier non retiré, nouvel essai au prochain clic`,
    show_alert: !cleared,
  });
}

/**
 * Clic sur une approval DÉJÀ décidée. Quatre cas, quatre réponses distinctes —
 * là où l'ancienne version répondait invariablement « Déjà décidée », y compris
 * quand la décision n'avait jamais produit le moindre effet.
 */
async function reconcileDecidedApproval(
  approval: Approval,
  decision: ApprovalDecision,
  callbackId: string,
  client: TelegramClient,
  target: { chatId: number; messageId: number },
): Promise<void> {
  const application = getApplication(approval.id);
  if (!application) {
    // Décision antérieure à ce registre : rien à rattraper, et surtout rien à
    // réappliquer à l'aveugle.
    await client.answerCallbackQuery({
      callback_query_id: callbackId,
      text: `Déjà décidée (${approval.status})`,
      show_alert: true,
    });
    return;
  }
  // Une reprise n'a de sens que sur la MÊME décision et le MÊME reçu.
  if (application.decision !== decision || application.receiptKey !== approvalReceiptKey(approval)) {
    await client.answerCallbackQuery({
      callback_query_id: callbackId,
      text:
        `Décidée (${application.decision}) — ` +
        "ce bouton ne correspond pas à la décision enregistrée",
      show_alert: true,
    });
    return;
  }
  const applied = applyApprovalDecision(approval.id);
  if (!applied.ok) {
    await client.answerCallbackQuery({
      callback_query_id: callbackId,
      text: `Toujours NON appliquée : ${applied.failure.slice(0, 120)}`,
      show_alert: true,
    });
    return;
  }
  // Le clavier est encore vivant, sinon ce clic n'existerait pas : on le retire
  // maintenant, et on retente s'il résiste.
  const cleared = await clearApprovalKeyboard(approval.id, { client, target });
  const wasAlready = applied.alreadyApplied && application.state === "applied";
  await client.answerCallbackQuery({
    callback_query_id: callbackId,
    text: wasAlready
      ? `Déjà appliquée (${application.decision})`
      : `Décision ${application.decision} rattrapée et appliquée`,
    show_alert: !cleared || wasAlready,
  });
}

// ---------------------------------------------------------------------------
// Spec 006 — questions à l'humain
// ---------------------------------------------------------------------------

const QUESTION_HEADER = "Question de boby";

function parseQuestionCallback(data: string): { questionId: string; index: number } | null {
  // Format : q:<id>:<index d'option>
  const m = /^q:([A-Za-z0-9_-]{1,64}):(\d{1,2})$/.exec(data);
  if (!m) return null;
  return { questionId: m[1]!, index: Number(m[2]) };
}

/** Clavier d'options ; `undefined` sans option (Bibi répond au message). */
export function questionKeyboard(question: Pick<Question, "id" | "options">) {
  if (question.options.length === 0) return undefined;
  return {
    inline_keyboard: question.options.map((option, index) => [
      { text: option, callback_data: `q:${question.id}:${index}` },
    ]),
  };
}

/** Texte brut du message Telegram : la question vient d'un modèle, jamais formatée. */
export function questionMessageText(question: Pick<Question, "id" | "question" | "options">): string {
  return (
    `${QUESTION_HEADER} — ${question.id}\n${question.question}\n\n` +
    (question.options.length > 0
      ? "Choisis une option ci-dessous, ou réponds à ce message."
      : "Réponds à ce message pour transmettre ta réponse.")
  );
}

/**
 * Copie livrée aux autres chats autorisés (texte brut, sans clavier). Seul le
 * message attaché est reconnu comme cible d'un reply : un texte envoyé ici
 * suivrait le flux conversationnel, la copie le dit au lieu d'inviter à répondre.
 */
export function questionCopyText(question: Pick<Question, "id" | "question" | "options">): string {
  return (
    `${QUESTION_HEADER} — ${question.id}\n${question.question}\n\n` +
    (question.options.length > 0 ? `Options : ${question.options.join(" · ")}\n` : "") +
    "Copie informative : réponds depuis le chat qui porte la question (boutons ou reply), ou depuis le cockpit."
  );
}

/** Retire le clavier et fige la réponse sur le message de la question (best-effort). */
async function closeQuestionMessage(question: Question, answer: string, client: TelegramClient): Promise<void> {
  if (question.tg_chat_id === null || question.tg_message_id === null) return;
  try {
    await client.editMessageText({
      chat_id: question.tg_chat_id,
      message_id: question.tg_message_id,
      text: `${QUESTION_HEADER} — ${question.id}\n${question.question}\n\nRéponse enregistrée : ${answer}`,
    });
  } catch (err) {
    insertAuditEvent("telegram.send_failed", "system", {
      chat_id: question.tg_chat_id,
      kind: "question_close",
      question_id: question.id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Texte envoyé en reply au message d'une question. Renvoie `false` si le
 * message cité n'est pas une question de boby : l'appelant poursuit le flux
 * conversationnel normal. Toute autre issue est traitée ici (acquittée).
 */
export async function answerQuestionFromReply(
  msg: TelegramMessage,
  text: string,
  client: TelegramClient,
): Promise<boolean> {
  const quoted = msg.reply_to_message?.message_id;
  if (quoted === undefined) return false;
  const question = findQuestionByTelegramMessage(msg.chat.id, quoted);
  if (!question) return false;
  const reply = (body: string) =>
    client.sendMessage({ chat_id: msg.chat.id, text: body, reply_to_message_id: msg.message_id });
  if (!msg.from || !isApprovalActorAllowed({ chatType: msg.chat.type, userId: msg.from.id, chatId: msg.chat.id })) {
    await reply("Réponse non autorisée.");
    return true;
  }
  const verdict = answerQuestion(question.id, text, { actor: `telegram:${msg.from.id}` });
  if (!verdict.ok) {
    await reply(`Réponse refusée : ${verdict.error}`);
    return true;
  }
  await closeQuestionMessage(question, verdict.question.answer ?? text, client);
  await reply("Réponse enregistrée.");
  return true;
}

async function handleQuestionCallback(
  choice: { questionId: string; index: number },
  cb: TelegramCallbackQuery,
  client: TelegramClient,
): Promise<void> {
  const alert = (text: string) =>
    client.answerCallbackQuery({ callback_query_id: cb.id, text, show_alert: true });
  const question = getQuestion(choice.questionId);
  if (!question) {
    await alert("Question introuvable");
    return;
  }
  if (!(await isCallbackFromOriginMessage(question, cb, client))) return;
  if (question.status !== "pending") {
    await alert(`Déjà close (${question.status})`);
    return;
  }
  const option = question.options[choice.index];
  if (option === undefined) {
    await alert("Option inconnue");
    return;
  }
  const verdict = answerQuestion(question.id, option, { actor: `telegram:${cb.from.id}` });
  if (!verdict.ok) {
    await alert(`Refusé : ${verdict.error}`);
    return;
  }
  await closeQuestionMessage(question, option, client);
  await client.answerCallbackQuery({ callback_query_id: cb.id, text: "Réponse enregistrée" });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * S.6 — un callback_data n'est valable que sur le message auquel il est
 * attaché (envoi initial ou dernier /approvals) : rejoué depuis un autre chat
 * ou un autre message, même autorisé, ou sans message attaché, il est refusé
 * et audité.
 */
async function isCallbackFromOriginMessage(
  origin: { tg_chat_id: number | null; tg_message_id: number | null },
  cb: TelegramCallbackQuery,
  client: TelegramClient,
): Promise<boolean> {
  if (
    origin.tg_chat_id !== null &&
    origin.tg_chat_id === cb.message?.chat.id &&
    origin.tg_message_id === cb.message.message_id
  ) return true;
  insertAuditEvent("telegram.unauthorized", "system", {
    chat_id: cb.message?.chat.id ?? null,
    user_id: cb.from.id,
    context: "callback_origin_mismatch",
  });
  await client.answerCallbackQuery({ callback_query_id: cb.id, text: "Non autorisé", show_alert: true });
  return false;
}

type ApprovalDecision = "approve" | "reject" | "defer";

function parseApprovalCallback(
  data: string,
): { approvalId: string; decision: ApprovalDecision } | null {
  // Format : approval:<id>:approve|reject|defer
  const m = /^approval:([A-Za-z0-9_-]{1,64}):(approve|reject|defer)$/.exec(data);
  if (!m) return null;
  return { approvalId: m[1], decision: m[2] as ApprovalDecision };
}

/** Le clavier est envoyé seulement après la livraison de toutes les parties du même reçu. */
export async function sendPlanReview(
  client: TelegramClient, chatId: number, approval: Approval, keyboard?: InlineKeyboardMarkup,
): Promise<TelegramMessage> {
  const plan = approval.payload.intent_summary;
  if (typeof plan !== "string" || !plan.trim()) throw new Error("Texte du plan indisponible");
  const parts: string[] = [];
  for (let start = 0; start < plan.length;) {
    let end = Math.min(start + 3500, plan.length);
    // Garder les paires UTF-16 ensemble, sans supprimer les espaces ni les retours à la ligne.
    if (end < plan.length && /[\uD800-\uDBFF]/.test(plan[end - 1]!)) end--;
    parts.push(plan.slice(start, end));
    start = end;
  }
  const job = approval.ref_id && /^[A-Za-z0-9_-]{1,64}$/.test(approval.ref_id) ? ` · job ${approval.ref_id}` : "";
  let message: TelegramMessage;
  for (const [index, part] of parts.entries()) {
    message = await client.sendMessage({
      chat_id: chatId,
      text: `Plan ${approval.id} · partie ${index + 1}/${parts.length}${job}\n\n${part}`,
      reply_markup: index === parts.length - 1 ? keyboard : undefined,
    });
  }
  return message!;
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
