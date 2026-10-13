// Spec 006 — adapter gateway `ask_human` : un agent pose une question à Bibi
// au lieu de deviner. Un seul outil, aucun effet externe : la question est
// persistée (approvals, kind "question"), livrée best-effort sur Telegram et
// affichée dans le cockpit ; la réponse revient comme nouveau message dans la
// conversation d'origine. L'appel ne bloque jamais : il rend `question_id`.
//
// Exposition aux agents gatée par le réglage `ask_human.enabled` (défaut OFF) :
// connect() et isConnected() le reflètent, donc le registry reste PENDING tant
// que Bibi n'a pas activé l'outil, et un appel direct est refusé.
//
// `conversation_id` est posé par le gateway (gateway.ts) à partir de la
// conversation RÉELLE de l'appel : le modèle ne choisit pas la destination.

import type { McpServerId, ToolAdapter, ToolCallResult, ToolSpec } from "../types.ts";
import {
  ASK_HUMAN_TOOL_ID,
  OPTIONS_MAX_COUNT,
  OPTION_MAX_CHARS,
  QUESTION_MAX_CHARS,
  askQuestion,
  deliverQuestion,
  isAskHumanEnabled,
} from "../../../questions/store.ts";

export const ASK_HUMAN_SERVER_ID = "ask_human" as McpServerId;
const DISABLED_ERROR = "ask_human désactivé (réglage ask_human.enabled)";

export class AskHumanAdapter implements ToolAdapter {
  readonly id = ASK_HUMAN_SERVER_ID;

  async connect(_config?: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
    return isAskHumanEnabled() ? { ok: true } : { ok: false, error: DISABLED_ERROR };
  }

  isConnected(): boolean {
    return isAskHumanEnabled();
  }

  listTools(): ToolSpec[] {
    return [
      {
        name: ASK_HUMAN_TOOL_ID,
        description:
          `Pose une question à Bibi quand une information que lui seul détient manque ` +
          `(question ≤ ${QUESTION_MAX_CHARS} caractères, jusqu'à ${OPTIONS_MAX_COUNT} options de ` +
          `${OPTION_MAX_CHARS} caractères). Ne bloque pas : rend question_id ; la réponse ` +
          `arrive plus tard comme message dans la conversation. Au plus 3 questions ouvertes.`,
        requiredScopes: [],
      },
    ];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (tool !== ASK_HUMAN_TOOL_ID) {
      return { ok: false, error: `unknown tool "${tool}" for ask_human adapter` };
    }
    if (!isAskHumanEnabled()) return { ok: false, error: DISABLED_ERROR };
    const verdict = askQuestion({
      conversationId: args.conversation_id,
      question: args.question,
      options: args.options,
    });
    if (!verdict.ok) return { ok: false, error: verdict.error };
    // Livraison best-effort (échec audité côté Telegram) : la question existe
    // déjà pour le cockpit et le push, l'agent reçoit son identifiant.
    await deliverQuestion(verdict.question);
    return { ok: true, data: { question_id: verdict.question.id, status: "asked" } };
  }
}
