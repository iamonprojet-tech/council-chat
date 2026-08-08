// Salle de classe Boby — REST + WebSocket.
//
// La salle utilise exclusivement les connecteurs officiels déjà authentifiés
// par abonnement/OAuth. Elle est active par défaut et peut être arrêtée avec
// BOBY_CLASSROOM_ENABLED=0.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";

import { validateClassroomConfig } from "../classroom/config.ts";
import {
  getRun,
  listAdapters,
  listDatasets,
  listEvals,
  listRuns,
  runSummary,
} from "../classroom/store.ts";
import { subscribe } from "../classroom/stream.ts";
import { getConnector, getEnabledConnectors, isEnabled as connectorEnabled } from "../connectors/registry.ts";
import { cancel as cancelRun, startClassroomRun } from "../jobs/classroom_job.ts";

const ENV_FLAG = "BOBY_CLASSROOM_ENABLED";

function classroomEnabled(): boolean {
  return process.env[ENV_FLAG] !== "0";
}

function connectorAvailable(id: string): boolean {
  const connector = getConnector(id);
  return Boolean(
    connector
      && connectorEnabled(connector)
      && connector.hideFromCouncil !== true,
  );
}

async function connectorHealth(ids: readonly string[]): Promise<{
  ok: boolean;
  unavailable: Array<{ id: string; detail: string }>;
}> {
  const unavailable = (
    await Promise.all(
      [...new Set(ids)].map(async (id) => {
        const connector = getConnector(id);
        if (!connector || !connectorAvailable(id)) {
          return { id, detail: "connecteur absent ou désactivé" };
        }
        try {
          const health = await connector.healthCheck();
          return health.ok ? null : { id, detail: health.detail };
        } catch (error) {
          return { id, detail: error instanceof Error ? error.message : String(error) };
        }
      }),
    )
  ).filter((entry): entry is { id: string; detail: string } => entry !== null);
  return { ok: unavailable.length === 0, unavailable };
}

export interface ClassroomRouteDeps {
  isAuthed: (req: FastifyRequest) => boolean;
  originAllowed: (origin: string | undefined) => boolean;
}

export function registerClassroomRoutes(
  app: FastifyInstance,
  deps: ClassroomRouteDeps,
): void {
  if (!classroomEnabled()) {
    app.log.info({ msg: `[classroom] ${ENV_FLAG}=0 — routes désactivées` });
    return;
  }
  app.log.info({ msg: "[classroom] salle d'apprentissage subscription-only active" });

  app.get("/api/classroom/connectors", async (_req, reply) => {
    const connectors = await Promise.all(
      getEnabledConnectors().map(async (connector) => {
        try {
          const health = await connector.healthCheck();
          return {
            id: connector.id,
            displayName: connector.displayName,
            kind: connector.kind,
            streaming: connector.supportsStreaming(),
            available: health.ok,
            detail: health.detail,
          };
        } catch (error) {
          return {
            id: connector.id,
            displayName: connector.displayName,
            kind: connector.kind,
            streaming: connector.supportsStreaming(),
            available: false,
            detail: error instanceof Error ? error.message : String(error),
          };
        }
      }),
    );
    return reply.send({ ok: true, connectors });
  });

  app.post("/api/classroom/runs", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as { name?: string; config?: unknown };
    if (typeof body.name !== "string" || body.name.trim().length === 0) {
      return reply.code(400).send({ ok: false, error: "name requis (string non vide)" });
    }

    const validated = validateClassroomConfig(body.config, { connectorAvailable });
    if (!validated.ok) {
      return reply.code(400).send({ ok: false, error: validated.error });
    }

    const health = await connectorHealth([
      ...validated.config.teachers,
      ...validated.config.judges,
    ]);
    if (!health.ok) {
      return reply.code(409).send({
        ok: false,
        error: `CLI indisponible(s) : ${health.unavailable.map((entry) => `${entry.id} (${entry.detail})`).join(", ")}`,
      });
    }

    try {
      const run = startClassroomRun({
        name: body.name.trim(),
        config: validated.config,
      });
      return reply.code(201).send({
        ok: true,
        run,
        requiredCalls: validated.requiredCalls,
      });
    } catch (error) {
      return reply.code(500).send({ ok: false, error: String(error) });
    }
  });

  app.get("/api/classroom/runs", async (_req, reply) => {
    return reply.send({ ok: true, runs: listRuns(50) });
  });

  app.get<{ Params: { id: string } }>("/api/classroom/runs/:id", async (req, reply) => {
    const summary = runSummary(req.params.id);
    if (!summary) return reply.code(404).send({ ok: false, error: "run introuvable" });
    return reply.send({
      ok: true,
      ...summary,
      datasets: listDatasets(req.params.id),
      adapters: listAdapters(req.params.id),
    });
  });

  app.get<{ Params: { id: string } }>("/api/classroom/runs/:id/status", async (req, reply) => {
    const run = getRun(req.params.id);
    if (!run) return reply.code(404).send({ ok: false, error: "run introuvable" });
    return reply.send({
      ok: true,
      id: run.id,
      status: run.status,
      phase: run.phase,
      maxCalls: run.config.maxCalls,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      error: run.error,
    });
  });

  app.get<{ Params: { id: string } }>("/api/classroom/runs/:id/eval", async (req, reply) => {
    const run = getRun(req.params.id);
    if (!run) return reply.code(404).send({ ok: false, error: "run introuvable" });
    return reply.send({ ok: true, runId: run.id, evals: listEvals(run.id) });
  });

  app.post<{ Params: { id: string } }>("/api/classroom/runs/:id/cancel", async (req, reply) => {
    const run = getRun(req.params.id);
    if (!run) return reply.code(404).send({ ok: false, error: "run introuvable" });
    if (run.status !== "running" && run.status !== "pending") {
      return reply.code(409).send({
        ok: false,
        error: `run dans l'état ${run.status}, pas annulable`,
      });
    }
    const cancelled = cancelRun(req.params.id);
    return reply.send({ ok: true, cancelled, run: getRun(run.id) });
  });

  app.get<{ Params: { id: string } }>(
    "/ws/classroom/:id",
    { websocket: true },
    (socket: WebSocket, req) => {
      if (!deps.originAllowed(req.headers.origin)) {
        socket.close(1008, "origin non autorisée");
        return;
      }
      if (!deps.isAuthed(req)) {
        socket.close(1008, "non authentifié");
        return;
      }
      const runId = req.params.id;
      const run = getRun(runId);
      if (!run) {
        socket.send(JSON.stringify({ kind: "error", message: "run introuvable" }));
        socket.close(1008, "run introuvable");
        return;
      }
      try {
        socket.send(JSON.stringify({
          kind: "status",
          runId: run.id,
          status: run.status,
          phase: run.phase,
        }));
      } catch {
        // Socket déjà fermé.
      }

      const unsubscribe = subscribe(runId, (event) => {
        try {
          socket.send(JSON.stringify(event));
        } catch {
          // Socket fermé.
        }
        if (event.kind === "done") {
          setTimeout(() => {
            try {
              socket.close(1000, "run done");
            } catch {
              // Socket déjà fermé.
            }
          }, 50);
        }
      });
      socket.on("close", () => unsubscribe());
      socket.on("error", () => unsubscribe());
    },
  );
}
