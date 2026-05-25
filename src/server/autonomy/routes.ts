// PR-ROCKET v0.95.0 — Endpoints d'observabilité du daemon d'autonomie.

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { getDaemonStatus, runCycleNow } from "./daemon.ts";

export function registerAutonomyRoutes(app: FastifyInstance): void {
  app.get("/api/autonomy/status", async (_req: FastifyRequest, reply: FastifyReply) => {
    return reply.send({ ok: true, status: getDaemonStatus() });
  });

  app.post("/api/autonomy/run-cycle", async (_req: FastifyRequest, reply: FastifyReply) => {
    const report = await runCycleNow();
    return reply.send({ ok: true, report });
  });
}
