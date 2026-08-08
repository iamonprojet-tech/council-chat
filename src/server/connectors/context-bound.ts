import { compactAskRequest } from "../context/request.ts";
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";

/**
 * Applique le Context OS à n'importe quel connecteur sans dupliquer la logique
 * dans chaque CLI. Le connecteur garde son identité et ses capacités ; seul
 * l'historique envoyé au fournisseur est borné de façon déterministe.
 */
export function withBoundContext(connector: Connector): Connector {
  return new ContextBoundConnector(connector);
}

class ContextBoundConnector implements Connector {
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
    return this.inner.sendMessage(compactAskRequest(request));
  }

  fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    return this.inner.fetchReply(handle);
  }

  healthCheck(): Promise<HealthStatus> {
    return this.inner.healthCheck();
  }
}
