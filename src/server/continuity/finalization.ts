import type { DatabaseSync } from "node:sqlite";

import { db } from "../db.ts";
import { verifyCheckpoint } from "./checkpoint.ts";
import { assertMissionContractComplete, getActiveMissionContract } from "./contract.ts";
import {
  appendLeaseEvent,
  assertMissionFence,
  assertMissionFinalizationFence,
  getMissionLease,
  getMissionRun,
  type MissionLease,
  type MissionRun,
} from "./lease.ts";
import {
  appendRunLifecycleTransition,
  getRunLifecycle,
  type RunLifecycleEvent,
} from "./run-lifecycle.ts";
import { resolveProcessExitStopProof, type StopProof } from "./stop-proof.ts";

export type FinalizationFailpoint =
  | "after_final_result_before_completed"
  | "after_completed_before_lease_release";

export interface FinalizationResult {
  status: "FINALIZING" | "COMPLETED" | "ALREADY_COMPLETED";
  run: MissionRun;
  lifecycle: RunLifecycleEvent;
}

function withImmediate<T>(database: DatabaseSync, operation: () => T): T {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function runLabFailpoint(
  callback: ((stage: FinalizationFailpoint) => void) | undefined,
  stage: FinalizationFailpoint,
): void {
  if (!callback) return;
  if (process.env.NODE_ENV !== "test" || process.env.BOBY_CONTINUITY_LAB_FAILPOINTS !== "1") {
    throw new Error("finalization failpoint: laboratoire test explicite requis");
  }
  callback(stage);
}

function assertFinalCheckpoint(input: {
  lease: MissionLease;
  final_checkpoint_id: string;
  workspace_root: string;
  continuity_root: string;
  allowed_head_status: "ACTIVE" | "COMPLETED";
}): void {
  const verified = verifyCheckpoint(
    input.final_checkpoint_id,
    input.workspace_root,
    input.continuity_root,
  );
  if (!verified.ok || !verified.usable_for_recovery
      || verified.checkpoint.status !== "CLEAN"
      || verified.checkpoint.storage_state !== "FINALIZED") {
    throw new Error("mission finalization: checkpoint CLEAN/FINALIZED exact requis");
  }
  if (verified.checkpoint.mission_id !== input.lease.mission_id
      || verified.checkpoint.run_id !== input.lease.run_id) {
    throw new Error("mission finalization: checkpoint hors run/mission");
  }
  const head = db.prepare(
    `SELECT current_checkpoint_id, continuity_status FROM continuity_checkpoint_heads
     WHERE mission_id=?`,
  ).get(input.lease.mission_id) as {
    current_checkpoint_id: string | null;
    continuity_status: string;
  } | undefined;
  if (!head || head.current_checkpoint_id !== input.final_checkpoint_id
      || head.continuity_status !== input.allowed_head_status) {
    throw new Error("mission finalization: tête checkpoint canonique incohérente");
  }
  const contract = getActiveMissionContract(input.lease.mission_id);
  if (!contract) throw new Error("mission finalization: Mission Contract actif absent");
  assertMissionContractComplete(contract.contract_id);
  const ambiguousReceipt = db.prepare(
    `SELECT 1 AS present FROM continuity_action_receipts
     WHERE mission_id=? AND status!='COMPLETED' LIMIT 1`,
  ).get(input.lease.mission_id);
  if (ambiguousReceipt) throw new Error("mission finalization: action receipt non complété");
  const unsafeOperation = db.prepare(
    `SELECT 1 AS present FROM continuity_operations
     WHERE mission_id=? AND state IN (
       'PREPARED','STARTED','EFFECT_OBSERVED','UNCERTAIN','QUARANTINED'
     ) LIMIT 1`,
  ).get(input.lease.mission_id);
  if (unsafeOperation) throw new Error("mission finalization: opération intermédiaire ou quarantinée");
}

export function beginMissionRunFinalization(input: {
  lease: MissionLease;
  final_checkpoint_id: string;
  workspace_root: string;
  continuity_root: string;
  now_ms: number;
  finalized_at: string;
  lab_failpoint?: (stage: FinalizationFailpoint) => void;
}): FinalizationResult {
  const currentLifecycle = getRunLifecycle(input.lease.run_id);
  if (currentLifecycle?.to_state === "FINALIZING") {
    assertFinalCheckpoint({ ...input, allowed_head_status: "ACTIVE" });
    return {
      status: "FINALIZING",
      run: getMissionRun(input.lease.run_id)!,
      lifecycle: currentLifecycle,
    };
  }
  assertFinalCheckpoint({ ...input, allowed_head_status: "ACTIVE" });
  assertMissionFence(input.lease, input.now_ms);
  const result = withImmediate(db, () => {
    assertMissionFence(input.lease, input.now_ms, db);
    const head = db.prepare(
      `SELECT current_checkpoint_id, continuity_status FROM continuity_checkpoint_heads
       WHERE mission_id=?`,
    ).get(input.lease.mission_id) as {
      current_checkpoint_id: string | null;
      continuity_status: string;
    };
    if (head.current_checkpoint_id !== input.final_checkpoint_id
        || head.continuity_status !== "ACTIVE") {
      throw new Error("mission finalization: tête modifiée concurremment");
    }
    const lifecycle = appendRunLifecycleTransition({
      mission_id: input.lease.mission_id,
      run_id: input.lease.run_id,
      to_state: "FINALIZING",
      evidence: {
        final_checkpoint_id: input.final_checkpoint_id,
        lease_id: input.lease.lease_id,
        fencing_token: input.lease.fencing_token,
      },
      created_at: input.finalized_at,
    }, db);
    return {
      status: "FINALIZING" as const,
      run: getMissionRun(input.lease.run_id, db)!,
      lifecycle,
    };
  });
  runLabFailpoint(input.lab_failpoint, "after_final_result_before_completed");
  return result;
}

interface CompletionInput {
  lease: MissionLease;
  final_checkpoint_id: string;
  now_ms: number;
  completed_at: string;
  lab_failpoint?: (stage: FinalizationFailpoint) => void;
}

function completeFinalizationTransaction(
  input: CompletionInput,
  requireLiveWriterFence: boolean,
): FinalizationResult {
  return withImmediate(db, () => {
    if (requireLiveWriterFence) {
      assertMissionFinalizationFence(input.lease, input.now_ms, db);
    } else {
      const current = getMissionLease(input.lease.mission_id, db);
      if (!current || current.run_id !== input.lease.run_id
          || current.lease_id !== input.lease.lease_id
          || current.fencing_token !== input.lease.fencing_token
          || current.expires_at_ms > input.now_ms
          || getRunLifecycle(input.lease.run_id, db)?.to_state !== "FINALIZING") {
        throw new Error("mission finalization recovery: lease expiré FINALIZING exact requis");
      }
    }
    const engine = db.prepare("SELECT status FROM engine_runs WHERE id=?")
      .get(input.lease.mission_id) as { status: string } | undefined;
    if (!engine || new Set(["done", "aborted", "error"]).has(engine.status)) {
      throw new Error("mission finalization: moteur déjà terminal ou absent");
    }
    const engineUpdated = db.prepare(
      `UPDATE engine_runs SET status='done', phase=NULL, updated_at=?, finished_at=?
       WHERE id=? AND status NOT IN ('done','aborted','error')`,
    ).run(input.completed_at, input.completed_at, input.lease.mission_id);
    if (engineUpdated.changes !== 1) throw new Error("mission finalization: moteur non complété");
    const runUpdated = db.prepare(
      `UPDATE continuity_mission_runs
       SET state='COMPLETED', access_mode='READ_ONLY', fencing_token=NULL,
           last_heartbeat_at=?, finished_at=?, interruption_reason=NULL
       WHERE run_id=? AND mission_id=? AND state='ACTIVE' AND access_mode='WRITE'
         AND fencing_token=?`,
    ).run(
      input.completed_at,
      input.completed_at,
      input.lease.run_id,
      input.lease.mission_id,
      input.lease.fencing_token,
    );
    if (runUpdated.changes !== 1) throw new Error("mission finalization: run non complété");
    const headUpdated = db.prepare(
      `UPDATE continuity_checkpoint_heads SET continuity_status='COMPLETED', updated_at=?
       WHERE mission_id=? AND current_checkpoint_id=? AND continuity_status='ACTIVE'`,
    ).run(input.completed_at, input.lease.mission_id, input.final_checkpoint_id);
    if (headUpdated.changes !== 1) throw new Error("mission finalization: tête non complétée");
    const lifecycle = appendRunLifecycleTransition({
      mission_id: input.lease.mission_id,
      run_id: input.lease.run_id,
      to_state: "COMPLETED",
      evidence: {
        final_checkpoint_id: input.final_checkpoint_id,
        engine_status: "done",
      },
      created_at: input.completed_at,
    }, db);
    runLabFailpoint(input.lab_failpoint, "after_completed_before_lease_release");
    const released = db.prepare(
      `UPDATE continuity_mission_leases
       SET lease_id=NULL, holder_run_id=NULL, expires_at_ms=NULL, renewed_at=?
       WHERE mission_id=? AND holder_run_id=? AND lease_id=? AND fencing_token=?`,
    ).run(
      input.completed_at,
      input.lease.mission_id,
      input.lease.run_id,
      input.lease.lease_id,
      input.lease.fencing_token,
    );
    if (released.changes !== 1) throw new Error("mission finalization: release concurrent refusé");
    appendLeaseEvent(db, input.lease, "RELEASED", input.completed_at);
    return {
      status: "COMPLETED",
      run: getMissionRun(input.lease.run_id, db)!,
      lifecycle,
    };
  });
}

export function completeMissionRunFinalization(input: {
  lease: MissionLease;
  final_checkpoint_id: string;
  workspace_root: string;
  continuity_root: string;
  now_ms: number;
  completed_at: string;
  lab_failpoint?: (stage: FinalizationFailpoint) => void;
}): FinalizationResult {
  const existingRun = getMissionRun(input.lease.run_id);
  const existingLifecycle = getRunLifecycle(input.lease.run_id);
  if (existingRun?.state === "COMPLETED" && existingLifecycle?.to_state === "COMPLETED") {
    assertFinalCheckpoint({ ...input, allowed_head_status: "COMPLETED" });
    if (getMissionLease(input.lease.mission_id) !== null || existingRun.access_mode !== "READ_ONLY"
        || existingRun.fencing_token !== null || existingRun.finished_at === null) {
      throw new Error("mission finalization: invariant ALREADY_COMPLETED invalide");
    }
    return { status: "ALREADY_COMPLETED", run: existingRun, lifecycle: existingLifecycle };
  }
  assertFinalCheckpoint({ ...input, allowed_head_status: "ACTIVE" });
  assertMissionFinalizationFence(input.lease, input.now_ms);
  return completeFinalizationTransaction(input, true);
}

export function reconcileMissionRunFinalization(input: {
  mission_id: string;
  run_id: string;
  final_checkpoint_id: string;
  workspace_root: string;
  continuity_root: string;
  previous_stop_proof: StopProof;
  now_ms: number;
  completed_at: string;
}): { decision: "AUTO_RECOVERED"; result: FinalizationResult } {
  const stopProof = resolveProcessExitStopProof(input.previous_stop_proof);
  const run = getMissionRun(input.run_id);
  const lease = getMissionLease(input.mission_id);
  if (!run || run.mission_id !== input.mission_id || stopProof.run_id !== run.run_id
      || stopProof.mission_id !== input.mission_id || stopProof.pid !== run.worker_pid
      || stopProof.worker_start_token !== run.worker_start_token || !lease
      || lease.run_id !== run.run_id || lease.expires_at_ms > input.now_ms) {
    throw new Error("mission finalization recovery: Stop Proof/lease incohérent");
  }
  assertFinalCheckpoint({
    lease,
    final_checkpoint_id: input.final_checkpoint_id,
    workspace_root: input.workspace_root,
    continuity_root: input.continuity_root,
    allowed_head_status: "ACTIVE",
  });
  const result = completeFinalizationTransaction({
    lease,
    final_checkpoint_id: input.final_checkpoint_id,
    now_ms: input.now_ms,
    completed_at: input.completed_at,
  }, false);
  return { decision: "AUTO_RECOVERED", result };
}
