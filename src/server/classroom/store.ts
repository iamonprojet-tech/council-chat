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

  -- La clé porte sur (run_id, id), PAS sur id seul : les ids de problème sont
  -- DÉTERMINISTES (stable_id dans extract_dataset.py, ex. « commit_c4fefe… »),
  -- donc rejouer le pipeline sur le même corpus régénère exactement les mêmes
  -- ids. Avec id en clé primaire, la phase extract du 2e run mourait sur
  -- « UNIQUE constraint failed: classroom_problems.id » et l'Atelier ne
  -- pouvait jamais tourner deux fois. Un problème appartient à un run.
  CREATE TABLE IF NOT EXISTS classroom_problems (
    id              TEXT NOT NULL,
    run_id          TEXT NOT NULL REFERENCES classroom_runs(id) ON DELETE CASCADE,
    split           TEXT NOT NULL,
    source          TEXT NOT NULL,
    prompt          TEXT NOT NULL,
    meta            TEXT NOT NULL DEFAULT '{}',
    created_at      TEXT NOT NULL,
    PRIMARY KEY (run_id, id)
  );
  CREATE INDEX IF NOT EXISTS idx_classroom_problems_run ON classroom_problems(run_id, split);

  CREATE TABLE IF NOT EXISTS classroom_responses (
    id              TEXT NOT NULL,
    run_id          TEXT NOT NULL REFERENCES classroom_runs(id) ON DELETE CASCADE,
    problem_id      TEXT NOT NULL,
    teacher         TEXT NOT NULL,
    content         TEXT NOT NULL,
    latency_ms      INTEGER,
    cost_usd        REAL,
    error           TEXT,
    created_at      TEXT NOT NULL,
    UNIQUE(run_id, problem_id, teacher),
    -- Cible d'une FK composite depuis classroom_judgments : sans cette clé
    -- unique, SQLite refuse de référencer (run_id, id).
    PRIMARY KEY(run_id, id),
    FOREIGN KEY (run_id, problem_id)
      REFERENCES classroom_problems(run_id, id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_classroom_responses_run ON classroom_responses(run_id, problem_id);

  CREATE TABLE IF NOT EXISTS classroom_judgments (
    id              TEXT PRIMARY KEY,
    run_id          TEXT NOT NULL REFERENCES classroom_runs(id) ON DELETE CASCADE,
    problem_id      TEXT NOT NULL,
    response_id     TEXT NOT NULL,
    judge           TEXT NOT NULL,
    score           INTEGER NOT NULL,
    reasons         TEXT NOT NULL DEFAULT '',
    raw             TEXT NOT NULL DEFAULT '{}',
    created_at      TEXT NOT NULL,
    UNIQUE(run_id, response_id, judge),
    FOREIGN KEY (run_id, problem_id)
      REFERENCES classroom_problems(run_id, id) ON DELETE CASCADE,
    -- La FK portait sur response_id SEUL : rien n'empêchait un jugement du
    -- run B de référencer une réponse du run A (l'id de réponse est unique
    -- globalement, donc la contrainte était satisfaite). Le couple force la
    -- réponse à appartenir AU MÊME run que le jugement.
    FOREIGN KEY (run_id, response_id)
      REFERENCES classroom_responses(run_id, id) ON DELETE CASCADE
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
    problem_id      TEXT,
    rating          REAL,
    beats_baseline  INTEGER,
    payload         TEXT NOT NULL DEFAULT '{}',
    created_at      TEXT NOT NULL,
    -- CASCADE et non SET NULL : une FK composite ne peut pas annuler run_id,
    -- qui est NOT NULL. Sans effet pratique — les problèmes ne disparaissent
    -- qu'avec leur run, qui emporte déjà ses evals par la FK run_id.
    FOREIGN KEY (run_id, problem_id)
      REFERENCES classroom_problems(run_id, id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_classroom_evals_run ON classroom_evals(run_id, setup);

  -- Les logs n'étaient que diffusés en direct (bus mémoire) : rouvrir une
  -- session passée affichait un panneau vide, et le traceback d'un échec
  -- n'était consultable nulle part. On les persiste pour pouvoir les relire.
  CREATE TABLE IF NOT EXISTS classroom_logs (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id          TEXT NOT NULL REFERENCES classroom_runs(id) ON DELETE CASCADE,
    level           TEXT NOT NULL DEFAULT 'info',
    message         TEXT NOT NULL,
    created_at      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_classroom_logs_run ON classroom_logs(run_id, id);
`);

// --- Migration : PK (run_id, id) sur classroom_problems -------------------
//
// `CREATE TABLE IF NOT EXISTS` ne touche pas une table déjà créée : les bases
// existantes gardent l'ancienne PK sur `id` seul et continuent de planter en
// phase extract au 2e run. SQLite ne sait pas modifier une clé primaire, d'où
// la reconstruction. Les trois tables qui référençaient `classroom_problems(id)`
// suivent, avec une FK composite.
{
  const current = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='classroom_problems'")
    .get() as { sql?: string } | undefined;
  const legacyPk = current?.sql != null && /id\s+TEXT\s+PRIMARY\s+KEY/i.test(current.sql);

  // Deuxième motif de reconstruction : une base déjà passée à la PK composite
  // garde la FK `response_id` SEULE sur les jugements, qui laissait un jugement
  // du run B référencer une réponse du run A. Les deux cas partagent le même
  // bloc de reconstruction, qui est idempotent.
  const judgments = db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='classroom_judgments'")
    .get() as { sql?: string } | undefined;
  const legacyJudgmentFk =
    judgments?.sql != null &&
    !/REFERENCES\s+classroom_responses\s*\(\s*run_id\s*,\s*id\s*\)/i.test(judgments.sql);

  // Les enseignants régénèrent le même identifiant stable à chaque formation.
  const responsePk = db.prepare("PRAGMA table_info(classroom_responses)").all() as Array<{ name: string; pk: number }>;
  const globalResponsePk = responsePk.filter((column) => column.pk > 0).length === 1;
  if (legacyPk || legacyJudgmentFk || globalResponsePk) {
    // Les PRAGMA ne peuvent pas changer à l'intérieur d'une transaction : on
    // encadre, puis on rétablit systématiquement.
    db.exec("PRAGMA foreign_keys=OFF;");
    try {
      db.exec(`
        BEGIN;

        CREATE TABLE classroom_problems_mig (
          id              TEXT NOT NULL,
          run_id          TEXT NOT NULL REFERENCES classroom_runs(id) ON DELETE CASCADE,
          split           TEXT NOT NULL,
          source          TEXT NOT NULL,
          prompt          TEXT NOT NULL,
          meta            TEXT NOT NULL DEFAULT '{}',
          created_at      TEXT NOT NULL,
          PRIMARY KEY (run_id, id)
        );
        INSERT INTO classroom_problems_mig (id, run_id, split, source, prompt, meta, created_at)
          SELECT id, run_id, split, source, prompt, meta, created_at FROM classroom_problems;
        DROP TABLE classroom_problems;
        ALTER TABLE classroom_problems_mig RENAME TO classroom_problems;
        CREATE INDEX IF NOT EXISTS idx_classroom_problems_run ON classroom_problems(run_id, split);

        CREATE TABLE classroom_responses_mig (
          id              TEXT NOT NULL,
          run_id          TEXT NOT NULL REFERENCES classroom_runs(id) ON DELETE CASCADE,
          problem_id      TEXT NOT NULL,
          teacher         TEXT NOT NULL,
          content         TEXT NOT NULL,
          latency_ms      INTEGER,
          cost_usd        REAL,
          error           TEXT,
          created_at      TEXT NOT NULL,
          UNIQUE(run_id, problem_id, teacher),
          PRIMARY KEY(run_id, id),
          FOREIGN KEY (run_id, problem_id)
            REFERENCES classroom_problems(run_id, id) ON DELETE CASCADE
        );
        INSERT INTO classroom_responses_mig
          SELECT id, run_id, problem_id, teacher, content, latency_ms, cost_usd, error, created_at
          FROM classroom_responses;
        DROP TABLE classroom_responses;
        ALTER TABLE classroom_responses_mig RENAME TO classroom_responses;
        CREATE INDEX IF NOT EXISTS idx_classroom_responses_run ON classroom_responses(run_id, problem_id);

        CREATE TABLE classroom_judgments_mig (
          id              TEXT PRIMARY KEY,
          run_id          TEXT NOT NULL REFERENCES classroom_runs(id) ON DELETE CASCADE,
          problem_id      TEXT NOT NULL,
          response_id     TEXT NOT NULL,
          judge           TEXT NOT NULL,
          score           INTEGER NOT NULL,
          reasons         TEXT NOT NULL DEFAULT '',
          raw             TEXT NOT NULL DEFAULT '{}',
          created_at      TEXT NOT NULL,
          UNIQUE(run_id, response_id, judge),
          FOREIGN KEY (run_id, problem_id)
            REFERENCES classroom_problems(run_id, id) ON DELETE CASCADE,
          FOREIGN KEY (run_id, response_id)
            REFERENCES classroom_responses(run_id, id) ON DELETE CASCADE
        );
        INSERT INTO classroom_judgments_mig
          SELECT id, run_id, problem_id, response_id, judge, score, reasons, raw, created_at
          FROM classroom_judgments;
        DROP TABLE classroom_judgments;
        ALTER TABLE classroom_judgments_mig RENAME TO classroom_judgments;
        CREATE INDEX IF NOT EXISTS idx_classroom_judgments_run ON classroom_judgments(run_id, response_id);

        CREATE TABLE classroom_evals_mig (
          id              TEXT PRIMARY KEY,
          run_id          TEXT NOT NULL REFERENCES classroom_runs(id) ON DELETE CASCADE,
          setup           TEXT NOT NULL,
          problem_id      TEXT,
          rating          REAL,
          beats_baseline  INTEGER,
          payload         TEXT NOT NULL DEFAULT '{}',
          created_at      TEXT NOT NULL,
          FOREIGN KEY (run_id, problem_id)
            REFERENCES classroom_problems(run_id, id) ON DELETE CASCADE
        );
        INSERT INTO classroom_evals_mig
          SELECT id, run_id, setup, problem_id, rating, beats_baseline, payload, created_at
          FROM classroom_evals;
        DROP TABLE classroom_evals;
        ALTER TABLE classroom_evals_mig RENAME TO classroom_evals;
        CREATE INDEX IF NOT EXISTS idx_classroom_evals_run ON classroom_evals(run_id, setup);
      `);

      // Contrôle AVANT COMMIT, comme l'impose la procédure SQLite de
      // changement de schéma : les FK sont désactivées pendant la
      // reconstruction, donc rien n'a été vérifié. L'ancien schéma autorisait
      // des associations inter-runs qui deviennent des violations avec les FK
      // composites — mieux vaut le voir ici que plus tard (cross-review Codex).
      // Table par table, et PAS un `PRAGMA foreign_key_check` global : la base
      // porte des violations préexistantes sans rapport (work_orders pointant
      // vers des conversations supprimées) qui feraient échouer une migration
      // pourtant saine.
      const aVerifier = [
        "classroom_problems", "classroom_responses", "classroom_judgments", "classroom_evals",
      ];
      for (const table of aVerifier) {
        const violations = db.prepare(`PRAGMA foreign_key_check(${table})`).all() as unknown[];
        if (violations.length > 0) {
          db.exec("ROLLBACK;");
          throw new Error(
            `Migration classroom annulée : ${violations.length} violation(s) de clé ` +
              `étrangère sur ${table}. Base laissée intacte.`,
          );
        }
      }
      db.exec("COMMIT;");
    } catch (err) {
      try { db.exec("ROLLBACK;"); } catch { /* déjà annulée */ }
      throw err;
    } finally {
      db.exec("PRAGMA foreign_keys=ON;");
    }
  }
}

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
  // Upsert plutôt qu'INSERT nu : la phase extract peut être rejouée pour un
  // même run (reprise après échec) et les ids sont déterministes. `ON CONFLICT
  // DO UPDATE` et surtout PAS `INSERT OR REPLACE`, qui supprime puis réinsère
  // — et emporterait au passage les réponses et jugements liés par cascade.
  db.prepare(
    `INSERT INTO classroom_problems (id, run_id, split, source, prompt, meta, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(run_id, id) DO UPDATE SET
       split  = excluded.split,
       source = excluded.source,
       prompt = excluded.prompt,
       meta   = excluded.meta`,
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
  const result = db.prepare(
    `INSERT INTO classroom_responses (id, run_id, problem_id, teacher, content, latency_ms, cost_usd, error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(run_id, problem_id, teacher) DO NOTHING`,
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
  if (!result.changes) {
    const existing = listResponses(r.runId, r.problemId).find((row) => row.teacher === r.teacher);
    if (!existing) throw new Error("Réponse Classroom introuvable après insertion");
    return existing;
  }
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

// --- Logs -------------------------------------------------------------------

export interface ClassroomLogLine {
  level: "info" | "warn" | "error";
  message: string;
  createdAt: string;
}

export function insertLog(
  runId: string,
  message: string,
  level: "info" | "warn" | "error" = "info",
): void {
  db.prepare(
    `INSERT INTO classroom_logs (run_id, level, message, created_at) VALUES (?, ?, ?, ?)`,
  ).run(runId, level, message, isoNow());
}

/**
 * Logs d'un run, du plus ancien au plus récent. `limit` borne la lecture par la
 * FIN (un run bavard ne doit pas noyer le panneau ni la réponse HTTP) tout en
 * restituant les lignes dans l'ordre chronologique.
 */
export function listLogs(runId: string, limit = 2000): ClassroomLogLine[] {
  const rows = db
    .prepare(
      `SELECT level, message, created_at FROM classroom_logs
       WHERE run_id = ? ORDER BY id DESC LIMIT ?`,
    )
    .all(runId, limit) as Array<{ level: string; message: string; created_at: string }>;
  return rows
    .reverse()
    .map((r) => ({
      level: r.level as "info" | "warn" | "error",
      message: r.message,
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
