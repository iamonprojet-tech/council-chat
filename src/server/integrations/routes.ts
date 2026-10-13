// PR-OMEGA PR-3 v0.88.0 — Routes /api/integrations/*.

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { listStatusForUser } from "./service.ts";

function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  return "bibi";
}

export function registerIntegrationsRoutes(app: FastifyInstance): void {
  app.get("/api/integrations", async (req: FastifyRequest, reply: FastifyReply) => {
    const uid = userIdFromReq(req);
    return reply.send({ ok: true, integrations: listStatusForUser(uid) });
  });

  app.post(
    "/api/integrations/:id/credentials",
    async (_req: FastifyRequest, reply: FastifyReply) => {
      return reply.code(410).send({
        ok: false,
        error: "endpoint retiré; utiliser POST /api/tools/credentials",
      });
    },
  );

  app.delete(
    "/api/integrations/:id/credentials",
    async (_req: FastifyRequest, reply: FastifyReply) => {
      return reply.code(410).send({
        ok: false,
        error: "endpoint retiré; gérer les identifiants via /api/tools",
      });
    },
  );

  app.post(
    "/api/integrations/:id/test",
    async (_req: FastifyRequest, reply: FastifyReply) => {
      return reply.code(410).send({
        ok: false,
        error: "endpoint retiré; utiliser POST /api/tools/test/:service_name",
      });
    },
  );

  app.post(
    "/api/integrations/:id/invoke",
    async (_req: FastifyRequest, reply: FastifyReply) => {
      // Ancienne route d'effet supprimée : elle contournait confirmation,
      // policy, quota et Continuity. Tous les appels doivent désormais passer
      // par POST /api/tools/invoke avec conversation_id + confirm_id éventuel.
      return reply.code(410).send({
        ok: false,
        error: "endpoint retiré; utiliser POST /api/tools/invoke",
      });
    },
  );
}
