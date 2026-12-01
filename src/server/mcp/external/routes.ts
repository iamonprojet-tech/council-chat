import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { MCPExternalClient } from "./client.ts";
import { discoverTools, rawToolNameFromRegistryId, reconcileDiscoveredTools } from "./discovery.ts";
import { listAll } from "../gateway/tools_registry.ts";
import { assertPublicHttpUrl } from "./ssrf_guard.ts";
import { mcpExternalDisabledError, mcpExternalRoutesEnabled } from "./kill_switch.ts";
import { isExternalMcpCallable } from "./callable.ts";
import { resolveMcpExternalToken } from "./oauth_link.ts";
import { canonicalResource, forgetOAuthSecret, handleCallback, MCP_OAUTH_CALLBACK_PATH, probeAuth, startConnect } from "./oauth_flow.ts";
import type { GuardDeps } from "./guarded_fetch.ts";
import {
  assertSecureMcpExternalAuthTransport,
  assertSecureMcpExternalServerAuthTransport,
  deleteMcpExternalServer,
  deleteMcpExternalServerTools,
  getMcpExternalServer,
  listMcpExternalServers,
  publicMcpExternalServer,
  setMcpExternalServerStatus,
  toMcpExternalServerId,
  upsertMcpExternalServer,
  type MCPExternalServerPublic,
  type MCPExternalServerRow,
} from "./registry_table.ts";

export function installStatusAfterProbe(ok: boolean, toolsCount?: number): "ready" | "failed" | "pending" {
  if (!ok) return "failed";
  if (!toolsCount || toolsCount < 1) return "pending";
  return "ready";
}

function publicServerWithTools(server: MCPExternalServerRow): MCPExternalServerPublic & {
  tools: Array<{ name: string; description?: string }>;
} {
  const serverId = toMcpExternalServerId(server.id);
  const runtimeReady = isExternalMcpCallable(server);
  const tools = runtimeReady ? listAll()
    .filter((e) => e.server_id === serverId && e.install_status === "ready")
    .map((e) => ({
      name: rawToolNameFromRegistryId(serverId, e.tool_id),
      description: e.description,
    })) : [];
  const publicServer = publicMcpExternalServer(server);
  return {
    ...publicServer,
    install_status: publicServer.install_status === "ready" && !runtimeReady
      ? "pending"
      : publicServer.install_status,
    tools_count: runtimeReady ? tools.length : 0,
    runtime_ready: runtimeReady,
    tools,
  };
}

// Admin : /api/mcp/external/servers (GET list exclusif).
// Mutations aussi exposées sous /api/mcp/servers/* (compat, pas le GET).
// POST :
//   - mcp.external.routes.enabled (default true) : kill switch global
//   - stdio : refus inconditionnel tant qu'un transport sandboxé n'existe pas.
function isAddAllowed(transport: "http" | "stdio"): { ok: boolean; error?: string } {
  if (!mcpExternalRoutesEnabled()) {
    return { ok: false, error: mcpExternalDisabledError() };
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

/** Retour local du navigateur après la page de connexion : adresse bâtie sur l'hôte et le port réels. */
function loopbackRedirect(req: FastifyRequest): string | null {
  try {
    const u = new URL(`http://${req.headers.host ?? ""}`);
    return (u.hostname === "127.0.0.1" || u.hostname === "localhost") && u.port ? `http://127.0.0.1:${u.port}${MCP_OAUTH_CALLBACK_PATH}` : null;
  } catch {
    return null;
  }
}

const sameService = (a: string, b: string): boolean => {
  try { return canonicalResource(a) === canonicalResource(b); } catch { return a === b; }
};

/**
 * Un service ne s'ajoute qu'une fois : renvoie le message de refus s'il est déjà là et utilisable ;
 * les restes d'essais ratés (en attente / en échec) à la même adresse sont retirés pour repartir propre.
 */
function claimEndpoint(endpoint: string): string | null {
  const same = listMcpExternalServers().filter((s) => s.transport === "http" && sameService(s.endpoint, endpoint));
  if (same.some((s) => s.install_status !== "pending" && s.install_status !== "failed")) return "Ce service est déjà ajouté.";
  for (const s of same) { deleteMcpExternalServer(s.id); forgetOAuthSecret(s.id); }
  return null;
}

const callbackPage = (ok: boolean): string =>
  `<!doctype html><html lang="fr"><meta charset="utf-8"><title>Boby</title><body style="font-family:system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>${
    ok ? "Connexion réussie" : "Connexion impossible"
  }</h1><p>${ok ? "Vous pouvez fermer cet onglet et revenir sur Boby." : "Le lien a expiré ou la connexion a été refusée. Revenez sur Boby et recommencez."}</p></body></html>`;

// `deps` : injection RÉSERVÉE aux tests (faux serveur local) ; jamais passée en production.
export function registerMcpExternalRoutes(app: FastifyInstance, deps: GuardDeps = {}): void {
  const listHandler = async (_req: FastifyRequest, reply: FastifyReply) => {
    return reply.send({
      ok: true,
      servers: listMcpExternalServers().map(publicServerWithTools),
    });
  };

  app.get("/api/mcp/external/servers", listHandler);

  const addHandler = async (req: FastifyRequest, reply: FastifyReply) => {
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
    const authToken = typeof b.auth_token === "string" && b.auth_token.trim().length > 0
      ? b.auth_token.trim()
      : null;
    // Refus purement local AVANT résolution DNS/discovery : aucun secret ne
    // peut être envoyé ni même stocké pour un endpoint HTTP en clair.
    try {
      assertSecureMcpExternalAuthTransport({
        id: "manual",
        transport: b.transport,
        endpoint: b.endpoint,
        hasStaticAuth: Boolean(authToken),
      });
    } catch (err) {
      return reply.code(400).send({ ok: false, error: (err as Error).message });
    }
    // Garde SSRF (audit 31-mai) : refuse de stocker un endpoint HTTP interne
    // (loopback/privé/link-local/IMDS/mesh). Re-vérifié au connect (autoritatif).
    if (b.transport === "http") {
      try {
        await assertPublicHttpUrl(b.endpoint);
      } catch (err) {
        return reply.code(400).send({ ok: false, error: (err as Error).message });
      }
    }
    if (b.transport === "http") {
      const dup = claimEndpoint(b.endpoint);
      if (dup) return reply.code(409).send({ ok: false, error: dup });
    }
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
        server: publicServerWithTools(saved),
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
        server: publicServerWithTools(saved),
      });
    }
  };

  const refreshHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!mcpExternalRoutesEnabled()) {
      return reply.code(403).send({ ok: false, error: mcpExternalDisabledError() });
    }
    const id = paramId(req);
    if (!id) return reply.code(400).send({ ok: false, error: "id requis" });
    const current = getMcpExternalServer(id);
    if (!current) {
      return reply.code(404).send({ ok: false, error: "server not found", server: null });
    }
    if (current.install_status === "disabled") {
      return reply.code(400).send({ ok: false, error: "server disabled" });
    }
    const result = await testServer(current);
    if (result.ok) {
      const server = getMcpExternalServer(id);
      return reply.send({
        ok: true,
        server: server ? publicServerWithTools(server) : null,
        discovery: result.discovery,
        elapsed_ms: result.elapsed_ms,
      });
    }
    {
      const message = String(result.error ?? "échec du test, sans détail").slice(0, 500);
      deleteMcpExternalServerTools(id);
      setMcpExternalServerStatus(id, "failed", { touchLastSeen: false, lastError: message });
      const server = getMcpExternalServer(id);
      return reply.code(502).send({
        ...result,
        server: server ? publicServerWithTools(server) : null,
      });
    }
  };

  const testHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!mcpExternalRoutesEnabled()) {
      return reply.code(403).send({ ok: false, error: mcpExternalDisabledError() });
    }
    const id = paramId(req);
    if (!id) return reply.code(400).send({ ok: false, error: "id requis" });
    const server = getMcpExternalServer(id);
    if (!server) return reply.code(404).send({ ok: false, error: "server not found" });
    if (server.install_status === "disabled") {
      return reply.code(400).send({ ok: false, error: "server disabled" });
    }
    const result = await testServer(server);
    if (!result.ok) {
      deleteMcpExternalServerTools(server.id);
      setMcpExternalServerStatus(server.id, "failed", {
        tools_count: 0,
        touchLastSeen: false,
        lastError: String(result.error ?? "échec du test, sans détail").slice(0, 500),
      });
    }
    return reply.code(result.ok ? 200 : 502).send(result);
  };

  const deleteHandler = async (req: FastifyRequest, reply: FastifyReply) => {
    const id = paramId(req);
    if (!id) return reply.code(400).send({ ok: false, error: "id requis" });
    const deleted = deleteMcpExternalServer(id);
    forgetOAuthSecret(id);
    return reply.code(deleted ? 200 : 404).send({ ok: deleted });
  };

  app.post("/api/mcp/external/probe", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!mcpExternalRoutesEnabled()) return reply.code(403).send({ ok: false, error: mcpExternalDisabledError() });
    const endpoint = (req.body as { endpoint?: unknown } | null)?.endpoint;
    if (typeof endpoint !== "string" || endpoint.length > 2048) return reply.code(400).send({ ok: false, error: "endpoint requis" });
    const { mode, error } = await probeAuth(endpoint.trim(), deps);
    return reply.send({ ok: true, mode, error });
  });

  // Connexion par page d'autorisation : crée la ligne « en attente », renvoie la page à ouvrir.
  app.post("/api/mcp/external/servers/connect", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!mcpExternalRoutesEnabled()) return reply.code(403).send({ ok: false, error: mcpExternalDisabledError() });
    const b = (req.body ?? {}) as { name?: unknown; endpoint?: unknown };
    if (typeof b.name !== "string" || !b.name.trim() || typeof b.endpoint !== "string" || !b.endpoint.trim()) {
      return reply.code(400).send({ ok: false, error: "nom et adresse requis" });
    }
    const redirectUri = loopbackRedirect(req);
    if (!redirectUri) {
      return reply.code(400).send({ ok: false, error: "La connexion se fait depuis Boby ouvert sur ce Mac (adresse locale)." });
    }
    try {
      const endpoint = b.endpoint.trim();
      const dup = claimEndpoint(endpoint);
      if (dup) return reply.code(409).send({ ok: false, error: dup });
      const server = upsertMcpExternalServer({ name: b.name, transport: "http", endpoint, auth_token: null, install_status: "pending" });
      try {
        const { authorize_url } = await startConnect(server.id, endpoint, redirectUri, deps);
        return reply.code(201).send({ ok: true, server_id: server.id, authorize_url });
      } catch (err) {
        deleteMcpExternalServer(server.id);
        throw err;
      }
    } catch (err) {
      return reply.code(400).send({ ok: false, error: (err as Error).message });
    }
  });

  app.get(MCP_OAUTH_CALLBACK_PATH, async (req: FastifyRequest, reply: FastifyReply) => {
    const result = await handleCallback((req.query ?? {}) as Record<string, unknown>, req.headers.host, deps);
    if (result.ok) {
      // Découverte des outils : le résultat (prêt / échec) se lit ensuite dans la liste des services.
      if (!getMcpExternalServer(result.serverId!)) { forgetOAuthSecret(result.serverId!); return reply.code(400).header("cache-control", "no-store").type("text/html; charset=utf-8").send(callbackPage(false)); }
      await discoverTools(result.serverId!, { allowInternalEndpoint: deps.allowInternal }).catch(() => undefined);
    } else if (result.serverId && getMcpExternalServer(result.serverId)?.install_status === "pending") {
      // Refus, lien expiré ou échange raté : pas de service fantôme « en attente ».
      deleteMcpExternalServer(result.serverId);
      forgetOAuthSecret(result.serverId);
    }
    return reply.code(result.ok ? 200 : 400).header("cache-control", "no-store").type("text/html; charset=utf-8").send(callbackPage(result.ok));
  });

  app.post("/api/mcp/external/servers", addHandler);
  app.post("/api/mcp/external/servers/:id/refresh-tools", refreshHandler);
  app.post("/api/mcp/external/servers/:id/test", testHandler);
  app.delete("/api/mcp/external/servers/:id", deleteHandler);
  app.post("/api/mcp/servers", addHandler);
  app.post("/api/mcp/servers/:id/refresh-tools", refreshHandler);
  app.post("/api/mcp/servers/:id/test", testHandler);
  app.delete("/api/mcp/servers/:id", deleteHandler);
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

/**
 * N'autorise une mutation qu'après la victoire de la sonde sur le budget.
 * Une promesse réseau qui se résout tard après un timeout ne peut donc plus
 * réconcilier l'inventaire ni repasser le serveur READY en arrière-plan.
 */
export async function runWithBudgetThenCommit<T, R>(
  work: () => Promise<T>,
  commit: (value: T) => R,
  budgetMs: number,
): Promise<R> {
  const value = await runWithBudget(work, budgetMs);
  return commit(value);
}

export interface McpTestResult {
  ok: boolean;
  server_id: `mcp:${string}`;
  tools_count?: number;
  error?: string;
  elapsed_ms: number;
  timed_out?: boolean;
  discovery?: ReturnType<typeof reconcileDiscoveredTools>;
}

async function testServer(
  server: MCPExternalServerRow,
  budgetMs: number = TEST_BUDGET_MS,
): Promise<McpTestResult> {
  const startedAt = Date.now();
  let authToken: string | null;
  try {
    assertSecureMcpExternalServerAuthTransport(server);
    authToken = await runWithBudget(
      () => resolveMcpExternalToken(server),
      budgetMs,
    );
  } catch (err) {
    const message = (err as Error).message;
    return {
      ok: false,
      server_id: `mcp:${server.id}`,
      error: message,
      elapsed_ms: Date.now() - startedAt,
      timed_out: /dépassé|timed out/i.test(message),
    };
  }
  const remainingBudgetMs = budgetMs - (Date.now() - startedAt);
  if (remainingBudgetMs <= 0) {
    return {
      ok: false,
      server_id: `mcp:${server.id}`,
      error: `health-check dépassé après ${budgetMs} ms`,
      elapsed_ms: Date.now() - startedAt,
      timed_out: true,
    };
  }
  const client = new MCPExternalClient({
    transport: server.transport,
    endpoint: server.endpoint,
    authToken,
    timeoutMs: remainingBudgetMs,
  });
  try {
    const discovery = await runWithBudgetThenCommit(async () => {
      const conn = await client.connect();
      if (!conn.ok) throw new Error(conn.error ?? "connect failed");
      return client.list_tools();
    }, (tools) => reconcileDiscoveredTools(server.id, tools), remainingBudgetMs);
    return {
      ok: true,
      server_id: `mcp:${server.id}`,
      tools_count: discovery.tools_count,
      discovery,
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
