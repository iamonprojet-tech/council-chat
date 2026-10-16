// PR-B v0.89.0 — Persistance SQLite des workflows + steps.

import { randomUUID } from "node:crypto";
import { db } from "../db.ts";
import type { CostKind } from "../billing/task_cost.ts";
import { mergeAgentIds, parseAgentIds } from "../connectors/attribution.ts";
import { pushTrigger } from "../push/triggers.ts";
import { emitIfToValidate, emitLive, statusOf } from "../live.ts";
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
  cost_kind: CostKind | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  payload_sha256: string | null;
  proposal_message_id: string | null;
  expires_at: string | null;
  agent_ids_json: string;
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
    cost_kind: r.cost_kind,
    error: r.error,
    created_at: r.created_at,
    started_at: r.started_at,
    finished_at: r.finished_at,
    payload_sha256: r.payload_sha256 ?? null,
    proposal_message_id: r.proposal_message_id ?? null,
    expires_at: r.expires_at ?? null,
    agent_ids: parseAgentIds(r.agent_ids_json),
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
  agent_ids?: string[];
}

export function createWorkflow(input: CreateWorkflowInput): WorkflowRow {
  const id = input.id ?? randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO workflows
     (id, user_id, title, goal, dag_json, status, current_step, confirm_id, test_mode, cost_usd, error, created_at, started_at, finished_at, payload_sha256, proposal_message_id, expires_at, agent_ids_json)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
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
    JSON.stringify(mergeAgentIds([], input.agent_ids ?? [])),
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
  workflowChanged(id, null, input.initial_status ?? "planned", mergeAgentIds([], input.agent_ids ?? []));
  // Spec 003 — proposition (chat ou daemon autonomie) qui attend Bibi.
  if ((input.initial_status ?? "planned") === "pending_approval") {
    pushTrigger({ title: "Proposition à approuver", body: input.title, tag: `wf-pending-${id}` });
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

/** Projets du workflow (le Bureau par projet) : liens projet ↔ workflow et projet de la conversation de sa proposition. */
export function workflowProjectIds(w: Pick<WorkflowRow, "id" | "proposal_message_id">): string[] {
  const rows = db.prepare(
    `SELECT project_id FROM project_workflows WHERE workflow_id = ?
     UNION SELECT c.project_id FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE m.id = ? AND c.project_id IS NOT NULL`,
  ).all(w.id, w.proposal_message_id) as unknown as Array<{ project_id: string }>;
  return rows.map((r) => r.project_id);
}

export function listSteps(workflow_id: string): WorkflowStepRow[] {
  const rows = db
    .prepare("SELECT * FROM workflow_steps WHERE workflow_id=? ORDER BY step_index")
    .all(workflow_id) as unknown as DbStep[];
  return rows.map(rowToStep);
}

// Hardening 28-mai M5 — Allowlist explicite des champs UPDATE. TypeScript
// protège au compile mais Object.entries(patch) accepte n'importe quel
// payload à runtime → injection SQL via key (ex: "1; DROP TABLE"). Cette
// allowlist garantit que seuls les champs typés sont écrits, et throw sinon.
const ALLOWED_WORKFLOW_FIELDS: ReadonlySet<string> = new Set([
  "status", "current_step", "confirm_id", "cost_usd", "cost_kind", "error",
  "started_at", "finished_at", "payload_sha256", "proposal_message_id", "expires_at",
]);
const ALLOWED_STEP_FIELDS: ReadonlySet<string> = new Set([
  "status", "result", "error", "started_at", "finished_at",
]);

/** S.1 — rattache une confirmation réémise, seulement si le workflow attend encore l'ancienne. */
export function rebindPausedWorkflowConfirm(id: string, from: string, to: string): boolean {
  const ok = db.prepare("UPDATE workflows SET confirm_id=? WHERE id=? AND status='paused' AND confirm_id=?")
    .run(to, id, from).changes === 1;
  // Diffusé dans le même tour synchrone que la validation : les écrans relisent après elle.
  if (ok) emitLive({ type: "workflow.update", workflowId: id, status: "paused" });
  if (ok) emitLive({ type: "to_validate.changed" });
  return ok;
}

export function updateWorkflow(
  id: string,
  patch: Partial<{
    status: WorkflowStatus;
    current_step: number;
    confirm_id: string | null;
    cost_usd: number;
    cost_kind: CostKind | null;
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
    if (!ALLOWED_WORKFLOW_FIELDS.has(k)) {
      throw new Error(`updateWorkflow: champ non autorisé "${k}" (allowlist H5 hardening)`);
    }
    sets.push(`${k}=?`);
    vals.push(v as string | number | null);
  }
  if (sets.length === 0) return;
  vals.push(id);
  // Un workflow arrêté le reste : aucune écriture de statut (done/failed/
  // paused…) d'une exécution encore en vol ne peut écraser `cancelled`.
  const guard = patch.status !== undefined && patch.status !== "cancelled" ? " AND status != 'cancelled'" : "";
  const before = statusOf("workflows", id);
  const res = db.prepare(`UPDATE workflows SET ${sets.join(", ")} WHERE id=?${guard}`).run(...vals);
  // Temps réel : statut, nouvelle confirmation ou étape courante changés (affichés par l'Accueil et Le bureau).
  const status = patch.status ?? before;
  if (Number(res.changes ?? 0) > 0 && status && (status !== before || patch.confirm_id !== undefined || patch.current_step !== undefined)) {
    workflowChanged(id, before, status);
  }
  // Spec 003 — fin de workflow : une notification, titre lu en base.
  if (Number(res.changes ?? 0) > 0 && (patch.status === "done" || patch.status === "failed")) {
    const wf = getWorkflow(id);
    pushTrigger({
      title: patch.status === "done" ? "Workflow terminé" : "Workflow en échec",
      body: wf ? wf.title : id,
      tag: `wf-${patch.status}-${id}`,
    });
  }
}

/** Temps réel : statut diffusé ; proposition ou étape en pause = contenu d'« À valider ». */
function workflowChanged(id: string, before: string | null, status: string, agentIds: string[] = []): void {
  emitLive({ type: "workflow.update", workflowId: id, status, ...(agentIds.length ? { agentIds } : {}) });
  emitIfToValidate(["pending_approval", "paused"], before, status);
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
    if (!ALLOWED_STEP_FIELDS.has(k)) {
      throw new Error(`updateStep: champ non autorisé "${k}" (allowlist H5 hardening)`);
    }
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
    workflowChanged(r.id, "pending_approval", "expired");
  }
  return rows.length;
}

/**
 * Clôt au démarrage les workflows restés « running ». Un workflow « running »
 * appartient au processus qui l'exécutait — execute() ne rend la main qu'à la
 * fin — et rien ne le reprend. Après un redémarrage ce processus est mort, mais
 * la garde anti-double-dispatch d'execute() (status === "running" → no-op
 * ok:true) refuse tout nouvel appel : le workflow devient inexécutable À VIE, et
 * le projet lié reste « building » pour toujours (lifecycle.ts laisse intact un
 * projet dont le workflow tourne encore).
 *
 * Clôture en « failed », jamais de relance : un step à capacité external_write
 * ou monetary a pu aboutir chez le fournisseur avant la coupure, et le rejouer
 * le dupliquerait — c'est déjà la règle de NON_REPLAYABLE_CAPABILITIES.
 * Renvoie le nombre de workflows clos.
 */
export function reconcileRunningWorkflowsAtBoot(): number {
  const now = new Date().toISOString();
  const res = db
    .prepare(
      "UPDATE workflows SET status='failed', error='interrompu par un redémarrage du service', finished_at=? WHERE status='running'",
    )
    .run(now);
  return Number(res.changes ?? 0);
}
