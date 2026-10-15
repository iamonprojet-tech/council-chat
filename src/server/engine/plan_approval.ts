// PR#3 (cerveau) — Approbation humaine du plan moteur (Phase 1 → pause → resume).
//
// Donne des dents au filet de gouvernance : quand engine.plan_approval.enabled
// est ON, le moteur PAUSE après avoir produit un plan (status
// 'awaiting_plan_approval') et attend l'approbation humaine avant d'exécuter sur
// le workspace réel (chemin executor host-spawn, audit egress NO-GO 2026-06-05).
//
// RÉUTILISE la state-machine human_confirm (HMAC + decideConfirm TOCTOU-safe) —
// aucune nouvelle table : le plan est stocké signé dans tools_pending_confirm,
// donc non-tamperable entre la proposition et l'approbation.

import { createHash } from "node:crypto";

import {
  createPendingConfirm,
  getPendingConfirm,
  decideConfirm,
  verifyArgsSignature,
} from "../mcp/gateway/human_confirm.ts";
import {
  beginAuditJsonlBuffering,
  createConversation,
  db,
  discardAuditJsonlBuffer,
  flushAuditJsonlBuffer,
  getConversation,
  insertAuditEvent,
} from "../db.ts";
import {
  addEngineRunAgents,
  countActiveForProject,
  createEngineRun,
  getEngineRun,
  updateEngineRun,
  type EngineRunRow,
} from "./store.ts";
import { isWorkspaceDirtyErrorMessage } from "./workspace_context.ts";

/** tool_id logique de la confirmation de plan (pas un vrai outil). */
export const PLAN_CONFIRM_TOOL_ID = "engine.plan";

interface PlanConfirmArgsV2 extends Record<string, unknown> {
  schema_version: 2;
  kind: "engine.plan";
  run_id: string;
  conversation_id: string;
  goal: string;
  access_mode: EngineRunRow["access_mode"];
  recovery_source: {
    run_id: string;
    access_mode: EngineRunRow["access_mode"];
  } | null;
  target:
    | { kind: "existing"; project_id: string }
    | { kind: "auto_create" };
  plan: string;
}

function planTarget(run: EngineRunRow): PlanConfirmArgsV2["target"] {
  return run.project_id
    ? { kind: "existing", project_id: run.project_id }
    : { kind: "auto_create" };
}

function planConfirmArgs(
  run: EngineRunRow,
  plan: string,
  goal: string,
  recoverySource: EngineRunRow | null,
): PlanConfirmArgsV2 {
  return {
    schema_version: 2,
    kind: "engine.plan",
    run_id: run.id,
    conversation_id: run.conversation_id,
    goal,
    access_mode: run.access_mode,
    recovery_source: recoverySource
      ? { run_id: recoverySource.id, access_mode: recoverySource.access_mode }
      : null,
    target: planTarget(run),
    plan,
  };
}

function recoverySourceRunIds(replacementRunId: string): string[] {
  const rows = db.prepare(
    `SELECT json_extract(payload_json, '$.source_run_id') AS source_run_id
       FROM audit_events
      WHERE kind='engine.plan.recovered_new_project'
        AND json_extract(payload_json, '$.replacement_run_id')=?
      ORDER BY rowid ASC`,
  ).all(replacementRunId) as { source_run_id?: string }[];
  return [...new Set(rows
    .map((row) => row.source_run_id)
    .filter((id): id is string => typeof id === "string"))];
}

function v2BindingError(raw: Record<string, unknown>, run: EngineRunRow): string | null {
  if (raw.schema_version !== 2 || raw.kind !== "engine.plan") {
    return "confirmation de plan legacy : nouvelle confirmation de cible requise";
  }
  if (raw.run_id !== run.id) return "la confirmation ne correspond pas à ce run";
  if (raw.conversation_id !== run.conversation_id) {
    return "la confirmation ne correspond pas à la conversation";
  }
  if (raw.goal !== run.goal) return "la confirmation ne correspond pas à l'objectif";
  if (raw.access_mode !== run.access_mode) {
    return "la confirmation ne correspond pas à la frontière d'accès du projet";
  }
  const recoverySourceIds = recoverySourceRunIds(run.id);
  const recovery = raw.recovery_source;
  if (recoverySourceIds.length === 0) {
    if (recovery !== null) return "provenance de récupération signée incohérente";
  } else {
    if (recoverySourceIds.length !== 1 || !recovery || typeof recovery !== "object" || Array.isArray(recovery)) {
      return "provenance de récupération signée incohérente";
    }
    const signedSource = recovery as Record<string, unknown>;
    const source = getEngineRun(recoverySourceIds[0]!);
    if (
      signedSource.run_id !== recoverySourceIds[0] ||
      signedSource.access_mode !== run.access_mode ||
      !source ||
      source.access_mode !== signedSource.access_mode
    ) {
      return "la frontière du run de récupération ne correspond pas à sa source signée";
    }
  }
  if (typeof raw.plan !== "string") return "plan signé illisible";

  const conversation = getConversation(run.conversation_id);
  if (!conversation || conversation.project_id !== run.project_id) {
    return "la cible persistée de la conversation a changé";
  }
  const target = raw.target;
  if (!target || typeof target !== "object" || Array.isArray(target)) {
    return "cible signée absente";
  }
  const t = target as Record<string, unknown>;
  if (run.project_id === null) {
    return t.kind === "auto_create" && !("project_id" in t)
      ? null
      : "la confirmation ne correspond pas à l'auto-création attendue";
  }
  return t.kind === "existing" && t.project_id === run.project_id
    ? null
    : "la confirmation ne correspond pas au projet ciblé";
}

/**
 * Crée une demande d'approbation HMAC pour `planText` et met le run en pause
 * (status='awaiting_plan_approval', confirm_id renseigné). Retourne l'id confirm.
 */
export function createPlanConfirm(
  run: EngineRunRow,
  planText: string,
  goal: string,
  user_id: string,
  recoverySource: EngineRunRow | null = null,
): string {
  if (goal !== run.goal) {
    throw new Error("objectif de confirmation différent de l'objectif canonique du run");
  }
  const confirm = createPendingConfirm({
    user_id,
    tool_id: PLAN_CONFIRM_TOOL_ID,
    args: planConfirmArgs(run, planText, goal, recoverySource),
    risk_level: "medium",
    // BOBY-AUDIT-0002 : le motif est un champ LIBRE recopié dans la chaîne
    // d'audit et reprojeté par /api/audit. Il ne porte donc plus le texte de
    // l'objectif, mais une référence structurée : la mission est identifiée
    // par son run_id, l'objectif reste lisible dans son stockage métier.
    reason: `Approbation du plan moteur — mission ${run.id}`,
  });
  updateEngineRun(run.id, {
    status: "awaiting_plan_approval",
    phase: "plan",
    confirm_id: confirm.id,
    error: null,
    finished_at: null,
  });
  insertAuditEvent("engine.plan.awaiting", "engine", {
    run_id: run.id,
    confirm_id: confirm.id,
  });
  return confirm.id;
}

/**
 * MISSION_RESUME_V1 / BOBY-AUDIT-0003 — réémission d'une demande d'approbation
 * dont le TTL a expiré.
 *
 * Le plan est stocké SIGNÉ dans `tools_pending_confirm`, avec un TTL de 15
 * minutes hérité des confirmations d'outils. Passé ce délai — et un redémarrage
 * suffit largement à le franchir — `decidePlan` terminalisait le run en `error`
 * (« plan expired ») : la mission planifiée et la décision attendue étaient
 * perdues, sans reprise possible.
 *
 * Ce que fait cette fonction : recréer une demande IDENTIQUE (même plan, même
 * objectif, même cible, même frontière d'accès) à partir de l'état durable, et
 * la journaliser. Ce qu'elle ne fait PAS : approuver quoi que ce soit. Une
 * décision humaine explicite reste obligatoire, et le TTL continue de courir
 * sur la nouvelle demande. On prolonge une QUESTION en attente, jamais une
 * réponse déjà donnée — le TTL des approbations accordées est intact.
 */
export function reissueExpiredPlanConfirm(
  run_id: string,
  user_id: string,
): WorkspaceRetryPlanResult & { reissued: boolean } {
  beginAuditJsonlBuffering();
  let committed = false;
  try {
    db.exec("BEGIN IMMEDIATE");
    const run = getEngineRun(run_id);
    if (!run || run.status !== "awaiting_plan_approval" || !run.confirm_id) {
      db.exec("ROLLBACK");
      return { ok: false, reissued: false, error: "run non en attente d'approbation de plan" };
    }
    const previous = getPendingConfirm(run.confirm_id);
    if (!previous) {
      db.exec("ROLLBACK");
      return { ok: false, reissued: false, error: "confirmation introuvable" };
    }
    if (previous.tool_id !== PLAN_CONFIRM_TOOL_ID || previous.user_id !== user_id) {
      db.exec("ROLLBACK");
      return { ok: false, reissued: false, error: "confirmation de plan incompatible" };
    }
    // Encore décidable : rien à faire, surtout ne pas remplacer une demande
    // vivante (ce serait invalider un confirm_id que l'interface affiche déjà).
    if (previous.status === "pending") {
      db.exec("ROLLBACK");
      return { ok: true, reissued: false, confirmId: previous.id };
    }
    // Seule l'EXPIRATION est rattrapable. Un `approved`, `denied` ou `used` est
    // une décision humaine : la réémettre effacerait cette décision.
    if (previous.status !== "expired") {
      db.exec("ROLLBACK");
      return { ok: false, reissued: false, error: `confirmation ${previous.status}` };
    }

    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(previous.args_json) as Record<string, unknown>;
    } catch {
      db.exec("ROLLBACK");
      return { ok: false, reissued: false, error: "args du plan illisibles" };
    }
    // Le plan réémis doit être exactement celui qui a été signé : sans cette
    // vérification, une ligne réécrite en base deviendrait exécutable via la
    // réémission.
    if (!verifyArgsSignature(raw, previous.args_signature)) {
      db.exec("ROLLBACK");
      return { ok: false, reissued: false, error: "signature HMAC invalide sur le plan" };
    }
    const bindingError = v2BindingError(raw, run);
    if (bindingError) {
      db.exec("ROLLBACK");
      return { ok: false, reissued: false, error: bindingError };
    }
    const plan = raw.plan as string;

    const sourceIds = recoverySourceRunIds(run.id);
    const recoverySource = sourceIds.length === 1 ? getEngineRun(sourceIds[0]!) : null;
    if (sourceIds.length > 1 || (sourceIds.length === 1 && !recoverySource)) {
      db.exec("ROLLBACK");
      return { ok: false, reissued: false, error: "frontière source de récupération invalide" };
    }

    const confirmId = createPlanConfirm(run, plan, run.goal, user_id, recoverySource);
    insertAuditEvent("engine.plan.confirm_reissued", user_id, {
      run_id: run.id,
      previous_confirm_id: previous.id,
      confirm_id: confirmId,
      // Empreinte du plan : prouve que la demande réémise porte le MÊME plan,
      // sans recopier son texte dans la chaîne (cf BOBY-AUDIT-0001).
      plan_sha256: createHash("sha256").update(plan, "utf8").digest("hex"),
    });
    db.exec("COMMIT");
    committed = true;
    flushAuditJsonlBuffer();
    return { ok: true, reissued: true, confirmId };
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* transaction déjà fermée */ }
    return {
      ok: false,
      reissued: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (!committed) discardAuditJsonlBuffer();
  }
}

/**
 * Vrai quand la demande d'approbation d'une mission a expiré et peut être
 * réémise à l'identique. Sert à l'interface : la reprise doit être VISIBLE et
 * actionnable, pas seulement automatique au démarrage.
 */
export function isPlanConfirmReissueAvailable(
  run: EngineRunRow,
  user_id: string,
): boolean {
  if (run.status !== "awaiting_plan_approval" || !run.confirm_id) return false;
  const pending = getPendingConfirm(run.confirm_id);
  if (
    !pending || pending.tool_id !== PLAN_CONFIRM_TOOL_ID || pending.user_id !== user_id
  ) {
    return false;
  }
  return pending.status === "expired";
}

/**
 * Reprise au DÉMARRAGE : toute mission laissée en attente d'approbation
 * retrouve une demande décidable. Appelé une fois au boot, après
 * `reconcileEngineRunsAtBoot()`.
 */
export function resumeAwaitingPlanApprovalsAtBoot(): {
  /** Missions dont la décision est encore à prendre. */
  scanned: number;
  /** Demandes expirées réémises à l'identique. */
  reissued: number;
  /** Missions dont la décision humaine est déjà enregistrée (rien à reprendre). */
  alreadyDecided: number;
  failed: number;
} {
  const rows = db
    .prepare(
      `SELECT r.id AS run_id, c.user_id AS user_id, c.status AS confirm_status,
              c.expires_at AS expires_at
         FROM engine_runs r
         JOIN tools_pending_confirm c ON c.id = r.confirm_id
        WHERE r.status='awaiting_plan_approval'`,
    )
    .all() as {
      run_id: string;
      user_id: string;
      confirm_status: string;
      expires_at: string;
    }[];
  let scanned = 0;
  let reissued = 0;
  let alreadyDecided = 0;
  let failed = 0;
  const now = Date.now();
  for (const row of rows) {
    // `approved` / `denied` / `used` : une décision humaine existe déjà. La
    // réémettre l'effacerait — ce n'est pas un échec, c'est un état légitime
    // dont la reprise appartient au moteur, pas à ce balayage.
    if (row.confirm_status !== "pending" && row.confirm_status !== "expired") {
      alreadyDecided += 1;
      continue;
    }
    scanned += 1;
    // Encore dans son TTL : décidable telle quelle, on n'y touche pas.
    if (row.confirm_status === "pending" && Date.parse(row.expires_at) >= now) continue;
    const res = reissueExpiredPlanConfirm(row.run_id, row.user_id);
    if (!res.ok) {
      failed += 1;
      insertAuditEvent("engine.plan.confirm_reissue_failed", "engine", {
        run_id: row.run_id,
        error: res.error ?? "inconnu",
      });
      continue;
    }
    if (res.reissued) reissued += 1;
  }
  return { scanned, reissued, alreadyDecided, failed };
}

export interface PlanDecisionResult {
  ok: boolean;
  error?: string;
  /** Vrai quand le refus vient d'un TTL expiré : la demande est réémissible. */
  expiredReissuable?: boolean;
  /** Présent si approuvé : le plan signé récupéré, à réinjecter pour l'exécution. */
  approvedPlan?: string;
}

export interface WorkspaceRetryPlanResult {
  ok: boolean;
  error?: string;
  confirmId?: string;
}

export interface NewProjectRecoveryResult extends WorkspaceRetryPlanResult {
  conversationId?: string;
  runId?: string;
  reusedExisting?: boolean;
}

export interface LegacyPlanMigrationResult extends WorkspaceRetryPlanResult {
  migrated: boolean;
}

interface RecoverableWorkspacePlan {
  plan: string;
  previousConfirmId: string;
}

interface NewProjectRecoveryClaim {
  run_id?: string;
  conversation_id?: string;
}

function newProjectRecoveryClaim(source_run_id: string): NewProjectRecoveryClaim | null {
  return (db.prepare(
    `SELECT
       json_extract(payload_json, '$.replacement_run_id') AS run_id,
       json_extract(payload_json, '$.replacement_conversation_id') AS conversation_id
     FROM audit_events
     WHERE kind='engine.plan.recovered_new_project'
       AND json_extract(payload_json, '$.source_run_id')=?
     ORDER BY rowid DESC LIMIT 1`,
  ).get(source_run_id) as NewProjectRecoveryClaim | undefined) ?? null;
}

function legacyPlanBindingError(raw: Record<string, unknown>, run: EngineRunRow): string | null {
  if ("schema_version" in raw) return "version de confirmation de plan inconnue";
  if (raw.run_id !== run.id) return "la confirmation ne correspond pas à ce run";
  if (raw.goal !== run.goal) return "la confirmation ne correspond pas à l'objectif";
  if (typeof raw.plan !== "string") return "plan signé illisible";

  const conversation = getConversation(run.conversation_id);
  if (!conversation || conversation.project_id !== run.project_id) {
    return "la cible persistée de la conversation a changé";
  }
  if ("project_id" in raw && raw.project_id !== run.project_id) {
    return "la confirmation ne correspond pas au projet ciblé";
  }
  if ("conversation_id" in raw && raw.conversation_id !== run.conversation_id) {
    return "la confirmation ne correspond pas à la conversation";
  }
  return null;
}

function upgradeablePlanBindingError(
  raw: Record<string, unknown>,
  run: EngineRunRow,
): string | null {
  if (
    raw.schema_version === 2 &&
    (!("access_mode" in raw) || !("recovery_source" in raw))
  ) {
    const sourceIds = recoverySourceRunIds(run.id);
    if (sourceIds.length > 1) return "provenance de récupération ambiguë";
    const source = sourceIds.length === 1 ? getEngineRun(sourceIds[0]!) : null;
    if (sourceIds.length === 1 && (!source || source.access_mode !== run.access_mode)) {
      return "la frontière du run de récupération ne correspond pas à sa source";
    }
    return v2BindingError({
      ...raw,
      access_mode: "access_mode" in raw ? raw.access_mode : run.access_mode,
      recovery_source: "recovery_source" in raw
        ? raw.recovery_source
        : source ? { run_id: source.id, access_mode: source.access_mode } : null,
    }, run);
  }
  return legacyPlanBindingError(raw, run);
}

/**
 * Capacité UI minimale : confirme qu'une V1 pending est authentique et liée au
 * run actuel, sans exposer son texte comme plan directement approuvable.
 */
export function isLegacyPendingPlanUpgradeAvailable(
  run: EngineRunRow,
  user_id: string,
): boolean {
  if (run.status !== "awaiting_plan_approval" || !run.confirm_id) return false;
  const pending = getPendingConfirm(run.confirm_id);
  if (
    !pending || pending.status !== "pending" ||
    pending.tool_id !== PLAN_CONFIRM_TOOL_ID || pending.user_id !== user_id
  ) {
    return false;
  }
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(pending.args_json) as Record<string, unknown>;
  } catch {
    return false;
  }
  return (
    verifyArgsSignature(raw, pending.args_signature) &&
    upgradeablePlanBindingError(raw, run) === null
  );
}

/**
 * Remplace une confirmation V1 encore pending par une V2 liée à la cible
 * persistée. Le clic qui déclenche la migration N'approuve pas la V2 : une
 * seconde confirmation humaine explicite est obligatoire. Aucun modèle ni
 * workspace n'est appelé et le texte du plan reste strictement identique.
 */
export function migrateLegacyPendingPlan(
  run_id: string,
  user_id: string,
): LegacyPlanMigrationResult {
  beginAuditJsonlBuffering();
  let committed = false;
  try {
    db.exec("BEGIN IMMEDIATE");
    const run = getEngineRun(run_id);
    if (!run || run.status !== "awaiting_plan_approval" || !run.confirm_id) {
      db.exec("ROLLBACK");
      return { ok: false, migrated: false, error: "run non en attente d'approbation de plan" };
    }
    const previous = getPendingConfirm(run.confirm_id);
    if (!previous) {
      db.exec("ROLLBACK");
      return { ok: false, migrated: false, error: "confirmation introuvable" };
    }
    if (previous.tool_id !== PLAN_CONFIRM_TOOL_ID || previous.user_id !== user_id) {
      db.exec("ROLLBACK");
      return { ok: false, migrated: false, error: "confirmation de plan incompatible" };
    }

    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(previous.args_json) as Record<string, unknown>;
    } catch {
      db.exec("ROLLBACK");
      return { ok: false, migrated: false, error: "args du plan illisibles" };
    }
    if (!verifyArgsSignature(raw, previous.args_signature)) {
      db.exec("ROLLBACK");
      return { ok: false, migrated: false, error: "signature HMAC invalide sur le plan" };
    }
    if (
      raw.schema_version === 2 &&
      "access_mode" in raw &&
      "recovery_source" in raw
    ) {
      db.exec("ROLLBACK");
      return { ok: true, migrated: false };
    }
    // Les statuts terminaux sont laissés à `decidePlan`, qui applique notamment
    // la transition exacte du run lors d'une expiration. Seule une V1 encore
    // pending peut être remplacée sans ambiguïté.
    if (previous.status !== "pending") {
      db.exec("ROLLBACK");
      return { ok: true, migrated: false };
    }
    const bindingError = upgradeablePlanBindingError(raw, run);
    if (bindingError) {
      db.exec("ROLLBACK");
      return { ok: false, migrated: false, error: bindingError };
    }
    const sourceIds = recoverySourceRunIds(run.id);
    const recoverySource = sourceIds.length === 1 ? getEngineRun(sourceIds[0]!) : null;
    if (
      sourceIds.length > 1 ||
      (sourceIds.length === 1 && (
        !recoverySource ||
        recoverySource.access_mode !== run.access_mode ||
        recoverApprovedWorkspacePlan(recoverySource, user_id) === null
      ))
    ) {
      db.exec("ROLLBACK");
      return { ok: false, migrated: false, error: "frontière source de récupération invalide" };
    }

    // La V1 est invalidée comme obsolète, sans enregistrer un faux refus de
    // l'utilisateur. `expired` est terminal et non exécutable ; l'audit dédié
    // ci-dessous distingue l'expiration de schéma d'une expiration par TTL.
    const supersededAt = new Date().toISOString();
    const superseded = db.prepare(
      `UPDATE tools_pending_confirm
          SET status='expired', decided_at=?
        WHERE id=? AND user_id=? AND status='pending'`,
    ).run(supersededAt, previous.id, user_id);
    if (superseded.changes !== 1) {
      db.exec("ROLLBACK");
      return { ok: false, migrated: false, error: "confirmation modifiée concurremment" };
    }

    const plan = raw.plan as string;
    const confirmId = createPlanConfirm(run, plan, run.goal, user_id, recoverySource);
    insertAuditEvent("engine.plan.legacy_superseded", user_id, {
      run_id: run.id,
      previous_confirm_id: previous.id,
      confirm_id: confirmId,
      schema_version: 2,
      target: planTarget(run),
      plan_sha256: createHash("sha256").update(plan, "utf8").digest("hex"),
    });
    db.exec("COMMIT");
    committed = true;
    flushAuditJsonlBuffer();
    return { ok: true, migrated: true, confirmId };
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* transaction déjà fermée */ }
    return {
      ok: false,
      migrated: false,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (!committed) discardAuditJsonlBuffer();
  }
}

function recoverApprovedWorkspacePlan(
  run: EngineRunRow,
  user_id: string,
): RecoverableWorkspacePlan | null {
  if (
    run.status !== "error" ||
    !isWorkspaceDirtyErrorMessage(run.error) ||
    run.agentic_run_id !== null ||
    run.patch_proposal_id !== null
  ) {
    return null;
  }
  const approved = db.prepare(
    `SELECT json_extract(payload_json, '$.confirm_id') AS confirm_id
       FROM audit_events
      WHERE kind='engine.plan.approved'
        AND json_extract(payload_json, '$.run_id')=?
      ORDER BY rowid DESC LIMIT 1`,
  ).get(run.id) as { confirm_id?: string } | undefined;
  if (typeof approved?.confirm_id !== "string" || approved.confirm_id.length === 0) {
    return null;
  }

  const previous = getPendingConfirm(approved.confirm_id);
  if (
    !previous ||
    (previous.status !== "approved" && previous.status !== "expired") ||
    previous.tool_id !== PLAN_CONFIRM_TOOL_ID ||
    previous.user_id !== user_id
  ) {
    return null;
  }
  let rawArgs: Record<string, unknown>;
  try {
    rawArgs = JSON.parse(previous.args_json) as Record<string, unknown>;
    if (!verifyArgsSignature(rawArgs, previous.args_signature)) return null;
  } catch {
    return null;
  }
  if (rawArgs.run_id !== run.id || rawArgs.goal !== run.goal || typeof rawArgs.plan !== "string") {
    return null;
  }
  if (rawArgs.schema_version === 2) {
    const bindingError = "access_mode" in rawArgs
      ? v2BindingError(rawArgs, run)
      : upgradeablePlanBindingError(rawArgs, run);
    if (bindingError) return null;
  } else {
    // V1 n'est jamais exécutable directement. Il reste récupérable comme
    // artefact déjà payé, à condition que ses champs présents et la DB soient
    // cohérents ; prepare* créera ensuite une confirmation V2 liée à la cible.
    if (legacyPlanBindingError(rawArgs, run)) return null;
  }
  return { plan: rawArgs.plan, previousConfirmId: approved.confirm_id };
}

/** Indique à l'UI si un ancien échec dirty possède réellement un plan signé déjà payé. */
export function isWorkspaceRetryPlanAvailable(run: EngineRunRow, user_id: string): boolean {
  return (
    recoverApprovedWorkspacePlan(run, user_id) !== null &&
    newProjectRecoveryClaim(run.id) === null
  );
}

/**
 * Recrée une confirmation à partir du dernier plan HMAC déjà approuvé quand
 * l'exécution n'a jamais démarré à cause d'un repo sale. Aucun connector n'est
 * appelé : Bibi peut réapprouver exactement le même plan après déblocage.
 */
export function prepareWorkspaceRetryPlan(
  run_id: string,
  user_id: string,
  expected_project_id: string,
): WorkspaceRetryPlanResult {
  // La relecture et la transition sont sérialisées : deux POST concurrents ne
  // peuvent pas créer deux confirmations à partir du même ancien run.
  beginAuditJsonlBuffering();
  let committed = false;
  try {
    db.exec("BEGIN IMMEDIATE");
    const run = getEngineRun(run_id);
    if (run && newProjectRecoveryClaim(run.id) !== null) {
      db.exec("ROLLBACK");
      return {
        ok: false,
        error: "ce plan a déjà été récupéré vers un nouveau projet",
      };
    }
    const recovered = run ? recoverApprovedWorkspacePlan(run, user_id) : null;
    if (!run || !recovered) {
      db.exec("ROLLBACK");
      return { ok: false, error: "aucun plan approuvé récupérable pour ce run" };
    }
    if (!run.project_id) {
      db.exec("ROLLBACK");
      return { ok: false, error: "run sans projet ciblé" };
    }
    if (run.project_id !== expected_project_id) {
      db.exec("ROLLBACK");
      return { ok: false, error: "la cible du projet a changé — reprise refusée" };
    }
    // Le run en erreur n'est pas compté actif. Toute valeur > 0 désigne donc
    // une autre mission : la reprise doit attendre pour éviter deux écrivains.
    if (countActiveForProject(run.project_id) > 0) {
      db.exec("ROLLBACK");
      return { ok: false, error: "un autre run du moteur tourne déjà sur ce projet" };
    }

    const confirmId = createPlanConfirm(run, recovered.plan, run.goal, user_id);
    insertAuditEvent("engine.plan.workspace_retry", "engine", {
      run_id: run.id,
      previous_confirm_id: recovered.previousConfirmId,
      confirm_id: confirmId,
      project_id: run.project_id,
    });
    db.exec("COMMIT");
    committed = true;
    flushAuditJsonlBuffer();
    return { ok: true, confirmId };
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* transaction déjà fermée */ }
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (!committed) discardAuditJsonlBuffer();
  }
}

/**
 * Récupère un plan déjà payé vers une cible explicitement neuve. L'ancien run
 * reste immuable ; aucun workspace et aucun connector n'est appelé ici. La
 * création effective du projet n'aura lieu qu'après la nouvelle approbation.
 */
export function prepareNewProjectRecoveryPlan(
  source_run_id: string,
  user_id: string,
): NewProjectRecoveryResult {
  beginAuditJsonlBuffering();
  let committed = false;
  try {
    db.exec("BEGIN IMMEDIATE");
    const source = getEngineRun(source_run_id);
    const recovered = source ? recoverApprovedWorkspacePlan(source, user_id) : null;
    if (!source || !recovered) {
      db.exec("ROLLBACK");
      return { ok: false, error: "aucun plan approuvé récupérable pour ce run" };
    }

    const existing = newProjectRecoveryClaim(source.id);
    if (existing) {
      if (
        typeof existing.run_id !== "string" ||
        typeof existing.conversation_id !== "string" ||
        !getEngineRun(existing.run_id) ||
        !getConversation(existing.conversation_id)
      ) {
        db.exec("ROLLBACK");
        return {
          ok: false,
          error: "une récupération existe déjà mais sa preuve est incomplète",
        };
      }
      const replacement = getEngineRun(existing.run_id)!;
      const pendingPlanValid = getVerifiedPendingPlan(replacement, user_id) !== null ||
        isLegacyPendingPlanUpgradeAvailable(replacement, user_id);
      if (
        replacement.conversation_id !== existing.conversation_id ||
        replacement.access_mode !== source.access_mode ||
        !pendingPlanValid
      ) {
        db.exec("ROLLBACK");
        return {
          ok: false,
          error: "une récupération existe déjà mais sa frontière ou son approbation est invalide",
        };
      }
      db.exec("COMMIT");
      committed = true;
      flushAuditJsonlBuffer();
      return {
        ok: true,
        runId: existing.run_id,
        conversationId: existing.conversation_id,
        reusedExisting: true,
      };
    }

    const conversation = createConversation(
      `Récupération — ${source.goal.slice(0, 80)}`,
      "projet",
      null,
    );
    const replacement = createEngineRun({
      conversation_id: conversation.id,
      goal: source.goal,
      project_id: null,
      access_mode: source.access_mode,
      test_mode: source.test_mode,
      user_id,
    });
    // Le plan repris garde ses planificateurs : la planification n'est pas rejouée.
    addEngineRunAgents(replacement.id, source.agent_ids);
    const confirmId = createPlanConfirm(replacement, recovered.plan, source.goal, user_id, source);
    insertAuditEvent("engine.plan.recovered_new_project", user_id, {
      source_run_id: source.id,
      source_confirm_id: recovered.previousConfirmId,
      replacement_run_id: replacement.id,
      replacement_conversation_id: conversation.id,
      replacement_confirm_id: confirmId,
      target_kind: "auto_create",
      plan_sha256: createHash("sha256").update(recovered.plan, "utf8").digest("hex"),
    });
    db.exec("COMMIT");
    committed = true;
    flushAuditJsonlBuffer();
    return {
      ok: true,
      confirmId,
      runId: replacement.id,
      conversationId: conversation.id,
      reusedExisting: false,
    };
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* transaction déjà fermée */ }
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (!committed) discardAuditJsonlBuffer();
  }
}

/** Plan affichable prouvé par HMAC pour un run V2 actuellement en pause. */
export function getVerifiedPendingPlan(run: EngineRunRow, user_id: string): string | null {
  if (run.status !== "awaiting_plan_approval" || !run.confirm_id) return null;
  const pending = getPendingConfirm(run.confirm_id);
  if (
    !pending || pending.status !== "pending" || pending.tool_id !== PLAN_CONFIRM_TOOL_ID ||
    pending.user_id !== user_id
  ) return null;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(pending.args_json) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!verifyArgsSignature(raw, pending.args_signature) || v2BindingError(raw, run)) return null;
  return typeof raw.plan === "string" ? raw.plan : null;
}

/**
 * Applique la décision (approved/denied) sur le plan d'un run en attente.
 * - Valide que le run est bien en pause d'approbation.
 * - Consomme le pending_confirm via decideConfirm (atomique, anti-double-clic).
 * - Approuvé → extrait le plan signé (à passer à runEngine en resume).
 * - Refusé → marque le run en erreur.
 */
export function decidePlan(
  run: EngineRunRow,
  user_id: string,
  decision: "approved" | "denied",
): PlanDecisionResult {
  if (run.status !== "awaiting_plan_approval" || !run.confirm_id) {
    return { ok: false, error: "run non en attente d'approbation de plan" };
  }
  // Récupère le plan signé AVANT la décision (la ligne reste lisible après).
  const pending = getPendingConfirm(run.confirm_id);
  if (!pending) {
    return { ok: false, error: "confirmation introuvable ou expirée" };
  }
  // Confirm non-pending : un second POST après approved/denied ne doit JAMAIS
  // écraser le run que le premier POST vient de relancer. Seule l'expiration
  // terminalise encore atomiquement le même état awaiting/confirm.
  if (pending.status !== "pending") {
    if (pending.status === "expired") {
      // BOBY-AUDIT-0003 : l'expiration du TTL ne DÉTRUIT plus la mission.
      // Auparavant le run passait en `error` (« plan expired ») et devenait
      // irrécupérable : un simple redémarrage suffisait à franchir les 15
      // minutes et à perdre plan + décision en attente.
      // La mission reste en `awaiting_plan_approval` ; la demande est
      // réémissible à l'identique par `reissueExpiredPlanConfirm`, ce qui exige
      // toujours une décision humaine explicite.
      return {
        ok: false,
        error: "confirmation expirée — la demande d'approbation doit être réémise",
        expiredReissuable: true,
      };
    }
    return { ok: false, error: `confirmation ${pending.status}` };
  }
  // BINDING (revue Codex HIGH-3) : le pending DOIT être un plan moteur ET lié à CE
  // run — sinon un confirm_id retargeté pourrait faire exécuter un autre plan signé.
  if (pending.tool_id !== PLAN_CONFIRM_TOOL_ID) {
    return { ok: false, error: "la confirmation n'est pas un plan moteur" };
  }
  // ANTI-TAMPERING (revue Claude CRITICAL-1) : vérifie la signature HMAC du plan
  // stocké AVANT de l'utiliser. Empêche qu'un plan réécrit en DB entre la pause
  // et l'approbation soit exécuté. Même contrôle que la gateway MCP (routes_v2).
  let rawArgs: Record<string, unknown> = {};
  try {
    rawArgs = JSON.parse(pending.args_json) as Record<string, unknown>;
  } catch {
    return { ok: false, error: "args du plan illisibles" };
  }
  if (!verifyArgsSignature(rawArgs, pending.args_signature)) {
    insertAuditEvent("engine.plan.tampered", "engine", {
      run_id: run.id,
      confirm_id: run.confirm_id,
    });
    return { ok: false, error: "signature HMAC invalide sur le plan (tampering détecté)" };
  }
  // Même un refus ne peut consommer la capacité signée d'un AUTRE run. Les
  // confirmations V1 possèdent déjà ces trois champs canoniques.
  if (
    rawArgs.run_id !== run.id ||
    rawArgs.goal !== run.goal ||
    typeof rawArgs.plan !== "string"
  ) {
    return { ok: false, error: "la confirmation ne correspond pas à ce run ou son objectif" };
  }
  // Refuser reste toujours possible, y compris pour une ancienne confirmation
  // V1 : cette branche ne peut déclencher aucune exécution. L'approbation, elle,
  // exige strictement le binding V2 complet ci-dessous.
  if (decision === "approved") {
    const bindingError = v2BindingError(rawArgs, run);
    if (bindingError) return { ok: false, error: bindingError };
  }

  const dec = decideConfirm(run.confirm_id, user_id, decision);
  if (!dec.ok) return { ok: false, error: dec.error };

  if (decision === "denied") {
    updateEngineRun(run.id, {
      status: "error",
      error: "plan rejeté par l'utilisateur",
      finished_at: new Date().toISOString(),
    });
    insertAuditEvent("engine.plan.denied", "engine", {
      run_id: run.id,
      confirm_id: run.confirm_id,
    });
    return { ok: true };
  }

  const approvedPlan = typeof rawArgs.plan === "string" ? rawArgs.plan : "";
  insertAuditEvent("engine.plan.approved", "engine", {
    run_id: run.id,
    confirm_id: run.confirm_id,
  });
  return { ok: true, approvedPlan };
}
