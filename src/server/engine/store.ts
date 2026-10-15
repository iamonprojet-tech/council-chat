// Boby builder — Persistance SQLite des runs du MOTEUR multi-IA générique.
//
// Calqué sur agentic/store.ts (idiomes node:sqlite + allowlist UPDATE H5). Un
// `engine_runs` row = un objectif orchestré en 4 phases (plan → exécution →
// revue → livraison), avec l'état cross-phase resumable et les références des
// artefacts produits (workflow_plan_id, agentic_run_id, patch_proposal_id).
// La table est créée dans db.ts (CREATE TABLE IF NOT EXISTS engine_runs).

import { randomUUID } from "node:crypto";
import { db, insertAuditEvent, updateProject } from "../db.ts";
import { mergeAgentIds, parseAgentIds } from "../connectors/attribution.ts";
import { emitIfToValidate, emitLive, statusOf } from "../live.ts";
import { projectStatusForEngineStatus } from "../projects/engine_projection.ts";
import type { EngineWorkspaceAccessMode } from "./workspace_context.ts";
import { hasCutEffect, markEffectsCutAtBoot } from "../effect_log.ts";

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
  /** Spec 007 — palier du garde-fou de mission (null : jamais évalué / run antérieur). */
  guard_level: string | null;
  guard_reason: string | null;
  /** IA du registre qui ont planifié, exécuté ou relu la mission (vide : sans IA identifiée). */
  agent_ids: string[];
  /** Plan v3 (S.5) — un effet de la mission est parti sans revenir, coupé par l'extinction. */
  result_to_verify: boolean;
  /** S.3 — propriétaire de la mission (identité `x-boby-user`, « bibi » par défaut). */
  user_id: string;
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
  guard_level: string | null;
  guard_reason: string | null;
  agent_ids_json: string;
  user_id: string;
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
    guard_level: r.guard_level ?? null,
    guard_reason: r.guard_reason ?? null,
    agent_ids: parseAgentIds(r.agent_ids_json),
    result_to_verify: hasCutEffect(`engine:${r.id}`),
    user_id: r.user_id,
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
  user_id?: string;
}

export function createEngineRun(input: CreateEngineRunInput): EngineRunRow {
  const id = input.id ?? randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO engine_runs
       (id, conversation_id, project_id, goal, status, phase, workflow_plan_id,
        agentic_run_id, patch_proposal_id, access_mode, test_mode, mode, error, created_at, updated_at, finished_at, user_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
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
    input.user_id ?? "bibi",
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

export function listEngineRuns(conversation_id: string, user_id: string, limit = 50): EngineRunRow[] {
  const rows = db
    .prepare("SELECT * FROM engine_runs WHERE conversation_id=? AND user_id=? ORDER BY created_at DESC LIMIT ?")
    .all(conversation_id, user_id, Math.max(1, Math.min(500, limit))) as unknown as DbEngineRun[];
  return rows.map(rowToRun);
}

/** `user_id` : dernière mission de cet utilisateur seulement (lecture exposée) ; sans, toutes. */
export function getLatestEngineRunForProject(project_id: string, user_id?: string): EngineRunRow | null {
  const mine = user_id === undefined ? "" : " AND user_id=?";
  const row = db.prepare(`SELECT * FROM engine_runs WHERE project_id=?${mine} ORDER BY created_at DESC, rowid DESC LIMIT 1`)
    .get(project_id, ...(user_id === undefined ? [] : [user_id])) as unknown as DbEngineRun | undefined;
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
export function listActiveEngineRuns(limit = 50, user_id?: string): EngineRunRow[] {
  // `user_id` absent : garde anti-conflit, toutes missions confondues (jamais exposé tel quel).
  const mine = user_id === undefined ? "" : " AND user_id=?";
  const rows = db
    .prepare(
      `SELECT * FROM engine_runs
       WHERE status IN ('planning','awaiting_plan_approval','executing','reviewing','delivering')${mine}
       ORDER BY created_at DESC LIMIT ?`,
    )
    .all(...(user_id === undefined ? [] : [user_id]), Math.max(1, Math.min(500, limit))) as unknown as DbEngineRun[];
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
  "guard_level", "guard_reason",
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
    guard_level: string | null;
    guard_reason: string | null;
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
  const before = patch.status ? statusOf("engine_runs", id) : null;
  // Arrêt définitif, dans l'écriture même : `aborted` (écrit ici ou par un autre processus) n'est jamais remplacé.
  const keepsStop = patch.status !== undefined && patch.status !== "aborted";
  const res = db.prepare(`UPDATE engine_runs SET ${sets.join(", ")} WHERE id=?${keepsStop ? " AND status!='aborted'" : ""}`).run(...vals);
  if (keepsStop && Number(res.changes) === 0) return;
  // Temps réel : statut de mission changé (dont l'entrée en attente d'accord de son plan, ou la sortie),
  // ou demande d'accord réémise au même statut.
  if (patch.status && (patch.status !== before || patch.confirm_id !== undefined)) {
    emitLive({ type: "engine.run", runId: id, status: patch.status });
    emitIfToValidate(["awaiting_plan_approval"], before, patch.status);
  }
  const updated = getEngineRun(id);
  if (updated?.project_id) syncProjectStatusFromLatestEngineRun(updated.project_id);
}

/** Ajoute les IA qui prennent part à la mission, au moment où l'exécution les connaît. */
export function addEngineRunAgents(id: string, ids: ReadonlyArray<string | null>): void {
  const run = getEngineRun(id);
  if (!run) return;
  db.prepare("UPDATE engine_runs SET agent_ids_json=? WHERE id=?").run(JSON.stringify(mergeAgentIds(run.agent_ids, ids)), id);
}

/**
 * Arrêt demandé : passe la mission à `aborted` SEULEMENT si son statut est
 * encore celui lu par l'appelant (UPDATE conditionnel). Renvoie true si appliqué.
 */
export function abortEngineRunIfStatus(id: string, expected: EngineRunStatus, error: string): boolean {
  const now = new Date().toISOString();
  const res = db.prepare(
    "UPDATE engine_runs SET status='aborted', error=?, finished_at=?, updated_at=? WHERE id=? AND status=?",
  ).run(error, now, now, id, expected);
  const applied = Number(res.changes) > 0;
  // Temps réel : comme updateEngineRun, l'arrêt écrit en SQL direct doit être diffusé (sinon rattrapé à 60 s).
  if (applied) {
    emitLive({ type: "engine.run", runId: id, status: "aborted" });
    emitIfToValidate(["awaiting_plan_approval"], expected, "aborted");
  }
  const updated = getEngineRun(id);
  if (updated?.project_id) syncProjectStatusFromLatestEngineRun(updated.project_id);
  return applied;
}

/**
 * Au démarrage : tout run resté "actif" (crash inter-phase) est marqué
 * `aborted` (pattern reconcileProjectsAtBoot). Renvoie le nombre réconcilié.
 */
/**
 * Statuts d'un run réellement ORPHELIN au démarrage : un processus était en vol
 * et l'extinction l'a coupé → `aborted` (plan v3, question 15), jamais de rejeu
 * silencieux. Si un effet tracé était parti sans revenir, la mission porte
 * « résultat à vérifier » (`result_to_verify`, lu dans effect_dispatches).
 * Marqué ici et non à l'arrêt : une extinction brutale n'exécute rien.
 *
 * `awaiting_plan_approval` N'EN FAIT PAS PARTIE (MISSION_RESUME_V1 /
 * BOBY-AUDIT-0003) : aucun processus n'était en vol, l'état est durable et
 * attend une DÉCISION HUMAINE. Le marquer `interrupted` détruisait à chaque
 * redémarrage une mission planifiée et son approbation en attente.
 */
const STATUTS_RUN_ORPHELIN = [
  "planning",
  "executing",
  "reviewing",
  "delivering",
] as const;

export interface BootEngineReconciliation {
  /** Runs orphelins passés à `aborted` (`interrupted` sous Continuity). */
  interrupted: number;
  /** Runs en attente d'approbation PRÉSERVÉS tels quels. */
  awaitingPreserved: number;
}

const CONTINUITY_ACTIVE =
  "EXISTS (SELECT 1 FROM continuity_mission_runs c WHERE c.mission_id=engine_runs.id AND c.state='ACTIVE')";

export function reconcileEngineRunsAtBoot(): number {
  return reconcileEngineRunsAtBootDetailed().interrupted;
}

export function reconcileEngineRunsAtBootDetailed(): BootEngineReconciliation {
  markEffectsCutAtBoot();
  const now = new Date().toISOString();
  const placeholders = STATUTS_RUN_ORPHELIN.map(() => "?").join(",");

  // Relevé AVANT mutation : l'audit doit dire ce qui a été interrompu et dans
  // quelle phase, sinon l'opérateur ne sait pas quel effet reste incertain.
  const orphelins = db
    .prepare(
      `SELECT id, status, phase, project_id FROM engine_runs WHERE status IN (${placeholders})`,
    )
    .all(...STATUTS_RUN_ORPHELIN) as {
      id: string;
      status: string;
      phase: string | null;
      project_id: string | null;
    }[];

  const res = db
    .prepare(
      // Mission sous Continuity (writer ACTIVE) : reste `interrupted`, seul statut
      // que sa reprise canonique accepte (recovery.ts, lease.ts) ; l'arrêt passe par elle (S.4).
      `UPDATE engine_runs SET
         status=CASE WHEN ${CONTINUITY_ACTIVE} THEN 'interrupted' ELSE 'aborted' END,
         error=CASE WHEN ${CONTINUITY_ACTIVE} THEN 'réconcilié au démarrage (run orphelin)'
           ELSE 'coupée par l''extinction du serveur' END,
         updated_at=?, finished_at=?
       WHERE status IN (${placeholders})`,
    )
    .run(now, now, ...STATUTS_RUN_ORPHELIN);

  for (const run of orphelins) {
    if (run.project_id) syncProjectStatusFromLatestEngineRun(run.project_id);
    const resultToVerify = hasCutEffect(`engine:${run.id}`);
    insertAuditEvent("engine.interrupted_at_boot", "engine", {
      run_id: run.id,
      project_id: run.project_id,
      previous_status: run.status,
      phase: run.phase,
      // Effet parti sans retour : son issue n'est pas connue, c'est précisément
      // ce que l'opérateur doit réconcilier à la main avant toute relance.
      effect_outcome: resultToVerify ? "unknown" : "none_traced_in_flight",
      result_to_verify: resultToVerify,
    });
  }

  // Le LEFT JOIN sert à distinguer deux situations que le seul statut confond.
  // Revue indépendante (MEDIUM `orphaned-awaiting-run-preserved`) : préserver un
  // run `awaiting_plan_approval` est le correctif 0003 — il ne doit plus être
  // détruit. Mais un run dont la confirmation est absente (colonne nulle, ou
  // ligne disparue) n'est pas seulement préservé : il est IRRÉCUPÉRABLE.
  // `isPlanConfirmReissueAvailable()` rend `false` sans confirmation, donc
  // l'interface n'offre ni approbation ni réémission : la mission reste en
  // attente pour toujours, sans que rien ne le dise. On ne la répare pas ici
  // (réémettre ou terminaliser est une décision de produit, pas de boot), mais
  // on cesse de la laisser muette.
  const preserves = db
    .prepare(
      `SELECT r.id AS id, r.confirm_id AS confirm_id, r.project_id AS project_id,
              c.id AS confirm_present
         FROM engine_runs r
         LEFT JOIN tools_pending_confirm c ON c.id = r.confirm_id
        WHERE r.status='awaiting_plan_approval'`,
    )
    .all() as {
      id: string;
      confirm_id: string | null;
      project_id: string | null;
      confirm_present: string | null;
    }[];

  for (const run of preserves) {
    insertAuditEvent("engine.awaiting_approval_preserved", "engine", {
      run_id: run.id,
      project_id: run.project_id,
      confirm_id: run.confirm_id,
    });
    if (run.confirm_present === null) {
      insertAuditEvent("engine.awaiting_approval_unrecoverable", "engine", {
        run_id: run.id,
        project_id: run.project_id,
        confirm_id: run.confirm_id,
        reason: run.confirm_id === null
          ? "aucune confirmation rattachée au run"
          : "confirmation référencée absente de tools_pending_confirm",
      });
    }
  }

  return {
    interrupted: Number(res.changes ?? 0),
    awaitingPreserved: preserves.length,
  };
}

export function _resetForTest(): void {
  db.exec("DELETE FROM engine_runs;");
}
