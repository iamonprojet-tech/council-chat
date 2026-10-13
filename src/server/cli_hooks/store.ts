// Spec 008 — persistance du pont hooks CLI.
//
// Réutilise la connexion SQLite globale (db.ts). Tables créées à l'import
// (patron jobs/store.ts), colonne `executor_runs.cli_session_id` ajoutée par
// ALTER idempotent (patron db.ts). Le jeton par run n'est stocké que haché.

import { db } from "../db.ts";
import type { CliRunKind } from "./policy.ts";
import type { CliRunState } from "./state.ts";

db.exec(`
  CREATE TABLE IF NOT EXISTS cli_hook_runs (
    run_id        TEXT PRIMARY KEY,
    kind          TEXT NOT NULL,
    token_sha256  TEXT NOT NULL,
    enforce       INTEGER NOT NULL DEFAULT 0,
    state         TEXT NOT NULL DEFAULT 'registered',
    started_at    TEXT NOT NULL,
    ended_at      TEXT,
    exit_code     INTEGER,
    session_id    TEXT,
    cost_usd      REAL,
    tokens_in     INTEGER,
    tokens_out    INTEGER,
    context_used  INTEGER,
    context_size  INTEGER,
    denied_count  INTEGER NOT NULL DEFAULT 0,
    repeat_max    INTEGER NOT NULL DEFAULT 0,
    dropped       INTEGER NOT NULL DEFAULT 0,
    event_count   INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_cli_hook_runs_started ON cli_hook_runs(started_at);

  CREATE TABLE IF NOT EXISTS cli_hook_events (
    run_id        TEXT NOT NULL REFERENCES cli_hook_runs(run_id) ON DELETE CASCADE,
    seq           INTEGER NOT NULL,
    ts            TEXT NOT NULL,
    event         TEXT NOT NULL,
    tool_name     TEXT,
    decision      TEXT,
    payload_json  TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (run_id, seq)
  );
`);
try { db.exec("ALTER TABLE executor_runs ADD COLUMN cli_session_id TEXT"); } catch { /* déjà là */ }

export interface CliHookRunView {
  run_id: string;
  kind: CliRunKind;
  enforce: boolean;
  state: CliRunState;
  started_at: string;
  ended_at: string | null;
  exit_code: number | null;
  session_id: string | null;
  cost_usd: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
  context_used: number | null;
  context_size: number | null;
  denied_count: number;
  repeat_max: number;
  dropped: number;
  event_count: number;
}

export interface CliHookEventRow {
  run_id: string;
  seq: number;
  ts: string;
  event: string;
  tool_name: string | null;
  decision: string | null;
  payload: Record<string, unknown>;
}

export function insertCliHookRun(row: {
  runId: string;
  kind: CliRunKind;
  tokenSha256: string;
  enforce: boolean;
  startedAt: string;
}): void {
  db.prepare(
    `INSERT INTO cli_hook_runs (run_id, kind, token_sha256, enforce, state, started_at)
     VALUES (?, ?, ?, ?, 'registered', ?)`,
  ).run(row.runId, row.kind, row.tokenSha256, row.enforce ? 1 : 0, row.startedAt);
}

export type CliHookRunPatch = Partial<{
  state: CliRunState;
  ended_at: string;
  exit_code: number | null;
  session_id: string;
  cost_usd: number;
  tokens_in: number;
  tokens_out: number;
  context_used: number;
  context_size: number;
  denied_count: number;
  repeat_max: number;
  dropped: number;
  event_count: number;
}>;

const PATCH_COLUMNS: ReadonlySet<string> = new Set([
  "state", "ended_at", "exit_code", "session_id", "cost_usd", "tokens_in", "tokens_out",
  "context_used", "context_size", "denied_count", "repeat_max", "dropped", "event_count",
]);

/** UPDATE à colonnes allowlistées (patron updateRun) ; un seul statement par appel. */
export function updateCliHookRun(runId: string, patch: CliHookRunPatch): void {
  const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return;
  for (const [k] of entries) {
    if (!PATCH_COLUMNS.has(k)) throw new Error(`Colonnage dynamique invalide pour updateCliHookRun: ${k}`);
  }
  const sets = entries.map(([k]) => `${k} = ?`).join(", ");
  db.prepare(`UPDATE cli_hook_runs SET ${sets} WHERE run_id = ?`)
    .run(...entries.map(([, v]) => v as never), runId);
}

export function getCliHookRun(runId: string): CliHookRunView | null {
  const row = db.prepare(
    `SELECT run_id, kind, enforce, state, started_at, ended_at, exit_code, session_id, cost_usd,
            tokens_in, tokens_out, context_used, context_size, denied_count, repeat_max, dropped, event_count
     FROM cli_hook_runs WHERE run_id = ?`,
  ).get(runId) as (Omit<CliHookRunView, "enforce"> & { enforce: number }) | undefined;
  if (!row) return null;
  return { ...row, enforce: row.enforce === 1 };
}

export function insertCliHookEvent(row: {
  runId: string;
  seq: number;
  ts: string;
  event: string;
  toolName: string | null;
  decision: string | null;
  payloadJson: string;
}): void {
  db.prepare(
    `INSERT INTO cli_hook_events (run_id, seq, ts, event, tool_name, decision, payload_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(row.runId, row.seq, row.ts, row.event, row.toolName, row.decision, row.payloadJson);
}

export const EVENTS_LIMIT_MAX = 500;
export const EVENTS_LIMIT_DEFAULT = 100;

/** Pagination par `seq` strictement supérieur à `after` ; `limit` borné à 500. */
export function listCliHookEvents(
  runId: string,
  opts: { after?: number; limit?: number } = {},
): CliHookEventRow[] {
  const after = Number.isInteger(opts.after) && (opts.after as number) >= 0 ? (opts.after as number) : 0;
  const requested = Number.isInteger(opts.limit) && (opts.limit as number) > 0 ? (opts.limit as number) : EVENTS_LIMIT_DEFAULT;
  const limit = Math.min(requested, EVENTS_LIMIT_MAX);
  const rows = db.prepare(
    `SELECT run_id, seq, ts, event, tool_name, decision, payload_json
     FROM cli_hook_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`,
  ).all(runId, after, limit) as Array<Omit<CliHookEventRow, "payload"> & { payload_json: string }>;
  return rows.map(({ payload_json, ...rest }) => {
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(payload_json) as Record<string, unknown>;
    } catch {
      payload = {};
    }
    return { ...rest, payload };
  });
}

/** Purge des runs (et de leurs événements) démarrés avant `beforeIso`. Renvoie le nombre de runs supprimés. */
export function purgeCliHookRuns(beforeIso: string): number {
  db.prepare("DELETE FROM cli_hook_events WHERE run_id IN (SELECT run_id FROM cli_hook_runs WHERE started_at < ?)")
    .run(beforeIso);
  const r = db.prepare("DELETE FROM cli_hook_runs WHERE started_at < ?").run(beforeIso);
  return Number(r.changes);
}

/** `executor_runs.cli_session_id` : le session_id Claude d'un run executor, pour un futur `--resume`. */
export function setExecutorRunCliSessionId(runId: string, sessionId: string): void {
  db.prepare("UPDATE executor_runs SET cli_session_id = ? WHERE id = ?").run(sessionId, runId);
}

export function getExecutorRunCliSessionId(runId: string): string | null {
  const row = db.prepare("SELECT cli_session_id FROM executor_runs WHERE id = ?").get(runId) as
    | { cli_session_id: string | null }
    | undefined;
  return row?.cli_session_id ?? null;
}
