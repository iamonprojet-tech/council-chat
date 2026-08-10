// PR-CLASS-INTEGRATION — endpoints REST + WS stream pour la classroom.
//
// Endpoints :
//   POST   /api/classroom/runs             — démarre un nouveau run
//   GET    /api/classroom/runs             — liste les runs récents
//   GET    /api/classroom/runs/:id         — détail run + counts
//   GET    /api/classroom/runs/:id/status  — status léger (poll-friendly)
//   GET    /api/classroom/runs/:id/eval    — résultats eval
//   POST   /api/classroom/runs/:id/cancel  — demande arrêt
//   GET    /ws/classroom/:id               — WS stream des événements d'un run
//
// Auth : on ré-utilise le hook global `app.addHook("onRequest", ...)` qui
// garde `/api/*` derrière la session boby. Pour le WS on duplique le check
// d'auth comme `/ws` principal (cookie session + origin).
//
// Gating : `BOBY_CLASSROOM_ENABLED` (string "1"). Si non défini ou "0", les
// routes ne sont pas enregistrées (404). Permet de désactiver la fonction
// en prod sans recompiler.

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { WebSocket } from "ws";

import {
  getRun,
  listRuns,
  runSummary,
  listEvals,
  listDatasets,
  listAdapters,
  listLogs,
} from "../classroom/store.ts";
import { subscribe } from "../classroom/stream.ts";
import { cancel as cancelRun, startClassroomRun } from "../jobs/classroom_job.ts";
import type { ClassroomConfig } from "../classroom/types.ts";

const ENV_FLAG = "BOBY_CLASSROOM_ENABLED";

function isEnabled(): boolean {
  return process.env[ENV_FLAG] === "1";
}

function validateConfig(raw: unknown): { ok: true; config: ClassroomConfig } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "config requis (object)" };
  const r = raw as Record<string, unknown>;
  const teachers = Array.isArray(r.teachers) ? r.teachers.filter((x): x is string => typeof x === "string") : [];
  const judges = Array.isArray(r.judges) ? r.judges.filter((x): x is string => typeof x === "string") : [];
  const budgetUsd = typeof r.budgetUsd === "number" ? r.budgetUsd : 0;
  const nProblems = typeof r.nProblems === "number" ? Math.floor(r.nProblems) : 0;
  if (teachers.length === 0) return { ok: false, error: "teachers non vide requis" };
  if (judges.length === 0) return { ok: false, error: "judges non vide requis" };
  if (budgetUsd <= 0 || budgetUsd > 200) return { ok: false, error: "budgetUsd doit être > 0 et <= 200" };
  if (nProblems < 3) return { ok: false, error: "nProblems doit être >= 3" };
  const config: ClassroomConfig = {
    teachers,
    judges,
    budgetUsd,
    nProblems,
    sftConfig: typeof r.sftConfig === "object" && r.sftConfig ? r.sftConfig as Record<string, unknown> : undefined,
    dpoConfig: typeof r.dpoConfig === "object" && r.dpoConfig ? r.dpoConfig as Record<string, unknown> : undefined,
    skipTraining: r.skipTraining === true,
    skipEval: r.skipEval === true,
    test: r.test === true,
  };
  // Mode test : forcer skipTraining ET skipEval, plafonner nProblems à 10.
  if (config.test) {
    config.skipTraining = true;
    config.skipEval = true;
    config.nProblems = Math.min(config.nProblems, 10);
    config.budgetUsd = Math.min(config.budgetUsd, 2);
  }
  return { ok: true, config };
}

export interface ClassroomRouteDeps {
  isAuthed: (req: FastifyRequest) => boolean;
  originAllowed: (origin: string | undefined) => boolean;
}

export function registerClassroomRoutes(
  app: FastifyInstance,
  deps: ClassroomRouteDeps,
): void {
  if (!isEnabled()) {
    app.log.info({ msg: `[classroom] ${ENV_FLAG} not set — /api/classroom/* + WS NOT registered` });
    return;
  }
  app.log.warn({ msg: `[classroom] ${ENV_FLAG}=1 — /api/classroom/* + WS ENABLED` });

  // POST /api/classroom/runs ----------------------------------------------
  app.post("/api/classroom/runs", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as { name?: string; config?: unknown };
    if (typeof body.name !== "string" || body.name.length === 0) {
      return reply.code(400).send({ ok: false, error: "name requis (string non vide)" });
    }
    const v = validateConfig(body.config);
    if (!v.ok) return reply.code(400).send({ ok: false, error: v.error });
    try {
      const run = startClassroomRun({ name: body.name, config: v.config });
      return reply.code(201).send({ ok: true, run });
    } catch (err) {
      return reply.code(500).send({ ok: false, error: String(err) });
    }
  });

  // GET /api/classroom/runs -----------------------------------------------
  app.get("/api/classroom/runs", async (_req, reply) => {
    return reply.send({ ok: true, runs: listRuns(50) });
  });

  // GET /api/classroom/runs/:id -------------------------------------------
  app.get<{ Params: { id: string } }>("/api/classroom/runs/:id", async (req, reply) => {
    const sum = runSummary(req.params.id);
    if (!sum) return reply.code(404).send({ ok: false, error: "run introuvable" });
    return reply.send({ ok: true, ...sum, datasets: listDatasets(req.params.id), adapters: listAdapters(req.params.id) });
  });

  // GET /api/classroom/runs/:id/status ------------------------------------
  app.get<{ Params: { id: string } }>("/api/classroom/runs/:id/status", async (req, reply) => {
    const run = getRun(req.params.id);
    if (!run) return reply.code(404).send({ ok: false, error: "run introuvable" });
    return reply.send({
      ok: true,
      id: run.id,
      status: run.status,
      phase: run.phase,
      costUsd: run.costUsd,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      error: run.error,
    });
  });

  // GET /api/classroom/runs/:id/logs --------------------------------------
  // Les logs n'existaient qu'en direct sur le WebSocket : rouvrir une session
  // terminée montrait un panneau vide, traceback d'échec compris.
  app.get<{ Params: { id: string } }>("/api/classroom/runs/:id/logs", async (req, reply) => {
    const run = getRun(req.params.id);
    if (!run) return reply.code(404).send({ ok: false, error: "run introuvable" });
    return reply.send({ ok: true, runId: run.id, logs: listLogs(run.id) });
  });

  // GET /api/classroom/runs/:id/eval --------------------------------------
  app.get<{ Params: { id: string } }>("/api/classroom/runs/:id/eval", async (req, reply) => {
    const run = getRun(req.params.id);
    if (!run) return reply.code(404).send({ ok: false, error: "run introuvable" });
    return reply.send({ ok: true, runId: run.id, evals: listEvals(run.id) });
  });

  // POST /api/classroom/runs/:id/cancel -----------------------------------
  app.post<{ Params: { id: string } }>("/api/classroom/runs/:id/cancel", async (req, reply) => {
    const run = getRun(req.params.id);
    if (!run) return reply.code(404).send({ ok: false, error: "run introuvable" });
    if (run.status !== "running" && run.status !== "pending") {
      return reply.code(409).send({ ok: false, error: `run dans l'état ${run.status}, pas annulable` });
    }
    const cancelled = cancelRun(req.params.id);
    return reply.send({ ok: true, cancelled, run: getRun(run.id) });
  });

  // GET /ws/classroom/:id -------------------------------------------------
  // Stream les événements ClassroomStreamEvent au client. La WS reste
  // ouverte tant que le run n'a pas émis `done` (le client peut close avant).
  app.get<{ Params: { id: string } }>(
    "/ws/classroom/:id",
    { websocket: true },
    (socket: WebSocket, req) => {
      // Le hook onRequest global ne garde que /api/* : une WS sous /ws/ doit
      // vérifier origine + session elle-même, comme /ws et /ws/terminal.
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
      // Snapshot status à l'ouverture, pour que le client reçoive l'état
      // courant sans attendre la prochaine transition.
      try {
        socket.send(JSON.stringify({
          kind: "status",
          runId: run.id,
          status: run.status,
          phase: run.phase,
        }));
      } catch { /* socket déjà closed */ }

      const unsubscribe = subscribe(runId, (evt) => {
        try { socket.send(JSON.stringify(evt)); } catch { /* */ }
        if (evt.kind === "done") {
          // Petit délai pour laisser le flush partir.
          setTimeout(() => { try { socket.close(1000, "run done"); } catch { /* */ } }, 50);
        }
      });
      socket.on("close", () => unsubscribe());
      socket.on("error", () => unsubscribe());
    },
  );
}
