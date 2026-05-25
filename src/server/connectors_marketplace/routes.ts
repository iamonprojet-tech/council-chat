import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { MARKETPLACE } from "./catalog.ts";
import { listAll as listAllTools } from "../mcp/gateway/tools_registry.ts";
import { listMcpExternalServers, upsertMcpExternalServer } from "../mcp/external/registry_table.ts";
import { listCredentialsForUser, storeCredential } from "../mcp/gateway/credentials.ts";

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
      if (entry.status_already_native) {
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

        upsertMcpExternalServer({
          id: entry.id,
          name: entry.name,
          transport: entry.mcp_transport || "http",
          endpoint: mcpUrl,
          install_status: "ready"
        });
        return reply.send({ ok: true, message: "MCP server installed" });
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
