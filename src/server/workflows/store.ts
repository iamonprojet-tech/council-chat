// PR-B v0.89.0 — Persistance SQLite des workflows + steps.

import { randomUUID } from "node:crypto";
import { db } from "../db.ts";
import type {
  WorkflowRow,
  WorkflowStatus,
  WorkflowStepRow,
  StepStatus,
  WorkflowStepSpec,
} from "./types.ts";

interface DbWorkflow {
  id: string;
  user_id: string;
  title: string;
  goal: string;
  dag_json: string;
  status: string;
  current_step: number;
  confirm_id: string | null;
  test_mode: number;
  cost_usd: number;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  payload_sha256: string | null;
  proposal_message_id: string | null;
  expires_at: string | null;
}

interface DbStep {
  id: string;
  workflow_id: string;
  step_index: number;
  tool_id: string;
  args_json: string;
  depends_on: string;
  status: string;
  result_json: string | null;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
}

function asStatus(s: string): WorkflowStatus {
  return s === "running" ||
    s === "paused" ||
    s === "done" ||
    s === "failed" ||
    s === "cancelled" ||
    s === "pending_approval" ||
    s === "expired"
    ? (s as WorkflowStatus)
    : "planned";
}

function asStepStatus(s: string): StepStatus {
  return s === "running" || s === "done" || s === "failed" || s === "skipped"
    ? (s as StepStatus)
    : "pending";
}

function safeParseSpecs(json: string): WorkflowStepSpec[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? (v as WorkflowStepSpec[]) : [];
  } catch {
    return [];
  }
}

function safeParseNums(json: string): number[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is number => typeof x === "number") : [];
  } catch {
    return [];
  }
}

function safeParseObj(json: string): Record<string, unknown> {
  try {
    const v = JSON.parse(json);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function rowToWorkflow(r: DbWorkflow): WorkflowRow {
  return {
    id: r.id,
    user_id: r.user_id,
    title: r.title,
    goal: r.goal,
    dag: safeParseSpecs(r.dag_json),
    status: asStatus(r.status),
    current_step: r.current_step,
    confirm_id: r.confirm_id,
    test_mode: r.test_mode === 1,
    cost_usd: r.cost_usd,
    error: r.error,
    created_at: r.created_at,
    started_at: r.started_at,
    finished_at: r.finished_at,
    payload_sha256: r.payload_sha256 ?? null,
    proposal_message_id: r.proposal_message_id ?? null,
    expires_at: r.expires_at ?? null,
  };
}

function rowToStep(r: DbStep): WorkflowStepRow {
  let result: unknown = null;
  try {
    result = r.result_json ? JSON.parse(r.result_json) : null;
  } catch {
    result = null;
  }
  return {
    id: r.id,
    workflow_id: r.workflow_id,
    step_index: r.step_index,
    tool_id: r.tool_id,
    args: safeParseObj(r.args_json),
    depends_on: safeParseNums(r.depends_on),
    status: asStepStatus(r.status),
    result,
    error: r.error,
    started_at: r.started_at,
    finished_at: r.finished_at,
  };
}

export interface CreateWorkflowInput {
  id?: string;
  user_id: string;
  title: string;
  goal: string;
  dag: WorkflowStepSpec[];
  test_mode?: boolean;
  // PR-AGENCY v0.93.0
  initial_status?: WorkflowStatus;
  payload_sha256?: string | null;
  proposal_message_id?: string | null;
  expires_at?: string | null;
}

export function createWorkflow(input: CreateWorkflowInput): WorkflowRow {
  const id = input.id ?? randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO workflows
     (id, user_id, title, goal, dag_json, status, current_step, confirm_id, test_mode, cost_usd, error, created_at, started_at, finished_at, payload_sha256, proposal_message_id, expires_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    input.user_id,
    input.title,
    input.goal,
    JSON.stringify(input.dag),
    input.initial_status ?? "planned",
    0,
    null,
    input.test_mode ? 1 : 0,
    0,
    null,
    now,
    null,
    null,
    input.payload_sha256 ?? null,
    input.proposal_message_id ?? null,
    input.expires_at ?? null,
  );
  for (const spec of input.dag) {
    db.prepare(
      `INSERT INTO workflow_steps
       (id, workflow_id, step_index, tool_id, args_json, depends_on, status, result_json, error, started_at, finished_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      randomUUID(),
      id,
      spec.index,
      spec.tool_id,
      JSON.stringify(spec.args),
      JSON.stringify(spec.depends_on),
      "pending",
      null,
      null,
      null,
      null,
    );
  }
  return getWorkflow(id)!;
}

export function getWorkflow(id: string): WorkflowRow | null {
  const row = db.prepare("SELECT * FROM workflows WHERE id=?").get(id) as unknown as
    | DbWorkflow
    | undefined;
  return row ? rowToWorkflow(row) : null;
}

export function listWorkflows(user_id: string, limit = 50): WorkflowRow[] {
  const rows = db
    .prepare(
      "SELECT * FROM workflows WHERE user_id=? ORDER BY created_at DESC LIMIT ?",
    )
    .all(user_id, Math.max(1, Math.min(500, limit))) as unknown as DbWorkflow[];
  return rows.map(rowToWorkflow);
}

export function listSteps(workflow_id: string): WorkflowStepRow[] {
  const rows = db
    .prepare("SELECT * FROM workflow_steps WHERE workflow_id=? ORDER BY step_index")
    .all(workflow_id) as unknown as DbStep[];
  return rows.map(rowToStep);
}

export function updateWorkflow(
  id: string,
  patch: Partial<{
    status: WorkflowStatus;
    current_step: number;
    confirm_id: string | null;
    cost_usd: number;
    error: string | null;
    started_at: string | null;
    finished_at: string | null;
    payload_sha256: string | null;
    proposal_message_id: string | null;
    expires_at: string | null;
  }>,
): void {
  const sets: string[] = [];
  const vals: (string | number | null)[] = [];
  for (const [k, v] of Object.entries(patch)) {
    sets.push(`${k}=?`);
    vals.push(v as string | number | null);
  }
  if (sets.length === 0) return;
  vals.push(id);
  db.prepare(`UPDATE workflows SET ${sets.join(", ")} WHERE id=?`).run(...vals);
}

export function updateStep(
  workflow_id: string,
  step_index: number,
  patch: Partial<{
    status: StepStatus;
    result: unknown;
    error: string | null;
    started_at: string | null;
    finished_at: string | null;
  }>,
): void {
  const sets: string[] = [];
  const vals: (string | number | null)[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (k === "result") {
      sets.push("result_json=?");
      vals.push(v === undefined ? null : JSON.stringify(v));
    } else {
      sets.push(`${k}=?`);
      vals.push(v as string | number | null);
    }
  }
  if (sets.length === 0) return;
  vals.push(workflow_id, step_index);
  db.prepare(
    `UPDATE workflow_steps SET ${sets.join(", ")} WHERE workflow_id=? AND step_index=?`,
  ).run(...vals);
}

export function _resetForTest(): void {
  db.exec("DELETE FROM workflow_steps; DELETE FROM workflows;");
}

// PR-V101 Bug 1 — Dédup : retourne le workflow pending_approval le plus
// récent d'un user pour un goal donné dans une fenêtre temporelle. Sert au
// council multi-IA : si plusieurs IAs proposent la même chose, on prend
// le premier seulement.
export function findRecentPendingProposal(
  user_id: string,
  goal: string,
  withinMs: number,
): WorkflowRow | null {
  const cutoff = new Date(Date.now() - withinMs).toISOString();
  const row = db
    .prepare(
      `SELECT * FROM workflows
       WHERE user_id = ? AND status = 'pending_approval'
       AND goal = ? AND created_at >= ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(user_id, goal, cutoff) as DbWorkflow | undefined;
  if (!row) return null;
  return rowToWorkflow(row);
}

// PR-V101.2 — Dédup par payload_sha256 (= tool_id + args canoniques).
// Plus robuste que par goal car les IAs varient leur formulation
// "Lire le h1 de duckduckgo.com" / "...sur duckduckgo.com" / "...via extension"
// mais le payload_sha256 est identique pour la même action. Cherche tous
// les statuts non-terminés ET les statuts terminés récents (pour bloquer
// les re-soumissions trop rapides).
export function findRecentWorkflowByPayload(
  user_id: string,
  payload_sha256: string,
  withinMs: number,
): WorkflowRow | null {
  const cutoff = new Date(Date.now() - withinMs).toISOString();
  const row = db
    .prepare(
      `SELECT * FROM workflows
       WHERE user_id = ? AND payload_sha256 = ?
       AND created_at >= ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(user_id, payload_sha256, cutoff) as DbWorkflow | undefined;
  if (!row) return null;
  return rowToWorkflow(row);
}

// PR-AGENCY v0.93.0 — passe à "expired" tous les workflows pending_approval
// dont expires_at est dépassé. À appeler avant tout listing UI / approve.
// Retourne le nb de workflows expirés.
export function expireOldProposals(now = new Date()): number {
  const cutoff = now.toISOString();
  const rows = db
    .prepare(
      "SELECT id FROM workflows WHERE status='pending_approval' AND expires_at IS NOT NULL AND expires_at <= ?",
    )
    .all(cutoff) as { id: string }[];
  if (rows.length === 0) return 0;
  for (const r of rows) {
    db.prepare(
      "UPDATE workflows SET status='expired', error='TTL pending_approval dépassé', finished_at=? WHERE id=?",
    ).run(cutoff, r.id);
  }
  return rows.length;
}
