import type { FastifyInstance, FastifyRequest } from "fastify";

import { getDailyBudgetUsd, getDailyCostUsd, setDailyBudgetUsd } from "../billing/budget.ts";
import { insertAuditEvent } from "../db.ts";
import { getSevenDayUsage } from "../billing/usage.ts";
import { getEnabledConnectors } from "../connectors/registry.ts";
import type { ServerEvent } from "../protocol.ts";
import { BILLING, getFxRates } from "../usage/fx.ts";
import { configureQuotas, getUsageQuotas, type QuotaConnector } from "../usage/quotas.ts";

export interface RegisterUsageRoutesOpts {
  isAuthed: (req: FastifyRequest) => Promise<boolean> | boolean;
  /** Horloge injectée uniquement pour rendre le contrat UTC testable. */
  now?: () => Date;
  /** Diffusion WebSocket de `quota.update` ; absente, aucun événement. */
  emit?: (event: ServerEvent) => void;
  /** IA des jauges ; par défaut, les connecteurs activés du registre. */
  quotaConnectors?: () => QuotaConnector[];
}

export function registerUsageRoutes(
  app: FastifyInstance,
  opts: RegisterUsageRoutesOpts,
): void {
  configureQuotas({ emit: opts.emit ?? null, connectors: opts.quotaConnectors ?? getEnabledConnectors });
  app.get("/api/usage/costs", async (req, reply) => {
    if (!(await opts.isAuthed(req))) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    // Le plafond quotidien réel (BOBY_DAILY_BUDGET_USD) accompagne l'usage, avec
    // la dépense qu'il borne (daily_agent_calls : jobs, routines, boucle
    // agentique), jour par jour : elle diffère de l'usage des conversations.
    const usage = getSevenDayUsage(opts.now?.() ?? new Date());
    return {
      ...usage,
      dailyBudgetUsd: getDailyBudgetUsd(),
      agentCostsUsd: usage.days.map((day) => getDailyCostUsd(day.date)),
    };
  });
  // Plafond quotidien modifié à l'écran : réglage persistant lu par le contrôle de budget.
  app.post("/api/usage/budget", async (req, reply) => {
    if (!(await opts.isAuthed(req))) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const previous = getDailyBudgetUsd();
    const saved = setDailyBudgetUsd((req.body as { dailyBudgetUsd?: unknown } | null)?.dailyBudgetUsd);
    if (saved === null) {
      return reply.code(400).send({ error: "Le budget doit être un montant en dollars supérieur à 0." });
    }
    insertAuditEvent("budget.daily.set", "user", { usd: saved, previous_usd: previous });
    return { ok: true, dailyBudgetUsd: saved };
  });
  // Jauges « Crédits et abonnements » : lecture seule (aucun réglage), relevés
  // fournisseurs en cache, dépense comptée au jour et au mois de Paris.
  app.get("/api/usage/quotas", async (req, reply) => {
    if (!(await opts.isAuthed(req))) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    reply.header("Cache-Control", "no-store");
    return getUsageQuotas();
  });
  // Taux BCE du jour (base EUR), repli daté sur le dernier taux connu, et devise de facturation par fournisseur.
  app.get("/api/fx/rates", async (req, reply) => {
    if (!(await opts.isAuthed(req))) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    reply.header("Cache-Control", "no-store");
    return { ...(await getFxRates()), billing: BILLING };
  });
}
