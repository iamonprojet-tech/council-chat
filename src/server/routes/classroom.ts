// Salle de classe Boby — REST + WebSocket.
//
// La salle utilise exclusivement les connecteurs officiels déjà authentifiés
// par abonnement/OAuth. Elle est active par défaut et peut être arrêtée avec
// BOBY_CLASSROOM_ENABLED=0.

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { WebSocket } from "ws";

import {
  getRun,
  listRuns,
  runSummary,
  listEvals,
  listDatasets,
  listAdapters,
} from "../classroom/store.ts";
import { subscribe } from "../classroom/stream.ts";
import { cancel as cancelRun, startClassroomRun } from "../jobs/classroom_job.ts";
import type { ClassroomConfig } from "../classroom/types.ts";
import { getConnector, getEnabledConnectors, isEnabled as connectorEnabled } from "../connectors/registry.ts";

const ENV_FLAG = "BOBY_CLASSROOM_ENABLED";
const MAX_PROBLEMS = 100;
const MAX_CALLS = 500;

function classroomEnabled(): boolean {
  return process.env[ENV_FLAG] !== "0";
}

function uniqueIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((value): value is string => typeof value === "string").map((value) => value.trim()).filter(Boolean))];
}

function unavailableConnector(ids: string[]): string | null {
  for (const id of ids) {
    const connector = getConnector(id);
    if (!connector || !connectorEnabled(connector) || connector.hideFromCouncil) return id;
  }
  return null;
}

function validateConfig(raw: unknown): { ok: true; config: ClassroomConfig } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "config requis (object)" };
  const r = raw as Record<string, unknown>;
  const teachers = uniqueIds(r.teachers);
  const judges = uniqueIds(r.judges);
  const test = r.test === true;
  let nProblems = typeof r.nProblems === "number" ? Math.floor(r.nProblems) : 0;
  let maxCalls = typeof r.maxCalls === "number" ? Math.floor(r.maxCalls) : 0;

  if (teachers.length === 0) return { ok: false, error: "au moins un professeur CLI est requis" };
  if (judges.length === 0) return { ok: false, error: "au moins un juge CLI est requis" };
  const unavailable = unavailableConnector([...teachers, ...judges]);
  if (unavailable) return { ok: false, error: `connecteur ${unavailable} absent, désactivé ou non autorisé dans le conseil` };
  if (nProblems < 3 || nProblems > MAX_PROBLEMS) {
    return { ok: false, error: `nProblems doit être compris entre 3 et ${MAX_PROBLEMS}` };
  }

  if (test) nProblems = Math.min(nProblems, 3);
  const requiredCalls = nProblems * (teachers.length + judges.length);
  if (maxCalls < requiredCalls || maxCalls > MAX_CALLS) {
    return {
      ok: false,
      error: `maxCalls doit être compris entre ${requiredCalls} (cursus demandé) et ${MAX_CALLS}`,
    };
  }
  if (test) maxCalls = Math.min(maxCalls, 30);

  return {
    ok: true,
    config: {
      teachers,
      judges,
      maxCalls,
      nProblems,
      sftConfig: typeof r.sftConfig === "object" && r.sftConfig ? r.sftConfig as Record<string, unknown> : undefined,
      dpoConfig: typeof r.dpoConfig === "object" && r.dpoConfig ? r.dpoConfig as Record<string, unknown> : undefined,
      skipTraining: test ? true : r.skipTraining === true,
      skipEval: test ? true : r.skipEval === true,
      test,
    },
  };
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
    const connectors = getEnabledConnectors().map((connector) => ({
      id: connector.id,
      displayName: connector.displayName,
      kind: connector.kind,
      streaming: connector.supportsStreaming(),
    }));
    return reply.send({ ok: true, connectors });
  });

  app.post("/api/classroom/runs", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as { name?: string; config?: unknown };
    if (typeof body.name !== "string" || body.name.trim().length === 0) {
      return reply.code(400).send({ ok: false, error: "name requis (string non vide)" });
    }
    const validated = validateConfig(body.config);
    if (!validated.ok) return reply.code(400).send({ ok: false, error: validated.error });
    try {
      const run = startClassroomRun({ name: body.name.trim(), config: validated.config });
      return reply.code(201).send({ ok: true, run });
    } catch (err) {
      return reply.code(500).send({ ok: false, error: String(err) });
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
      return reply.code(409).send({ ok: false, error: `run dans l'état ${run.status}, pas annulable` });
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
        try { socket.send(JSON.stringify(event)); } catch { /* socket fermé */ }
        if (event.kind === "done") {
          setTimeout(() => {
            try { socket.close(1000, "run done"); } catch { /* socket fermé */ }
          }, 50);
        }
      });
      socket.on("close", () => unsubscribe());
      socket.on("error", () => unsubscribe());
    },
  );
}
