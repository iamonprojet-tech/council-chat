// PR-OMEGA PR-3 v0.88.0 — Routes /api/integrations/*.

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import {
  deleteFields,
  invokeTool,
  listStatusForUser,
  storeFields,
  testConnection,
} from "./service.ts";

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
    async (req: FastifyRequest, reply: FastifyReply) => {
      const id = (req.params as { id?: string }).id ?? "";
      const b = (req.body ?? {}) as { fields?: Record<string, string> };
      if (!b.fields || typeof b.fields !== "object") {
        return reply.code(400).send({ ok: false, error: "fields requis" });
      }
      const r = storeFields(userIdFromReq(req), id, b.fields);
      return reply.code(r.ok ? 200 : 400).send(r);
    },
  );

  app.delete(
    "/api/integrations/:id/credentials",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const id = (req.params as { id?: string }).id ?? "";
      const r = deleteFields(userIdFromReq(req), id);
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write -- objet sérialisé en JSON par Fastify (Content-Type application/json), pas de HTML réfléchi.
      return reply.send(r);
    },
  );

  app.post(
    "/api/integrations/:id/test",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const id = (req.params as { id?: string }).id ?? "";
      const r = await testConnection(userIdFromReq(req), id);
      return reply.code(r.ok ? 200 : 400).send(r);
    },
  );

  app.post(
    "/api/integrations/:id/invoke",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const id = (req.params as { id?: string }).id ?? "";
      const b = (req.body ?? {}) as {
        tool_name?: string;
        args?: Record<string, unknown>;
      };
      if (typeof b.tool_name !== "string" || !b.tool_name) {
        return reply.code(400).send({ ok: false, error: "tool_name requis" });
      }
      const r = await invokeTool({
        user_id: userIdFromReq(req),
        spec_id: id,
        tool_name: b.tool_name,
        args: b.args ?? {},
      });
      return reply.code(r.ok ? 200 : 400).send(r);
    },
  );
}
