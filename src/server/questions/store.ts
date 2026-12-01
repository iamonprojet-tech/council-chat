// Spec 006 — Questions à l'humain : un agent demande au lieu de deviner.
//
// Une question est une Approval de kind "question" (table `approvals`, aucune
// nouvelle table) : pending → answered | expired. Le texte, les options et la
// réponse vivent dans `payload`. La réponse de Bibi est posée comme message
// `user` dans la conversation d'origine avec `meta.question_id`.
//
// Deux réglages (défaut OFF) :
//   - `ask_human.enabled`     : expose l'outil `ask_human` aux agents (registry).
//   - `ask_human.auto_resume` : la réponse relance le tour selon le mode courant ;
//                               sinon le message est seulement posé.
//
// La question vient d'un modèle : UNTRUSTED, bornée ici, rendue en texte brut
// partout. La réponse est du texte saisi ordinaire, bornée à 2 000 caractères.

import { randomBytes } from "node:crypto";
import {
  db,
  getConversation,
  getSetting,
  insertAuditEvent,
  insertMessage,
  listMessages,
  setSetting,
  type Message,
} from "../db.ts";
import {
  answerApproval,
  createApproval,
  expireOldApprovalsOfKind,
  getApproval,
  type Approval,
} from "../telegram/approvals.ts";
import { setInstallStatus } from "../mcp/gateway/tools_registry.ts";
import type { ServerEvent } from "../protocol.ts";

export const QUESTION_KIND = "question";
/** Identifiant de l'outil dans le registry et nom de fonction vu par le modèle. */
export const ASK_HUMAN_TOOL_ID = "ask_human";
export const QUESTION_MAX_CHARS = 700;
export const OPTIONS_MAX_COUNT = 6;
export const OPTION_MAX_CHARS = 80;
export const ANSWER_MAX_CHARS = 2000;
export const OPEN_QUESTIONS_PER_CONVERSATION = 3;
export const QUESTION_TTL_MS = 72 * 60 * 60 * 1000;
export const QUOTA_REFUSAL = "réponds d'abord aux questions ouvertes";

export type QuestionStatus = "pending" | "answered" | "expired";

export interface Question {
  id: string;
  conversation_id: string;
  question: string;
  options: string[];
  status: QuestionStatus;
  answer: string | null;
  answered_by: string | null;
  created_at: string;
  answered_at: string | null;
  tg_chat_id: number | null;
  tg_message_id: number | null;
  /** Demande d'accord d'un outil (navigateur) : la réponse décide, elle n'écrit rien dans le fil et ne relance pas de tour. */
  accord: boolean;
}

// ---------------------------------------------------------------------------
// Réglages
// ---------------------------------------------------------------------------

function flag(key: string): boolean {
  const v = getSetting(key);
  return v === "true" || v === "1";
}

export function isAskHumanEnabled(): boolean {
  return flag("ask_human.enabled");
}

/** Le registry est la source de vérité de l'exposition aux agents : on le suit. */
export function setAskHumanEnabled(enabled: boolean): void {
  setSetting("ask_human.enabled", enabled ? "true" : "false");
  insertAuditEvent("ask_human.enabled", "user", { enabled });
  setInstallStatus(ASK_HUMAN_TOOL_ID, enabled ? "ready" : "pending");
}

export function isAutoResumeEnabled(): boolean {
  return flag("ask_human.auto_resume");
}

export function setAutoResumeEnabled(enabled: boolean): void {
  setSetting("ask_human.auto_resume", enabled ? "true" : "false");
  insertAuditEvent("ask_human.auto_resume", "user", { enabled });
}

// ---------------------------------------------------------------------------
// Dépendances injectées au boot (app.ts) : diffusion WS, relance de tour,
// livraison Telegram. Sans injection : aucune diffusion, aucune relance.
// ---------------------------------------------------------------------------

export interface ResumeTurnInput {
  conversationId: string;
  text: string;
  meta: Record<string, unknown>;
}

export interface QuestionsRuntime {
  emit: (event: ServerEvent) => void;
  /** Lance le tour ; `null` = impossible maintenant (tour actif, aucun participant). */
  startTurn: (input: ResumeTurnInput) => Promise<void> | null;
  /** Livraison best-effort de la question (Telegram) ; `true` si un message est parti. */
  deliver: (question: Question) => Promise<boolean>;
}

const NO_RUNTIME: QuestionsRuntime = {
  emit: () => {},
  startTurn: () => null,
  deliver: async () => false,
};

let runtime: QuestionsRuntime = { ...NO_RUNTIME };

export function configureQuestionsRuntime(next: Partial<QuestionsRuntime>): void {
  runtime = { ...runtime, ...next };
}

export function _resetQuestionsRuntimeForTest(): void {
  runtime = { ...NO_RUNTIME };
}

export function deliverQuestion(question: Question): Promise<boolean> {
  return runtime.deliver(question);
}

// ---------------------------------------------------------------------------
// Lecture
// ---------------------------------------------------------------------------

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export function questionFromApproval(a: Approval): Question {
  const p = a.payload;
  return {
    id: a.id,
    conversation_id: a.ref_id ?? (typeof p.conversation_id === "string" ? p.conversation_id : ""),
    question: typeof p.question === "string" ? p.question : a.subject,
    options: asStringArray(p.options),
    status: a.status === "pending" || a.status === "answered" ? a.status : "expired",
    answer: typeof p.answer === "string" ? p.answer : null,
    answered_by: a.decided_by,
    created_at: a.created_at,
    answered_at: a.decided_at,
    tg_chat_id: a.tg_chat_id,
    tg_message_id: a.tg_message_id,
    accord: p.accord === true,
  };
}

export function getQuestion(id: string): Question | null {
  const a = getApproval(id);
  return a && a.kind === QUESTION_KIND ? questionFromApproval(a) : null;
}

export interface ListQuestionsOpts {
  status?: QuestionStatus;
  conversationId?: string;
  limit?: number;
}

export function listQuestions(opts: ListQuestionsOpts = {}): Question[] {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 200));
  const where = ["kind = ?"];
  const params: Array<string | number> = [QUESTION_KIND];
  if (opts.status) {
    where.push("status = ?");
    params.push(opts.status);
  }
  if (opts.conversationId) {
    where.push("ref_id = ?");
    params.push(opts.conversationId);
  }
  params.push(limit);
  const rows = db
    .prepare(`SELECT id FROM approvals WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ?`)
    .all(...params) as Array<{ id: string }>;
  const out: Question[] = [];
  for (const row of rows) {
    const q = getQuestion(row.id);
    if (q) out.push(q);
  }
  return out;
}

export function countOpenQuestions(conversationId: string): number {
  const r = db
    .prepare("SELECT COUNT(*) AS n FROM approvals WHERE kind = ? AND status = 'pending' AND ref_id = ?")
    .get(QUESTION_KIND, conversationId) as { n: number };
  return Number(r.n);
}

/** Question dont le message Telegram est (chat_id, message_id) — cible d'un reply. */
export function findQuestionByTelegramMessage(chatId: number, messageId: number): Question | null {
  const row = db
    .prepare("SELECT id FROM approvals WHERE kind = ? AND tg_chat_id = ? AND tg_message_id = ? LIMIT 1")
    .get(QUESTION_KIND, chatId, messageId) as { id: string } | undefined;
  return row ? getQuestion(row.id) : null;
}

// ---------------------------------------------------------------------------
// Poser une question (appelé par l'outil gateway `ask_human`)
// ---------------------------------------------------------------------------

export type QuestionInputVerdict =
  | { ok: true; question: string; options: string[] }
  | { ok: false; error: string };

export function validateQuestionInput(input: { question?: unknown; options?: unknown }): QuestionInputVerdict {
  const question = typeof input.question === "string" ? input.question.trim() : "";
  if (question.length === 0 || question.length > QUESTION_MAX_CHARS) {
    return { ok: false, error: `question : texte de 1 à ${QUESTION_MAX_CHARS} caractères requis` };
  }
  if (input.options === undefined || input.options === null) return { ok: true, question, options: [] };
  if (!Array.isArray(input.options) || input.options.length > OPTIONS_MAX_COUNT) {
    return { ok: false, error: `options : liste de 0 à ${OPTIONS_MAX_COUNT} éléments attendue` };
  }
  const options: string[] = [];
  for (const raw of input.options) {
    const option = typeof raw === "string" ? raw.trim() : "";
    if (option.length === 0 || option.length > OPTION_MAX_CHARS) {
      return { ok: false, error: `options : chaque option fait de 1 à ${OPTION_MAX_CHARS} caractères` };
    }
    options.push(option);
  }
  return { ok: true, question, options };
}

export type AskVerdict =
  | { ok: true; question: Question }
  | { ok: false; code: "invalid" | "conversation_unknown" | "quota"; error: string };

export function askQuestion(input: { conversationId: unknown; question?: unknown; options?: unknown; accord?: boolean }): AskVerdict {
  const conversationId = typeof input.conversationId === "string" ? input.conversationId : "";
  if (!conversationId) return { ok: false, code: "invalid", error: "conversation_id requis" };
  const v = validateQuestionInput(input);
  if (!v.ok) return { ok: false, code: "invalid", error: v.error };
  if (!getConversation(conversationId)) {
    return { ok: false, code: "conversation_unknown", error: "conversation inconnue" };
  }
  const open = countOpenQuestions(conversationId);
  if (open >= OPEN_QUESTIONS_PER_CONVERSATION) {
    insertAuditEvent("question.refused_quota", "system", { conversation_id: conversationId, open });
    return { ok: false, code: "quota", error: QUOTA_REFUSAL };
  }
  // ID connu avant l'insertion : le tag push `question-<id>` en dépend.
  const id = `q${randomBytes(6).toString("base64url")}`;
  const approval = createApproval({
    id,
    kind: QUESTION_KIND,
    ref_id: conversationId,
    subject: v.question,
    payload: { conversation_id: conversationId, question: v.question, options: v.options, ...(input.accord ? { accord: true } : {}) },
    push: { title: "Question de boby", tag: `question-${id}` },
  });
  insertAuditEvent("question.asked", "system", {
    question_id: id,
    conversation_id: conversationId,
    question_len: v.question.length,
    options: v.options.length,
  });
  return { ok: true, question: questionFromApproval(approval) };
}

// ---------------------------------------------------------------------------
// Répondre (cockpit ou Telegram)
// ---------------------------------------------------------------------------

export type AnswerVerdict =
  | { ok: true; question: Question; message: Message | null; resumed: boolean }
  | { ok: false; code: "not_found" | "closed" | "invalid_answer"; error: string };

export function formatAnswerMessage(question: string, answer: string): string {
  return `Réponse à la question « ${question} » : ${answer}`;
}

function postAnswerMessage(conversationId: string, text: string, meta: Record<string, unknown>): Message {
  const message = insertMessage({
    conversation_id: conversationId,
    role: "user",
    author_id: "user",
    author_name: "Vous",
    tier: 1,
    content: text,
    status: "done",
    meta,
  });
  runtime.emit({ type: "message.created", message });
  return message;
}

function hasAnswerMessage(conversationId: string, questionId: string): boolean {
  return listMessages(conversationId).some((m) => m.meta.question_id === questionId);
}

export function answerQuestion(id: string, rawAnswer: unknown, ctx: { actor: string }): AnswerVerdict {
  const q = getQuestion(id);
  if (!q) return { ok: false, code: "not_found", error: "question introuvable" };
  if (q.status !== "pending") return { ok: false, code: "closed", error: `question déjà close (${q.status})` };
  const answer = typeof rawAnswer === "string" ? rawAnswer.trim() : "";
  if (answer.length === 0 || answer.length > ANSWER_MAX_CHARS) {
    return { ok: false, code: "invalid_answer", error: `réponse : texte de 1 à ${ANSWER_MAX_CHARS} caractères requis` };
  }
  // Transition atomique : un double clic ou deux canaux simultanés ne posent
  // qu'un seul message, celui du premier arrivé.
  if (!answerApproval(id, answer, { actor: ctx.actor })) {
    return { ok: false, code: "closed", error: "question déjà close" };
  }
  if (q.accord) {
    insertAuditEvent("question.answered", ctx.actor, { question_id: id, conversation_id: q.conversation_id, answer_len: answer.length, resumed: false });
    return { ok: true, question: getQuestion(id) ?? { ...q, status: "answered", answer }, message: null, resumed: false };
  }
  const text = formatAnswerMessage(q.question, answer);
  const meta = { question_id: id };
  let resumed = false;
  let message: Message | null = null;
  if (isAutoResumeEnabled()) {
    // Le tour insère lui-même le message utilisateur (comme un envoi du cockpit).
    const turn = runtime.startTurn({ conversationId: q.conversation_id, text, meta });
    if (turn) {
      resumed = true;
      // Un tour qui s'arrête avant d'écrire le message (aucun participant
      // disponible, abandon) ne doit jamais perdre la réponse : on la pose.
      turn.then(() => {
        if (hasAnswerMessage(q.conversation_id, id)) return;
        postAnswerMessage(q.conversation_id, text, meta);
        insertAuditEvent("question.resume_fallback", "system", { question_id: id, conversation_id: q.conversation_id });
      }).catch(() => {});
    }
  }
  if (!resumed) message = postAnswerMessage(q.conversation_id, text, meta);
  insertAuditEvent("question.answered", ctx.actor, {
    question_id: id,
    conversation_id: q.conversation_id,
    answer_len: answer.length,
    resumed,
  });
  return { ok: true, question: getQuestion(id) ?? { ...q, status: "answered", answer }, message, resumed };
}

// ---------------------------------------------------------------------------
// Expiration (balayage périodique existant, 5 min)
// ---------------------------------------------------------------------------

export function expireOldQuestions(nowMs: number = Date.now()): string[] {
  const expired = expireOldApprovalsOfKind(QUESTION_KIND, QUESTION_TTL_MS, nowMs);
  for (const question_id of expired) insertAuditEvent("question.expired", "system", { question_id });
  return expired;
}
