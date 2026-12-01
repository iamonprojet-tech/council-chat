import { parseDriverIdentity, type DriverIdentity } from "./identity.ts";
// L1.3 (frontier P1.x) — Persistance SQLite des runs de la boucle agentique.
//
// Calqué sur workflows/store.ts (même idiomes node:sqlite + allowlist UPDATE
// H5 hardening). Un `agentic_runs` row = un objectif, son transcript OpenAI
// complet (messages_json) et, quand la boucle est en pause `needs_confirm`,
// l'état resumable (pending_json = queue de tool_calls restants + compteurs).
// `agentic_run_events` = trace ordonnée des appels d'outils (panneau cockpit).

import { randomUUID } from "node:crypto";
import { db } from "../db.ts";
import type { CostKind } from "../billing/task_cost.ts";
import { agentIdForDriver, mergeAgentIds, parseAgentIds } from "../connectors/attribution.ts";
import { emitIfToValidate, emitLive, statusOf } from "../live.ts";

export type AgenticRunStatus =
  | "running"
  | "needs_confirm"
  | "done"
  | "max_iterations"
  | "aborted"
  | "error"
  // 6.A.1 — kill-switch coût : plafond $ du run atteint.
  | "cost_exceeded"
  // Spec 007 — garde-fou gradué au palier `stopped` (opt-in guard.hard_stop).
  | "guard_stopped";

/** Un tool_call brut (format OpenAI) restant à traiter à la reprise. */
export interface PersistedToolCall {
  id: string;
  name: string;
  arguments: string;
}

/** État resumable persisté au moment d'une pause `needs_confirm`. */
export interface PendingState {
  /** tool_calls restants de l'assistant turn courant (tête = celui à confirmer). */
  queue: PersistedToolCall[];
  iteration: number;
  total_tool_calls: number;
  /** Coût $ cumulé estimé à la pause (6.A.1) — pour ne pas réinitialiser le
   *  plafond à la reprise. Optionnel (runs persistés avant 6.A.1). */
  cost_usd?: number;
}

export interface AgenticRunRow {
  driver_identity: DriverIdentity | null;
  /** IA du registre qui pilotent le run (vide : sans IA identifiée). */
  agent_ids: string[];
  id: string;
  user_id: string;
  conversation_id: string;
  goal: string;
  model: string;
  status: AgenticRunStatus;
  messages: Array<Record<string, unknown>>;
  pending: PendingState | null;
  confirm_id: string | null;
  pending_tool_id: string | null;
  iterations: number;
  tool_calls: number;
  test_mode: boolean;
  final_text: string | null;
  error: string | null;
  /** Spec 007 — dernier palier du garde-fou (null : jamais évalué / run antérieur). */
  guard_level: string | null;
  guard_reason: string | null;
  /** Coût cumulé du run ; null = non mesuré (aucun appel modèle chiffré). */
  cost_usd: number | null;
  cost_kind: CostKind | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export interface AgenticRunEventRow {
  id: number;
  run_id: string;
  seq: number;
  iteration: number;
  fn_name: string;
  tool_id: string | null;
  args: Record<string, unknown>;
  ok: boolean;
  blocked_by_safety: boolean;
  error: string | null;
  result_preview: string | null;
  created_at: string;
}

export type AgenticApprovalDecision = "approved" | "denied";

export interface AgenticApprovalReceipt {
  run_id: string;
  tool_id: string;
  decision: AgenticApprovalDecision;
}

const APPROVAL_EVENT_FN = "human_approval";

interface DbRun {
  driver_identity_json: string | null;
  agent_ids_json: string;
  id: string;
  user_id: string;
  conversation_id: string;
  goal: string;
  model: string;
  status: string;
  messages_json: string;
  pending_json: string | null;
  confirm_id: string | null;
  pending_tool_id: string | null;
  iterations: number;
  tool_calls: number;
  test_mode: number;
  final_text: string | null;
  error: string | null;
  guard_level: string | null;
  guard_reason: string | null;
  cost_usd: number | null;
  cost_kind: CostKind | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

interface DbEvent {
  id: number;
  run_id: string;
  seq: number;
  iteration: number;
  fn_name: string;
  tool_id: string | null;
  args_json: string;
  ok: number;
  blocked_by_safety: number;
  error: string | null;
  result_preview: string | null;
  created_at: string;
}

function asStatus(s: string): AgenticRunStatus {
  return s === "needs_confirm" ||
    s === "done" ||
    s === "max_iterations" ||
    s === "aborted" ||
    s === "error" ||
    s === "cost_exceeded" ||
    s === "guard_stopped"
    ? (s as AgenticRunStatus)
    : "running";
}

function safeParseMessages(json: string): Array<Record<string, unknown>> {
  try {
    const v = JSON.parse(json);
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x));
  } catch {
    return [];
  }
}

function safeParsePending(json: string | null): PendingState | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as Partial<PendingState>;
    if (!v || typeof v !== "object" || !Array.isArray(v.queue)) return null;
    return {
      queue: v.queue.filter(
        (q): q is PersistedToolCall =>
          !!q && typeof q === "object" &&
          typeof (q as PersistedToolCall).id === "string" &&
          typeof (q as PersistedToolCall).name === "string" &&
          typeof (q as PersistedToolCall).arguments === "string",
      ),
      iteration: typeof v.iteration === "number" ? v.iteration : 1,
      total_tool_calls: typeof v.total_tool_calls === "number" ? v.total_tool_calls : 0,
      // Clamp (audit Codex LOW) : rejette NaN/Infini/négatif sérialisés.
      cost_usd: Number.isFinite(v.cost_usd) && (v.cost_usd as number) >= 0 ? (v.cost_usd as number) : 0,
    };
  } catch {
    return null;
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

function rowToRun(r: DbRun): AgenticRunRow {
  return {
    id: r.id,
    user_id: r.user_id,
    conversation_id: r.conversation_id,
    goal: r.goal,
    model: r.model,
    driver_identity: parseDriverIdentity(r.driver_identity_json),
    agent_ids: parseAgentIds(r.agent_ids_json),
    status: asStatus(r.status),
    messages: safeParseMessages(r.messages_json),
    pending: safeParsePending(r.pending_json),
    confirm_id: r.confirm_id,
    pending_tool_id: r.pending_tool_id,
    iterations: r.iterations,
    tool_calls: r.tool_calls,
    test_mode: r.test_mode === 1,
    final_text: r.final_text,
    error: r.error,
    guard_level: r.guard_level ?? null,
    guard_reason: r.guard_reason ?? null,
    cost_usd: r.cost_usd,
    cost_kind: r.cost_kind,
    created_at: r.created_at,
    updated_at: r.updated_at,
    finished_at: r.finished_at,
  };
}

function rowToEvent(r: DbEvent): AgenticRunEventRow {
  return {
    id: r.id,
    run_id: r.run_id,
    seq: r.seq,
    iteration: r.iteration,
    fn_name: r.fn_name,
    tool_id: r.tool_id,
    args: safeParseObj(r.args_json),
    ok: r.ok === 1,
    blocked_by_safety: r.blocked_by_safety === 1,
    error: r.error,
    result_preview: r.result_preview,
    created_at: r.created_at,
  };
}

export interface CreateRunInput {
  driver_identity?: DriverIdentity;
  id?: string;
  user_id: string;
  conversation_id: string;
  goal: string;
  model: string;
  test_mode?: boolean;
}

export function createRun(input: CreateRunInput): AgenticRunRow {
  const id = input.id ?? randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO agentic_runs
       (id, user_id, conversation_id, goal, model, status, messages_json, pending_json,
        confirm_id, pending_tool_id, iterations, tool_calls, test_mode, final_text, error,
        created_at, updated_at, finished_at, driver_identity_json, agent_ids_json)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    input.user_id,
    input.conversation_id,
    input.goal,
    input.model,
    "running",
    "[]",
    null,
    null,
    null,
    0,
    0,
    input.test_mode ? 1 : 0,
    null,
    null,
    now,
    now,
    null,
    input.driver_identity ? JSON.stringify(input.driver_identity) : null,
    JSON.stringify(mergeAgentIds([], [agentIdForDriver(input.driver_identity)])),
  );
  emitLive({ type: "agentic.run", runId: id, status: "running" });
  return getRun(id)!;
}

export function getRun(id: string): AgenticRunRow | null {
  const row = db.prepare("SELECT * FROM agentic_runs WHERE id=?").get(id) as unknown as
    | DbRun
    | undefined;
  return row ? rowToRun(row) : null;
}

/**
 * Runs d'un utilisateur, du plus récent au plus ancien.
 *
 * `offset` et `status` sont appliqués EN SQL et non côté client : filtrer la
 * seule page déjà chargée donnerait un décompte faux dès que la table dépasse
 * la limite (audit ticket unique 2026-08-10, P2 #35).
 */
export function listRuns(
  user_id: string,
  limit = 50,
  opts: { offset?: number; status?: string } = {},
): AgenticRunRow[] {
  const offset = Math.max(0, opts.offset ?? 0);
  const where = opts.status ? "WHERE user_id=? AND status=?" : "WHERE user_id=?";
  const params: string[] = opts.status ? [user_id, opts.status] : [user_id];
  const rows = db
    .prepare(
      `SELECT * FROM agentic_runs ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, Math.max(1, Math.min(500, limit)), offset) as unknown as DbRun[];
  return rows.map(rowToRun);
}

/** Total des runs (même filtre que `listRuns`) — pour afficher « page x / y ». */
export function countRuns(user_id: string, status?: string): number {
  const where = status ? "WHERE user_id=? AND status=?" : "WHERE user_id=?";
  const params: string[] = status ? [user_id, status] : [user_id];
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM agentic_runs ${where}`)
    .get(...params) as unknown as { n: number };
  return row?.n ?? 0;
}

// Hardening H5 — allowlist explicite des colonnes UPDATE (anti SQL-injection
// via key d'un patch runtime). Mappe les champs logiques → colonnes DB.
const ALLOWED_RUN_FIELDS: ReadonlySet<string> = new Set([
  "status", "messages", "pending", "confirm_id", "pending_tool_id",
  "iterations", "tool_calls", "final_text", "error", "finished_at",
  "guard_level", "guard_reason", "cost_usd", "cost_kind",
]);

export function updateRun(
  id: string,
  patch: Partial<{
    status: AgenticRunStatus;
    messages: Array<Record<string, unknown>>;
    pending: PendingState | null;
    confirm_id: string | null;
    pending_tool_id: string | null;
    iterations: number;
    tool_calls: number;
    final_text: string | null;
    error: string | null;
    finished_at: string | null;
    guard_level: string | null;
    guard_reason: string | null;
    cost_usd: number | null;
    cost_kind: CostKind | null;
  }>,
): void {
  const sets: string[] = [];
  const vals: (string | number | null)[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (!ALLOWED_RUN_FIELDS.has(k)) {
      throw new Error(`updateRun: champ non autorisé "${k}" (allowlist H5 hardening)`);
    }
    if (k === "messages") {
      sets.push("messages_json=?");
      vals.push(JSON.stringify(v ?? []));
    } else if (k === "pending") {
      sets.push("pending_json=?");
      vals.push(v == null ? null : JSON.stringify(v));
    } else {
      sets.push(`${k}=?`);
      vals.push(v as string | number | null);
    }
  }
  // updated_at toujours rafraîchi.
  sets.push("updated_at=?");
  vals.push(new Date().toISOString());
  vals.push(id);
  const before = patch.status ? statusOf("agentic_runs", id) : null;
  db.prepare(`UPDATE agentic_runs SET ${sets.join(", ")} WHERE id=?`).run(...vals);
  // Temps réel : changement de statut, ou nouvelle confirmation au même statut (pause needs_confirm = « À valider »).
  if (patch.status && (patch.status !== before || patch.confirm_id !== undefined)) {
    const conversationId = getRun(id)?.conversation_id;
    emitLive({ type: "agentic.run", runId: id, status: patch.status,
      ...(conversationId?.startsWith("engine:") ? { missionId: conversationId.slice(7) } : {}) });
    emitIfToValidate(["needs_confirm"], before, patch.status);
  }
}

/**
 * Reprise d'une pause : un seul appelant fait passer le run de `needs_confirm`
 * à `running`, et seulement pour la confirmation attendue.
 */
export function claimPausedRun(id: string, confirm_id: string): boolean {
  const claimed = db.prepare(
    "UPDATE agentic_runs SET status='running', updated_at=? WHERE id=? AND status='needs_confirm' AND confirm_id=?",
  ).run(new Date().toISOString(), id, confirm_id).changes === 1;
  if (claimed) runStatusChanged(id, "needs_confirm", "running");
  return claimed;
}

/** Temps réel des transitions conditionnelles écrites hors updateRun. */
function runStatusChanged(id: string, before: string, status: AgenticRunStatus): void {
  emitLive({ type: "agentic.run", runId: id, status });
  emitIfToValidate(["needs_confirm"], before, status);
}

/** S.1 — rattache une confirmation réémise, seulement si le run attend encore l'ancienne. */
export function rebindPausedRunConfirm(id: string, from: string, to: string): boolean {
  const ok = db.prepare(
    "UPDATE agentic_runs SET confirm_id=?, updated_at=? WHERE id=? AND status='needs_confirm' AND confirm_id=?",
  ).run(to, new Date().toISOString(), id, from).changes === 1;
  // Diffusé dans le même tour synchrone que la validation : les écrans relisent après elle.
  if (ok) emitLive({ type: "agentic.run", runId: id, status: "needs_confirm" });
  if (ok) emitLive({ type: "to_validate.changed" });
  return ok;
}

/** Run en pause sur cette confirmation, s'il existe. */
export function runIdForConfirm(confirm_id: string): string | null {
  const row = db.prepare("SELECT id FROM agentic_runs WHERE confirm_id=?").get(confirm_id) as { id: string } | undefined;
  return row?.id ?? null;
}

/**
 * Arrêt atomique d'un run qui n'a plus d'exécution : la transition n'a lieu que
 * si le run est ENCORE au statut `from` (même idiome que decideConfirm). Vide
 * l'état de pause pour qu'aucune reprise ne reste possible.
 */
export function abortRunIfStatus(
  id: string,
  from: "running" | "needs_confirm",
  error: string,
): boolean {
  const now = new Date().toISOString();
  const res = db.prepare(
    `UPDATE agentic_runs
        SET status='aborted', error=?, pending_json=NULL, confirm_id=NULL, pending_tool_id=NULL,
            finished_at=?, updated_at=?
      WHERE id=? AND status=?`,
  ).run(error, now, now, id, from);
  const aborted = Number(res.changes ?? 0) === 1;
  if (aborted) runStatusChanged(id, from, "aborted");
  return aborted;
}

/** Au démarrage, un run « en cours » n'a plus d'exécution : il est marqué interrompu (« Relancer » reste proposé). Un run en attente de validation, lui, reprend. */
export function reconcileRunningAgenticRunsAtBoot(): number {
  const ids = db.prepare("SELECT id FROM agentic_runs WHERE status='running'").all() as Array<{ id: string }>;
  return ids.filter((r) => abortRunIfStatus(r.id, "running", "interrompu par un redémarrage de Boby")).length;
}

export interface AppendEventInput {
  iteration: number;
  fn_name: string;
  tool_id: string | null;
  args: Record<string, unknown>;
  ok: boolean;
  blocked_by_safety?: boolean;
  error?: string;
  result_preview?: string;
}

export function appendEvent(run_id: string, e: AppendEventInput): void {
  const row = db
    .prepare("SELECT COALESCE(MAX(seq),0)+1 AS next FROM agentic_run_events WHERE run_id=?")
    .get(run_id) as { next: number } | undefined;
  const seq = row?.next ?? 1;
  let argsJson = "{}";
  try {
    argsJson = JSON.stringify(e.args ?? {});
  } catch {
    argsJson = "{}";
  }
  db.prepare(
    `INSERT INTO agentic_run_events
       (run_id, seq, iteration, fn_name, tool_id, args_json, ok, blocked_by_safety, error, result_preview, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    run_id,
    seq,
    e.iteration,
    e.fn_name,
    e.tool_id,
    argsJson,
    e.ok ? 1 : 0,
    e.blocked_by_safety ? 1 : 0,
    e.error ?? null,
    e.result_preview ?? null,
    new Date().toISOString(),
  );
}

/** Trace durable d'une décision humaine, rattachée au run et à l'outil visé. */
export function appendApprovalReceipt(
  run_id: string,
  input: {
    iteration: number;
    tool_id: string;
    decision: AgenticApprovalDecision;
  },
): void {
  appendEvent(run_id, {
    iteration: input.iteration,
    fn_name: APPROVAL_EVENT_FN,
    tool_id: input.tool_id,
    args: { decision: input.decision },
    ok: true,
    result_preview: `décision ${input.decision}`,
  });
}

/** Dernier reçu valide du run, relu depuis sa trace après un refresh UI. */
export function getLatestApprovalReceipt(run_id: string): AgenticApprovalReceipt | null {
  const row = db.prepare(
    `SELECT * FROM agentic_run_events
      WHERE run_id=? AND fn_name=?
      ORDER BY seq DESC LIMIT 1`,
  ).get(run_id, APPROVAL_EVENT_FN) as unknown as DbEvent | undefined;
  if (!row || typeof row.tool_id !== "string" || row.tool_id.length === 0) return null;
  const event = rowToEvent(row);
  const decision = event.args.decision;
  if (decision !== "approved" && decision !== "denied") return null;
  return { run_id, tool_id: row.tool_id, decision };
}

export function listEvents(run_id: string): AgenticRunEventRow[] {
  const rows = db
    .prepare("SELECT * FROM agentic_run_events WHERE run_id=? ORDER BY seq")
    .all(run_id) as unknown as DbEvent[];
  return rows.map(rowToEvent);
}

/**
 * Appels d'outils réellement exécutés : seuls ceux-là portent un aperçu de
 * résultat (succès ou erreur de l'outil). Les refus (sécurité, garde-fou,
 * validation refusée, outil inconnu, arguments invalides) n'en ont pas, et les
 * décisions humaines ne sont pas des actions.
 */
export function listDoneActions(run_id: string): Array<{ label: string; at: string | null; ok: boolean }> {
  return listEvents(run_id)
    .filter((e) => e.fn_name !== APPROVAL_EVENT_FN && e.result_preview !== null)
    .map((e) => ({ label: e.tool_id ?? e.fn_name, at: e.created_at, ok: e.ok }));
}

export function _resetForTest(): void {
  db.exec("DELETE FROM agentic_run_events; DELETE FROM agentic_runs;");
}
