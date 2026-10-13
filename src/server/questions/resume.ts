// Spec 006 — relance automatique du tour après une réponse (`ask_human.auto_resume`).
//
// Construit la commande `send` que le cockpit aurait envoyée : mode courant de
// la conversation ; participants et juge = ceux du dernier tour, que runTurn
// pose dans `meta.participant_ids` / `meta.judge_id` du message utilisateur.
// C'est la seule trace pour les modes servis par un agent, dont le fil ne
// nomme aucun connecteur (agentique → auteur « agent », projet et boby →
// « engine »). À défaut (fil antérieur à cet enregistrement) : les IA qui ont
// déjà répondu dans ce fil, les plus récentes d'abord, juge = dernier juge
// connu. Fonction pure : aucune I/O.

import type { Conversation, Message } from "../db.ts";
import type { SendCommand } from "../protocol.ts";

export const RESUME_MAX_PARTICIPANTS = 12;

export interface ResumeCommandInput {
  conversation: Conversation;
  messages: Message[];
  text: string;
  meta: Record<string, unknown>;
  /** Un auteur ou un participant n'est repris que s'il correspond à un connecteur connu. */
  isKnownConnector: (id: string) => boolean;
}

interface TurnCast {
  participantIds: string[];
  judgeId?: string;
}

/** Participants et juge du dernier tour qui les a enregistrés (`null` : aucun). */
function lastRecordedCast(messages: Message[], isKnown: (id: string) => boolean): TurnCast | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "user" || !Array.isArray(m.meta.participant_ids)) continue;
    const participantIds = m.meta.participant_ids
      .filter((id): id is string => typeof id === "string" && isKnown(id))
      .slice(0, RESUME_MAX_PARTICIPANTS);
    if (participantIds.length === 0) continue;
    const judge = m.meta.judge_id;
    return { participantIds, judgeId: typeof judge === "string" && isKnown(judge) ? judge : undefined };
  }
  return null;
}

/** IA ayant répondu dans le fil, les plus récentes d'abord (`null` : aucune). */
function spokenCast(messages: Message[], isKnown: (id: string) => boolean): TurnCast | null {
  const participantIds: string[] = [];
  let judgeId: string | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.status !== "done" || !isKnown(m.author_id)) continue;
    if (m.role === "judge" && judgeId === undefined) judgeId = m.author_id;
    if (m.role !== "assistant" || participantIds.includes(m.author_id)) continue;
    if (participantIds.length < RESUME_MAX_PARTICIPANTS) participantIds.push(m.author_id);
  }
  return participantIds.length === 0 ? null : { participantIds, judgeId };
}

/** `null` quand aucun tour enregistré ni aucune IA connue n'a parlé : rien à relancer. */
export function buildResumeCommand(input: ResumeCommandInput): SendCommand | null {
  const cast = lastRecordedCast(input.messages, input.isKnownConnector)
    ?? spokenCast(input.messages, input.isKnownConnector);
  if (!cast) return null;
  const cmd: SendCommand = {
    type: "send",
    conversationId: input.conversation.id,
    mode: input.conversation.mode,
    text: input.text,
    participantIds: cast.participantIds,
    judgeId: cast.judgeId ?? cast.participantIds[0],
    meta: input.meta,
  };
  // Le mode Projet exige la confirmation de la cible : côté serveur, c'est celle
  // de la conversation elle-même.
  if (input.conversation.mode === "projet") cmd.expectedProjectId = input.conversation.project_id;
  return cmd;
}
