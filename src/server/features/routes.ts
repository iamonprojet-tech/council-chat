// Spec 021 — écran « Fonctions » : GET/POST /api/settings/features.
//
// Derrière l'auth de session globale (`/api/*`, app.ts). Liste fermée de clés
// (catalog.ts) ; chaque changement effectif est audité `settings.features` avec
// l'avant/après et l'empreinte de la session (jamais le cookie lui-même).

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { insertAuditEvent } from "../db.ts";
import { applyFeaturePatch, listFeatures, validateFeaturePatch } from "./catalog.ts";

export interface FeatureRoutesDeps {
  /** Empreinte non réversible de la session appelante (auditSid). */
  sessionFingerprint: (req: FastifyRequest) => string;
}

export function registerFeatureSettingsRoutes(app: FastifyInstance, deps: FeatureRoutesDeps): void {
  app.get("/api/settings/features", async () => ({ ok: true, features: listFeatures() }));

  app.post("/api/settings/features", async (req: FastifyRequest, reply: FastifyReply) => {
    const validated = validateFeaturePatch(req.body);
    if (!validated.ok) return reply.code(400).send({ ok: false, error: validated.error });
    const { before, feature } = applyFeaturePatch(validated.patch);
    const changed = before !== feature.enabled;
    if (changed) {
      insertAuditEvent("settings.features", "user", {
        key: feature.key,
        before,
        after: feature.enabled,
        session: deps.sessionFingerprint(req),
      });
    }
    return reply.send({ ok: true, changed, feature });
  });
}
