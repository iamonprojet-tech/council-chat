import { existsSync, realpathSync, writeFileSync } from "node:fs";

import { db } from "../../db.ts";
import { runWorkspaceVerify } from "../../engine/verify_step.ts";
import { canonicalJson, sha256Canonical, type JsonValue } from "../canonical.ts";
import { compileMissionCapsule, getMissionCapsule, saveMissionCapsule } from "../capsule.ts";
import { createAtomicCheckpoint } from "../checkpoint.ts";
import { getMissionContract } from "../contract.ts";
import {
  recordTestObservation,
  recordVerifiedCriterionFromTest,
  recordVerifiedTestEvidence,
  registerVerifiedArtifactFromBytes,
} from "../evidence.ts";
import {
  beginMissionRunFinalization,
  completeMissionRunFinalization,
  type FinalizationFailpoint,
} from "../finalization.ts";
import { acquireMissionLease } from "../lease.ts";

interface WorkerInput {
  mission_id: string;
  run_id: string;
  capsule_id: string;
  workspace_root: string;
  continuity_root: string;
  start_path: string;
  result_path: string;
  now_ms: number;
  failpoint: FinalizationFailpoint;
}

function parseInput(): WorkerInput {
  const encoded = process.argv[2];
  if (!encoded) throw new Error("finalization fault worker: argument requis");
  const value = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Partial<WorkerInput>;
  if (typeof value.mission_id !== "string" || typeof value.run_id !== "string"
      || typeof value.capsule_id !== "string" || typeof value.workspace_root !== "string"
      || typeof value.continuity_root !== "string" || typeof value.start_path !== "string"
      || typeof value.result_path !== "string" || typeof value.now_ms !== "number"
      || !Number.isSafeInteger(value.now_ms)
      || (value.failpoint !== "after_final_result_before_completed"
        && value.failpoint !== "after_completed_before_lease_release")) {
    throw new Error("finalization fault worker: entrée invalide");
  }
  return value as WorkerInput;
}

function at(base: number, offset: number): string {
  return new Date(base + offset).toISOString();
}

function killAt(expected: FinalizationFailpoint) {
  return (stage: FinalizationFailpoint): void => {
    if (stage !== expected) return;
    writeFileSync(1, `FAULT_READY:${stage}\n`);
    process.kill(process.pid, "SIGKILL");
  };
}

const input = parseInput();
const deadline = Date.now() + 5_000;
while (!existsSync(input.start_path)) {
  if (Date.now() >= deadline) throw new Error("finalization fault worker: start timeout");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}

const lease = acquireMissionLease({
  run_id: input.run_id,
  now_ms: input.now_ms,
  ttl_ms: 1_000,
  previous_writer_stopped: false,
});
const rootCapsule = getMissionCapsule(input.capsule_id);
const contract = rootCapsule ? getMissionContract(rootCapsule.contract_id) : null;
if (!rootCapsule || rootCapsule.mission_id !== input.mission_id || !contract) {
  throw new Error("finalization fault worker: Capsule/Contract introuvable");
}

const preTestCheckpoint = createAtomicCheckpoint({
  lease,
  clock: () => input.now_ms + 10,
  capsule_id: rootCapsule.capsule_id,
  workspace_root: input.workspace_root,
  continuity_root: input.continuity_root,
  modified_file_paths: ["effect-count.test.mjs", "effect-count.txt", "package.json", "state.txt"],
  artifact_manifest: rootCapsule.artifact_manifest as unknown as JsonValue[],
  current_diff: rootCapsule.current_diff_manifest as unknown as JsonValue,
  tests_executed: rootCapsule.tests_executed as unknown as JsonValue[],
  errors: [],
  decision_candidates: [],
  requested_status: "DIRTY_RECOVERABLE",
  idempotency_scope: "finalization-fault-pre-test",
});
const workspaceManifest = registerVerifiedArtifactFromBytes({
  mission_id: input.mission_id,
  run_id: input.run_id,
  lease,
  now_ms: input.now_ms + 20,
  idempotency_key: "finalization-fault-workspace-manifest",
  logical_key: "finalization-fault-workspace-manifest",
  kind: "MANIFEST",
  media_type: "application/json",
  bytes: Buffer.from(canonicalJson(preTestCheckpoint.payload.modified_files), "utf8"),
  source_references: [{ checkpoint_id: preTestCheckpoint.checkpoint_id }],
  verification_references: [{ checkpoint_id: preTestCheckpoint.checkpoint_id }],
  created_at: at(input.now_ms, 20),
  continuity_root: input.continuity_root,
});
const cursorBeforeTest = (db.prepare(
  "SELECT COALESCE(MAX(rowid), 0) AS cursor FROM audit_events",
).get() as { cursor: number }).cursor;
const preTestCapsule = compileMissionCapsule({
  project_id: rootCapsule.project_id,
  mission_id: rootCapsule.mission_id,
  contract,
  parent_capsule_id: rootCapsule.capsule_id,
  resolved_failures: rootCapsule.resolved_failures,
  source_event_cursor: cursorBeforeTest,
  verified_state: rootCapsule.verified_state,
  memory_facts: [],
  active_decisions: rootCapsule.active_decisions,
  required_files: rootCapsule.required_files,
  artifact_manifest: rootCapsule.artifact_manifest,
  current_diff_manifest: [{
    id: "finalization-fault-workspace-manifest",
    data: {
      artifact_id: workspaceManifest.artifact_id,
      logical_key: workspaceManifest.logical_key,
      kind: workspaceManifest.kind,
      content_sha256: workspaceManifest.content_sha256,
      byte_size: workspaceManifest.byte_size,
      state: workspaceManifest.state,
    },
    source_references: [{ artifact_id: workspaceManifest.artifact_id }],
  }],
  tests_executed: rootCapsule.tests_executed,
  open_failures: rootCapsule.open_failures,
  permissions: rootCapsule.permissions,
  budget_state: rootCapsule.budget_state,
  next_safe_action: rootCapsule.next_safe_action,
});
saveMissionCapsule(preTestCapsule);

const canonicalWorkspace = realpathSync.native(input.workspace_root);
const verifyResult = await runWorkspaceVerify(input.workspace_root, undefined, {
  isolation: "sandbox",
  canonicalize: () => canonicalWorkspace,
});
if (!verifyResult.ok) throw new Error(`finalization fault worker: VERIFY échoué (${verifyResult.summary})`);
const inputManifestSha256 = sha256Canonical(preTestCapsule.current_diff_manifest as unknown as JsonValue);
const observation = recordTestObservation({
  mission_id: input.mission_id,
  run_id: input.run_id,
  lease,
  now_ms: input.now_ms + 40,
  acceptance_test_id: "test-runtime",
  idempotency_key: "finalization-fault-test",
  command_argv: ["npm", "test", "--silent"],
  cwd_ref: "workspace_root",
  workspace_root: input.workspace_root,
  input_manifest_sha256: inputManifestSha256,
  verify_result: verifyResult,
  started_at: at(input.now_ms, 30),
  finished_at: at(input.now_ms, 40),
  continuity_root: input.continuity_root,
});
const cursorAfterTest = (db.prepare(
  "SELECT COALESCE(MAX(rowid), 0) AS cursor FROM audit_events",
).get() as { cursor: number }).cursor;
const finalCapsule = compileMissionCapsule({
  project_id: preTestCapsule.project_id,
  mission_id: preTestCapsule.mission_id,
  contract,
  parent_capsule_id: preTestCapsule.capsule_id,
  resolved_failures: preTestCapsule.resolved_failures,
  source_event_cursor: cursorAfterTest,
  verified_state: preTestCapsule.verified_state,
  memory_facts: [],
  active_decisions: preTestCapsule.active_decisions,
  required_files: preTestCapsule.required_files,
  artifact_manifest: preTestCapsule.artifact_manifest,
  current_diff_manifest: preTestCapsule.current_diff_manifest,
  tests_executed: [{
    id: "test-runtime",
    data: {
      test_run_id: observation.test_run.test_run_id,
      test_id: observation.test_run.acceptance_test_id,
      command: observation.test_run.command_argv,
      outcome: observation.test_run.outcome,
      input_manifest_sha256: observation.test_run.input_manifest_sha256,
      output_artifact_id: observation.test_run.output_artifact_id,
    },
    source_references: [{ test_run_id: observation.test_run.test_run_id }],
  }],
  open_failures: preTestCapsule.open_failures,
  permissions: preTestCapsule.permissions,
  budget_state: preTestCapsule.budget_state,
  next_safe_action: preTestCapsule.next_safe_action,
});
saveMissionCapsule(finalCapsule);
recordVerifiedTestEvidence({
  mission_id: input.mission_id,
  lease,
  now_ms: input.now_ms + 50,
  test_run_id: observation.test_run.test_run_id,
  created_at: at(input.now_ms, 50),
});
recordVerifiedCriterionFromTest({
  mission_id: input.mission_id,
  lease,
  now_ms: input.now_ms + 60,
  criterion_id: "dod-effect-once",
  test_run_id: observation.test_run.test_run_id,
  created_at: at(input.now_ms, 60),
});
const finalCheckpoint = createAtomicCheckpoint({
  lease,
  clock: () => input.now_ms + 70,
  capsule_id: finalCapsule.capsule_id,
  workspace_root: input.workspace_root,
  continuity_root: input.continuity_root,
  modified_file_paths: ["effect-count.test.mjs", "effect-count.txt", "package.json", "state.txt"],
  artifact_manifest: finalCapsule.artifact_manifest as unknown as JsonValue[],
  current_diff: finalCapsule.current_diff_manifest as unknown as JsonValue,
  tests_executed: finalCapsule.tests_executed as unknown as JsonValue[],
  errors: [],
  decision_candidates: [],
  requested_status: "CLEAN",
  idempotency_scope: "finalization-fault-final",
});
if (finalCheckpoint.status !== "CLEAN") {
  throw new Error(`finalization fault worker: checkpoint final ${finalCheckpoint.status}`);
}
writeFileSync(input.result_path, canonicalJson({
  final_checkpoint_id: finalCheckpoint.checkpoint_id,
  effect_count: 1,
}), { encoding: "utf8", mode: 0o600 });

beginMissionRunFinalization({
  lease,
  final_checkpoint_id: finalCheckpoint.checkpoint_id,
  workspace_root: input.workspace_root,
  continuity_root: input.continuity_root,
  now_ms: input.now_ms + 80,
  finalized_at: at(input.now_ms, 80),
  ...(input.failpoint === "after_final_result_before_completed"
    ? { lab_failpoint: killAt(input.failpoint) }
    : {}),
});
completeMissionRunFinalization({
  lease,
  final_checkpoint_id: finalCheckpoint.checkpoint_id,
  workspace_root: input.workspace_root,
  continuity_root: input.continuity_root,
  now_ms: input.now_ms + 90,
  completed_at: at(input.now_ms, 90),
  ...(input.failpoint === "after_completed_before_lease_release"
    ? { lab_failpoint: killAt(input.failpoint) }
    : {}),
});
throw new Error("finalization fault worker: failpoint non atteint");
