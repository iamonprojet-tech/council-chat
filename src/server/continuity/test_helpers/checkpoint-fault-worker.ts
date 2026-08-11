import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { db } from "../../db.ts";
import { prepareMissionAction } from "../action-receipt.ts";
import { compileMissionCapsule, getMissionCapsule, saveMissionCapsule } from "../capsule.ts";
import {
  createReceiptGuardedMissionDispatch,
  type OperationDispatchFailpoint,
} from "../dispatch-guard.ts";
import { acquireMissionLease } from "../lease.ts";
import { createAtomicCheckpoint, type CheckpointFailpoint } from "../checkpoint.ts";
import { registerVerifiedArtifactFromBytes } from "../evidence.ts";
import type { JsonValue } from "../canonical.ts";
import { getMissionContract } from "../contract.ts";

type WorkerFailpoint = CheckpointFailpoint
  | "after_prepared_action"
  | "after_post_checkpoint_committed_action"
  | "artifact_after_temp_fsync_before_rename"
  | "artifact_after_rename_before_sqlite"
  | "after_failed_receipt_before_committed"
  | OperationDispatchFailpoint;

interface WorkerInput {
  mission_id: string;
  run_id: string;
  now_ms: number;
  capsule_id: string;
  workspace_root: string;
  continuity_root: string;
  idempotency_scope: string;
  failpoint: WorkerFailpoint;
  start_path: string;
  action_mode?: "COMPLETE_BEFORE_CHECKPOINT" | "COMPLETE_AFTER_CHECKPOINT"
    | "PREPARE_AFTER_CHECKPOINT" | "FAIL_AT_OPERATION_BOUNDARY"
    | "FAIL_ARTIFACT_AFTER_TEMP_FSYNC" | "FAIL_ARTIFACT_AFTER_RENAME";
  effect_count_path?: string;
}

const allowedFailpoints = new Set<CheckpointFailpoint>([
  "after_prepare_commit",
  "after_partial_temp_write",
  "after_temp_fsync",
  "after_rename_before_finalize",
  "after_finalize_update_before_commit",
  "after_commit",
]);

const allowedWorkerFailpoints = new Set<WorkerFailpoint>([
  ...allowedFailpoints,
  "after_prepared_action",
  "after_post_checkpoint_committed_action",
  "artifact_after_temp_fsync_before_rename",
  "artifact_after_rename_before_sqlite",
  "after_prepared_before_started",
  "after_started_before_effect",
  "after_effect_before_observed",
  "after_effect_observed_before_committed",
  "after_failed_receipt_before_committed",
]);

function parseInput(): WorkerInput {
  const encoded = process.argv[2];
  if (!encoded) throw new Error("checkpoint fault worker: argument requis");
  const value = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Partial<WorkerInput>;
  if (typeof value.mission_id !== "string" || typeof value.run_id !== "string"
      || typeof value.now_ms !== "number" || !Number.isSafeInteger(value.now_ms)
      || typeof value.capsule_id !== "string" || typeof value.workspace_root !== "string"
      || typeof value.continuity_root !== "string" || typeof value.idempotency_scope !== "string"
      || typeof value.start_path !== "string"
      || typeof value.failpoint !== "string" || !allowedWorkerFailpoints.has(value.failpoint as WorkerFailpoint)
      || (value.action_mode !== undefined
        && value.action_mode !== "COMPLETE_BEFORE_CHECKPOINT"
        && value.action_mode !== "COMPLETE_AFTER_CHECKPOINT"
        && value.action_mode !== "PREPARE_AFTER_CHECKPOINT"
        && value.action_mode !== "FAIL_AT_OPERATION_BOUNDARY"
        && value.action_mode !== "FAIL_ARTIFACT_AFTER_TEMP_FSYNC"
        && value.action_mode !== "FAIL_ARTIFACT_AFTER_RENAME")
      || ((value.action_mode === "COMPLETE_BEFORE_CHECKPOINT"
          || value.action_mode === "COMPLETE_AFTER_CHECKPOINT"
          || value.action_mode === "FAIL_AT_OPERATION_BOUNDARY")
        && typeof value.effect_count_path !== "string")) {
    throw new Error("checkpoint fault worker: entrée invalide");
  }
  return value as WorkerInput;
}

const input = parseInput();
const deadline = Date.now() + 5_000;
while (!existsSync(input.start_path)) {
  if (Date.now() >= deadline) throw new Error("checkpoint fault worker: start timeout");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}
const lease = acquireMissionLease({
  run_id: input.run_id,
  now_ms: input.now_ms,
  ttl_ms: 1_000,
  previous_writer_stopped: false,
});
const capsule = getMissionCapsule(input.capsule_id);
if (!capsule || capsule.mission_id !== input.mission_id) {
  throw new Error("checkpoint fault worker: Capsule introuvable");
}
let checkpointCapsule = capsule;
const actionId = capsule.next_safe_action.id;

async function completeConfiguredAction(): Promise<void> {
  const dispatch = createReceiptGuardedMissionDispatch({
    mission_id: input.mission_id,
    run_id: input.run_id,
    action_id: actionId,
    clock: () => input.now_ms,
    dispatch: async () => {
      const count = Number.parseInt(readFileSync(input.effect_count_path!, "utf8").trim(), 10) + 1;
      writeFileSync(input.effect_count_path!, `${count}\n`, { encoding: "utf8", mode: 0o600 });
      return { ok: true, data: { effect_count: count } };
    },
  });
  const result = await dispatch("fs.write", {}, {
    user_id: "bibi-test",
    conversation_id: input.mission_id,
  });
  if (!result.ok) throw new Error(`checkpoint fault worker: action refusée (${result.error ?? "inconnue"})`);
}

if (input.action_mode === "COMPLETE_BEFORE_CHECKPOINT") {
  await completeConfiguredAction();
  const contract = getMissionContract(capsule.contract_id);
  if (!contract) throw new Error("checkpoint fault worker: Mission Contract introuvable");
  const cursor = (db.prepare(
    "SELECT COALESCE(MAX(rowid), 0) AS cursor FROM audit_events",
  ).get() as { cursor: number }).cursor;
  checkpointCapsule = compileMissionCapsule({
    project_id: capsule.project_id,
    mission_id: capsule.mission_id,
    contract,
    parent_capsule_id: capsule.capsule_id,
    resolved_failures: capsule.resolved_failures,
    source_event_cursor: cursor,
    verified_state: capsule.verified_state,
    memory_facts: [],
    active_decisions: capsule.active_decisions,
    required_files: capsule.required_files,
    artifact_manifest: capsule.artifact_manifest,
    current_diff_manifest: capsule.current_diff_manifest,
    tests_executed: capsule.tests_executed,
    open_failures: capsule.open_failures,
    permissions: capsule.permissions,
    budget_state: capsule.budget_state,
    next_safe_action: capsule.next_safe_action,
  });
  saveMissionCapsule(checkpointCapsule);
}

const checkpoint = createAtomicCheckpoint({
  lease,
  clock: () => input.now_ms,
  capsule_id: checkpointCapsule.capsule_id,
  workspace_root: input.workspace_root,
  continuity_root: input.continuity_root,
  modified_file_paths: ["state.txt"],
  artifact_manifest: checkpointCapsule.artifact_manifest as unknown as JsonValue[],
  current_diff: checkpointCapsule.current_diff_manifest as unknown as JsonValue,
  tests_executed: checkpointCapsule.tests_executed as unknown as JsonValue[],
  errors: [],
  decision_candidates: [],
  requested_status: "DIRTY_RECOVERABLE",
  idempotency_scope: input.idempotency_scope,
  ...(input.failpoint === "after_prepared_action"
    || input.failpoint === "after_post_checkpoint_committed_action"
    || input.action_mode === "FAIL_AT_OPERATION_BOUNDARY"
    || input.action_mode === "FAIL_ARTIFACT_AFTER_TEMP_FSYNC"
    || input.action_mode === "FAIL_ARTIFACT_AFTER_RENAME" ? {} : {
    on_failpoint(stage: CheckpointFailpoint) {
      if (stage !== input.failpoint) return;
      writeFileSync(1, `FAULT_READY:${stage}\n`);
      process.kill(process.pid, "SIGKILL");
    },
  }),
});

if (input.action_mode === "FAIL_ARTIFACT_AFTER_TEMP_FSYNC"
    || input.action_mode === "FAIL_ARTIFACT_AFTER_RENAME") {
  const targetStage = input.action_mode === "FAIL_ARTIFACT_AFTER_TEMP_FSYNC"
    ? "after_temp_fsync_before_rename"
    : "after_rename_before_sqlite";
  const marker = input.action_mode === "FAIL_ARTIFACT_AFTER_TEMP_FSYNC"
    ? "artifact_after_temp_fsync_before_rename"
    : "artifact_after_rename_before_sqlite";
  registerVerifiedArtifactFromBytes({
    mission_id: input.mission_id,
    run_id: input.run_id,
    lease,
    now_ms: input.now_ms,
    idempotency_key: `artifact-${input.idempotency_scope}`,
    logical_key: `artifact-${input.idempotency_scope}`,
    kind: "PROOF_INPUT",
    media_type: "application/octet-stream",
    bytes: Buffer.from("artifact-crash-window\n", "utf8"),
    source_references: [{ checkpoint_id: checkpoint.checkpoint_id }],
    verification_references: [{ checkpoint_id: checkpoint.checkpoint_id }],
    created_at: new Date(input.now_ms).toISOString(),
    continuity_root: input.continuity_root,
    lab_failpoint(stage) {
      if (stage !== targetStage) return;
      writeFileSync(1, `FAULT_READY:${marker}\n`);
      process.kill(process.pid, "SIGKILL");
    },
  });
  throw new Error("checkpoint fault worker: failpoint artefact non atteint");
}

if (input.action_mode === "FAIL_AT_OPERATION_BOUNDARY") {
  const operationFailpoint = input.failpoint as string;
  const dispatch = createReceiptGuardedMissionDispatch({
    mission_id: input.mission_id,
    run_id: input.run_id,
    action_id: capsule.next_safe_action.id,
    clock: () => input.now_ms,
    dispatch: async () => {
      const count = Number.parseInt(readFileSync(input.effect_count_path!, "utf8").trim(), 10) + 1;
      writeFileSync(input.effect_count_path!, `${count}\n`, { encoding: "utf8", mode: 0o600 });
      if (input.failpoint === "after_failed_receipt_before_committed") {
        return { ok: false, error: "expected terminal failure", data: { effect_count: count } };
      }
      return { ok: true, data: { effect_count: count } };
    },
    lab_failpoint(stage) {
      if (stage !== operationFailpoint) return;
      writeFileSync(1, `FAULT_READY:${stage}\n`);
      process.kill(process.pid, "SIGKILL");
    },
  });
  await dispatch("fs.write", {}, {
    user_id: "bibi-test",
    conversation_id: input.mission_id,
  });
  throw new Error("checkpoint fault worker: failpoint opérationnel non atteint");
}

if (input.action_mode === "COMPLETE_AFTER_CHECKPOINT") {
  await completeConfiguredAction();
  writeFileSync(1, "FAULT_READY:after_post_checkpoint_committed_action\n");
  process.kill(process.pid, "SIGKILL");
}

if (input.action_mode === "PREPARE_AFTER_CHECKPOINT") {
  prepareMissionAction({
    lease,
    now_ms: input.now_ms,
    action_id: capsule.next_safe_action.id,
    request: capsule.next_safe_action.data as Record<string, JsonValue>,
    prepared_at: new Date(input.now_ms).toISOString(),
  });
  writeFileSync(1, "FAULT_READY:after_prepared_action\n");
  process.kill(process.pid, "SIGKILL");
}
