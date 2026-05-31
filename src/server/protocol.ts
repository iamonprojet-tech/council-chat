// Protocole temps réel backend → frontend (WebSocket).
import type { Message, MsgStatus } from "./db.ts";

export type ServerEvent =
  | { type: "message.created"; message: Message }
  | { type: "message.chunk"; messageId: string; delta: string }
  | { type: "message.chunk.batch"; messageId: string; delta: string }
  | { type: "message.thinking"; messageId: string; delta: string }
  | { type: "message.done"; messageId: string; status: MsgStatus; thinking?: string | null }
  | { type: "round.start"; round: number; label: string }
  | {
      type: "cooldown";
      connectorId: string;
      connectorName: string;
      reason: string;
      until: number;
    }
  | { type: "error"; message: string }
  | { type: "turn.complete"; conversationId: string }
  | { type: "discussion.stopped"; conversationId: string }
  | {
      type: "executor.log";
      runId: string;
      stream: "stdout" | "stderr" | "sys";
      line: string;
    }
  | {
      type: "executor.status";
      runId: string;
      status: "queued" | "running" | "done" | "error";
      exitCode: number | null;
    }
  | {
      // Boby builder — progression du moteur multi-IA générique (mode 'projet').
      type: "engine.phase";
      runId: string;
      phase: "plan" | "execute" | "verify" | "review" | "deliver";
      status: "started" | "done" | "error";
      detail?: string;
    };

export type Emit = (e: ServerEvent) => void;

/** Commande envoyée par le client sur la WebSocket. */
export interface SendCommand {
  type: "send";
  conversationId: string;
  mode: "direct" | "group" | "debate" | "discussion" | "boss" | "agentique" | "projet" | "boby";
  text: string;
  participantIds: string[];
  judgeId?: string;
  /** Nombre de tours automatiques après le premier (mode discussion uniquement, 1-10). */
  maxRounds?: number;
  /**
   * PR-UX-V2 — Si true, en mode débat/discussion, le système inclut le
   * thinking d'une IA dans le prompt de la suivante (sous balise
   * <agent_thinking>). Par défaut true en débat/discussion, false ailleurs.
   * Le client peut forcer la valeur via cette propriété.
   */
  shareThinking?: boolean;
}

export interface StopCommand {
  type: "stop";
  conversationId: string;
}

export type ClientCommand = SendCommand | StopCommand;
