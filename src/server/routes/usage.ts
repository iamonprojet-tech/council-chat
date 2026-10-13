import type { FastifyInstance, FastifyRequest } from "fastify";

import { getDailyBudgetUsd } from "../billing/budget.ts";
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
    // Le plafond quotidien réel (BOBY_DAILY_BUDGET_USD) accompagne l'usage :
    // la ligne de budget du graphique 7j le trace au lieu d'une valeur locale.
    return { ...getSevenDayUsage(opts.now?.() ?? new Date()), dailyBudgetUsd: getDailyBudgetUsd() };
  });
}
