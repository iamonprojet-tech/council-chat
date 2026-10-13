import type { DatabaseSync } from "node:sqlite";

import { db } from "../db.ts";
import { getMissionCapsule, type MissionCapsule } from "./capsule.ts";
import { canonicalJson, sha256Canonical, type JsonValue } from "./canonical.ts";
import { getActiveMissionContract } from "./contract.ts";
import { assertMissionFence, type MissionLease } from "./lease.ts";

export type ActionReceiptStatus = "PREPARED" | "COMPLETED" | "FAILED" | "UNKNOWN";

export interface ActionReceipt {
  mission_id: string;
  action_id: string;
  action_key: string;
  request: Record<string, JsonValue>;
  request_sha256: string;
  prepared_by_run_id: string;
  prepared_fencing_token: number;
  status: ActionReceiptStatus;
  result: JsonValue | null;
  result_sha256: string | null;
  resolution_proof: JsonValue | null;
  prepared_at: string;
  finished_at: string | null;
}

interface ReceiptRow {
  mission_id: string;
  action_id: string;
  action_key: string;
  request_json: string;
  request_sha256: string;
  prepared_by_run_id: string;
  prepared_fencing_token: number;
  status: ActionReceiptStatus;
  result_json: string | null;
  result_sha256: string | null;
  resolution_proof_json: string | null;
  prepared_at: string;
  finished_at: string | null;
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

function latestCapsule(missionId: string): MissionCapsule {
  const rows = db.prepare(
    `SELECT c.capsule_id FROM continuity_capsules c
     WHERE c.mission_id=? AND NOT EXISTS (
       SELECT 1 FROM continuity_capsules child
       WHERE child.mission_id=c.mission_id AND child.parent_capsule_id=c.capsule_id
     )`,
  ).all(missionId) as Array<{ capsule_id: string }>;
  if (rows.length !== 1) throw new Error("action receipt: leaf Mission Capsule canonique unique requise");
  return getMissionCapsule(rows[0]!.capsule_id)!;
}

function rowToReceipt(row: ReceiptRow): ActionReceipt {
  return {
    mission_id: row.mission_id,
    action_id: row.action_id,
    action_key: row.action_key,
    request: JSON.parse(row.request_json) as Record<string, JsonValue>,
    request_sha256: row.request_sha256,
    prepared_by_run_id: row.prepared_by_run_id,
    prepared_fencing_token: row.prepared_fencing_token,
    status: row.status,
    result: row.result_json === null ? null : JSON.parse(row.result_json) as JsonValue,
    result_sha256: row.result_sha256,
    resolution_proof: row.resolution_proof_json === null
      ? null
      : JSON.parse(row.resolution_proof_json) as JsonValue,
    prepared_at: row.prepared_at,
    finished_at: row.finished_at,
  };
}

export function getActionReceipt(
  missionId: string,
  actionId: string,
  database: DatabaseSync = db,
): ActionReceipt | null {
  const row = database.prepare(
    "SELECT * FROM continuity_action_receipts WHERE mission_id=? AND action_id=?",
  ).get(missionId, actionId) as ReceiptRow | undefined;
  return row ? rowToReceipt(row) : null;
}

export type PrepareActionResult =
  | { status: "FRESH"; receipt: ActionReceipt }
  | { status: "REPLAY_COMPLETED"; receipt: ActionReceipt }
  | { status: "PENDING"; receipt: ActionReceipt }
  | { status: "FAILED"; receipt: ActionReceipt }
  | { status: "UNKNOWN"; receipt: ActionReceipt };

export function prepareMissionAction(input: {
  lease: MissionLease;
  now_ms: number;
  action_id: string;
  request: Record<string, JsonValue>;
  prepared_at: string;
}): PrepareActionResult {
  const requestJson = canonicalJson(input.request);
  const requestSha256 = sha256Canonical(input.request);
  return withImmediate(db, () => {
    assertMissionFence(input.lease, input.now_ms, db);
    const capsule = latestCapsule(input.lease.mission_id);
    if (capsule.next_safe_action.id !== input.action_id) {
      throw new Error("action receipt: action_id différent de next_safe_action canonique");
    }
    if (capsule.next_safe_action.data === null
        || typeof capsule.next_safe_action.data !== "object"
        || Array.isArray(capsule.next_safe_action.data)
        || canonicalJson(capsule.next_safe_action.data) !== requestJson) {
      throw new Error("action receipt: requête différente de next_safe_action canonique");
    }
    const contract = getActiveMissionContract(input.lease.mission_id);
    if (!contract) throw new Error("action receipt: contrat actif introuvable");
    const actionKey = sha256Canonical({
      mission_id: input.lease.mission_id,
      contract_sha256: contract.contract_sha256,
      action_id: input.action_id,
      request_sha256: requestSha256,
    });
    const existing = getActionReceipt(input.lease.mission_id, input.action_id, db);
    if (existing) {
      if (existing.action_key !== actionKey || existing.request_sha256 !== requestSha256) {
        throw new Error("action receipt: conflit d'idempotence");
      }
      if (existing.status === "COMPLETED") return { status: "REPLAY_COMPLETED", receipt: existing };
      if (existing.status === "UNKNOWN") return { status: "UNKNOWN", receipt: existing };
      if (existing.status === "FAILED") return { status: "FAILED", receipt: existing };
      const retry = db.prepare(
        `SELECT run_id, lease_id, reconciliation_result_json
         FROM continuity_operations
         WHERE mission_id=? AND idempotency_key=? AND state='PREPARED'`,
      ).get(input.lease.mission_id, actionKey) as {
        run_id: string;
        lease_id: string;
        reconciliation_result_json: string | null;
      } | undefined;
      if (retry && retry.run_id === input.lease.run_id && retry.lease_id === input.lease.lease_id
          && retry.reconciliation_result_json !== null
          && new Set(["NO_EFFECT_STARTED", "AUTO_REPLAY_ALLOWED", "EFFECT_ABSENT_RETRY_SAFE"])
            .has((JSON.parse(retry.reconciliation_result_json) as Record<string, unknown>).decision as string)) {
        db.prepare(
          `UPDATE continuity_action_receipts
           SET prepared_by_run_id=?, prepared_fencing_token=?, prepared_at=?
           WHERE mission_id=? AND action_id=? AND status='PREPARED'`,
        ).run(
          input.lease.run_id,
          input.lease.fencing_token,
          input.prepared_at,
          input.lease.mission_id,
          input.action_id,
        );
        return {
          status: "FRESH",
          receipt: getActionReceipt(input.lease.mission_id, input.action_id, db)!,
        };
      }
      return { status: "PENDING", receipt: existing };
    }
    db.prepare(
      `INSERT INTO continuity_action_receipts
         (mission_id, action_id, action_key, request_json, request_sha256,
          prepared_by_run_id, prepared_fencing_token, status, result_json,
          result_sha256, resolution_proof_json, prepared_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'PREPARED', NULL, NULL, NULL, ?, NULL)`,
    ).run(
      input.lease.mission_id,
      input.action_id,
      actionKey,
      requestJson,
      requestSha256,
      input.lease.run_id,
      input.lease.fencing_token,
      input.prepared_at,
    );
    return {
      status: "FRESH",
      receipt: getActionReceipt(input.lease.mission_id, input.action_id, db)!,
    };
  });
}

export function completeMissionAction(input: {
  lease: MissionLease;
  now_ms: number;
  action_id: string;
  result: JsonValue;
  resolution_proof: JsonValue;
  finished_at: string;
}): ActionReceipt {
  const resultJson = canonicalJson(input.result);
  const resultSha256 = sha256Canonical(input.result);
  const proofJson = canonicalJson(input.resolution_proof);
  return withImmediate(db, () => {
    assertMissionFence(input.lease, input.now_ms, db);
    const updated = db.prepare(
      `UPDATE continuity_action_receipts
       SET status='COMPLETED', result_json=?, result_sha256=?, resolution_proof_json=?, finished_at=?
       WHERE mission_id=? AND action_id=? AND status='PREPARED'
         AND prepared_by_run_id=? AND prepared_fencing_token=?`,
    ).run(
      resultJson,
      resultSha256,
      proofJson,
      input.finished_at,
      input.lease.mission_id,
      input.action_id,
      input.lease.run_id,
      input.lease.fencing_token,
    );
    if (updated.changes !== 1) throw new Error("action receipt: complétion refusée");
    return getActionReceipt(input.lease.mission_id, input.action_id, db)!;
  });
}

export function failMissionAction(input: {
  lease: MissionLease;
  now_ms: number;
  action_id: string;
  error: JsonValue;
  finished_at: string;
}): ActionReceipt {
  return withImmediate(db, () => {
    assertMissionFence(input.lease, input.now_ms, db);
    const updated = db.prepare(
      `UPDATE continuity_action_receipts
       SET status='FAILED', result_json=?, result_sha256=?, finished_at=?
       WHERE mission_id=? AND action_id=? AND status='PREPARED'
         AND prepared_by_run_id=? AND prepared_fencing_token=?`,
    ).run(
      canonicalJson(input.error),
      sha256Canonical(input.error),
      input.finished_at,
      input.lease.mission_id,
      input.action_id,
      input.lease.run_id,
      input.lease.fencing_token,
    );
    if (updated.changes !== 1) throw new Error("action receipt: échec terminal refusé");
    return getActionReceipt(input.lease.mission_id, input.action_id, db)!;
  });
}

export function markMissionActionUnknown(input: {
  mission_id: string;
  action_id: string;
  proof: JsonValue;
  failure_reason: string;
  detected_at: string;
  quarantine_head?: boolean;
}): ActionReceipt {
  return withImmediate(db, () => {
    const updated = db.prepare(
      `UPDATE continuity_action_receipts
       SET status='UNKNOWN', resolution_proof_json=?, result_json=?,
           result_sha256=?, finished_at=?
       WHERE mission_id=? AND action_id=? AND status='PREPARED'`,
    ).run(
      canonicalJson(input.proof),
      canonicalJson({ error: input.failure_reason }),
      sha256Canonical({ error: input.failure_reason }),
      input.detected_at,
      input.mission_id,
      input.action_id,
    );
    if (updated.changes !== 1) throw new Error("action receipt: quarantaine UNKNOWN refusée");
    if (input.quarantine_head !== false) {
      db.prepare(
        `UPDATE continuity_checkpoint_heads SET continuity_status='QUARANTINED', updated_at=?
         WHERE mission_id=?`,
      ).run(input.detected_at, input.mission_id);
    }
    return getActionReceipt(input.mission_id, input.action_id, db)!;
  });
}

export function completeMissionActionFromReconciliation(input: {
  mission_id: string;
  action_id: string;
  operation_id: string;
  result: JsonValue;
  resolution_proof: JsonValue;
  finished_at: string;
}): ActionReceipt {
  const resultJson = canonicalJson(input.result);
  const resultSha256 = sha256Canonical(input.result);
  return withImmediate(db, () => {
    const operation = db.prepare(
      `SELECT state, target_json, effect_evidence_json FROM continuity_operations
       WHERE operation_id=? AND mission_id=?`,
    ).get(input.operation_id, input.mission_id) as {
      state: string;
      target_json: string;
      effect_evidence_json: string | null;
    } | undefined;
    if (!operation || operation.state !== "EFFECT_OBSERVED" || operation.effect_evidence_json === null) {
      throw new Error("action receipt reconciliation: effet durable absent");
    }
    const target = JSON.parse(operation.target_json) as Record<string, unknown>;
    const evidence = JSON.parse(operation.effect_evidence_json) as Record<string, unknown>;
    if (target.action_id !== input.action_id || evidence.result_sha256 !== resultSha256
        || canonicalJson(evidence.result as JsonValue) !== resultJson) {
      throw new Error("action receipt reconciliation: preuve incohérente");
    }
    const existing = getActionReceipt(input.mission_id, input.action_id, db);
    if (existing?.status === "COMPLETED" || existing?.status === "FAILED") {
      if (existing.result_sha256 !== resultSha256 || existing.result === null
          || canonicalJson(existing.result) !== resultJson) {
        throw new Error("action receipt reconciliation: résultat terminal conflictuel");
      }
      return existing;
    }
    const updated = db.prepare(
      `UPDATE continuity_action_receipts
       SET status='COMPLETED', result_json=?, result_sha256=?, resolution_proof_json=?, finished_at=?
       WHERE mission_id=? AND action_id=? AND status='PREPARED'`,
    ).run(
      resultJson,
      resultSha256,
      canonicalJson(input.resolution_proof),
      input.finished_at,
      input.mission_id,
      input.action_id,
    );
    if (updated.changes !== 1) throw new Error("action receipt reconciliation: complétion refusée");
    return getActionReceipt(input.mission_id, input.action_id, db)!;
  });
}

export function rejectPreparedMissionActionFromOperation(input: {
  mission_id: string;
  action_id: string;
  operation_id: string;
  detected_at: string;
}): ActionReceipt | null {
  return withImmediate(db, () => {
    const operation = db.prepare(
      `SELECT state, target_json, reconciliation_result_json FROM continuity_operations
       WHERE operation_id=? AND mission_id=?`,
    ).get(input.operation_id, input.mission_id) as {
      state: string;
      target_json: string;
      reconciliation_result_json: string | null;
    } | undefined;
    if (!operation || operation.state !== "REJECTED"
        || operation.reconciliation_result_json === null) {
      throw new Error("action receipt rejection: opération REJECTED prouvée requise");
    }
    const target = JSON.parse(operation.target_json) as Record<string, unknown>;
    const decision = JSON.parse(operation.reconciliation_result_json) as Record<string, unknown>;
    if (target.action_id !== input.action_id || decision.decision !== "NO_EFFECT_STARTED") {
      throw new Error("action receipt rejection: preuve d'absence d'effet incohérente");
    }
    const existing = getActionReceipt(input.mission_id, input.action_id, db);
    if (!existing || existing.status !== "PREPARED") return existing;
    const result = { error: "operation rejected before STARTED" };
    const updated = db.prepare(
      `UPDATE continuity_action_receipts
       SET status='FAILED', result_json=?, result_sha256=?, resolution_proof_json=?, finished_at=?
       WHERE mission_id=? AND action_id=? AND status='PREPARED'`,
    ).run(
      canonicalJson(result),
      sha256Canonical(result),
      canonicalJson({ operation_id: input.operation_id, decision: "NO_EFFECT_STARTED" }),
      input.detected_at,
      input.mission_id,
      input.action_id,
    );
    if (updated.changes !== 1) throw new Error("action receipt rejection: transition refusée");
    return getActionReceipt(input.mission_id, input.action_id, db)!;
  });
}

export function quarantineAmbiguousPreparedActions(input: {
  mission_id: string;
  previous_run_id: string;
  detected_at: string;
  proof: JsonValue;
  quarantine_head?: boolean;
}): number {
  return withImmediate(db, () => {
    const proofJson = canonicalJson(input.proof);
    const rows = db.prepare(
      `SELECT action_id FROM continuity_action_receipts
       WHERE mission_id=? AND prepared_by_run_id=? AND status='PREPARED'
         AND NOT EXISTS (
           SELECT 1 FROM continuity_operations operation
           WHERE operation.mission_id=continuity_action_receipts.mission_id
             AND operation.idempotency_key=continuity_action_receipts.action_key
             AND operation.state='REJECTED'
             AND json_extract(operation.reconciliation_result_json, '$.decision') IN (
               'NO_EFFECT_STARTED','AUTO_REPLAY_ALLOWED','EFFECT_ABSENT_RETRY_SAFE'
             )
         )
       ORDER BY action_id ASC`,
    ).all(input.mission_id, input.previous_run_id) as unknown as Array<{ action_id: string }>;
    for (const row of rows) {
      db.prepare(
        `UPDATE continuity_action_receipts
         SET status='UNKNOWN', resolution_proof_json=?, finished_at=?
         WHERE mission_id=? AND action_id=? AND status='PREPARED'`,
      ).run(proofJson, input.detected_at, input.mission_id, row.action_id);
    }
    if (rows.length > 0 && input.quarantine_head !== false) {
      db.prepare(
        `UPDATE continuity_checkpoint_heads SET continuity_status='QUARANTINED', updated_at=?
         WHERE mission_id=?`,
      ).run(input.detected_at, input.mission_id);
    }
    return rows.length;
  });
}
