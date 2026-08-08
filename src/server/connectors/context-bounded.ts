import { boundAskRequest } from "../context/window.ts";
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";

/**
 * Décore un connecteur sans changer son identité ni ses capacités. Seul
 * l'historique envoyé au fournisseur est borné ; l'archive, la mémoire projet
 * et les messages persistés restent intacts.
 */
export function withBoundedContext(connector: Connector): Connector {
  return new BoundedContextConnector(connector);
}

class BoundedContextConnector implements Connector {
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
    return this.inner.sendMessage(boundAskRequest(request));
  }

  fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    return this.inner.fetchReply(handle);
  }

  healthCheck(): Promise<HealthStatus> {
    return this.inner.healthCheck();
  }
}
