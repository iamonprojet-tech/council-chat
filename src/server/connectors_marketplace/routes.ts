import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { MARKETPLACE } from "./catalog.ts";
import { listAll as listAllTools } from "../mcp/gateway/tools_registry.ts";
import { listMcpExternalServers, upsertMcpExternalServer, setMcpExternalServerStatus } from "../mcp/external/registry_table.ts";
import { discoverTools } from "../mcp/external/discovery.ts";
import { listCredentialsForUser, storeCredential } from "../mcp/gateway/credentials.ts";
import { getSetting } from "../db.ts";

// Fix cross-audit Codex : marketplace contournait le gate stdio v0.96 et
// marquait install_status="ready" sans discovery. Helpers ré-injectés ici.
function settingBool(key: string, def: boolean): boolean {
  const s = getSetting(key);
  if (s === null) return def;
  return s === "1" || s === "true";
}

// Helper to get userId from request
function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  return "bibi";
}

export function registerMarketplaceRoutes(app: FastifyInstance): void {
  app.get("/api/connectors/marketplace", async (req: FastifyRequest, reply: FastifyReply) => {
    const userId = userIdFromReq(req);
    const [allTools, mcpServers, credentials] = await Promise.all([
      listAllTools(),
      listMcpExternalServers(),
      listCredentialsForUser(userId)
    ]);

    const marketplaceWithStatus = MARKETPLACE.map(entry => {
      // Check if installed via tools_registry
      const tools = allTools.filter(t => t.server_id === entry.id || t.tool_id.startsWith(entry.id + "."));
      const isInstalled = tools.some(t => t.install_status === "ready");
      
      // Check if MCP server exists
      const mcpServer = mcpServers.find(s => s.id === entry.id || s.name.toLowerCase() === entry.name.toLowerCase());
      const mcpStatus = mcpServer?.install_status || "not_installed";

      // Check if credentials exist
      const hasCreds = credentials.some(c => c.service_name === entry.id);

      let status: "ready" | "pending" | "not_installed" | "disabled" = "not_installed";
      if (entry.coming_soon) {
        status = "disabled";
      } else if (entry.status_already_native) {
        status = "ready";
      } else if (isInstalled || mcpStatus === "ready" || (entry.auth_type === "api_key" && hasCreds)) {
        status = "ready";
      } else if (mcpStatus === "pending") {
        status = "pending";
      }

      return {
        ...entry,
        status,
        installed_mcp_id: mcpServer?.id
      };
    });

    return reply.send({ ok: true, marketplace: marketplaceWithStatus });
  });

  app.post("/api/connectors/marketplace/install/:id", async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const entry = MARKETPLACE.find(e => e.id === id);
    if (!entry) return reply.code(404).send({ ok: false, error: "Connector not found" });

    if (entry.coming_soon) {
      return reply.code(409).send({
        ok: false,
        error: "coming_soon",
        message: entry.notes || "Connecteur pas encore wired. Reviens plus tard.",
      });
    }

    const userId = userIdFromReq(req);
    const body = (req.body ?? {}) as { api_key?: string; mcp_url?: string };

    try {
      if (entry.auth_type === "api_key" && body.api_key) {
        storeCredential({
          user_id: userId,
          service_name: entry.id,
          field_name: "api_key",
          value: body.api_key
        });
        return reply.send({ ok: true, message: "Credentials saved" });
      }

      if (entry.auth_type === "mcp_url") {
        const mcpUrl = body.mcp_url || entry.mcp_url;
        if (!mcpUrl) return reply.code(400).send({ ok: false, error: "MCP URL required" });

        const transport = entry.mcp_transport || "http";

        // Fix cross-audit Codex : 1) gate stdio opt-in v0.96 réutilisé,
        // 2) install_status="pending" puis discovery → tools réellement enregistrés,
        // 3) status passé à "ready" seulement après discovery réussie.
        if (transport === "stdio" && !settingBool("mcp.external.add_stdio_enabled", false)) {
          return reply.code(403).send({
            ok: false,
            error:
              "transport=stdio désactivé par défaut (RCE gate v0.96). Active mcp.external.add_stdio_enabled=1.",
          });
        }
        if (!settingBool("mcp.external.routes.enabled", true)) {
          return reply.code(503).send({ ok: false, error: "mcp.external.routes.enabled=false" });
        }

        const server = upsertMcpExternalServer({
          id: entry.id,
          name: entry.name,
          transport,
          endpoint: mcpUrl,
          install_status: "pending",
        });
        try {
          const discovery = await discoverTools(server.id as `mcp:${string}`);
          return reply.send({
            ok: true,
            message: "MCP server installed",
            tools_installed: discovery.tools_count,
          });
        } catch (err) {
          setMcpExternalServerStatus(server.id as `mcp:${string}`, "failed", { touchLastSeen: true });
          return reply.code(502).send({
            ok: false,
            error: `discovery failed: ${(err as Error).message}`,
            server_id: server.id,
          });
        }
      }

      return reply.send({ ok: true, message: "No action required for this connector type" });
    } catch (err) {
      return reply.code(500).send({ ok: false, error: (err as Error).message });
    }
  });

  app.get("/api/connectors/marketplace/:id/status", async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const entry = MARKETPLACE.find(e => e.id === id);
    if (!entry) return reply.code(404).send({ ok: false, error: "Connector not found" });
    return reply.send({ ok: true, connector: entry });
  });
}
