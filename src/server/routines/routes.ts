// Routines (spec 002) — API REST sous l'auth session globale (/api/*).

import type { FastifyInstance, FastifyReply } from "fastify";
import { insertAuditEvent } from "../db.ts";
import type { CouncilAgent } from "../telegram/council.ts";
import { CronError, parseCron, nextRuns, isValidTimeZone } from "./cron.ts";
import { getAssistant } from "../assistants/store.ts";
import {
  createRoutine,
  updateRoutine,
  deleteRoutine,
  getRoutine,
  listRoutines,
  listRuns,
  type RoutineAction,
  type RoutineInput,
} from "./store.ts";
import {
  isRoutinesEnabled,
  setRoutinesEnabled,
  computeNextRun,
  runRoutine,
  RoutineBusyError,
} from "./scheduler.ts";

const DEFAULT_TZ = "Europe/Paris";
const MAX_NAME = 80;
const MAX_TEXT = 4000;
const AGENTS: readonly CouncilAgent[] = ["claude", "codex"];

class ValidationError extends Error {}

function str(v: unknown, field: string, max: number): string {
  if (typeof v !== "string" || v.trim().length === 0 || v.length > max) {
    throw new ValidationError(`${field} : chaîne de 1 à ${max} caractères requise`);
  }
  return v.trim();
}

function bool(v: unknown, field: string, fallback: boolean): boolean {
  if (v === undefined) return fallback;
  if (typeof v !== "boolean") throw new ValidationError(`${field} : booléen attendu`);
  return v;
}

function parseAction(v: unknown): RoutineAction {
  if (!v || typeof v !== "object") throw new ValidationError("action : objet requis");
  const a = v as Record<string, unknown>;
  if (a.kind === "notify") return { kind: "notify", text: str(a.text, "action.text", MAX_TEXT) };
  if (a.kind === "council_prompt") {
    const prompt = str(a.prompt, "action.prompt", MAX_TEXT);
    let agents: CouncilAgent[] = [...AGENTS];
    if (a.agents !== undefined) {
      if (!Array.isArray(a.agents) || a.agents.length === 0) {
        throw new ValidationError("action.agents : liste non vide attendue");
      }
      agents = [];
      for (const x of a.agents) {
        if (!AGENTS.includes(x as CouncilAgent)) throw new ValidationError(`action.agents : « ${String(x)} » inconnu`);
        if (!agents.includes(x as CouncilAgent)) agents.push(x as CouncilAgent);
      }
    }
    return { kind: "council_prompt", prompt, agents };
  }
  if (a.kind === "assistant_prompt") {
    const assistantId = str(a.assistantId, "action.assistantId", 64);
    if (!getAssistant(assistantId)) throw new ValidationError("action.assistantId : assistant inconnu");
    // La conversation est choisie par le serveur au premier passage, jamais par le client.
    return { kind: "assistant_prompt", assistantId, prompt: str(a.prompt, "action.prompt", MAX_TEXT) };
  }
  throw new ValidationError("action.kind : « council_prompt », « notify » ou « assistant_prompt »");
}

function parseCronField(v: unknown): string {
  const cron = str(v, "cron", 64);
  parseCron(cron); // lève CronError si invalide
  return cron;
}

function parseTz(v: unknown): string {
  if (v === undefined) return DEFAULT_TZ;
  const tz = str(v, "tz", 64);
  if (!isValidTimeZone(tz)) throw new ValidationError(`tz : fuseau IANA inconnu « ${tz} »`);
  return tz;
}

function badRequest(reply: FastifyReply, err: unknown): FastifyReply {
  if (err instanceof ValidationError || err instanceof CronError) {
    return reply.code(400).send({ ok: false, error: err.message });
  }
  throw err;
}

function parseCreate(body: unknown): RoutineInput {
  const b = (body ?? {}) as Record<string, unknown>;
  const cron = parseCronField(b.cron);
  const tz = parseTz(b.tz);
  const enabled = bool(b.enabled, "enabled", true);
  const deliver = (b.deliver ?? {}) as Record<string, unknown>;
  return {
    name: str(b.name, "name", MAX_NAME),
    cron,
    tz,
    action: parseAction(b.action),
    deliverTelegram: bool(deliver.telegram, "deliver.telegram", true),
    deliverPush: bool(deliver.push, "deliver.push", true),
    enabled,
    nextRunAt: enabled ? computeNextRun(cron, tz, new Date()) : null,
  };
}

export function registerRoutinesRoutes(app: FastifyInstance): void {
  app.get("/api/routines", async () => ({
    ok: true,
    enabled: isRoutinesEnabled(),
    routines: listRoutines(),
  }));

  app.post("/api/routines/enabled", async (req, reply) => {
    const b = (req.body ?? {}) as { enabled?: unknown };
    if (typeof b.enabled !== "boolean") {
      return reply.code(400).send({ ok: false, error: "champ 'enabled' (boolean) requis" });
    }
    setRoutinesEnabled(b.enabled);
    return { ok: true, enabled: isRoutinesEnabled() };
  });

  /** Aperçu des 3 prochaines occurrences d'une expression (pour le formulaire). */
  app.post("/api/routines/preview", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    try {
      const spec = parseCron(str(b.cron, "cron", 64));
      const tz = parseTz(b.tz);
      return { ok: true, next: nextRuns(spec, new Date(), tz, 3).map((d) => d.toISOString()) };
    } catch (err) {
      return badRequest(reply, err);
    }
  });

  app.post("/api/routines", async (req, reply) => {
    let input: RoutineInput;
    try {
      input = parseCreate(req.body);
    } catch (err) {
      return badRequest(reply, err);
    }
    const routine = createRoutine(input);
    insertAuditEvent("routine.created", "user", { routine_id: routine.id, name: routine.name, cron: routine.cron, kind: routine.action.kind });
    return reply.code(201).send({ ok: true, routine });
  });

  app.patch<{ Params: { id: string } }>("/api/routines/:id", async (req, reply) => {
    const current = getRoutine(req.params.id);
    if (!current) return reply.code(404).send({ ok: false, error: "routine introuvable" });
    const b = (req.body ?? {}) as Record<string, unknown>;
    const patch: Partial<RoutineInput> = {};
    try {
      if (b.name !== undefined) patch.name = str(b.name, "name", MAX_NAME);
      if (b.cron !== undefined) patch.cron = parseCronField(b.cron);
      if (b.tz !== undefined) patch.tz = parseTz(b.tz);
      if (b.action !== undefined) patch.action = parseAction(b.action);
      if (b.enabled !== undefined) patch.enabled = bool(b.enabled, "enabled", current.enabled);
      const deliver = (b.deliver ?? {}) as Record<string, unknown>;
      if (deliver.telegram !== undefined) patch.deliverTelegram = bool(deliver.telegram, "deliver.telegram", current.deliverTelegram);
      if (deliver.push !== undefined) patch.deliverPush = bool(deliver.push, "deliver.push", current.deliverPush);
    } catch (err) {
      return badRequest(reply, err);
    }
    const enabled = patch.enabled ?? current.enabled;
    patch.nextRunAt = enabled ? computeNextRun(patch.cron ?? current.cron, patch.tz ?? current.tz, new Date()) : null;
    const routine = updateRoutine(current.id, patch);
    insertAuditEvent("routine.updated", "user", { routine_id: current.id, fields: Object.keys(patch) });
    return { ok: true, routine };
  });

  app.delete<{ Params: { id: string } }>("/api/routines/:id", async (req, reply) => {
    if (!deleteRoutine(req.params.id)) return reply.code(404).send({ ok: false, error: "routine introuvable" });
    insertAuditEvent("routine.deleted", "user", { routine_id: req.params.id });
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>("/api/routines/:id/runs", async (req, reply) => {
    if (!getRoutine(req.params.id)) return reply.code(404).send({ ok: false, error: "routine introuvable" });
    return { ok: true, runs: listRuns(req.params.id) };
  });

  /** Exécution immédiate, hors planning. Soumise au gate global et au verrou par routine. */
  app.post<{ Params: { id: string } }>("/api/routines/:id/run", async (req, reply) => {
    const routine = getRoutine(req.params.id);
    if (!routine) return reply.code(404).send({ ok: false, error: "routine introuvable" });
    if (!isRoutinesEnabled()) {
      return reply.code(403).send({ ok: false, error: "routines désactivées — POST /api/routines/enabled {enabled:true}" });
    }
    try {
      const run = await runRoutine(routine, "manual");
      return { ok: true, run };
    } catch (err) {
      if (err instanceof RoutineBusyError) return reply.code(409).send({ ok: false, error: err.message });
      throw err;
    }
  });
}
