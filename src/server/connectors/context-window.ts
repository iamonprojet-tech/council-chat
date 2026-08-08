import { withCompiledContext } from "../context/window.ts";
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";

/**
 * Décorateur commun : chaque modèle reçoit une fenêtre de conversation bornée,
 * tandis que la base SQLite conserve toujours l'historique complet.
 */
export function withContextWindow(connector: Connector): Connector {
  return new ContextWindowConnector(connector);
}

class ContextWindowConnector implements Connector {
  readonly id: string;
  readonly displayName: string;
  readonly tier: Connector["tier"];
  readonly kind: string;
  readonly hideFromCouncil?: boolean;

  constructor(private readonly inner: Connector) {
    this.id = inner.id;
    this.displayName = inner.displayName;
    this.tier = inner.tier;
    this.kind = inner.kind;
    this.hideFromCouncil = inner.hideFromCouncil;
  }

  requiresManualLogin(): boolean {
    return this.inner.requiresManualLogin();
  }

  supportsGroupDebate(): boolean {
    return this.inner.supportsGroupDebate();
  }

  supportsStreaming(): boolean {
    return this.inner.supportsStreaming();
  }

  sendMessage(request: AskRequest): Promise<ReplyHandle> {
    return this.inner.sendMessage(withCompiledContext(request));
  }

  fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    return this.inner.fetchReply(handle);
  }

  healthCheck(): Promise<HealthStatus> {
    return this.inner.healthCheck();
  }
}
