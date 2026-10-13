import type { FastifyInstance, FastifyRequest } from "fastify";

import { getSevenDayUsage } from "../billing/usage.ts";

export interface RegisterUsageRoutesOpts {
  isAuthed: (req: FastifyRequest) => Promise<boolean> | boolean;
  /** Horloge injectée uniquement pour rendre le contrat UTC testable. */
  now?: () => Date;
}

export function registerUsageRoutes(
  app: FastifyInstance,
  opts: RegisterUsageRoutesOpts,
): void {
  app.get("/api/usage/costs", async (req, reply) => {
    if (!(await opts.isAuthed(req))) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    return getSevenDayUsage(opts.now?.() ?? new Date());
  });
}
