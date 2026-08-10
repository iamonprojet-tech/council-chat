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

// POST /api/mcp/servers :
//   - mcp.external.routes.enabled (default true) : kill switch global
//   - stdio : refus inconditionnel tant qu'un transport sandboxé n'existe pas.
function settingBool(key: string, def: boolean): boolean {
  const s = getSetting(key);
  if (s === null) return def;
  return s === "1" || s === "true";
}

function isAddAllowed(transport: "http" | "stdio"): { ok: boolean; error?: string } {
  if (!settingBool("mcp.external.routes.enabled", true)) {
    return { ok: false, error: "mcp.external.routes.enabled=false (kill switch global)" };
  }
  if (transport === "stdio") {
    return {
      ok: false,
      error: "transport=stdio désactivé : exécution hôte interdite, sandbox MCP requise",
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
    // Kill switch + refus stdio fail-closed.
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
      setMcpExternalServerStatus(server.id, "failed", {
        touchLastSeen: true,
        lastError: String((err as Error).message ?? "").slice(0, 500),
      });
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
        // Un succès efface la cause d'échec précédente (P1 #24).
        lastError: null,
      });
    } else {
      // On CONSERVE la cause : un connecteur « FAILED » sans explication ne
      // laissait aucune prise pour le réparer (audit ticket unique
      // 2026-08-10, P1 #24). Le statut n'est pas dégradé ici — seul le test
      // a échoué, l'enregistrement reste ce qu'il était.
      setMcpExternalServerStatus(server.id, server.install_status as MCPExternalInstallStatus, {
        touchLastSeen: false,
        lastError: String(result.error ?? "échec du test, sans détail").slice(0, 500),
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

/**
 * Budget total du health-check, connexion + list_tools comprises. Court
 * VOLONTAIREMENT : le défaut client (30 s par requête, donc ~60 s cumulés)
 * dépassait le délai des proxies devant boby (Cloudflare) et l'appel mourait
 * en 502 sans jamais rendre de verdict — audit UI 2026-08-10, P0 #5.
 */
export const TEST_BUDGET_MS = Number(process.env.BOBY_MCP_TEST_TIMEOUT_MS || 8_000);

/**
 * Borne le TOTAL d'une sonde, pas chaque requête. Le timeout par requête du
 * client (30 s) laissait `connect()` puis `list_tools()` cumuler ~60 s : la
 * réponse arrivait après le délai des proxies devant boby et l'UI ne voyait
 * qu'un 502 sans verdict.
 */
export async function runWithBudget<T>(work: () => Promise<T>, budgetMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const budget = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`health-check dépassé après ${budgetMs} ms`)),
      budgetMs,
    );
  });
  try {
    return await Promise.race([work(), budget]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface McpTestResult {
  ok: boolean;
  server_id: `mcp:${string}`;
  tools_count?: number;
  error?: string;
  elapsed_ms: number;
  timed_out?: boolean;
}

async function testServer(
  server: MCPExternalServerRow,
  budgetMs: number = TEST_BUDGET_MS,
): Promise<McpTestResult> {
  const startedAt = Date.now();
  const client = new MCPExternalClient({
    transport: server.transport,
    endpoint: server.endpoint,
    authToken: decryptMcpExternalAuthToken(server),
    timeoutMs: budgetMs,
  });
  try {
    const tools_count = await runWithBudget(async () => {
      const conn = await client.connect();
      if (!conn.ok) throw new Error(conn.error ?? "connect failed");
      return (await client.list_tools()).length;
    }, budgetMs);
    return {
      ok: true,
      server_id: `mcp:${server.id}`,
      tools_count,
      elapsed_ms: Date.now() - startedAt,
    };
  } catch (err) {
    const message = (err as Error).message;
    return {
      ok: false,
      server_id: `mcp:${server.id}`,
      error: message,
      elapsed_ms: Date.now() - startedAt,
      timed_out: /dépassé|timed out/i.test(message),
    };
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
