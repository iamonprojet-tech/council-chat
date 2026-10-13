// Spec 006 — Questions à l'humain : helpers purs de la bannière cockpit.
// Les bornes reflètent le serveur (questions/store.ts) ; le serveur reste juge.

export const ANSWER_MAX_CHARS = 2000;

export type HumanQuestionStatus = "pending" | "answered" | "expired";

export interface HumanQuestion {
  id: string;
  conversation_id: string;
  question: string;
  options: string[];
  status: HumanQuestionStatus;
  answer: string | null;
  answered_by: string | null;
  created_at: string;
  answered_at: string | null;
}

/** Message d'erreur du brouillon de réponse, `null` si envoyable. */
export function answerDraftError(draft: string): string | null {
  const text = draft.trim();
  if (text.length === 0) return "Écris une réponse avant d'envoyer.";
  if (text.length > ANSWER_MAX_CHARS) return `Réponse trop longue (${text.length}/${ANSWER_MAX_CHARS} caractères).`;
  return null;
}

/** Query string de GET /api/questions. */
export function questionsQuery(params: { status?: HumanQuestionStatus; conversationId?: string }): string {
  const q = new URLSearchParams();
  if (params.status) q.set("status", params.status);
  if (params.conversationId) q.set("conversation_id", params.conversationId);
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** Libellé relatif court pour « posée il y a … ». */
export function askedAgo(createdAt: string, nowMs: number = Date.now()): string {
  const ms = nowMs - new Date(createdAt).getTime();
  if (!Number.isFinite(ms) || ms < 60_000) return "à l'instant";
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `il y a ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `il y a ${h} h`;
  return `il y a ${Math.floor(h / 24)} j`;
}
