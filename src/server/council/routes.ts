// P2 v1 (frontier) — Route advisory de routing par intention.
// POST /api/council/route { text } → { mode, reason, confidence }.
// N'exécute rien : suggère seulement le mode council adapté.

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { routeIntent } from "./intent_router.ts";

export function registerCouncilRoutes(app: FastifyInstance): void {
  app.post("/api/council/route", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as { text?: string };
    if (typeof b.text !== "string" || b.text.trim().length === 0) {
      return reply.code(400).send({ ok: false, error: "text requis" });
    }
    return reply.send({ ok: true, ...routeIntent(b.text) });
  });
}
