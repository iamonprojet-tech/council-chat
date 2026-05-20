// Routes HTTP MCP — branchement runtime des outils web (Phase 2.2 runtime).
//
// Toutes les routes sont protégées par le hook auth global (session
// cookie obligatoire) défini dans src/server/index.ts §200.
//
// Pipeline pour POST /api/mcp/call :
//   1. Lookup server + tool dans le registry
//   2. Récupère la policy chat système (CHAT_MCP_*)
//   3. invokeMCPTool() applique : check budget, sanitize, audit
//   4. Retourne le résultat sanitisé
//
// Sécurité :
//   - Pas de body arbitraire libre — params validés contre le schéma
//     de l'outil (best-effort via type check)
//   - Le projectId est FIXÉ à "__chat-system__" — pas d'override par
//     le caller (sinon bypass policy projet)
//   - Audit obligatoire de chaque appel

import type { FastifyInstance } from "fastify";
import { getMCPServer, listMCPServers } from "./registry.ts";
import { invokeMCPTool } from "./security.ts";
import { getChatSystemPolicy } from "./chat_policy.ts";

interface CallBody {
  serverId?: unknown;
  toolName?: unknown;
  params?: unknown;
  /** Coût pré-calculé optionnel — utile pour Perplexity. */
  estimatedCostUsd?: unknown;
}

export function registerMCPRoutes(app: FastifyInstance): void {
  /** Liste les serveurs MCP enregistrés (avec leur santé). */
  app.get("/api/mcp/servers", async () => {
    const servers = await Promise.all(
      listMCPServers().map(async (s) => {
        const health = await s.healthCheck().catch((err) => ({
          ok: false,
          detail: `healthCheck a échoué : ${String(err)}`,
        }));
        return {
          id: s.id,
          displayName: s.displayName,
          description: s.description,
          tools: s.listTools().map((t) => ({
            name: t.name,
            description: t.description,
            category: t.category,
            risk: t.risk,
            defaultDisabled: t.defaultDisabled ?? false,
          })),
          health,
        };
      }),
    );
    return { servers };
  });

  /** Liste plate de tous les outils ("serverId:toolName") — utile UI. */
  app.get("/api/mcp/tools", async () => {
    const tools = listMCPServers().flatMap((s) =>
      s.listTools().map((t) => ({
        fullName: `${s.id}:${t.name}`,
        serverId: s.id,
        toolName: t.name,
        description: t.description,
        category: t.category,
        risk: t.risk,
        defaultDisabled: t.defaultDisabled ?? false,
      })),
    );
    return { tools };
  });

  /** Policy chat système actuelle — utile pour Settings. */
  app.get("/api/mcp/policy", async () => {
    return { policy: getChatSystemPolicy() };
  });

  /**
   * Appelle un outil MCP. Pipeline complet (check → call → sanitize → audit).
   * Le projectId est FIGÉ à la policy système chat — pas d'override.
   */
  app.post<{ Body: CallBody }>("/api/mcp/call", async (req, reply) => {
    const body = (req.body ?? {}) as CallBody;
    if (typeof body.serverId !== "string" || typeof body.toolName !== "string") {
      return reply.code(400).send({ error: "serverId et toolName requis" });
    }
    const server = getMCPServer(body.serverId);
    if (!server) {
      return reply.code(404).send({
        error: `MCP server inconnu : ${body.serverId}`,
      });
    }
    const tool = server.listTools().find((t) => t.name === body.toolName);
    if (!tool) {
      return reply.code(404).send({
        error: `Outil inconnu : ${body.serverId}:${body.toolName}`,
      });
    }

    const params: Record<string, unknown> =
      body.params && typeof body.params === "object"
        ? (body.params as Record<string, unknown>)
        : {};
    const estimatedCostUsd =
      typeof body.estimatedCostUsd === "number" && body.estimatedCostUsd >= 0
        ? body.estimatedCostUsd
        : undefined;

    const policy = getChatSystemPolicy();
    const result = await invokeMCPTool(
      server,
      {
        projectId: policy.projectId,
        serverId: body.serverId,
        toolName: body.toolName,
        callerAgent: "chat-ui",
        policy,
        tool,
        estimatedCostUsd,
      },
      params,
    );
    return result;
  });
}
