import type { DatabaseSync } from "node:sqlite";

import { db } from "../db.ts";
import { verifyArgsSignature } from "../mcp/gateway/human_confirm.ts";
import { canonicalJson, sha256Canonical, type JsonValue } from "./canonical.ts";
import { assertMissionFence, type MissionLease } from "./lease.ts";

export type OperationClass =
  | "REPLAY_SAFE"
  | "IDEMPOTENT"
  | "RECONCILABLE"
  | "NON_REPLAYABLE"
  | "DESTRUCTIVE";

export type OperationState =
  | "PREPARED"
  | "STARTED"
  | "EFFECT_OBSERVED"
  | "COMMITTED"
  | "UNCERTAIN"
  | "QUARANTINED"
  | "REJECTED";

export interface DurableOperation {
  operation_id: string;
  idempotency_key: string;
  project_id: string;
  mission_id: string;
  run_id: string;
  origin_run_id: string;
  action_class: OperationClass;
  action_type: string;
  target: Record<string, JsonValue>;
  precondition_hashes: Record<string, JsonValue>;
  lease_id: string;
  state: OperationState;
  prepared_at: string;
  started_at: string | null;
  effect_evidence: Record<string, JsonValue> | null;
  reconciliation_result: Record<string, JsonValue> | null;
  committed_at: string | null;
  failure_reason: string | null;
}

interface OperationRow extends Omit<DurableOperation,
"target" | "precondition_hashes" | "effect_evidence" | "reconciliation_result"> {
  target_json: string;
  precondition_hashes_json: string;
  effect_evidence_json: string | null;
  reconciliation_result_json: string | null;
}

export interface OperationCapabilities {
  irreversible?: boolean;
  monetary?: boolean;
  idempotency_key_forwarded?: boolean;
}

const REPLAY_SAFE_TYPES = new Set([
  "filesystem.read_text_file",
  "filesystem.list_directory",
  "filesystem.search_files",
  "filesystem.directory_tree",
]);

const RECONCILABLE_TYPES = new Set([
  "filesystem.write_file",
  "filesystem.create_directory",
  "continuity.artifact.register",
  "fs.write",
]);

export function classifyOperation(
  actionType: string,
  capabilities: OperationCapabilities,
): OperationClass {
  if (capabilities.irreversible === true || capabilities.monetary === true) return "DESTRUCTIVE";
  if (capabilities.idempotency_key_forwarded === true) return "IDEMPOTENT";
  if (REPLAY_SAFE_TYPES.has(actionType)) return "REPLAY_SAFE";
  if (RECONCILABLE_TYPES.has(actionType)) return "RECONCILABLE";
  return "NON_REPLAYABLE";
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`operation ${field}: valeur non vide requise`);
  }
  return value.trim();
}

function rowToOperation(row: OperationRow): DurableOperation {
  return {
    operation_id: row.operation_id,
    idempotency_key: row.idempotency_key,
    project_id: row.project_id,
    mission_id: row.mission_id,
    run_id: row.run_id,
    origin_run_id: row.origin_run_id,
    action_class: row.action_class,
    action_type: row.action_type,
    target: JSON.parse(row.target_json) as Record<string, JsonValue>,
    precondition_hashes: JSON.parse(row.precondition_hashes_json) as Record<string, JsonValue>,
    lease_id: row.lease_id,
    state: row.state,
    prepared_at: row.prepared_at,
    started_at: row.started_at,
    effect_evidence: row.effect_evidence_json === null
      ? null
      : JSON.parse(row.effect_evidence_json) as Record<string, JsonValue>,
    reconciliation_result: row.reconciliation_result_json === null
      ? null
      : JSON.parse(row.reconciliation_result_json) as Record<string, JsonValue>,
    committed_at: row.committed_at,
    failure_reason: row.failure_reason,
  };
}

function withImmediate<T>(database: DatabaseSync, operation: () => T): T {
  if (database.isTransaction) return operation();
  database.exec("BEGIN IMMEDIATE");
  try {
    const value = operation();
    database.exec("COMMIT");
    return value;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function getOperation(
  operationId: string,
  database: DatabaseSync = db,
): DurableOperation | null {
  const row = database.prepare("SELECT * FROM continuity_operations WHERE operation_id=?")
    .get(operationId) as unknown as OperationRow | undefined;
  return row ? rowToOperation(row) : null;
}

export function listMissionOperations(
  missionId: string,
  database: DatabaseSync = db,
): DurableOperation[] {
  return (database.prepare(
    "SELECT * FROM continuity_operations WHERE mission_id=? ORDER BY prepared_at, operation_id",
  ).all(missionId) as unknown as OperationRow[]).map(rowToOperation);
}

export type PrepareOperationResult = {
  status: "FRESH" | "EXISTING" | "REPLAY_COMMITTED";
  operation: DurableOperation;
};

export function prepareOperation(input: {
  project_id: string;
  mission_id: string;
  run_id: string;
  lease: MissionLease;
  idempotency_key: string;
  action_type: string;
  target: Record<string, JsonValue>;
  precondition_hashes: Record<string, JsonValue>;
  now_ms: number;
  prepared_at: string;
  capabilities?: OperationCapabilities;
}, database: DatabaseSync = db): PrepareOperationResult {
  const missionId = requireText(input.mission_id, "mission_id");
  const runId = requireText(input.run_id, "run_id");
  const idempotencyKey = requireText(input.idempotency_key, "idempotency_key");
  const actionType = requireText(input.action_type, "action_type");
  if (input.lease.mission_id !== missionId || input.lease.run_id !== runId) {
    throw new Error("operation PREPARED: lease hors run/mission");
  }
  const targetJson = canonicalJson(input.target as unknown as JsonValue);
  const preconditionsJson = canonicalJson(input.precondition_hashes as unknown as JsonValue);
  const operationId = `operation-${sha256Canonical({
    mission_id: missionId,
    idempotency_key: idempotencyKey,
  })}`;
  const actionClass = classifyOperation(actionType, input.capabilities ?? {});
  return withImmediate(database, () => {
    assertMissionFence(input.lease, input.now_ms, database);
    const existing = getOperation(operationId, database);
    if (existing) {
      if (existing.project_id !== input.project_id || existing.mission_id !== missionId
          || existing.idempotency_key !== idempotencyKey
          || existing.action_class !== actionClass || existing.action_type !== actionType
          || canonicalJson(existing.target as unknown as JsonValue) !== targetJson
          || canonicalJson(existing.precondition_hashes as unknown as JsonValue) !== preconditionsJson) {
        throw new Error("operation PREPARED: conflit d'idempotence");
      }
      if (existing.state === "REJECTED"
          && new Set(["NO_EFFECT_STARTED", "AUTO_REPLAY_ALLOWED", "EFFECT_ABSENT_RETRY_SAFE"])
            .has(existing.reconciliation_result?.decision as string)) {
        database.prepare(
          `UPDATE continuity_operations
           SET state='PREPARED', run_id=?, lease_id=?, prepared_at=?, started_at=NULL,
               effect_evidence_json=NULL, committed_at=NULL, failure_reason=NULL
           WHERE operation_id=? AND state='REJECTED'
             AND json_extract(reconciliation_result_json, '$.decision') IN (
               'NO_EFFECT_STARTED','AUTO_REPLAY_ALLOWED','EFFECT_ABSENT_RETRY_SAFE'
             )`,
        ).run(runId, input.lease.lease_id, input.prepared_at, existing.operation_id);
        return { status: "FRESH", operation: getOperation(operationId, database)! };
      }
      if (existing.state !== "COMMITTED" && (existing.run_id !== runId
          || existing.lease_id !== input.lease.lease_id
          || existing.prepared_at !== input.prepared_at)) {
        throw new Error("operation PREPARED: opération intermédiaire détenue par un autre run");
      }
      return {
        status: existing.state === "COMMITTED" ? "REPLAY_COMMITTED" : "EXISTING",
        operation: existing,
      };
    }
    const sameKey = database.prepare(
      "SELECT operation_id FROM continuity_operations WHERE mission_id=? AND idempotency_key=?",
    ).get(missionId, idempotencyKey) as { operation_id: string } | undefined;
    if (sameKey) throw new Error("operation PREPARED: conflit d'idempotence");
    database.prepare(
      `INSERT INTO continuity_operations
         (operation_id, idempotency_key, project_id, mission_id, run_id, origin_run_id, action_class,
          action_type, target_json, precondition_hashes_json, lease_id, state,
          prepared_at, started_at, effect_evidence_json, reconciliation_result_json,
          committed_at, failure_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PREPARED', ?, NULL, NULL, NULL, NULL, NULL)`,
    ).run(
      operationId,
      idempotencyKey,
      input.project_id,
      missionId,
      runId,
      runId,
      actionClass,
      actionType,
      targetJson,
      preconditionsJson,
      input.lease.lease_id,
      requireText(input.prepared_at, "prepared_at"),
    );
    return { status: "FRESH", operation: getOperation(operationId, database)! };
  });
}

function requireOperationLease(
  operation: DurableOperation,
  lease: MissionLease,
): void {
  if (operation.mission_id !== lease.mission_id || operation.run_id !== lease.run_id
      || operation.lease_id !== lease.lease_id) {
    throw new Error("operation: lease différent de PREPARED");
  }
}

function assertDestructiveApproval(
  operation: DurableOperation,
  approvalId: string,
  database: DatabaseSync,
): void {
  const context = operation.target.context;
  const actionId = operation.target.action_id;
  if (context === null || typeof context !== "object" || Array.isArray(context)
      || typeof context.user_id !== "string" || context.user_id.trim() === ""
      || typeof actionId !== "string" || actionId.trim() === "") {
    throw new Error("operation DESTRUCTIVE: approbation humaine liée invalide");
  }
  const approval = database.prepare(
    `SELECT user_id, tool_id, args_json, risk_level, status
     FROM tools_pending_confirm WHERE id=?`,
  ).get(approvalId) as {
    user_id: string;
    tool_id: string;
    args_json: string;
    risk_level: string;
    status: string;
  } | undefined;
  if (!approval || approval.status !== "used" || approval.risk_level !== "high"
      || approval.user_id !== context.user_id || approval.tool_id !== operation.action_type) {
    throw new Error("operation DESTRUCTIVE: approbation humaine liée invalide");
  }
  let envelope: unknown;
  try {
    envelope = JSON.parse(approval.args_json);
  } catch {
    throw new Error("operation DESTRUCTIVE: approbation humaine liée invalide");
  }
  if (envelope === null || typeof envelope !== "object" || Array.isArray(envelope)) {
    throw new Error("operation DESTRUCTIVE: approbation humaine liée invalide");
  }
  const args = (envelope as { args?: unknown }).args;
  const signature = (envelope as { sig?: unknown }).sig;
  if (args === null || typeof args !== "object" || Array.isArray(args)
      || typeof signature !== "string"
      || !verifyArgsSignature(args as Record<string, unknown>, signature)) {
    throw new Error("operation DESTRUCTIVE: approbation humaine liée invalide");
  }
  const expected = {
    operation_id: operation.operation_id,
    idempotency_key: operation.idempotency_key,
    mission_id: operation.mission_id,
    action_id: actionId,
    action_type: operation.action_type,
    target: operation.target,
    user_id: context.user_id,
  };
  if (canonicalJson(args as JsonValue) !== canonicalJson(expected as unknown as JsonValue)) {
    throw new Error("operation DESTRUCTIVE: approbation humaine liée invalide");
  }
}

export function startOperation(input: {
  operation_id: string;
  lease: MissionLease;
  now_ms: number;
  started_at: string;
  human_approval_id?: string;
}, database: DatabaseSync = db): DurableOperation {
  return withImmediate(database, () => {
    assertMissionFence(input.lease, input.now_ms, database);
    const operation = getOperation(input.operation_id, database);
    if (!operation) throw new Error("operation STARTED: opération introuvable");
    requireOperationLease(operation, input.lease);
    if (operation.action_class === "DESTRUCTIVE") {
      if (!input.human_approval_id) {
        throw new Error("operation DESTRUCTIVE: approbation humaine explicite requise");
      }
      assertDestructiveApproval(operation, input.human_approval_id, database);
    }
    const updated = database.prepare(
      `UPDATE continuity_operations SET state='STARTED', started_at=?, failure_reason=NULL
       WHERE operation_id=? AND state='PREPARED'`,
    ).run(requireText(input.started_at, "started_at"), operation.operation_id);
    if (updated.changes !== 1) throw new Error("operation STARTED: transition refusée");
    return getOperation(operation.operation_id, database)!;
  });
}

export function observeOperationEffect(input: {
  operation_id: string;
  lease: MissionLease;
  now_ms: number;
  effect_evidence: Record<string, JsonValue>;
}, database: DatabaseSync = db): DurableOperation {
  return withImmediate(database, () => {
    assertMissionFence(input.lease, input.now_ms, database);
    const operation = getOperation(input.operation_id, database);
    if (!operation) throw new Error("operation EFFECT_OBSERVED: opération introuvable");
    requireOperationLease(operation, input.lease);
    const updated = database.prepare(
      `UPDATE continuity_operations SET state='EFFECT_OBSERVED', effect_evidence_json=?
       WHERE operation_id=? AND state='STARTED'`,
    ).run(canonicalJson(input.effect_evidence as unknown as JsonValue), operation.operation_id);
    if (updated.changes !== 1) throw new Error("operation EFFECT_OBSERVED: transition refusée");
    return getOperation(operation.operation_id, database)!;
  });
}

export function commitOperation(input: {
  operation_id: string;
  lease: MissionLease;
  now_ms: number;
  reconciliation_result: Record<string, JsonValue>;
  committed_at: string;
}, database: DatabaseSync = db): DurableOperation {
  return withImmediate(database, () => {
    assertMissionFence(input.lease, input.now_ms, database);
    const operation = getOperation(input.operation_id, database);
    if (!operation) throw new Error("operation COMMITTED: opération introuvable");
    requireOperationLease(operation, input.lease);
    const updated = database.prepare(
      `UPDATE continuity_operations
       SET state='COMMITTED', reconciliation_result_json=?, committed_at=?, failure_reason=NULL
       WHERE operation_id=? AND state='EFFECT_OBSERVED'`,
    ).run(
      canonicalJson(input.reconciliation_result as unknown as JsonValue),
      requireText(input.committed_at, "committed_at"),
      operation.operation_id,
    );
    if (updated.changes !== 1) throw new Error("operation COMMITTED: transition refusée");
    return getOperation(operation.operation_id, database)!;
  });
}

export function markOperationUncertain(input: {
  operation_id: string;
  failure_reason: string;
}, database: DatabaseSync = db): DurableOperation {
  return withImmediate(database, () => {
    const updated = database.prepare(
      `UPDATE continuity_operations SET state='UNCERTAIN', failure_reason=?
       WHERE operation_id=? AND state='STARTED'`,
    ).run(requireText(input.failure_reason, "failure_reason"), input.operation_id);
    if (updated.changes !== 1) throw new Error("operation UNCERTAIN: transition refusée");
    return getOperation(input.operation_id, database)!;
  });
}

export function rejectOperation(input: {
  operation_id: string;
  failure_reason: string;
  reconciliation_result: Record<string, JsonValue>;
}, database: DatabaseSync = db): DurableOperation {
  return withImmediate(database, () => {
    const updated = database.prepare(
      `UPDATE continuity_operations
       SET state='REJECTED', failure_reason=?, reconciliation_result_json=?
       WHERE operation_id=? AND state IN ('PREPARED','STARTED','UNCERTAIN')`,
    ).run(
      requireText(input.failure_reason, "failure_reason"),
      canonicalJson(input.reconciliation_result as unknown as JsonValue),
      input.operation_id,
    );
    if (updated.changes !== 1) throw new Error("operation REJECTED: transition refusée");
    return getOperation(input.operation_id, database)!;
  });
}

export function observeReconciledOperationEffect(input: {
  operation_id: string;
  effect_evidence: Record<string, JsonValue>;
}, database: DatabaseSync = db): DurableOperation {
  return withImmediate(database, () => {
    const updated = database.prepare(
      `UPDATE continuity_operations SET state='EFFECT_OBSERVED', effect_evidence_json=?
       WHERE operation_id=? AND state IN ('STARTED','UNCERTAIN')`,
    ).run(canonicalJson(input.effect_evidence as unknown as JsonValue), input.operation_id);
    if (updated.changes !== 1) throw new Error("operation reconciliation: effet refusé");
    return getOperation(input.operation_id, database)!;
  });
}

export function commitReconciledOperation(input: {
  operation_id: string;
  reconciliation_result: Record<string, JsonValue>;
  committed_at: string;
}, database: DatabaseSync = db): DurableOperation {
  return withImmediate(database, () => {
    const updated = database.prepare(
      `UPDATE continuity_operations
       SET state='COMMITTED', reconciliation_result_json=?, committed_at=?, failure_reason=NULL
       WHERE operation_id=? AND state='EFFECT_OBSERVED'`,
    ).run(
      canonicalJson(input.reconciliation_result as unknown as JsonValue),
      requireText(input.committed_at, "committed_at"),
      input.operation_id,
    );
    if (updated.changes !== 1) throw new Error("operation reconciliation: commit refusé");
    return getOperation(input.operation_id, database)!;
  });
}

export function quarantineOperation(input: {
  operation_id: string;
  failure_reason: string;
  reconciliation_result: Record<string, JsonValue>;
}, database: DatabaseSync = db): DurableOperation {
  return withImmediate(database, () => {
    const updated = database.prepare(
      `UPDATE continuity_operations
       SET state='QUARANTINED', failure_reason=?, reconciliation_result_json=?
       WHERE operation_id=? AND state IN ('PREPARED','STARTED','EFFECT_OBSERVED','UNCERTAIN')`,
    ).run(
      requireText(input.failure_reason, "failure_reason"),
      canonicalJson(input.reconciliation_result as unknown as JsonValue),
      input.operation_id,
    );
    if (updated.changes !== 1) throw new Error("operation QUARANTINED: transition refusée");
    return getOperation(input.operation_id, database)!;
  });
}
