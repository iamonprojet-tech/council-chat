// Protocole temps réel backend → frontend (WebSocket).
import type { Message, MsgStatus } from "./db.ts";

export type ServerEvent =
  | { type: "message.created"; message: Message }
  | { type: "message.chunk"; messageId: string; delta: string }
  | { type: "message.done"; messageId: string; status: MsgStatus }
  | {
      type: "message.replaced";
      messageId: string;
      content: string;
      meta?: Record<string, unknown>;
    }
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
    };

export type Emit = (e: ServerEvent) => void;

/** Commande envoyée par le client sur la WebSocket. */
export interface SendCommand {
  type: "send";
  conversationId: string;
  mode: "direct" | "group" | "debate" | "discussion";
  text: string;
  participantIds: string[];
  judgeId?: string;
  /** Nombre de tours automatiques après le premier (mode discussion uniquement, 1-10). */
  maxRounds?: number;
  /**
   * IDs des attachments à associer au message utilisateur en cours d'envoi.
   * Les attachments doivent avoir été uploadés au préalable via
   * POST /api/conversations/:id/attachments. Le serveur lie ces
   * attachments au message au moment de la création.
   */
  attachmentIds?: string[];
}

export interface StopCommand {
  type: "stop";
  conversationId: string;
}

export type ClientCommand = SendCommand | StopCommand;
