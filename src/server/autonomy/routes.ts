// PR-ROCKET v0.95.0 — Endpoints d'observabilité du daemon d'autonomie.

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { getSetting } from "../db.ts";
import { getDaemonStatus, runCycleNow, isDaemonEnabled } from "./daemon.ts";
import { setAutonomyHalt, isAutonomyHalted } from "./halt.ts";

// Fix cross-audit Codex : gate les routes debug. /run-cycle est destructif
// (crée des workflows + envoie Telegram) — pas accessible si le daemon est
// disabled OU si autonomy.routes.debug_enabled n'est pas activé explicitement.
function isDebugAllowed(): boolean {
  if (isDaemonEnabled()) return true;
  const s = getSetting("autonomy.routes.debug_enabled");
  return s === "1" || s === "true";
}

export function registerAutonomyRoutes(app: FastifyInstance): void {
  app.get("/api/autonomy/status", async (_req: FastifyRequest, reply: FastifyReply) => {
    return reply.send({ ok: true, status: getDaemonStatus(), halted: isAutonomyHalted() });
  });

  // KILL-SWITCH GLOBAL d'autonomie. POST {halt:true} fige TOUTE exécution
  // autonome (daemon + boucle agentique + moteur) ; {halt:false} la rétablit.
  // Non gaté par le debug flag : doit rester atteignable en urgence. Poser le
  // halt est fail-closed (sûr) ; le lever est une décision explicite de Bibi.
  app.post("/api/autonomy/halt", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as { halt?: unknown };
    if (typeof body.halt !== "boolean") {
      return reply.code(400).send({ ok: false, error: "champ 'halt' (boolean) requis" });
    }
    setAutonomyHalt(body.halt, "user");
    return reply.send({ ok: true, halted: isAutonomyHalted() });
  });

  app.post("/api/autonomy/run-cycle", async (_req: FastifyRequest, reply: FastifyReply) => {
    if (!isDebugAllowed()) {
      return reply.code(403).send({
        ok: false,
        error: "autonomy daemon disabled — set autonomy.daemon.enabled=1 ou autonomy.routes.debug_enabled=1 pour autoriser",
      });
    }
    const report = await runCycleNow();
    return reply.send({ ok: true, report });
  });
}
