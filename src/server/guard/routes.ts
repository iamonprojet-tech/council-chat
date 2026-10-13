// Spec 007 — réglage du garde-fou gradué : POST /api/settings/guard.
//
// Pas d'écran de réglage : une route (patch partiel, validé strictement) et des
// badges. Chaque modification est auditée (`settings.guard`) avec l'avant/après.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { insertAuditEvent } from "../db.ts";
import { applyGuardPatch, getGuardSettings, validateGuardPatch } from "./config.ts";

export function registerGuardRoutes(app: FastifyInstance): void {
  app.post("/api/settings/guard", async (req: FastifyRequest, reply: FastifyReply) => {
    const validated = validateGuardPatch(req.body ?? {});
    if (!validated.ok) return reply.code(400).send({ ok: false, error: validated.error });
    const before = getGuardSettings();
    const guard = applyGuardPatch(validated.patch);
    insertAuditEvent("settings.guard", "user", { patch: validated.patch, before, after: guard });
    return reply.send({ ok: true, guard });
  });
}
