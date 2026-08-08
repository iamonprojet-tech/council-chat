import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
  Tier,
} from "../connectors/types.ts";
import { compactAskRequest, type ContextWindowOptions } from "./request.ts";

/**
 * Décorateur transparent appliqué aux connecteurs du council.
 *
 * Il empêche les CLI abonnement et les modèles locaux de recevoir l'historique
 * brut illimité. Le connecteur conserve son identité, ses capacités et son
 * protocole de sortie ; seule la requête entrante est compactée.
 *
 * Les propriétés sont déclarées séparément du constructeur : Node 22 exécute
 * directement le TypeScript en mode strip-only et ne supporte pas les
 * parameter properties (`constructor(private value: Type)`).
 */
export class BoundedContextConnector implements Connector {
  private readonly inner: Connector;
  private readonly options: ContextWindowOptions;

  constructor(
    inner: Connector,
    options: ContextWindowOptions = {},
  ) {
    this.inner = inner;
    this.options = options;
  }

  get id(): string {
    return this.inner.id;
  }

  get displayName(): string {
    return this.inner.displayName;
  }

  get tier(): Tier {
    return this.inner.tier;
  }

  get kind(): string {
    return this.inner.kind;
  }

  get hideFromCouncil(): boolean | undefined {
    return this.inner.hideFromCouncil;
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
    return this.inner.sendMessage(compactAskRequest(request, this.options));
  }

  fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    return this.inner.fetchReply(handle);
  }

  healthCheck(): Promise<HealthStatus> {
    return this.inner.healthCheck();
  }
}

export function withBoundedContext(
  connector: Connector,
  options: ContextWindowOptions = {},
): Connector {
  return new BoundedContextConnector(connector, options);
}
