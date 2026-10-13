// Spec 008 — routes REST du pont hooks (auth session globale `/api/*`, cf. app.ts).
//
//   GET  /api/cli-hooks/status                  → gates, écoute, compteurs
//   POST /api/cli-hooks/settings                → { enabled?, enforce?, loop_cap? } (400 sinon), audité
//   GET  /api/cli-hooks/runs/:runId             → vue d'un run (jeton jamais exposé), 404 inconnu
//   GET  /api/cli-hooks/runs/:runId/events      → pagination par seq (`after`, `limit` ≤ 500)

import type { FastifyInstance } from "fastify";

import { cliHooksStatus } from "./bridge.ts";
import { applyCliHooksSettings, parseCliHooksSettingsPatch } from "./config.ts";
import { RUN_ID_PATTERN } from "./frame.ts";
import { EVENTS_LIMIT_MAX, getCliHookRun, listCliHookEvents } from "./store.ts";

function parseNonNegativeInt(raw: unknown, fallback: number): number | null {
  if (raw === undefined) return fallback;
  if (typeof raw !== "string" || !/^\d{1,9}$/.test(raw)) return null;
  return Number(raw);
}

export function registerCliHooksRoutes(app: FastifyInstance): void {
  app.get("/api/cli-hooks/status", async () => cliHooksStatus());

  app.post("/api/cli-hooks/settings", async (req, reply) => {
    const patch = parseCliHooksSettingsPatch(req.body ?? {});
    if (patch === null) {
      return reply.code(400).send({
        ok: false,
        error: "corps invalide : { enabled?: boolean, enforce?: boolean, loop_cap?: entier 0-64 }",
      });
    }
    applyCliHooksSettings(patch);
    return cliHooksStatus();
  });

  app.get("/api/cli-hooks/runs/:runId", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const run = RUN_ID_PATTERN.test(runId) ? getCliHookRun(runId) : null;
    if (!run) return reply.code(404).send({ ok: false, error: "run inconnu" });
    return { ok: true, run };
  });

  app.get("/api/cli-hooks/runs/:runId/events", async (req, reply) => {
    const { runId } = req.params as { runId: string };
    const query = (req.query ?? {}) as { after?: unknown; limit?: unknown };
    const after = parseNonNegativeInt(query.after, 0);
    const limit = parseNonNegativeInt(query.limit, 100);
    if (after === null || limit === null || limit === 0) {
      return reply.code(400).send({ ok: false, error: "after et limit doivent être des entiers positifs" });
    }
    const run = RUN_ID_PATTERN.test(runId) ? getCliHookRun(runId) : null;
    if (!run) return reply.code(404).send({ ok: false, error: "run inconnu" });
    const events = listCliHookEvents(runId, { after, limit: Math.min(limit, EVENTS_LIMIT_MAX) });
    return { ok: true, events, limit: Math.min(limit, EVENTS_LIMIT_MAX) };
  });
}
