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

function isMcpServerId(s: unknown): s is McpServerId {
  // Audit Codex PR-V099 P1.6 + PR-V100 — liste maintenue cohérente avec
  // gateway.ts ADAPTERS. Sinon : "server invalide" sur les built-in
  // adapters non listés (higgsfield, browser_agent, browser_extension, etc.)
  return (
    s === "tavily" ||
    s === "filesystem" ||
    s === "github" ||
    s === "playwright" ||
    s === "e2b" ||
    s === "e2b_sandbox" ||
    s === "boby_local" ||
    s === "perplexity" ||
    s === "higgsfield" ||
    s === "browser_agent" ||
    s === "browser_extension"
  );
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
    const result = await callTool({
      server: b.server,
      tool: b.tool,
      args: b.args ?? {},
      conversationId: b.conversationId,
    });
    return reply.code(result.status).send(result.body);
  });
}
