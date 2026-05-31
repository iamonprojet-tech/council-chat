import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { MCPExternalClient } from "./client.ts";
import { discoverTools } from "./discovery.ts";
import { assertPublicHttpUrl } from "./ssrf_guard.ts";
import { getSetting } from "../../db.ts";
import {
  decryptMcpExternalAuthToken,
  deleteMcpExternalServer,
  getMcpExternalServer,
  listMcpExternalServers,
  publicMcpExternalServer,
  setMcpExternalServerStatus,
  upsertMcpExternalServer,
  type MCPExternalInstallStatus,
  type MCPExternalServerRow,
} from "./registry_table.ts";

// Fix audit final agy : POST /api/mcp/servers permet d'enregistrer un MCP
// server stdio qui se lance immédiatement via spawn → vecteur RCE si la
// route est exposée sans auth. Gates :
//   - mcp.external.routes.enabled (default true) : kill switch global
//   - mcp.external.add_stdio_enabled (default FALSE) : enregistrement
//     stdio doit être opt-in explicite par Bibi (vu qu'il accepte une
//     commande arbitraire à spawn).
function settingBool(key: string, def: boolean): boolean {
  const s = getSetting(key);
  if (s === null) return def;
  return s === "1" || s === "true";
}

function isAddAllowed(transport: "http" | "stdio"): { ok: boolean; error?: string } {
  if (!settingBool("mcp.external.routes.enabled", true)) {
    return { ok: false, error: "mcp.external.routes.enabled=false (kill switch global)" };
  }
  if (transport === "stdio" && !settingBool("mcp.external.add_stdio_enabled", false)) {
    return {
      ok: false,
      error:
        "transport=stdio désactivé par défaut (vecteur RCE). Active explicitement avec setting mcp.external.add_stdio_enabled=1.",
    };
  }
  return { ok: true };
}

interface CreateServerBody {
  name?: unknown;
  transport?: unknown;
  endpoint?: unknown;
  auth_token?: unknown;
}

export function registerMcpExternalRoutes(app: FastifyInstance): void {
  const listHandler = async (_req: FastifyRequest, reply: FastifyReply) => {
    return reply.send({
      ok: true,
      servers: listMcpExternalServers().map(publicMcpExternalServer),
    });
  };

  if (!hasRoute(app, "GET", "/api/mcp/servers")) {
    app.get("/api/mcp/servers", listHandler);
  } else {
    app.addHook("preHandler", async (req, reply) => {
      const path = req.url.split("?", 1)[0];
      if (req.method === "GET" && path === "/api/mcp/servers") {
        await listHandler(req, reply);
        return reply;
      }
      return undefined;
    });
  }
  app.get("/api/mcp/external/servers", listHandler);

  app.post("/api/mcp/servers", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as CreateServerBody;
    if (typeof b.name !== "string" || b.name.trim().length === 0) {
      return reply.code(400).send({ ok: false, error: "name requis" });
    }
    if (b.transport !== "http" && b.transport !== "stdio") {
      return reply.code(400).send({ ok: false, error: "transport invalide" });
    }
    if (typeof b.endpoint !== "string" || b.endpoint.trim().length === 0) {
      return reply.code(400).send({ ok: false, error: "endpoint requis" });
    }
    // Fix audit final agy : kill switch + stdio opt-in.
    const gate = isAddAllowed(b.transport);
    if (!gate.ok) return reply.code(403).send({ ok: false, error: gate.error });
    // Garde SSRF (audit 31-mai) : refuse de stocker un endpoint HTTP interne
    // (loopback/privé/link-local/IMDS/mesh). Re-vérifié au connect (autoritatif).
    if (b.transport === "http") {
      try {
        await assertPublicHttpUrl(b.endpoint);
      } catch (err) {
        return reply.code(400).send({ ok: false, error: (err as Error).message });
      }
    }
    const authToken = typeof b.auth_token === "string" && b.auth_token.length > 0
      ? b.auth_token
      : null;
    let server: MCPExternalServerRow;
    try {
      server = upsertMcpExternalServer({
        name: b.name,
        transport: b.transport,
        endpoint: b.endpoint,
        auth_token: authToken,
        install_status: "pending",
      });
    } catch (err) {
      return reply.code(400).send({ ok: false, error: (err as Error).message });
    }

    try {
      const discovery = await discoverTools(server.id);
      const saved = getMcpExternalServer(server.id) ?? server;
      return reply.code(201).send({
        ok: true,
        server: publicMcpExternalServer(saved),
        discovery,
      });
    } catch (err) {
      setMcpExternalServerStatus(server.id, "failed", { touchLastSeen: true });
      const saved = getMcpExternalServer(server.id) ?? server;
      return reply.code(502).send({
        ok: false,
        error: (err as Error).message,
        server: publicMcpExternalServer(saved),
      });
    }
  });

  app.post(
    "/api/mcp/servers/:id/refresh-tools",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const id = paramId(req);
      if (!id) return reply.code(400).send({ ok: false, error: "id requis" });
      try {
        const discovery = await discoverTools(id);
        const server = getMcpExternalServer(id);
        return reply.send({
          ok: true,
          server: server ? publicMcpExternalServer(server) : null,
          discovery,
        });
      } catch (err) {
        return reply.code(502).send({ ok: false, error: (err as Error).message });
      }
    },
  );

  app.post("/api/mcp/servers/:id/test", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = paramId(req);
    if (!id) return reply.code(400).send({ ok: false, error: "id requis" });
    const server = getMcpExternalServer(id);
    if (!server) return reply.code(404).send({ ok: false, error: "server not found" });
    if (server.install_status === "disabled") {
      return reply.code(400).send({ ok: false, error: "server disabled" });
    }
    const result = await testServer(server);
    if (result.ok) {
      setMcpExternalServerStatus(server.id, server.install_status as MCPExternalInstallStatus, {
        tools_count: result.tools_count,
        touchLastSeen: true,
      });
    }
    return reply.code(result.ok ? 200 : 502).send(result);
  });

  app.delete("/api/mcp/servers/:id", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = paramId(req);
    if (!id) return reply.code(400).send({ ok: false, error: "id requis" });
    const deleted = deleteMcpExternalServer(id);
    return reply.code(deleted ? 200 : 404).send({ ok: deleted });
  });
}

async function testServer(server: MCPExternalServerRow): Promise<{
  ok: boolean;
  server_id: `mcp:${string}`;
  tools_count?: number;
  error?: string;
}> {
  const client = new MCPExternalClient({
    transport: server.transport,
    endpoint: server.endpoint,
    authToken: decryptMcpExternalAuthToken(server),
  });
  try {
    const conn = await client.connect();
    if (!conn.ok) {
      return { ok: false, server_id: `mcp:${server.id}`, error: conn.error ?? "connect failed" };
    }
    const tools = await client.list_tools();
    return { ok: true, server_id: `mcp:${server.id}`, tools_count: tools.length };
  } catch (err) {
    return { ok: false, server_id: `mcp:${server.id}`, error: (err as Error).message };
  } finally {
    await client.close();
  }
}

function paramId(req: FastifyRequest): string | null {
  const id = (req.params as { id?: unknown }).id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

function hasRoute(app: FastifyInstance, method: string, url: string): boolean {
  const maybe = app as FastifyInstance & {
    hasRoute?: (opts: { method: string; url: string }) => boolean;
  };
  return typeof maybe.hasRoute === "function" ? maybe.hasRoute({ method, url }) : false;
}
