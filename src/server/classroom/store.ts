// Persistance des runs classroom. Réutilise la connexion SQLite globale
// (`src/server/db.ts`). Migration idempotente via CREATE TABLE IF NOT EXISTS
// — peut être exécutée plusieurs fois sans casser une base existante.

import { randomUUID } from "node:crypto";

import { db } from "../db.ts";
import type {
  ClassroomAdapter,
  ClassroomConfig,
  ClassroomDataset,
  ClassroomEval,
  ClassroomJudgment,
  ClassroomPhase,
  ClassroomProblem,
  ClassroomResponse,
  ClassroomRun,
  ClassroomRunSummary,
  ClassroomStatus,
} from "./types.ts";

// --- Schéma ---------------------------------------------------------------

db.exec(`
  CREATE TABLE IF NOT EXISTS classroom_runs (
    id              TEXT PRIMARY KEY,
    job_id          TEXT,
    name            TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'pending',
    phase           TEXT NOT NULL DEFAULT 'extract',
    config          TEXT NOT NULL DEFAULT '{}',
    cost_usd        REAL NOT NULL DEFAULT 0,
    started_at      TEXT,
    finished_at     TEXT,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    error           TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_classroom_runs_status ON classroom_runs(status, created_at);

  CREATE TABLE IF NOT EXISTS classroom_problems (
    id              TEXT PRIMARY KEY,
    run_id          TEXT NOT NULL REFERENCES classroom_runs(id) ON DELETE CASCADE,
    split           TEXT NOT NULL,
    source          TEXT NOT NULL,
    prompt          TEXT NOT NULL,
    meta            TEXT NOT NULL DEFAULT '{}',
    created_at      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_classroom_problems_run ON classroom_problems(run_id, split);

  CREATE TABLE IF NOT EXISTS classroom_responses (
    id              TEXT PRIMARY KEY,
    run_id          TEXT NOT NULL REFERENCES classroom_runs(id) ON DELETE CASCADE,
    problem_id      TEXT NOT NULL REFERENCES classroom_problems(id) ON DELETE CASCADE,
    teacher         TEXT NOT NULL,
    content         TEXT NOT NULL,
    latency_ms      INTEGER,
    cost_usd        REAL,
    error           TEXT,
    created_at      TEXT NOT NULL,
    UNIQUE(run_id, problem_id, teacher)
  );
  CREATE INDEX IF NOT EXISTS idx_classroom_responses_run ON classroom_responses(run_id, problem_id);

  CREATE TABLE IF NOT EXISTS classroom_judgments (
    id              TEXT PRIMARY KEY,
    run_id          TEXT NOT NULL REFERENCES classroom_runs(id) ON DELETE CASCADE,
    problem_id      TEXT NOT NULL REFERENCES classroom_problems(id) ON DELETE CASCADE,
    response_id     TEXT NOT NULL REFERENCES classroom_responses(id) ON DELETE CASCADE,
    judge           TEXT NOT NULL,
    score           INTEGER NOT NULL,
    reasons         TEXT NOT NULL DEFAULT '',
    raw             TEXT NOT NULL DEFAULT '{}',
    created_at      TEXT NOT NULL,
    UNIQUE(run_id, response_id, judge)
  );
  CREATE INDEX IF NOT EXISTS idx_classroom_judgments_run ON classroom_judgments(run_id, response_id);

  CREATE TABLE IF NOT EXISTS classroom_datasets (
    id              TEXT PRIMARY KEY,
    run_id          TEXT NOT NULL REFERENCES classroom_runs(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL,
    path            TEXT NOT NULL,
    n_rows          INTEGER NOT NULL DEFAULT 0,
    sha256          TEXT,
    meta            TEXT NOT NULL DEFAULT '{}',
    created_at      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_classroom_datasets_run ON classroom_datasets(run_id, kind);

  CREATE TABLE IF NOT EXISTS classroom_adapters (
    id              TEXT PRIMARY KEY,
    run_id          TEXT NOT NULL REFERENCES classroom_runs(id) ON DELETE CASCADE,
    stage           TEXT NOT NULL,
    pod_path        TEXT NOT NULL,
    config          TEXT NOT NULL DEFAULT '{}',
    status          TEXT NOT NULL DEFAULT 'pending',
    metrics         TEXT NOT NULL DEFAULT '{}',
    started_at      TEXT,
    finished_at     TEXT,
    created_at      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_classroom_adapters_run ON classroom_adapters(run_id, stage);

  CREATE TABLE IF NOT EXISTS classroom_evals (
    id              TEXT PRIMARY KEY,
    run_id          TEXT NOT NULL REFERENCES classroom_runs(id) ON DELETE CASCADE,
    setup           TEXT NOT NULL,
    problem_id      TEXT REFERENCES classroom_problems(id) ON DELETE SET NULL,
    rating          REAL,
    beats_baseline  INTEGER,
    payload         TEXT NOT NULL DEFAULT '{}',
    created_at      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_classroom_evals_run ON classroom_evals(run_id, setup);
`);

// --- Helpers internes -----------------------------------------------------

function isoNow(): string {
  return new Date().toISOString();
}

function safeParse<T>(s: string, fallback: T): T {
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

function rowToRun(row: {
  id: string;
  job_id: string | null;
  name: string;
  status: string;
  phase: string;
  config: string;
  cost_usd: number;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
  error: string | null;
}): ClassroomRun {
  return {
    id: row.id,
    jobId: row.job_id,
    name: row.name,
    status: row.status as ClassroomStatus,
    phase: row.phase as ClassroomPhase,
    config: safeParse<ClassroomConfig>(row.config, {
      teachers: [],
      judges: [],
      budgetUsd: 0,
      nProblems: 0,
    }),
    costUsd: row.cost_usd,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    error: row.error,
  };
}

// --- Runs -----------------------------------------------------------------

export function createRun(input: {
  name: string;
  config: ClassroomConfig;
  jobId?: string | null;
}): ClassroomRun {
  const id = randomUUID();
  const now = isoNow();
  db.prepare(
    `INSERT INTO classroom_runs (id, job_id, name, status, phase, config, cost_usd, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', 'extract', ?, 0, ?, ?)`,
  ).run(
    id,
    input.jobId ?? null,
    input.name,
    JSON.stringify(input.config),
    now,
    now,
  );
  return getRun(id)!;
}

export function getRun(id: string): ClassroomRun | null {
  const row = db
    .prepare(
      `SELECT id, job_id, name, status, phase, config, cost_usd, started_at, finished_at, created_at, updated_at, error
       FROM classroom_runs WHERE id = ?`,
    )
    .get(id) as Parameters<typeof rowToRun>[0] | undefined;
  return row ? rowToRun(row) : null;
}

export function listRuns(limit = 50): ClassroomRun[] {
  const rows = db
    .prepare(
      `SELECT id, job_id, name, status, phase, config, cost_usd, started_at, finished_at, created_at, updated_at, error
       FROM classroom_runs ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .all(limit) as Array<Parameters<typeof rowToRun>[0]>;
  return rows.map(rowToRun);
}

export function updateRunStatus(
  id: string,
  status: ClassroomStatus,
  opts: { phase?: ClassroomPhase; error?: string | null } = {},
): void {
  const now = isoNow();
  const setStartedAt = status === "running" ? ", started_at = COALESCE(started_at, ?)" : "";
  const setFinishedAt =
    status === "completed" || status === "failed" || status === "cancelled"
      ? ", finished_at = ?"
      : "";
  const sql = `UPDATE classroom_runs
               SET status = ?, updated_at = ?
               ${opts.phase ? ", phase = ?" : ""}
               ${setStartedAt}
               ${setFinishedAt}
               ${opts.error !== undefined ? ", error = ?" : ""}
               WHERE id = ?`;
  const params: unknown[] = [status, now];
  if (opts.phase) params.push(opts.phase);
  if (setStartedAt) params.push(now);
  if (setFinishedAt) params.push(now);
  if (opts.error !== undefined) params.push(opts.error);
  params.push(id);
  db.prepare(sql).run(...(params as never[]));
}

export function updateRunPhase(id: string, phase: ClassroomPhase): void {
  db.prepare(
    `UPDATE classroom_runs SET phase = ?, updated_at = ? WHERE id = ?`,
  ).run(phase, isoNow(), id);
}

export function addRunCost(id: string, deltaUsd: number): void {
  db.prepare(
    `UPDATE classroom_runs SET cost_usd = cost_usd + ?, updated_at = ? WHERE id = ?`,
  ).run(deltaUsd, isoNow(), id);
}

// --- Problems -------------------------------------------------------------

export function insertProblem(p: {
  id: string;
  runId: string;
  split: "train" | "holdout";
  source: string;
  prompt: string;
  meta?: Record<string, unknown>;
}): void {
  db.prepare(
    `INSERT INTO classroom_problems (id, run_id, split, source, prompt, meta, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    p.id,
    p.runId,
    p.split,
    p.source,
    p.prompt,
    JSON.stringify(p.meta ?? {}),
    isoNow(),
  );
}

export function listProblems(runId: string, split?: "train" | "holdout"): ClassroomProblem[] {
  const sql = split
    ? `SELECT id, run_id, split, source, prompt, meta, created_at FROM classroom_problems WHERE run_id = ? AND split = ? ORDER BY rowid ASC`
    : `SELECT id, run_id, split, source, prompt, meta, created_at FROM classroom_problems WHERE run_id = ? ORDER BY rowid ASC`;
  const rows = (split ? db.prepare(sql).all(runId, split) : db.prepare(sql).all(runId)) as Array<{
    id: string;
    run_id: string;
    split: string;
    source: string;
    prompt: string;
    meta: string;
    created_at: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    runId: r.run_id,
    split: r.split as "train" | "holdout",
    source: r.source,
    prompt: r.prompt,
    meta: safeParse<Record<string, unknown>>(r.meta, {}),
    createdAt: r.created_at,
  }));
}

// --- Responses ------------------------------------------------------------

export function insertResponse(r: Omit<ClassroomResponse, "id" | "createdAt"> & { id?: string }): ClassroomResponse {
  const id = r.id ?? randomUUID();
  const now = isoNow();
  db.prepare(
    `INSERT OR IGNORE INTO classroom_responses (id, run_id, problem_id, teacher, content, latency_ms, cost_usd, error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    r.runId,
    r.problemId,
    r.teacher,
    r.content,
    r.latencyMs,
    r.costUsd,
    r.error,
    now,
  );
  return { ...r, id, createdAt: now };
}

export function listResponses(runId: string, problemId?: string): ClassroomResponse[] {
  const sql = problemId
    ? `SELECT id, run_id, problem_id, teacher, content, latency_ms, cost_usd, error, created_at FROM classroom_responses WHERE run_id = ? AND problem_id = ? ORDER BY rowid ASC`
    : `SELECT id, run_id, problem_id, teacher, content, latency_ms, cost_usd, error, created_at FROM classroom_responses WHERE run_id = ? ORDER BY rowid ASC`;
  const rows = (problemId
    ? db.prepare(sql).all(runId, problemId)
    : db.prepare(sql).all(runId)) as Array<{
    id: string;
    run_id: string;
    problem_id: string;
    teacher: string;
    content: string;
    latency_ms: number | null;
    cost_usd: number | null;
    error: string | null;
    created_at: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    runId: r.run_id,
    problemId: r.problem_id,
    teacher: r.teacher,
    content: r.content,
    latencyMs: r.latency_ms,
    costUsd: r.cost_usd,
    error: r.error,
    createdAt: r.created_at,
  }));
}

// --- Judgments ------------------------------------------------------------

export function insertJudgment(j: Omit<ClassroomJudgment, "id" | "createdAt"> & { id?: string }): ClassroomJudgment {
  const id = j.id ?? randomUUID();
  const now = isoNow();
  db.prepare(
    `INSERT OR IGNORE INTO classroom_judgments (id, run_id, problem_id, response_id, judge, score, reasons, raw, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    j.runId,
    j.problemId,
    j.responseId,
    j.judge,
    j.score,
    j.reasons,
    JSON.stringify(j.raw),
    now,
  );
  return { ...j, id, createdAt: now };
}

export function listJudgments(runId: string): ClassroomJudgment[] {
  const rows = db
    .prepare(
      `SELECT id, run_id, problem_id, response_id, judge, score, reasons, raw, created_at
       FROM classroom_judgments WHERE run_id = ? ORDER BY rowid ASC`,
    )
    .all(runId) as Array<{
    id: string;
    run_id: string;
    problem_id: string;
    response_id: string;
    judge: string;
    score: number;
    reasons: string;
    raw: string;
    created_at: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    runId: r.run_id,
    problemId: r.problem_id,
    responseId: r.response_id,
    judge: r.judge,
    score: r.score,
    reasons: r.reasons,
    raw: safeParse<Record<string, unknown>>(r.raw, {}),
    createdAt: r.created_at,
  }));
}

// --- Datasets -------------------------------------------------------------

export function insertDataset(d: Omit<ClassroomDataset, "id" | "createdAt"> & { id?: string }): ClassroomDataset {
  const id = d.id ?? randomUUID();
  const now = isoNow();
  db.prepare(
    `INSERT INTO classroom_datasets (id, run_id, kind, path, n_rows, sha256, meta, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, d.runId, d.kind, d.path, d.nRows, d.sha256, JSON.stringify(d.meta), now);
  return { ...d, id, createdAt: now };
}

export function listDatasets(runId: string): ClassroomDataset[] {
  const rows = db
    .prepare(
      `SELECT id, run_id, kind, path, n_rows, sha256, meta, created_at FROM classroom_datasets WHERE run_id = ? ORDER BY rowid ASC`,
    )
    .all(runId) as Array<{
    id: string;
    run_id: string;
    kind: string;
    path: string;
    n_rows: number;
    sha256: string | null;
    meta: string;
    created_at: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    runId: r.run_id,
    kind: r.kind as "sft" | "dpo" | "holdout",
    path: r.path,
    nRows: r.n_rows,
    sha256: r.sha256,
    meta: safeParse<Record<string, unknown>>(r.meta, {}),
    createdAt: r.created_at,
  }));
}

// --- Adapters -------------------------------------------------------------

export function insertAdapter(a: Omit<ClassroomAdapter, "id" | "createdAt"> & { id?: string }): ClassroomAdapter {
  const id = a.id ?? randomUUID();
  const now = isoNow();
  db.prepare(
    `INSERT INTO classroom_adapters (id, run_id, stage, pod_path, config, status, metrics, started_at, finished_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    a.runId,
    a.stage,
    a.podPath,
    JSON.stringify(a.config),
    a.status,
    JSON.stringify(a.metrics),
    a.startedAt,
    a.finishedAt,
    now,
  );
  return { ...a, id, createdAt: now };
}

export function updateAdapterStatus(
  id: string,
  status: ClassroomAdapter["status"],
  patch: { metrics?: Record<string, unknown>; finishedAt?: string | null } = {},
): void {
  const sets: string[] = ["status = ?"];
  const params: unknown[] = [status];
  if (patch.metrics !== undefined) {
    sets.push("metrics = ?");
    params.push(JSON.stringify(patch.metrics));
  }
  if (patch.finishedAt !== undefined) {
    sets.push("finished_at = ?");
    params.push(patch.finishedAt);
  }
  if (status === "running") {
    sets.push("started_at = COALESCE(started_at, ?)");
    params.push(isoNow());
  }
  params.push(id);
  db.prepare(`UPDATE classroom_adapters SET ${sets.join(", ")} WHERE id = ?`).run(
    ...(params as never[]),
  );
}

export function listAdapters(runId: string): ClassroomAdapter[] {
  const rows = db
    .prepare(
      `SELECT id, run_id, stage, pod_path, config, status, metrics, started_at, finished_at, created_at
       FROM classroom_adapters WHERE run_id = ? ORDER BY rowid ASC`,
    )
    .all(runId) as Array<{
    id: string;
    run_id: string;
    stage: string;
    pod_path: string;
    config: string;
    status: string;
    metrics: string;
    started_at: string | null;
    finished_at: string | null;
    created_at: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    runId: r.run_id,
    stage: r.stage as "sft" | "dpo",
    podPath: r.pod_path,
    config: safeParse<Record<string, unknown>>(r.config, {}),
    status: r.status as ClassroomAdapter["status"],
    metrics: safeParse<Record<string, unknown>>(r.metrics, {}),
    startedAt: r.started_at,
    finishedAt: r.finished_at,
    createdAt: r.created_at,
  }));
}

// --- Evals ----------------------------------------------------------------

export function insertEval(e: Omit<ClassroomEval, "id" | "createdAt"> & { id?: string }): ClassroomEval {
  const id = e.id ?? randomUUID();
  const now = isoNow();
  db.prepare(
    `INSERT INTO classroom_evals (id, run_id, setup, problem_id, rating, beats_baseline, payload, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    e.runId,
    e.setup,
    e.problemId,
    e.rating,
    e.beatsBaseline === null ? null : e.beatsBaseline ? 1 : 0,
    JSON.stringify(e.payload),
    now,
  );
  return { ...e, id, createdAt: now };
}

export function listEvals(runId: string): ClassroomEval[] {
  const rows = db
    .prepare(
      `SELECT id, run_id, setup, problem_id, rating, beats_baseline, payload, created_at
       FROM classroom_evals WHERE run_id = ? ORDER BY rowid ASC`,
    )
    .all(runId) as Array<{
    id: string;
    run_id: string;
    setup: string;
    problem_id: string | null;
    rating: number | null;
    beats_baseline: number | null;
    payload: string;
    created_at: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    runId: r.run_id,
    setup: r.setup,
    problemId: r.problem_id,
    rating: r.rating,
    beatsBaseline: r.beats_baseline === null ? null : r.beats_baseline === 1,
    payload: safeParse<Record<string, unknown>>(r.payload, {}),
    createdAt: r.created_at,
  }));
}

// --- Résumé -----------------------------------------------------------------

export function runSummary(id: string): ClassroomRunSummary | null {
  const run = getRun(id);
  if (!run) return null;
  const count = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE run_id = ?`).get(id) as { n: number }).n;
  return {
    run,
    counts: {
      problems: count("classroom_problems"),
      responses: count("classroom_responses"),
      judgments: count("classroom_judgments"),
      datasets: count("classroom_datasets"),
      adapters: count("classroom_adapters"),
      evals: count("classroom_evals"),
    },
  };
}
