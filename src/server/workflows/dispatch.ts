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

import type { AuthoritativeContext } from "../broker/broker.ts";
import { resolveContinuityMissionId } from "../continuity/policy.ts";
import { insertAuditEvent } from "../db.ts";
import { getEntry } from "../mcp/gateway/tools_registry.ts";
import { checkRateLimit, policyVerdict } from "../mcp/gateway/policy.ts";
import {
  type ApprovedDispatchReceipt,
  useApprovedDispatchReceipt,
} from "../mcp/gateway/human_confirm.ts";
import { toolRequiresHumanConfirm } from "../mcp/gateway/tool_confirm_gate.ts";
import {
  auditShadowGatewayComparison,
  callTool,
  consumeReceiptGuardedEngineDispatchContextCheck,
  listKnownServers,
} from "../mcp/gateway/gateway.ts";
import { invokeTool as invokeIntegrationTool } from "../integrations/service.ts";
import { externalWriteRefusal } from "../broker/last_point.ts";
import { trackEffect } from "../effect_log.ts";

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
  /** Capacité éphémère émise après consommation atomique d'une approbation. */
  confirmation_receipt?: ApprovedDispatchReceipt;
  /**
   * Dispense interne, bornée au clone du moteur. La frontière autoritaire
   * revalide elle-même l'identité engine, le serveur et l'outil exact : ce
   * champ seul ne suffit jamais à autoriser un autre effet.
   */
  engine_workspace_confirmation_exempt_tools?: ReadonlySet<string>;
  /** Spec 025 §5.2 : contexte d'origine construit par la boucle agentique ; absent = propositions au courtier refusées. */
  origin?: AuthoritativeContext;
}

export const ENGINE_WORKSPACE_PATCH_TOOLS: ReadonlySet<string> = new Set([
  "filesystem.write_file",
  "filesystem.create_directory",
  "filesystem.edit_file",
]);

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

type DispatchAuthorization =
  | { ok: true; server_id: string }
  | { ok: false; result: DispatchResult };

/**
 * Frontière autoritaire juste avant tout effet interne. Elle revalide le
 * registry, la policy, le quota et — si la policy courante l'exige — une
 * capacité humaine liée à user/tool/args/server/conversation et single-use.
 */
export function authorizeToolDispatch(
  tool_id: string,
  args: Record<string, unknown>,
  ctx: DispatchCtx,
  expectedServer?: string,
): DispatchAuthorization {
  const identityError = continuityIdentityError(ctx);
  if (identityError) {
    return { ok: false, result: { ok: false, terminal: true, error: identityError } };
  }
  const entry = getEntry(tool_id);
  if (!entry) {
    return { ok: false, result: { ok: false, terminal: true, error: `tool ${tool_id} not in registry` } };
  }
  if (entry.install_status !== "ready") {
    return {
      ok: false,
      result: { ok: false, terminal: true, error: "install_status not callable" },
    };
  }
  if (expectedServer && entry.server_id !== expectedServer) {
    return {
      ok: false,
      result: { ok: false, terminal: true, error: "registry server mismatch" },
    };
  }
  // Spec 025 §5.4 : écriture directe hors courtier refusée avant toute preuve de confirmation (reçu non consommé).
  const lastPoint = externalWriteRefusal(entry.server_id, tool_id, "workflows.dispatch", ctx.origin);
  if (lastPoint) return { ok: false, result: { ok: false, terminal: true, error: lastPoint } };
  const policy = policyVerdict({ user_id: ctx.user_id, agent_id: "internal-agent" }, tool_id);
  if (!policy.allow) {
    return {
      ok: false,
      result: { ok: false, terminal: true, error: `policy: ${policy.reason}` },
    };
  }
  const rate = checkRateLimit(ctx.user_id, tool_id);
  if (!rate.allow) {
    return {
      ok: false,
      result: { ok: false, terminal: true, error: "rate limit exceeded" },
    };
  }
  const engineWorkspaceExempt = Boolean(
    ctx.mission_id
    && ctx.conversation_id === `engine:${ctx.mission_id}`
    && entry.server_id === "filesystem"
    && ENGINE_WORKSPACE_PATCH_TOOLS.has(tool_id)
    && ctx.engine_workspace_confirmation_exempt_tools?.has(tool_id)
    && !entry.capabilities.some((capability) =>
      capability === "monetary"
      || capability === "irreversible"),
  );
  const mustConfirm = (
    toolRequiresHumanConfirm(tool_id, entry.server_id) || policy.requires_confirm
  ) && !engineWorkspaceExempt;
  if (mustConfirm || ctx.confirmation_receipt) {
    const approved = useApprovedDispatchReceipt(ctx.confirmation_receipt, {
      user_id: ctx.user_id,
      tool_id,
      args,
      server: entry.server_id,
      conversationId: ctx.conversation_id,
    });
    if (!approved) {
      return {
        ok: false,
        result: {
          ok: false,
          terminal: true,
          error: "confirmation humaine courante requise ou preuve invalide",
        },
      };
    }
  }
  return { ok: true, server_id: entry.server_id };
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
  const authorization = authorizeToolDispatch(tool_id, args, ctx, server_id);
  if (!authorization.ok) return authorization.result;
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
    const effect = trackEffect({ conversation_id: ctx.conversation_id, run_id: ctx.origin?.run_id, tool: tool_id });
    try {
      const r = await invokeIntegrationTool({
        user_id: ctx.user_id,
        spec_id: server_id,
        tool_name: tool_id,
        args,
        onEffectStarted: () => { effect.start(); effectStarted = true; },
      });
      effect.end(r.ok);
      auditShadowGatewayComparison(continuityCheck.shadow, {
        effect_started: effectStarted,
        actual_ok: r.ok,
        actual_status: r.ok ? 200 : 502,
      });
      return r;
    } catch (error) {
      effect.end(false);
      auditShadowGatewayComparison(continuityCheck.shadow, {
        effect_started: effectStarted,
        actual_ok: false,
        actual_status: "threw",
      });
      throw error;
    }
  }
  // 2. Gateway servers.
  if (server_id.startsWith("mcp:") || isGatewayServer(server_id)) {
    const r = await callTool({
      server: server_id as Parameters<typeof callTool>[0]["server"],
      tool: tool_id,
      args,
      conversationId: ctx.conversation_id,
      mission_id: ctx.mission_id,
      origin: ctx.origin,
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
