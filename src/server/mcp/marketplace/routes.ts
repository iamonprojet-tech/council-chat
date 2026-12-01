// PR-v097 D — Routes /api/mcp/marketplace/* pour 1-clic install depuis snapshot.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { listSnapshotEntries, findSnapshotEntry } from "./snapshot.ts";
import { installFromSnapshot } from "./install.ts";
import { getSetting } from "../../db.ts";
import { searchRegistry } from "./registry_search.ts";
import type { GuardDeps } from "../external/guarded_fetch.ts";
import { mcpExternalDisabledError, mcpExternalRoutesEnabled } from "../external/kill_switch.ts";

function isMarketplaceEnabled(): boolean {
  const s = getSetting("mcp.marketplace.enabled");
  if (s === null) return true;
  return s === "1" || s === "true";
}

export function registerMcpMarketplaceRoutes(app: FastifyInstance, deps: GuardDeps & { base?: string } = {}): void {
  // Recherche dans l'annuaire public (interrogé par le serveur, jamais par la page).
  app.get("/api/mcp/marketplace/registry", async (req: FastifyRequest, reply: FastifyReply) => {
    if (!isMarketplaceEnabled()) return reply.code(503).send({ ok: false, error: "mcp marketplace désactivé" });
    const { q, cursor } = (req.query ?? {}) as { q?: unknown; cursor?: unknown };
    const query = typeof q === "string" ? q.trim() : "";
    if (query.length < 2 || query.length > 80 || (cursor !== undefined && (typeof cursor !== "string" || cursor.length > 300))) {
      return reply.code(400).send({ ok: false, error: "recherche de 2 à 80 caractères requise" });
    }
    return reply.send(await searchRegistry(query, cursor as string | undefined, deps));
  });

  // Liste des entries du snapshot (catalogue curated mai 2026).
  app.get("/api/mcp/marketplace", async (_req: FastifyRequest, reply: FastifyReply) => {
    if (!isMarketplaceEnabled()) {
      return reply.code(503).send({ ok: false, error: "mcp marketplace désactivé" });
    }
    const entries = listSnapshotEntries().map((e) => ({
      id: e.id,
      name: e.name,
      description: e.description,
      category: e.category,
      transport: e.transport,
      required_args: e.required_args,
      tools_preview: e.tools_preview,
      source_url: e.source_url,
      curated_version: e.curated_version,
      requires_auth: e.requires_auth,
    }));
    return reply.send({ ok: true, entries, count: entries.length });
  });

  // Detail d'une entry.
  app.get("/api/mcp/marketplace/:id", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const entry = findSnapshotEntry(id);
    if (!entry) return reply.code(404).send({ ok: false, error: "entry inconnue" });
    return reply.send({ ok: true, entry });
  });

  // 1-clic install : Bibi colle ses args (clé API, path, etc.), boby fait le reste.
  app.post(
    "/api/mcp/marketplace/install/:id",
    async (req: FastifyRequest, reply: FastifyReply) => {
      if (!isMarketplaceEnabled()) {
        return reply.code(503).send({ ok: false, error: "mcp marketplace désactivé" });
      }
      if (!mcpExternalRoutesEnabled()) {
        return reply.code(403).send({ ok: false, error: mcpExternalDisabledError() });
      }
      const id = (req.params as { id?: string }).id ?? "";
      const body = (req.body ?? {}) as { args?: Record<string, string> };
      if (!body.args || typeof body.args !== "object") {
        return reply.code(400).send({ ok: false, error: "args (object) requis" });
      }
      const result = await installFromSnapshot({ entry_id: id, args: body.args });
      if (!result.ok) {
        return reply.code(400).send(result);
      }
      return reply.code(201).send(result);
    },
  );
}
