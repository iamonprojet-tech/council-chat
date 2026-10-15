// PR74 — Fastify routes pour la MCP gateway.
//
//   POST /api/mcp/connect    {server, config?}
//   GET  /api/mcp/status?conversationId=...
//   POST /api/mcp/state      {conversationId, server, enabled?, grantedScopes?}
//   POST /api/mcp/call       {server, tool, args, conversationId}
//
// Toutes les routes vivent sous /api/* et sont donc gardées par l'auth
// session existante (cf. app.ts PUBLIC_PATHS). Pas de bypass pour MCP.

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import {
  callTool,
  connectServer,
  getServerStatus,
  listKnownServers,
  setServerStateForConv,
} from "./gateway.ts";
import type { McpServerId } from "./types.ts";
import { checkRateLimit, policyVerdict } from "./policy.ts";
import { getEntry } from "./tools_registry.ts";
import { enforceToolConfirmGate } from "./tool_confirm_gate.ts";
import { mcpExternalDisabledError, mcpExternalRoutesEnabled } from "../external/kill_switch.ts";
import { getConvServerState } from "./state.ts";
import { safetyVerdict } from "./safety.ts";

// Dérivé de listKnownServers() (source de vérité runtime : adaptateurs built-in
// + serveurs MCP externes ready) plutôt qu'une liste codée en dur. La liste en
// dur avait dérivé du type McpServerId : gmail/perplexity/boby_local/browser_agent
// (pourtant des McpServerId valides) ET les serveurs `mcp:*` externes étaient
// rejetés en "server invalide" sur /state et /call, alors que callTool les gère.
// Les gardes de sécurité (safetyVerdict + enable per-conv + scopes) restent
// inchangées quel que soit le serveur.
function isMcpServerId(s: unknown): s is McpServerId {
  return typeof s === "string" && (listKnownServers() as readonly string[]).includes(s);
}

export function registerMcpGatewayRoutes(app: FastifyInstance): void {
  app.post("/api/mcp/gateway/connect", async (req: FastifyRequest, reply: FastifyReply) => {
    // PR-ISO : body accepte conv_id pour filesystem (legacy convId aussi).
    const b = (req.body ?? {}) as {
      server?: unknown;
      adapter?: unknown;
      config?: Record<string, unknown>;
      conv_id?: unknown;
      convId?: unknown;
    };
    // Compat brief PR-ISO : "adapter" peut être utilisé à la place de "server".
    const serverName = b.server ?? b.adapter;
    if (!isMcpServerId(serverName)) {
      return reply.code(400).send({ ok: false, error: "server invalide" });
    }
    if (String(serverName).startsWith("mcp:") && !mcpExternalRoutesEnabled()) {
      return reply.code(403).send({ ok: false, error: mcpExternalDisabledError() });
    }
    const convId = (typeof b.conv_id === "string" && b.conv_id) || (typeof b.convId === "string" && b.convId) || undefined;
    const r = await connectServer(serverName, b.config ?? {}, convId);
    return reply.code(r.ok ? 200 : 502).send({ ok: r.ok, error: r.error, convId });
  });

  app.get("/api/mcp/gateway/status", async (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as { conversationId?: string };
    if (!q.conversationId || typeof q.conversationId !== "string") {
      return reply.code(400).send({ ok: false, error: "conversationId requis" });
    }
    return reply.send({
      ok: true,
      knownServers: listKnownServers(),
      servers: getServerStatus(q.conversationId),
    });
  });

  app.post("/api/mcp/gateway/state", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as {
      conversationId?: string;
      server?: unknown;
      enabled?: unknown;
      grantedScopes?: unknown;
    };
    if (typeof b.conversationId !== "string" || b.conversationId.length === 0) {
      return reply.code(400).send({ ok: false, error: "conversationId requis" });
    }
    if (!isMcpServerId(b.server)) {
      return reply.code(400).send({ ok: false, error: "server invalide" });
    }
    if (String(b.server).startsWith("mcp:") && !mcpExternalRoutesEnabled()) {
      return reply.code(403).send({ ok: false, error: mcpExternalDisabledError() });
    }
    const patch: { enabled?: boolean; grantedScopes?: string[] } = {};
    if (typeof b.enabled === "boolean") patch.enabled = b.enabled;
    if (Array.isArray(b.grantedScopes)) {
      patch.grantedScopes = b.grantedScopes.filter((s) => typeof s === "string") as string[];
    }
    setServerStateForConv(b.conversationId, b.server, patch);
    return reply.send({ ok: true });
  });

  app.post("/api/mcp/gateway/call", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as {
      server?: unknown;
      tool?: unknown;
      args?: Record<string, unknown>;
      conversationId?: string;
      confirm_id?: unknown;
    };
    if (!isMcpServerId(b.server)) {
      return reply.code(400).send({ ok: false, error: "server invalide" });
    }
    if (typeof b.tool !== "string" || b.tool.length === 0) {
      return reply.code(400).send({ ok: false, error: "tool invalide" });
    }
    if (typeof b.conversationId !== "string" || b.conversationId.length === 0) {
      return reply.code(400).send({ ok: false, error: "conversationId requis" });
    }
    if (String(b.server).startsWith("mcp:") && !mcpExternalRoutesEnabled()) {
      return reply.code(403).send({ ok: false, error: mcpExternalDisabledError() });
    }
    const userHeader = req.headers["x-boby-user"];
    const user_id = typeof userHeader === "string" && userHeader.length > 0 ? userHeader : "bibi";
    const agentHeader = req.headers["x-boby-agent"];
    const agent_id = typeof agentHeader === "string" && agentHeader.length > 0 ? agentHeader : "human";
    const policy = policyVerdict({ user_id, agent_id }, b.tool);
    if (!policy.allow) {
      return reply.code(403).send({
        ok: false,
        error: `policy: ${policy.reason}`,
        requires_confirm: policy.requires_confirm,
      });
    }
    const rl = checkRateLimit(user_id, b.tool);
    if (!rl.allow) {
      return reply.code(429).send({
        ok: false,
        error: `rate limit exceeded (${rl.calls_in_window}/min)`,
      });
    }
    // `policyVerdict` ci-dessus porte déjà la frontière « visible ET appelable » :
    // une entrée absente ou non installée n'a pas pu franchir ce point.
    const entry = getEntry(b.tool)!;
    // Toutes les gardes non mutantes passent AVANT la consommation de la
    // confirmation single-use. callTool les rejoue juste avant le dispatch.
    const state = getConvServerState(b.conversationId, b.server);
    const safety = safetyVerdict({
      server: b.server,
      tool: b.tool,
      args: b.args ?? {},
      conversationId: b.conversationId,
    }, {
      serverEnabledForConv: state.enabled,
      grantedScopes: state.grantedScopes,
      requiredScopes: entry.required_scopes,
    });
    if (!safety.allow) {
      return reply.code(403).send({
        ok: false,
        error: `denied: ${safety.reason}`,
        safety: { allow: false, reason: safety.reason },
      });
    }
    const gate = enforceToolConfirmGate({
      user_id,
      agent_id,
      tool_id: b.tool,
      server: b.server,
      conversationId: b.conversationId,
      args: b.args ?? {},
      confirm_id: typeof b.confirm_id === "string" ? b.confirm_id : undefined,
    });
    if (gate.kind === "halt") {
      return reply.code(gate.status).send(gate.body);
    }
    const result = await callTool({
      server: b.server,
      tool: b.tool,
      args: b.args ?? {},
      conversationId: b.conversationId,
      // Spec 025 §5.2 : contexte `chat` construit par le serveur depuis la requête authentifiée, jamais depuis les arguments.
      origin: { kind: "chat", user_id, conversation_id: b.conversationId, simulation: false, guard_level: "healthy" },
      direct: true,
    });
    return reply.code(result.status).send(result.body);
  });
}
