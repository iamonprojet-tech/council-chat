// Routines (spec 002) — persistance SQLite des routines et de leurs runs.
// Tables créées à l'import, même patron que jobs/store.ts.

import { randomUUID } from "node:crypto";
import { db, migrateAddColumn } from "../db.ts";
import { emitLive } from "../live.ts";
import type { CouncilAgent } from "../telegram/council.ts";
import type { CostKind } from "../billing/task_cost.ts";

db.exec(`
  CREATE TABLE IF NOT EXISTS routines (
    id               TEXT PRIMARY KEY,
    name             TEXT NOT NULL,
    cron             TEXT NOT NULL,
    tz               TEXT NOT NULL,
    action_json      TEXT NOT NULL,
    deliver_telegram INTEGER NOT NULL DEFAULT 1,
    deliver_push     INTEGER NOT NULL DEFAULT 1,
    enabled          INTEGER NOT NULL DEFAULT 1,
    next_run_at      TEXT,
    last_run_at      TEXT,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS routine_runs (
    id          TEXT PRIMARY KEY,
    routine_id  TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
    trigger     TEXT NOT NULL,
    status      TEXT NOT NULL,
    started_at  TEXT NOT NULL,
    finished_at TEXT,
    output      TEXT,
    error       TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_routine_runs_routine ON routine_runs(routine_id, started_at);
`);
// Coût du run tel que boby l'a compté ; NULL = non mesuré.
migrateAddColumn("ALTER TABLE routine_runs ADD COLUMN cost_usd REAL", "cost_usd");
migrateAddColumn("ALTER TABLE routine_runs ADD COLUMN cost_kind TEXT", "cost_kind");

export type RoutineAction =
  | { kind: "council_prompt"; prompt: string; agents: CouncilAgent[] }
  | { kind: "notify"; text: string }
  /** Demande posée à un assistant personnel, dans sa conversation (créée au premier passage). */
  | { kind: "assistant_prompt"; assistantId: string; prompt: string; conversationId?: string };

export interface Routine {
  id: string;
  name: string;
  cron: string;
  tz: string;
  action: RoutineAction;
  deliverTelegram: boolean;
  deliverPush: boolean;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type RunTrigger = "schedule" | "manual";
export type RunStatus = "running" | "ok" | "error" | "skipped";

export interface RoutineRun {
  id: string;
  routineId: string;
  trigger: RunTrigger;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  output: string | null;
  error: string | null;
  costUsd: number | null;
  costKind: CostKind | null;
}

export interface RoutineInput {
  name: string;
  cron: string;
  tz: string;
  action: RoutineAction;
  deliverTelegram: boolean;
  deliverPush: boolean;
  enabled: boolean;
  nextRunAt: string | null;
}

interface DbRoutine {
  id: string;
  name: string;
  cron: string;
  tz: string;
  action_json: string;
  deliver_telegram: number;
  deliver_push: number;
  enabled: number;
  next_run_at: string | null;
  last_run_at: string | null;
  created_at: string;
  updated_at: string;
}

interface DbRun {
  id: string;
  routine_id: string;
  trigger: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  output: string | null;
  error: string | null;
  cost_usd: number | null;
  cost_kind: CostKind | null;
}

/** Au-delà, la sortie d'un run est tronquée avant stockage. */
export const MAX_OUTPUT_CHARS = 8000;

function toRoutine(r: DbRoutine): Routine {
  return {
    id: r.id,
    name: r.name,
    cron: r.cron,
    tz: r.tz,
    action: JSON.parse(r.action_json) as RoutineAction,
    deliverTelegram: r.deliver_telegram === 1,
    deliverPush: r.deliver_push === 1,
    enabled: r.enabled === 1,
    nextRunAt: r.next_run_at,
    lastRunAt: r.last_run_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function toRun(r: DbRun): RoutineRun {
  return {
    id: r.id,
    routineId: r.routine_id,
    trigger: r.trigger as RunTrigger,
    status: r.status as RunStatus,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    output: r.output,
    error: r.error,
    costUsd: r.cost_usd,
    costKind: r.cost_kind,
  };
}

export function createRoutine(input: RoutineInput): Routine {
  const now = new Date().toISOString();
  const id = randomUUID();
  db.prepare(
    `INSERT INTO routines (id, name, cron, tz, action_json, deliver_telegram, deliver_push, enabled,
       next_run_at, last_run_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
  ).run(
    id,
    input.name,
    input.cron,
    input.tz,
    JSON.stringify(input.action),
    input.deliverTelegram ? 1 : 0,
    input.deliverPush ? 1 : 0,
    input.enabled ? 1 : 0,
    input.nextRunAt,
    now,
    now,
  );
  return getRoutine(id) as Routine;
}

export function updateRoutine(id: string, patch: Partial<RoutineInput>): Routine | null {
  const current = getRoutine(id);
  if (!current) return null;
  const merged: RoutineInput = {
    name: patch.name ?? current.name,
    cron: patch.cron ?? current.cron,
    tz: patch.tz ?? current.tz,
    action: patch.action ?? current.action,
    deliverTelegram: patch.deliverTelegram ?? current.deliverTelegram,
    deliverPush: patch.deliverPush ?? current.deliverPush,
    enabled: patch.enabled ?? current.enabled,
    nextRunAt: patch.nextRunAt === undefined ? current.nextRunAt : patch.nextRunAt,
  };
  db.prepare(
    `UPDATE routines SET name = ?, cron = ?, tz = ?, action_json = ?, deliver_telegram = ?,
       deliver_push = ?, enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?`,
  ).run(
    merged.name,
    merged.cron,
    merged.tz,
    JSON.stringify(merged.action),
    merged.deliverTelegram ? 1 : 0,
    merged.deliverPush ? 1 : 0,
    merged.enabled ? 1 : 0,
    merged.nextRunAt,
    new Date().toISOString(),
    id,
  );
  return getRoutine(id);
}

export function deleteRoutine(id: string): boolean {
  // Suppression explicite des runs : ne dépend pas de PRAGMA foreign_keys.
  db.prepare("DELETE FROM routine_runs WHERE routine_id = ?").run(id);
  const r = db.prepare("DELETE FROM routines WHERE id = ?").run(id);
  return Number(r.changes) > 0;
}

export function getRoutine(id: string): Routine | null {
  const r = db.prepare("SELECT * FROM routines WHERE id = ?").get(id) as DbRoutine | undefined;
  return r ? toRoutine(r) : null;
}

export function listRoutines(): Routine[] {
  const rows = db.prepare("SELECT * FROM routines ORDER BY name COLLATE NOCASE, created_at").all() as unknown as DbRoutine[];
  return rows.map(toRoutine);
}

/** Routines activées dont l'échéance est passée (comparaison ISO lexicale). */
export function listDue(nowIso: string): Routine[] {
  const rows = db
    .prepare(
      "SELECT * FROM routines WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at",
    )
    .all(nowIso) as unknown as DbRoutine[];
  return rows.map(toRoutine);
}

export function setNextRun(id: string, nextRunAt: string | null, lastRunAt?: string): void {
  if (lastRunAt === undefined) {
    db.prepare("UPDATE routines SET next_run_at = ?, updated_at = ? WHERE id = ?").run(
      nextRunAt,
      new Date().toISOString(),
      id,
    );
    return;
  }
  db.prepare("UPDATE routines SET next_run_at = ?, last_run_at = ?, updated_at = ? WHERE id = ?").run(
    nextRunAt,
    lastRunAt,
    new Date().toISOString(),
    id,
  );
}

export function startRun(routineId: string, trigger: RunTrigger): RoutineRun {
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO routine_runs (id, routine_id, trigger, status, started_at) VALUES (?, ?, ?, 'running', ?)",
  ).run(id, routineId, trigger, now);
  emitLive({ type: "routine.run", routineId, runId: id, status: "running" });
  return getRun(id) as RoutineRun;
}

export function finishRun(id: string, status: Exclude<RunStatus, "running">, output: string | null, error: string | null): RoutineRun | null {
  db.prepare("UPDATE routine_runs SET status = ?, finished_at = ?, output = ?, error = ? WHERE id = ?").run(
    status,
    new Date().toISOString(),
    output === null ? null : output.slice(0, MAX_OUTPUT_CHARS),
    error,
    id,
  );
  const run = getRun(id);
  if (run) emitLive({ type: "routine.run", routineId: run.routineId, runId: id, status });
  return run;
}

export function setRunCost(id: string, usd: number, kind: CostKind): void {
  db.prepare("UPDATE routine_runs SET cost_usd = ?, cost_kind = ? WHERE id = ?").run(usd, kind, id);
}

export function getRun(id: string): RoutineRun | null {
  const r = db.prepare("SELECT * FROM routine_runs WHERE id = ?").get(id) as DbRun | undefined;
  return r ? toRun(r) : null;
}

export function listRuns(routineId: string, limit = 50): RoutineRun[] {
  const rows = db
    .prepare("SELECT * FROM routine_runs WHERE routine_id = ? ORDER BY started_at DESC LIMIT ?")
    .all(routineId, limit) as unknown as DbRun[];
  return rows.map(toRun);
}

export function _resetForTest(): void {
  db.exec("DELETE FROM routine_runs; DELETE FROM routines;");
}
