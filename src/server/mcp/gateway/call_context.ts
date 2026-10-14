// Spec 009 — Contexte d'appel gateway transmis aux adapters SANS changer `ToolAdapter`.
//
// Même patron que `receiptGuardedGatewayContext` (gateway.ts) : un AsyncLocalStorage
// posé autour de `adapter.call` ; un adapter qui a besoin de la conversation
// (provenance d'une skill écrite par un agent) le lit à l'appel. Module séparé
// pour qu'un adapter puisse l'importer sans cycle avec gateway.ts.

import { AsyncLocalStorage } from "node:async_hooks";
import type { AuthoritativeContext } from "../../broker/broker.ts";

export interface GatewayCallContext {
  conversationId: string;
  server: string;
  tool: string;
  /** Spec 025 §5.2 : contexte d'origine posé par le serveur ; absent hors de la boucle agentique. */
  origin?: AuthoritativeContext;
}

const gatewayCallContext = new AsyncLocalStorage<GatewayCallContext>();

export function runInGatewayCallContext<T>(ctx: GatewayCallContext, fn: () => Promise<T>): Promise<T> {
  return gatewayCallContext.run(ctx, fn);
}

export function currentGatewayCallContext(): GatewayCallContext | undefined {
  return gatewayCallContext.getStore();
}
