// P1 v1 (frontier) — Route de la boucle agentique : POST /api/agentic/run.
//
// Gated par le setting `agentic.loop.enabled` (défaut OFF). Tant qu'OFF, seul
// `test_mode=true` est accepté (dry-run : dispatch mocké, zéro side-effect),
// pour que Bibi puisse essayer la boucle sans la rendre live.

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { randomUUID } from "node:crypto";
import { getSetting } from "../db.ts";
import { runAgenticLoop, type LoopDispatchFn } from "./loop.ts";
import { resolveDriver } from "./driver.ts";

function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  return "bibi";
}

/** Le mode `direct` ne route vers la boucle que si ce flag est ON (décision Bibi). */
export function isAgenticLoopEnabled(): boolean {
  return getSetting("agentic.loop.enabled") === "true";
}

// Dry-run : on n'exécute aucun outil réel, on renvoie un résultat synthétique
// que le modèle observe. Permet de voir le PLAN d'actions sans side-effect.
const mockDispatch: LoopDispatchFn = async (tool_id, args) => ({
  ok: true,
  data: { mock: true, tool_id, echoed_args: args, note: "test_mode dry-run (aucun appel réel)" },
});

export function registerAgenticRoutes(app: FastifyInstance): void {
  app.post("/api/agentic/run", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as { goal?: string; test_mode?: boolean; max_iterations?: number };
    if (typeof b.goal !== "string" || b.goal.trim().length === 0) {
      return reply.code(400).send({ ok: false, error: "goal requis" });
    }
    const test_mode = b.test_mode === true;
    if (!isAgenticLoopEnabled() && !test_mode) {
      return reply.code(403).send({
        ok: false,
        error:
          "boucle agentique désactivée (agentic.loop.enabled=false). " +
          "Passe test_mode=true pour un dry-run, ou active le flag (décision Bibi).",
      });
    }

    const driver = resolveDriver();
    if (!driver) {
      return reply.code(503).send({
        ok: false,
        error: "aucune clé OPENROUTER_API_KEY — driver agentique indisponible.",
      });
    }

    const user_id = userIdFromReq(req);
    const conversation_id = `agentic:${randomUUID()}`;
    const maxIterations =
      typeof b.max_iterations === "number" ? Math.max(1, Math.min(20, b.max_iterations)) : undefined;

    const result = await runAgenticLoop({
      goal: b.goal,
      user_id,
      conversation_id,
      driver,
      maxIterations,
      test_mode,
      dispatch: test_mode ? mockDispatch : undefined,
    });

    return reply.send({ ...result, conversation_id, model: driver.model });
  });
}
