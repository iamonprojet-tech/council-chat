// Spec 019 PR 1 — lecture du catalogue d'outils fusionné, sous la gate
// `tools.catalog.enabled` (OFF par défaut). Aucune connexion ni écriture d'outil ici.

import type { FastifyInstance } from "fastify";
import { getSetting, insertAuditEvent, setSetting } from "../db.ts";
import { catalogueFusionne, type VueOutil } from "./load.ts";

let cache: VueOutil[] | null = null;

export function isToolsCatalogEnabled(): boolean {
  const v = getSetting("tools.catalog.enabled");
  return v === "true" || v === "1";
}

export function registerToolsCatalogRoutes(app: FastifyInstance): void {
  app.get("/api/tools/catalog", async () => {
    if (!isToolsCatalogEnabled()) return { ok: true, enabled: false, outils: [] };
    cache ??= catalogueFusionne();
    return { ok: true, enabled: true, outils: cache };
  });

  app.post("/api/tools/catalog/enabled", async (req, reply) => {
    const b = (req.body ?? {}) as { enabled?: unknown };
    if (typeof b.enabled !== "boolean") {
      return reply.code(400).send({ ok: false, error: "champ 'enabled' (boolean) requis" });
    }
    setSetting("tools.catalog.enabled", b.enabled ? "true" : "false");
    insertAuditEvent("tools.catalog.enabled", "user", { enabled: b.enabled });
    return { ok: true, enabled: isToolsCatalogEnabled() };
  });
}
