// Spec 006 — relance automatique du tour après une réponse (`ask_human.auto_resume`).
//
// Construit la commande `send` que le cockpit aurait envoyée : mode courant de
// la conversation, participants = IA qui ont déjà répondu dans ce fil (les plus
// récentes d'abord), juge = dernier juge connu. Fonction pure : aucune I/O.

import type { Conversation, Message } from "../db.ts";
import type { SendCommand } from "../protocol.ts";

export const RESUME_MAX_PARTICIPANTS = 12;

export interface ResumeCommandInput {
  conversation: Conversation;
  messages: Message[];
  text: string;
  meta: Record<string, unknown>;
  /** Un auteur n'est repris que s'il correspond à un connecteur connu. */
  isKnownConnector: (id: string) => boolean;
}

/** `null` quand aucune IA connue n'a encore parlé : rien à relancer. */
export function buildResumeCommand(input: ResumeCommandInput): SendCommand | null {
  const participantIds: string[] = [];
  let judgeId: string | undefined;
  for (let i = input.messages.length - 1; i >= 0; i--) {
    const m = input.messages[i]!;
    if (m.status !== "done" || !input.isKnownConnector(m.author_id)) continue;
    if (m.role === "judge" && judgeId === undefined) judgeId = m.author_id;
    if (m.role !== "assistant" || participantIds.includes(m.author_id)) continue;
    if (participantIds.length < RESUME_MAX_PARTICIPANTS) participantIds.push(m.author_id);
  }
  if (participantIds.length === 0) return null;
  const cmd: SendCommand = {
    type: "send",
    conversationId: input.conversation.id,
    mode: input.conversation.mode,
    text: input.text,
    participantIds,
    judgeId: judgeId ?? participantIds[0],
    meta: input.meta,
  };
  // Le mode Projet exige la confirmation de la cible : côté serveur, c'est celle
  // de la conversation elle-même.
  if (input.conversation.mode === "projet") cmd.expectedProjectId = input.conversation.project_id;
  return cmd;
}
