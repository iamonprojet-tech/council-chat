// Boby builder — Persistance SQLite des runs du MOTEUR multi-IA générique.
//
// Calqué sur agentic/store.ts (idiomes node:sqlite + allowlist UPDATE H5). Un
// `engine_runs` row = un objectif orchestré en 4 phases (plan → exécution →
// revue → livraison), avec l'état cross-phase resumable et les références des
// artefacts produits (workflow_plan_id, agentic_run_id, patch_proposal_id).
// La table est créée dans db.ts (CREATE TABLE IF NOT EXISTS engine_runs).

import { randomUUID } from "node:crypto";
import { db, updateProject } from "../db.ts";
import { projectStatusForEngineStatus } from "../projects/engine_projection.ts";
import type { EngineWorkspaceAccessMode } from "./workspace_context.ts";

export type EngineRunStatus =
  | "created"
  | "planning"
  | "awaiting_plan_approval"
  | "executing"
  | "reviewing"
  | "delivering"
  | "done"
  | "aborted"
  | "error"
  | "interrupted";

export type EnginePhase = "plan" | "execute" | "verify" | "review" | "deliver" | null;

/** SELF_EVOLUTION_INTAKE_V1 — intention de la mission (colonne engine_runs.mode). */
export type EngineRunMode = "engine" | "audit" | "evolution";

export interface EngineRunRow {
  id: string;
  conversation_id: string;
  project_id: string | null;
  goal: string;
  status: EngineRunStatus;
  phase: EnginePhase;
  workflow_plan_id: string | null;
  agentic_run_id: string | null;
  patch_proposal_id: string | null;
  /** PR#3 — ref tools_pending_confirm quand status='awaiting_plan_approval'. */
  confirm_id: string | null;
  access_mode: EngineWorkspaceAccessMode;
  test_mode: boolean;
  /** SELF_EVOLUTION_INTAKE_V1 — 'audit' | 'evolution' pour boby-self, sinon 'engine'. */
  mode: EngineRunMode;
  error: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

interface DbEngineRun {
  id: string;
  conversation_id: string;
  project_id: string | null;
  goal: string;
  status: string;
  phase: string | null;
  workflow_plan_id: string | null;
  agentic_run_id: string | null;
  patch_proposal_id: string | null;
  confirm_id: string | null;
  access_mode: string;
  test_mode: number;
  mode: string;
  error: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

const VALID_STATUS: ReadonlySet<string> = new Set([
  "created", "planning", "awaiting_plan_approval", "executing", "reviewing",
  "delivering", "done", "aborted", "error", "interrupted",
]);

function asStatus(s: string): EngineRunStatus {
  return VALID_STATUS.has(s) ? (s as EngineRunStatus) : "created";
}

function asPhase(p: string | null): EnginePhase {
  return p === "plan" || p === "execute" || p === "verify" || p === "review" || p === "deliver" ? p : null;
}

function asAccessMode(value: string): EngineWorkspaceAccessMode {
  return value === "WRITE" ? "WRITE" : "READ_ONLY";
}

function asMode(value: string): EngineRunMode {
  return value === "audit" || value === "evolution" ? value : "engine";
}

function rowToRun(r: DbEngineRun): EngineRunRow {
  return {
    id: r.id,
    conversation_id: r.conversation_id,
    project_id: r.project_id,
    goal: r.goal,
    status: asStatus(r.status),
    phase: asPhase(r.phase),
    workflow_plan_id: r.workflow_plan_id,
    agentic_run_id: r.agentic_run_id,
    patch_proposal_id: r.patch_proposal_id,
    confirm_id: r.confirm_id ?? null,
    access_mode: asAccessMode(r.access_mode),
    test_mode: r.test_mode === 1,
    mode: asMode(r.mode),
    error: r.error,
    created_at: r.created_at,
    updated_at: r.updated_at,
    finished_at: r.finished_at,
  };
}

export interface CreateEngineRunInput {
  id?: string;
  conversation_id: string;
  goal: string;
  project_id?: string | null;
  access_mode?: EngineWorkspaceAccessMode;
  test_mode?: boolean;
  mode?: EngineRunMode;
}

export function createEngineRun(input: CreateEngineRunInput): EngineRunRow {
  const id = input.id ?? randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO engine_runs
       (id, conversation_id, project_id, goal, status, phase, workflow_plan_id,
        agentic_run_id, patch_proposal_id, access_mode, test_mode, mode, error, created_at, updated_at, finished_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    input.conversation_id,
    input.project_id ?? null,
    input.goal,
    "created",
    null,
    null,
    null,
    null,
    input.access_mode ?? "WRITE",
    input.test_mode ? 1 : 0,
    input.mode ?? "engine",
    null,
    now,
    now,
    null,
  );
  const run = getEngineRun(id)!;
  if (run.project_id) syncProjectStatusFromLatestEngineRun(run.project_id);
  return run;
}

export function getEngineRun(id: string): EngineRunRow | null {
  const row = db.prepare("SELECT * FROM engine_runs WHERE id=?").get(id) as unknown as
    | DbEngineRun
    | undefined;
  return row ? rowToRun(row) : null;
}

export function listEngineRuns(conversation_id: string, limit = 50): EngineRunRow[] {
  const rows = db
    .prepare("SELECT * FROM engine_runs WHERE conversation_id=? ORDER BY created_at DESC LIMIT ?")
    .all(conversation_id, Math.max(1, Math.min(500, limit))) as unknown as DbEngineRun[];
  return rows.map(rowToRun);
}

export function getLatestEngineRunForProject(project_id: string): EngineRunRow | null {
  const row = db.prepare(`SELECT * FROM engine_runs WHERE project_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(project_id) as unknown as DbEngineRun | undefined;
  return row ? rowToRun(row) : null;
}

export interface EngineRunLog { log: string | null; truncated: boolean }
export function getEngineRunLog(run_id: string): EngineRunLog {
  const row = db.prepare(`SELECT substr(content, ?) AS log, CASE WHEN length(content) > ? THEN 1 ELSE 0 END AS truncated FROM messages WHERE json_valid(meta) AND json_extract(meta, '$.engine_run_id') = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(-4000, 4000, run_id) as { log: string; truncated: number } | undefined;
  return row ? { log: row.log, truncated: row.truncated === 1 } : { log: null, truncated: false };
}

function syncProjectStatusFromLatestEngineRun(project_id: string): void {
  const latest = getLatestEngineRunForProject(project_id);
  if (latest) updateProject(project_id, { status: projectStatusForEngineStatus(latest.status) });
}

/**
 * Runs ACTIFS toutes conversations confondues (audit ticket unique
 * 2026-08-10, P1 #20).
 *
 * Le panneau ne listait que les runs de la conversation affichée : changer de
 * conversation faisait disparaître une mission en cours, sans qu'on sache si
 * elle tournait toujours. Une mission longue doit rester visible où qu'on
 * soit.
 */
export function listActiveEngineRuns(limit = 50): EngineRunRow[] {
  const rows = db
    .prepare(
      `SELECT * FROM engine_runs
       WHERE status IN ('planning','awaiting_plan_approval','executing','reviewing','delivering')
       ORDER BY created_at DESC LIMIT ?`,
    )
    .all(Math.max(1, Math.min(500, limit))) as unknown as DbEngineRun[];
  return rows.map(rowToRun);
}

/** Nombre de runs actifs (non terminaux) sur un projet — garde anti-conflit git. */
export function countActiveForProject(project_id: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM engine_runs
       WHERE project_id=? AND status IN ('planning','awaiting_plan_approval','executing','reviewing','delivering')`,
    )
    .get(project_id) as { n: number } | undefined;
  return row?.n ?? 0;
}

/**
 * Nombre de runs actifs pour une conversation. Ce verrou couvre la fenêtre où
 * un tour « nouveau projet » n'a pas encore de project_id : le verrou projet
 * ne peut donc pas encore empêcher deux councils/provisionnements concurrents.
 */
export function countActiveForConversation(conversation_id: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM engine_runs
       WHERE conversation_id=?
         AND status IN ('planning','awaiting_plan_approval','executing','reviewing','delivering')`,
    )
    .get(conversation_id) as { n: number } | undefined;
  return row?.n ?? 0;
}

// Hardening H5 — allowlist explicite des colonnes UPDATE.
const ALLOWED_FIELDS: ReadonlySet<string> = new Set([
  "project_id", "status", "phase", "workflow_plan_id", "agentic_run_id",
  "patch_proposal_id", "confirm_id", "error", "finished_at",
]);

export function updateEngineRun(
  id: string,
  patch: Partial<{
    project_id: string | null;
    status: EngineRunStatus;
    phase: EnginePhase;
    workflow_plan_id: string | null;
    agentic_run_id: string | null;
    patch_proposal_id: string | null;
    confirm_id: string | null;
    error: string | null;
    finished_at: string | null;
  }>,
): void {
  const sets: string[] = [];
  const vals: (string | number | null)[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (!ALLOWED_FIELDS.has(k)) {
      throw new Error(`updateEngineRun: champ non autorisé "${k}" (allowlist H5)`);
    }
    sets.push(`${k}=?`);
    vals.push(v as string | number | null);
  }
  if (sets.length === 0) return;
  sets.push("updated_at=?");
  vals.push(new Date().toISOString());
  vals.push(id);
  db.prepare(`UPDATE engine_runs SET ${sets.join(", ")} WHERE id=?`).run(...vals);
  const updated = getEngineRun(id);
  if (updated?.project_id) syncProjectStatusFromLatestEngineRun(updated.project_id);
}

/**
 * Au démarrage : tout run resté "actif" (crash inter-phase) est marqué
 * `interrupted` (pattern reconcileProjectsAtBoot). Renvoie le nombre réconcilié.
 */
export function reconcileEngineRunsAtBoot(): number {
  const now = new Date().toISOString();
  const res = db
    .prepare(
      `UPDATE engine_runs SET status='interrupted', error='réconcilié au démarrage (run orphelin)',
         updated_at=?, finished_at=?
       WHERE status IN ('planning','awaiting_plan_approval','executing','reviewing','delivering')`,
    )
    .run(now, now);
  return Number(res.changes ?? 0);
}

export function _resetForTest(): void {
  db.exec("DELETE FROM engine_runs;");
}
