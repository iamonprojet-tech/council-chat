// P1 v1 (frontier) — Dispatcher d'outils PARTAGÉ.
//
// Extrait de `executor.ts` pour devenir la source unique de vérité du routing
// d'un appel d'outil vers son backend réel :
//   1. Live integrations (slack/telegram/pennylane) → integrations/service.ts
//   2. Gateway servers (tavily/perplexity/filesystem/github/...) → gateway.callTool
//   3. server_id inconnu → erreur explicite (jamais d'exécution silencieuse)
//
// Réutilisé par `workflows/executor.ts` (DAG figé) ET par `agentic/loop.ts`
// (boucle self-healing). Avant cette extraction, `LIVE_INTEGRATIONS` était
// dupliqué dans executor.ts ET routes_v2.ts → footgun si Bibi ajoute une
// intégration live et n'en patche qu'une.

import { resolveContinuityMissionId } from "../continuity/policy.ts";
import { insertAuditEvent } from "../db.ts";
import { getEntry } from "../mcp/gateway/tools_registry.ts";
import {
  auditShadowGatewayComparison,
  callTool,
  consumeReceiptGuardedEngineDispatchContextCheck,
  listKnownServers,
} from "../mcp/gateway/gateway.ts";
import { invokeTool as invokeIntegrationTool } from "../integrations/service.ts";

/** Intégrations routées via integrations/service.ts (pas via la gateway MCP). */
export const LIVE_INTEGRATIONS: ReadonlySet<string> = new Set([
  "slack",
  "telegram",
  "pennylane",
]);

export interface DispatchResult {
  ok: boolean;
  data?: unknown;
  error?: string;
  /** Refus de frontière non récupérable : la boucle ne doit ni corriger ni rejouer. */
  terminal?: boolean;
}

export interface DispatchCtx {
  user_id: string;
  conversation_id: string;
  /** Identité Continuity typée. Absente → résolution legacy `engine:`. */
  mission_id?: string;
}

/** true si `server_id` est un serveur connu de la gateway MCP. */
export function isGatewayServer(server_id: string): boolean {
  return listKnownServers().some((id) => id === server_id);
}

function continuityIdentityError(ctx: DispatchCtx): string | null {
  const resolved = resolveContinuityMissionId(ctx);
  return resolved.ok ? null : resolved.reason;
}

function resolvedMissionId(ctx: DispatchCtx): string | null {
  const resolved = resolveContinuityMissionId(ctx);
  return resolved.ok ? resolved.mission_id : null;
}

/**
 * Dispatche un appel d'outil vers son backend selon `server_id`.
 * Signature alignée sur l'ancien `dispatchLive` d'executor.ts pour rester
 * compatible avec l'injection de test `_setDispatchForTest`.
 */
export async function dispatchToServer(
  tool_id: string,
  server_id: string,
  args: Record<string, unknown>,
  ctx: DispatchCtx,
): Promise<DispatchResult> {
  const identityError = continuityIdentityError(ctx);
  if (identityError) {
    return { ok: false, terminal: true, error: identityError };
  }
  // 1. Live integrations → integrations service.
  if (LIVE_INTEGRATIONS.has(server_id)) {
    const continuityCheck = consumeReceiptGuardedEngineDispatchContextCheck({
      conversationId: ctx.conversation_id,
      tool: tool_id,
      args,
      mission_id: ctx.mission_id,
    });
    const continuityError = continuityCheck.error;
    if (continuityError) {
      let audited = true;
      try {
        insertAuditEvent("continuity.dispatch.refused", "continuity", {
          mission_id: resolvedMissionId(ctx),
          run_id: null,
          action_id: null,
          tool_id,
          reason: continuityError,
          boundary: "workflows.dispatch.live_integration",
        });
      } catch {
        audited = false;
      }
      return {
        ok: false,
        terminal: true,
        error: audited ? continuityError : `${continuityError}; continuity audit unavailable`,
      };
    }
    let effectStarted = false;
    try {
      const r = await invokeIntegrationTool({
        user_id: ctx.user_id,
        spec_id: server_id,
        tool_name: tool_id,
        args,
        onEffectStarted: () => { effectStarted = true; },
      });
      auditShadowGatewayComparison(continuityCheck.shadow, {
        effect_started: effectStarted,
        actual_ok: r.ok,
        actual_status: r.ok ? 200 : 502,
      });
      return r;
    } catch (error) {
      auditShadowGatewayComparison(continuityCheck.shadow, {
        effect_started: effectStarted,
        actual_ok: false,
        actual_status: "threw",
      });
      throw error;
    }
  }
  // 2. Gateway servers.
  if (isGatewayServer(server_id)) {
    const r = await callTool({
      server: server_id as Parameters<typeof callTool>[0]["server"],
      tool: tool_id,
      args,
      conversationId: ctx.conversation_id,
      mission_id: ctx.mission_id,
    });
    return { ok: r.body.ok, data: r.body.data, error: r.body.error };
  }
  return {
    ok: false,
    error: `server_id "${server_id}" non dispatchable (ni live integration ni gateway adapter)`,
  };
}

/**
 * Variante "haut niveau" : résout d'abord le `server_id` via le registry à
 * partir du seul `tool_id`. Utilisé par la boucle agentique, qui ne raisonne
 * qu'en `tool_id`.
 */
export async function dispatchTool(
  tool_id: string,
  args: Record<string, unknown>,
  ctx: DispatchCtx,
): Promise<DispatchResult> {
  const identityError = continuityIdentityError(ctx);
  if (identityError) {
    return { ok: false, terminal: true, error: identityError };
  }
  const entry = getEntry(tool_id);
  if (!entry) {
    return { ok: false, error: `tool ${tool_id} not in registry` };
  }
  return dispatchToServer(tool_id, entry.server_id, args, ctx);
}
