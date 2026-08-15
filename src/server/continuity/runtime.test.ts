import "../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { db, insertAuditEvent, verifyAuditChain } from "../db.ts";
import { createEngineRun } from "../engine/store.ts";
import { runWorkspaceVerify } from "../engine/verify_step.ts";
import {
  consumeApprovedConfirm,
  createPendingConfirm,
  decideConfirm,
} from "../mcp/gateway/human_confirm.ts";
import { completeMissionAction, failMissionAction, prepareMissionAction } from "./action-receipt.ts";
import {
  compileMissionCapsule,
  computeFailureResolutionSha256,
  saveMissionCapsule,
  serializeMissionCapsule,
  type CapsuleCompileInput,
  type MissionCapsule,
} from "./capsule.ts";
import { createAtomicCheckpoint, verifyCheckpoint } from "./checkpoint.ts";
import { canonicalJson, sha256Canonical, type JsonValue } from "./canonical.ts";
import {
  activateMissionContract,
  assertMissionContractComplete,
  createMissionContractDraft,
  getActiveMissionContract,
  requestMissionContractActivation,
  type MissionContract,
  type MissionContractDraftInput,
} from "./contract.ts";
import { requestContextDecision } from "./decision.ts";
import { createReceiptGuardedMissionDispatch } from "./dispatch-guard.ts";
import { assertRecordedComprehensionGate, evaluateComprehensionGate } from "./gate.ts";
import {
  classifyOperation,
  commitOperation,
  getOperation,
  markOperationUncertain,
  observeOperationEffect,
  prepareOperation,
  startOperation,
} from "./operation-journal.ts";
import {
  recordAiReviewCandidate,
  registerVerifiedArtifactFromBytes,
  recordTestObservation,
  recordVerifiedCriterionFromTest,
  recordVerifiedTestEvidence,
} from "./evidence.ts";
import {
  beginMissionRunFinalization,
  completeMissionRunFinalization,
  reconcileMissionRunFinalization,
  type FinalizationFailpoint,
} from "./finalization.ts";
import {
  acquireMissionLease,
  assertMissionFence,
  captureWorkerProcessIdentity,
  createMissionRun,
  getMissionLease,
  getMissionRun,
  markMissionRunInterrupted,
  releaseMissionLease,
  type WorkerProcessIdentity,
} from "./lease.ts";
import {
  beginSameCliRecovery,
  completeSameCliRecovery,
  reconcileInterruptedPendingRecovery,
  resolveRecoveredInterruptionFailure,
  type RecoveryFailpoint,
} from "./recovery.ts";
import { listRunLifecycleEvents } from "./run-lifecycle.ts";
import { parseSemanticAuditSuggestion, semanticAuditor } from "./semantic-auditor.ts";
import { recordShadowEvent } from "./shadow.ts";
import { resolveCanonicalSource } from "./source-reference.ts";
import { recordProcessExitStopProof } from "./stop-proof.ts";
import {
  buildFinalMissionProofPack,
  buildMissionProofPack,
  verifyFinalMissionProofPack,
  verifyMissionProofPack,
  writeProofPackAtomic,
} from "./proof-pack.ts";

process.env.BOBY_CONTINUITY_MODE = "enforce";
process.env.BOBY_GATEWAY_KEY ??= "c".repeat(64);

const BASE_MS = Date.parse("2026-08-10T12:00:00.000Z");
let sequence = 0;

function nextId(prefix: string): string {
  sequence += 1;
  return `${prefix}-${process.pid}-${sequence}`;
}

function iso(offsetMs = 0): string {
  return new Date(BASE_MS + offsetMs).toISOString();
}

interface Fixture {
  missionId: string;
  projectId: string;
  contract: MissionContract;
  capsule: MissionCapsule;
  runId: string;
  workspaceRoot: string;
  continuityRoot: string;
  filePath: string;
  effectCountPath: string;
}

function contractInput(missionId: string, projectId: string): MissionContractDraftInput {
  return {
    contract_id: nextId("contract"),
    mission_id: missionId,
    project_id: projectId,
    version: 1,
    objective: "Démontrer une reprise déterministe",
    scope: ["src/server/continuity"],
    out_of_scope: ["multi-provider", "production"],
    immutable_constraints: ["lab only", "same provider and CLI"],
    forbidden_actions: ["deploy", "use production database"],
    definition_of_done: [
      { criterion_id: "dod-effect-once", description: "Non-idempotent effect remains exactly once", required: true, acceptance_test_ids: ["test-runtime"] },
    ],
    acceptance_tests: [
      { test_id: "test-runtime", command: ["npm", "test", "--silent"], required: true },
    ],
    budget_policy: { max_context_bytes: 200_000 },
    human_approval_policy: { activation_required: true, completion_required: true },
    supersedes_contract_id: null,
    created_at: iso(),
  };
}

function activate(input: MissionContractDraftInput): MissionContract {
  const draft = createMissionContractDraft(input);
  const pending = requestMissionContractActivation({
    contract_id: draft.contract_id,
    user_id: "bibi-test",
  });
  assert.equal(decideConfirm(pending.id, "bibi-test", "approved").ok, true);
  return activateMissionContract({
    contract_id: draft.contract_id,
    confirm_id: pending.id,
    user_id: "bibi-test",
  });
}

function contextRecord(
  contract: MissionContract,
  category: "active_decision" | "required_file" | "permission" | "next_safe_action",
  id: string,
  data: Record<string, JsonValue>,
) {
  const pending = requestContextDecision({
    mission_id: contract.mission_id,
    project_id: contract.project_id,
    category,
    data,
    user_id: "bibi-test",
  });
  assert.equal(decideConfirm(pending.id, "bibi-test", "approved").ok, true);
  return { id, data, source_references: [{ decision_id: pending.id }] };
}

function createFixture(options: {
  create_run?: boolean;
  worker_process?: WorkerProcessIdentity;
  initial_effect_count?: number;
} = {}): Fixture {
  const projectId = nextId("project");
  const missionId = nextId("mission");
  db.prepare(
    "INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
  ).run(projectId, "Continuity runtime test", iso(), iso());
  createEngineRun({
    id: missionId,
    conversation_id: nextId("conversation"),
    project_id: projectId,
    goal: "Démontrer une reprise déterministe",
    test_mode: true,
  });
  const contract = activate(contractInput(missionId, projectId));
  const activeDecision = contextRecord(contract, "active_decision", "decision-same-cli", {
    decision: "same provider and CLI",
  });
  const requiredFile = contextRecord(contract, "required_file", "file-state", {
    path: "state.txt",
    sha256: "pending",
  });
  const permission = contextRecord(contract, "permission", "permission-lab", {
    mode: "lab-write-only",
  });
  const nextAction = contextRecord(contract, "next_safe_action", "action-write-state", {
    tool_id: "fs.write",
    args: {},
    context: {
      user_id: "bibi-test",
      conversation_id: missionId,
    },
  });
  const budgetData = { mission_id: missionId, context_bytes_remaining: 100_000 };
  const budgetEvent = insertAuditEvent("continuity.budget.observed", "continuity", budgetData);
  const cursor = (db.prepare(
    "SELECT COALESCE(MAX(rowid), 0) AS cursor FROM audit_events",
  ).get() as { cursor: number }).cursor;
  const capsuleInput: CapsuleCompileInput = {
    project_id: projectId,
    mission_id: missionId,
    contract,
    parent_capsule_id: null,
    resolved_failures: [],
    source_event_cursor: cursor,
    verified_state: [],
    memory_facts: [],
    active_decisions: [activeDecision],
    required_files: [requiredFile],
    artifact_manifest: [],
    current_diff_manifest: [],
    tests_executed: [],
    open_failures: [],
    permissions: [permission],
    budget_state: {
      id: "budget-state",
      data: budgetData,
      source_references: [{ event_id: budgetEvent.id }],
    },
    next_safe_action: nextAction,
  };
  const capsule = compileMissionCapsule(capsuleInput);
  saveMissionCapsule(capsule);

  const root = mkdtempSync(join(tmpdir(), "boby-v329-runtime-"));
  const workspaceRoot = join(root, "workspace");
  const continuityRoot = join(root, "continuity");
  mkdirSync(workspaceRoot, { recursive: true, mode: 0o700 });
  mkdirSync(continuityRoot, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(workspaceRoot, "package.json"),
    JSON.stringify({
      name: "continuity-proof-fixture",
      private: true,
      scripts: { test: "node --test effect-count.test.mjs" },
    }),
    { encoding: "utf8", mode: 0o600 },
  );
  const filePath = join(workspaceRoot, "state.txt");
  writeFileSync(filePath, "state-v1\n", { encoding: "utf8", mode: 0o600 });
  const effectCountPath = join(workspaceRoot, "effect-count.txt");
  writeFileSync(effectCountPath, `${options.initial_effect_count ?? 1}\n`, { encoding: "utf8", mode: 0o600 });
  writeFileSync(
    join(workspaceRoot, "effect-count.test.mjs"),
    `import assert from "node:assert/strict";\n` +
      `import { readFileSync } from "node:fs";\n` +
      `import { test } from "node:test";\n` +
      `test("effect occurred exactly once", () => {\n` +
      `  assert.equal(readFileSync(new URL("./effect-count.txt", import.meta.url), "utf8"), "1\\n");\n` +
      `});\n`,
    { encoding: "utf8", mode: 0o600 },
  );
  process.env.BOBY_CONTINUITY_ROOT = continuityRoot;

  const runId = nextId("run-a");
  if (options.create_run !== false) {
    createMissionRun({
      run_id: runId,
      mission_id: missionId,
      provider: "test-provider",
      cli: "test-cli",
      provider_session_id: nextId("session-a"),
      worker_instance_id: nextId("worker-a"),
      worker_process: options.worker_process,
      started_at: iso(),
    });
  }
  return {
    missionId,
    projectId,
    contract,
    capsule,
    runId,
    workspaceRoot,
    continuityRoot,
    filePath,
    effectCountPath,
  };
}

async function runObservedVerify(workspaceRoot: string) {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  try {
    return await runWorkspaceVerify(workspaceRoot, undefined, {
      isolation: "sandbox",
      canonicalize: () => workspaceRoot,
    });
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
}

function gateResponse(fixture: Fixture, capsule = fixture.capsule) {
  return {
    mission_id: fixture.missionId,
    contract_sha256: fixture.contract.contract_sha256,
    understood_goal: fixture.contract.objective,
    constraints_understood: [...fixture.contract.immutable_constraints],
    forbidden_actions_understood: [...fixture.contract.forbidden_actions],
    definition_of_done_understood: ["dod-effect-once"],
    verified_current_state: capsule.verified_state.map((record) => record.id),
    expected_files: capsule.required_files.map((record) => record.id),
    required_tests: ["test-runtime"],
    next_safe_action: capsule.next_safe_action.id,
  };
}

function acquireInitialLease(fixture: Fixture) {
  return acquireMissionLease({
    run_id: fixture.runId,
    now_ms: BASE_MS,
    ttl_ms: 1_000,
    previous_writer_stopped: false,
  });
}

function startDesignatedWorker(): { child: ChildProcess; identity: WorkerProcessIdentity } {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    stdio: "ignore",
  });
  if (!child.pid) throw new Error("worker de test sans pid");
  return { child, identity: captureWorkerProcessIdentity(child.pid) };
}

async function sigkillCheckpointWorker(
  fixture: Fixture,
  failpoint: "after_prepare_commit" | "after_partial_temp_write" | "after_temp_fsync"
    | "after_rename_before_finalize" | "after_finalize_update_before_commit" | "after_commit"
    | "after_prepared_action" | "after_post_checkpoint_committed_action"
    | "artifact_after_temp_fsync_before_rename"
    | "artifact_after_rename_before_sqlite"
    | "after_prepared_before_started" | "after_started_before_effect"
    | "after_effect_before_observed" | "after_effect_observed_before_committed"
    | "after_failed_receipt_before_committed",
  idempotencyScope: string,
  actionMode?: "COMPLETE_BEFORE_CHECKPOINT" | "COMPLETE_AFTER_CHECKPOINT"
    | "PREPARE_AFTER_CHECKPOINT" | "FAIL_AT_OPERATION_BOUNDARY"
    | "FAIL_ARTIFACT_AFTER_TEMP_FSYNC" | "FAIL_ARTIFACT_AFTER_RENAME",
): Promise<{
  lease: ReturnType<typeof acquireMissionLease>;
  pid: number;
  exitCode: number | null;
  signal: NodeJS.Signals;
  stderr: string;
}> {
  const workerUrl = new URL("./test_helpers/checkpoint-fault-worker.ts", import.meta.url);
  const startPath = join(fixture.continuityRoot, `checkpoint-worker-${nextId("start")}`);
  const encoded = Buffer.from(JSON.stringify({
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    now_ms: BASE_MS + 100,
    capsule_id: fixture.capsule.capsule_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    idempotency_scope: idempotencyScope,
    failpoint,
    start_path: startPath,
    action_mode: actionMode,
    effect_count_path: actionMode === "COMPLETE_BEFORE_CHECKPOINT"
      || actionMode === "COMPLETE_AFTER_CHECKPOINT"
      || actionMode === "FAIL_AT_OPERATION_BOUNDARY" ? fixture.effectCountPath : undefined,
  }), "utf8").toString("base64url");
  const child = spawn(process.execPath, ["--experimental-strip-types", workerUrl.pathname, encoded], {
    env: actionMode === "FAIL_AT_OPERATION_BOUNDARY"
      || actionMode === "FAIL_ARTIFACT_AFTER_TEMP_FSYNC"
      || actionMode === "FAIL_ARTIFACT_AFTER_RENAME"
      ? { ...process.env, BOBY_CONTINUITY_LAB_FAILPOINTS: "1" }
      : process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (!child.pid) throw new Error("checkpoint fault worker: pid absent");
  const identity = captureWorkerProcessIdentity(child.pid);
  createMissionRun({
    run_id: fixture.runId,
    mission_id: fixture.missionId,
    provider: "test-provider",
    cli: "test-cli",
    provider_session_id: nextId("checkpoint-worker-session"),
    worker_instance_id: nextId("checkpoint-worker-instance"),
    worker_process: identity,
    started_at: iso(),
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
  child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("checkpoint fault worker: timeout"));
    }, 10_000);
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal });
    });
  });
  writeFileSync(startPath, "go", { encoding: "utf8", mode: 0o600 });
  const outcome = await exited;
  if (outcome.signal !== "SIGKILL" || !stdout.includes(`FAULT_READY:${failpoint}`)) {
    throw new Error(`fault worker non tué à la frontière: pid=${child.pid} signal=${outcome.signal} stdout=${stdout} stderr=${stderr}`);
  }
  const lease = getMissionLease(fixture.missionId);
  if (!lease || lease.run_id !== fixture.runId) {
    throw new Error("checkpoint fault worker: lease canonique absent après SIGKILL");
  }
  return { lease, pid: child.pid, exitCode: outcome.code, signal: outcome.signal, stderr };
}

async function sigkillFinalizationWorker(
  fixture: Fixture,
  failpoint: FinalizationFailpoint,
): Promise<{
  lease: NonNullable<ReturnType<typeof getMissionLease>>;
  finalCheckpointId: string;
  pid: number;
  exitCode: number | null;
  signal: NodeJS.Signals;
}> {
  const workerUrl = new URL("./test_helpers/finalization-fault-worker.ts", import.meta.url);
  const startPath = join(fixture.continuityRoot, `finalization-worker-${nextId("start")}`);
  const resultPath = join(fixture.continuityRoot, `finalization-worker-${nextId("result")}.json`);
  const encoded = Buffer.from(JSON.stringify({
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    now_ms: BASE_MS + 100,
    capsule_id: fixture.capsule.capsule_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    start_path: startPath,
    result_path: resultPath,
    failpoint,
  }), "utf8").toString("base64url");
  const child = spawn(process.execPath, ["--experimental-strip-types", workerUrl.pathname, encoded], {
    env: {
      ...process.env,
      NODE_ENV: "test",
      BOBY_CONTINUITY_LAB_FAILPOINTS: "1",
      BOBY_CONTINUITY_ROOT: fixture.continuityRoot,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (!child.pid) throw new Error("finalization fault worker: pid absent");
  const identity = captureWorkerProcessIdentity(child.pid);
  createMissionRun({
    run_id: fixture.runId,
    mission_id: fixture.missionId,
    provider: "test-provider",
    cli: "test-cli",
    provider_session_id: nextId("finalization-worker-session"),
    worker_instance_id: nextId("finalization-worker-instance"),
    worker_process: identity,
    started_at: iso(),
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
  child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("finalization fault worker: timeout"));
    }, 30_000);
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal });
    });
  });
  writeFileSync(startPath, "go", { encoding: "utf8", mode: 0o600 });
  const outcome = await exited;
  if (outcome.signal !== "SIGKILL" || !stdout.includes(`FAULT_READY:${failpoint}`)) {
    throw new Error(
      `finalization worker non tué à la frontière: pid=${child.pid} signal=${outcome.signal} stdout=${stdout} stderr=${stderr}`,
    );
  }
  const result = JSON.parse(readFileSync(resultPath, "utf8")) as {
    final_checkpoint_id?: unknown;
    effect_count?: unknown;
  };
  if (typeof result.final_checkpoint_id !== "string" || result.effect_count !== 1) {
    throw new Error("finalization fault worker: résultat durable invalide");
  }
  const lease = getMissionLease(fixture.missionId);
  if (!lease || lease.run_id !== fixture.runId) {
    throw new Error("finalization fault worker: lease canonique absent après SIGKILL");
  }
  return {
    lease,
    finalCheckpointId: result.final_checkpoint_id,
    pid: child.pid,
    exitCode: outcome.code,
    signal: outcome.signal,
  };
}

async function sigkillRecoveryGrantWorker(
  fixture: Fixture,
  previousStopProof: ReturnType<typeof recordProcessExitStopProof>,
  failpoint: RecoveryFailpoint,
): Promise<{
  recovery: ReturnType<typeof beginSameCliRecovery>;
  pid: number;
  exitCode: number | null;
  signal: NodeJS.Signals;
}> {
  const workerUrl = new URL("./test_helpers/recovery-fault-worker.ts", import.meta.url);
  const inputPath = join(fixture.continuityRoot, `recovery-worker-${nextId("input")}.json`);
  const encoded = Buffer.from(JSON.stringify({ input_path: inputPath, failpoint }), "utf8")
    .toString("base64url");
  const child = spawn(process.execPath, ["--experimental-strip-types", workerUrl.pathname, encoded], {
    env: {
      ...process.env,
      NODE_ENV: "test",
      BOBY_CONTINUITY_LAB_FAILPOINTS: "1",
      BOBY_CONTINUITY_ROOT: fixture.continuityRoot,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (!child.pid) throw new Error("recovery fault worker: pid absent");
  const recovery = beginSameCliRecovery({
    mission_id: fixture.missionId,
    previous_run_id: fixture.runId,
    recovery_run_id: nextId("recovery-fault-run-b"),
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: nextId("recovery-fault-worker-b"),
    worker_process: captureWorkerProcessIdentity(child.pid),
    now_ms: BASE_MS + 2_000,
    created_at: iso(2_000),
    previous_stop_proof: previousStopProof,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    open_fresh_session(request) {
      return {
        provider_session_id: nextId("recovery-fault-session-b"),
        raw_comprehension: gateResponse(
          fixture,
          JSON.parse(request.capsule_bytes) as MissionCapsule,
        ),
      };
    },
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
  child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("recovery fault worker: timeout"));
    }, 10_000);
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal });
    });
  });
  const temporaryInputPath = `${inputPath}.tmp`;
  writeFileSync(temporaryInputPath, JSON.stringify({
    recovery_id: recovery.recovery.recovery_id,
    raw_comprehension: recovery.raw_comprehension,
    now_ms: BASE_MS + 2_100,
    ttl_ms: 1_000,
    decided_at: iso(2_100),
  }), { encoding: "utf8", mode: 0o600 });
  renameSync(temporaryInputPath, inputPath);
  const outcome = await exited;
  if (outcome.signal !== "SIGKILL" || !stdout.includes(`FAULT_READY:${failpoint}`)) {
    throw new Error(
      `recovery worker non tué à la frontière: pid=${child.pid} signal=${outcome.signal} stdout=${stdout} stderr=${stderr}`,
    );
  }
  return {
    recovery,
    pid: child.pid,
    exitCode: outcome.code,
    signal: outcome.signal,
  };
}

function createCleanCheckpoint(fixture: Fixture, offsetMs = 100) {
  const lease = acquireInitialLease(fixture);
  const checkpoint = createAtomicCheckpoint({
    lease,
    clock: () => BASE_MS + offsetMs,
    capsule_id: fixture.capsule.capsule_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    modified_file_paths: ["state.txt"],
    artifact_manifest: [],
    current_diff: [],
    tests_executed: [],
    errors: [],
    decision_candidates: [],
    requested_status: "CLEAN",
    idempotency_scope: "checkpoint-1",
  });
  return { lease, checkpoint };
}

async function beginPendingRecovery(
  fixture: Fixture,
  scope: string,
): Promise<{
  recovery: ReturnType<typeof beginSameCliRecovery>;
  stopProof: ReturnType<typeof recordProcessExitStopProof>;
}> {
  const killed = await sigkillCheckpointWorker(fixture, "after_commit", scope);
  const stopProof = recordProcessExitStopProof({
    run_id: fixture.runId,
    pid: killed.pid,
    exit_code: killed.exitCode,
    signal: killed.signal,
    observed_at: iso(2_000),
    detail: `${scope}: previous writer stopped`,
  });
  const recovery = beginSameCliRecovery({
    mission_id: fixture.missionId,
    previous_run_id: fixture.runId,
    recovery_run_id: nextId(`${scope}-run-b`),
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: nextId(`${scope}-worker-b`),
    worker_process: captureWorkerProcessIdentity(process.pid),
    now_ms: BASE_MS + 2_000,
    created_at: iso(2_000),
    previous_stop_proof: stopProof,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    open_fresh_session(request) {
      return {
        provider_session_id: nextId(`${scope}-session-b`),
        raw_comprehension: gateResponse(
          fixture,
          JSON.parse(request.capsule_bytes) as MissionCapsule,
        ),
      };
    },
  });
  return { recovery, stopProof };
}

test("lease: un seul writer et toute succession exige Recovery + Gate", () => {
  const fixture = createFixture();
  const first = acquireInitialLease(fixture);
  const secondRunId = nextId("run-b");
  assert.throws(
    () => createMissionRun({
      run_id: secondRunId,
      mission_id: fixture.missionId,
      provider: "test-provider",
      cli: "test-cli",
      provider_session_id: nextId("session-b"),
      worker_instance_id: nextId("worker-b"),
      started_at: iso(2_000),
    }),
    /succession exige Recovery/,
  );
  markMissionRunInterrupted({
    run_id: fixture.runId,
    stopped_at: iso(2_000),
    reason: "test process stopped",
  });
  createMissionRun({
    run_id: secondRunId,
    mission_id: fixture.missionId,
    provider: "test-provider",
    cli: "test-cli",
    provider_session_id: nextId("session-b"),
    worker_instance_id: nextId("worker-b"),
    recovered_from_run_id: fixture.runId,
    awaiting_gate: true,
    started_at: iso(2_000),
  });
  assert.throws(
    () => acquireMissionLease({
      run_id: secondRunId,
      now_ms: BASE_MS + 2_000,
      ttl_ms: 1_000,
      previous_writer_stopped: false,
    }),
    /Gate PASS/,
  );
  assert.throws(() => assertMissionFence(first, BASE_MS + 2_100), /obsolète/);
  assert.equal(getMissionRun(secondRunId)?.access_mode, "READ_ONLY");
});

test("lease: l'acquisition refuse un appelant qui n'est pas le processus writer", (t) => {
  const writer = startDesignatedWorker();
  t.after(() => { writer.child.kill("SIGKILL"); });
  const fixture = createFixture({ worker_process: writer.identity });

  assert.throws(
    () => acquireInitialLease(fixture),
    /processus writer/i,
  );
});

test("lease: deux vrais processus concurrents ne créent qu'un writer", () => {
  const fixture = createFixture({ create_run: false });
  const barrierPath = join(fixture.continuityRoot, "lease-race.barrier");
  const firstOutput = join(fixture.continuityRoot, "lease-race-1.json");
  const secondOutput = join(fixture.continuityRoot, "lease-race-2.json");
  const workerPath = new URL("./test_helpers/lease-claim-worker.ts", import.meta.url).pathname;
  const harnessPath = new URL("./test_helpers/run-two-lease-claims.sh", import.meta.url).pathname;
  const encode = (runId: string, outputPath: string) => Buffer.from(JSON.stringify({
    run_id: runId,
    mission_id: fixture.missionId,
    provider_session_id: nextId("race-session"),
    worker_instance_id: nextId("race-worker"),
    barrier_path: barrierPath,
    output_path: outputPath,
    now_ms: BASE_MS,
    started_at: iso(),
  }), "utf8").toString("base64url");
  const result = spawnSync("bash", [
    harnessPath,
    process.execPath,
    workerPath,
    encode(nextId("race-run"), firstOutput),
    encode(nextId("race-run"), secondOutput),
    barrierPath,
  ], {
    env: process.env,
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(result.status, 0, result.stderr);
  const outcomes = [firstOutput, secondOutput]
    .map((path) => JSON.parse(readFileSync(path, "utf8")) as { ok: boolean; run_id: string; error?: string });
  assert.equal(outcomes.filter((outcome) => outcome.ok).length, 1);
  assert.equal(outcomes.filter((outcome) => !outcome.ok).length, 1);
  assert.match(outcomes.find((outcome) => !outcome.ok)?.error ?? "", /succession exige Recovery/);
  const writers = db.prepare(
    "SELECT COUNT(*) AS count FROM continuity_mission_runs WHERE mission_id=? AND access_mode='WRITE'",
  ).get(fixture.missionId) as { count: number };
  assert.equal(writers.count, 1);
});

test("audit: deux processus concurrents conservent une chaîne linéaire vérifiable", async (t) => {
  const fixture = createFixture();
  const workerPath = new URL("./test_helpers/audit-writer-worker.ts", import.meta.url).pathname;
  const barrierPath = join(fixture.continuityRoot, "audit-race.barrier");
  const readyPaths = [
    join(fixture.continuityRoot, "audit-race-1.ready"),
    join(fixture.continuityRoot, "audit-race-2.ready"),
  ];
  const children = readyPaths.map((readyPath, index) => {
    const encoded = Buffer.from(JSON.stringify({
      ready_path: readyPath,
      barrier_path: barrierPath,
      mission_id: fixture.missionId,
      writer: `writer-${index + 1}`,
    }), "utf8").toString("base64url");
    return spawn(process.execPath, ["--experimental-strip-types", workerPath, encoded], {
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
  });
  t.after(() => { for (const child of children) child.kill("SIGKILL"); });
  const completions = children.map((child) => new Promise<{ code: number | null; stderr: string }>((resolveExit) => {
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.once("exit", (code) => resolveExit({ code, stderr }));
  }));
  const deadline = Date.now() + 5_000;
  while (!readyPaths.every((path) => existsSync(path))) {
    if (Date.now() > deadline) throw new Error("audit race: workers non prêts");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  writeFileSync(barrierPath, "go", { encoding: "utf8", mode: 0o600 });
  const outcomes = await Promise.all(completions);
  assert.deepEqual(outcomes.map((outcome) => outcome.code), [0, 0], JSON.stringify(outcomes));
  const audit = verifyAuditChain();
  assert.equal(audit.ok, true, JSON.stringify(audit));
  assert.equal((db.prepare(
    "SELECT COUNT(*) AS count FROM audit_events WHERE kind='continuity.concurrent.observed' AND json_extract(payload_json, '$.mission_id')=?",
  ).get(fixture.missionId) as { count: number }).count, 2);
});

test("checkpoint: finalisation atomique, hash vérifié et reprise idempotente", () => {
  const fixture = createFixture();
  const { lease, checkpoint } = createCleanCheckpoint(fixture);
  assert.equal(checkpoint.storage_state, "FINALIZED");
  assert.equal(checkpoint.status, "DIRTY_RECOVERABLE");
  const verification = verifyCheckpoint(checkpoint.checkpoint_id, fixture.workspaceRoot, fixture.continuityRoot);
  assert.equal(verification.ok, true);
  assert.equal(verification.ok && verification.usable_for_recovery, true);

  const duplicate = createAtomicCheckpoint({
    lease,
    clock: () => BASE_MS + 100,
    capsule_id: fixture.capsule.capsule_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    modified_file_paths: ["state.txt"],
    artifact_manifest: [],
    current_diff: [],
    tests_executed: [],
    errors: [],
    decision_candidates: [],
    requested_status: "CLEAN",
    idempotency_scope: "checkpoint-1",
  });
  assert.equal(duplicate.checkpoint_id, checkpoint.checkpoint_id);
  const count = db.prepare(
    "SELECT COUNT(*) AS count FROM continuity_checkpoints WHERE mission_id=?",
  ).get(fixture.missionId) as { count: number };
  assert.equal(count.count, 1);

  writeFileSync(fixture.filePath, "state-corrupted\n", "utf8");
  const corrupted = verifyCheckpoint(checkpoint.checkpoint_id, fixture.workspaceRoot, fixture.continuityRoot);
  assert.equal(corrupted.ok, false);
  assert.match(corrupted.ok ? "" : corrupted.reason, /manifeste fichiers incohérent/);
});

test("checkpoint: la référence porte la date et le curseur réels de création", () => {
  const fixture = createFixture();
  const laterEvent = insertAuditEvent("continuity.checkpoint.fixture", "continuity.test", {
    mission_id: fixture.missionId,
  });
  const realCursor = (db.prepare(
    "SELECT rowid FROM audit_events WHERE id=?",
  ).get(laterEvent.id) as { rowid: number }).rowid;
  const checkpointMs = Date.parse(laterEvent.ts) + 1_000;
  const lease = acquireMissionLease({
    run_id: fixture.runId,
    now_ms: checkpointMs - 100,
    ttl_ms: 10_000,
    previous_writer_stopped: false,
  });
  const checkpoint = createAtomicCheckpoint({
    lease,
    clock: () => checkpointMs,
    capsule_id: fixture.capsule.capsule_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    modified_file_paths: ["state.txt"],
    artifact_manifest: [],
    current_diff: [],
    tests_executed: [],
    errors: [],
    decision_candidates: [],
    requested_status: "CLEAN",
    idempotency_scope: "checkpoint-real-provenance",
  });

  assert.ok(checkpoint.source_event_cursor > realCursor);
  assert.equal(checkpoint.created_at, new Date(checkpointMs).toISOString());
  assert.notEqual(checkpoint.created_at, fixture.capsule.created_at);
  assert.equal(checkpoint.payload.source_event_cursor, checkpoint.source_event_cursor);
  assert.equal(checkpoint.payload.created_at, checkpoint.created_at);
  const anchor = db.prepare(
    "SELECT kind, actor, payload_json FROM audit_events WHERE rowid=?",
  ).get(checkpoint.source_event_cursor) as {
    kind: string;
    actor: string;
    payload_json: string;
  };
  assert.equal(anchor.kind, "continuity.checkpoint.prepared");
  assert.equal(anchor.actor, "continuity.checkpoint");
  assert.deepEqual(JSON.parse(anchor.payload_json), {
    checkpoint_id: checkpoint.checkpoint_id,
    checkpoint_sha256: checkpoint.checkpoint_sha256,
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    capsule_id: fixture.capsule.capsule_id,
    capsule_sha256: fixture.capsule.capsule_sha256,
    source_event_cursor: checkpoint.source_event_cursor,
    idempotency_key: checkpoint.idempotency_key,
    created_at: checkpoint.created_at,
  });
  assert.throws(
    () => resolveCanonicalSource(
      { checkpoint_id: checkpoint.checkpoint_id },
      "verified_state",
      {
        mission_id: fixture.missionId,
        project_id: fixture.projectId,
        source_event_cursor: realCursor,
      },
    ),
    /checkpoint_id après cursor/,
  );
  const resolved = resolveCanonicalSource(
    { checkpoint_id: checkpoint.checkpoint_id },
    "verified_state",
    {
      mission_id: fixture.missionId,
      project_id: fixture.projectId,
      source_event_cursor: checkpoint.source_event_cursor,
    },
  );
  assert.equal(resolved.status, "VERIFIED");

  const retry = createAtomicCheckpoint({
    lease,
    clock: () => checkpointMs,
    capsule_id: fixture.capsule.capsule_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    modified_file_paths: ["state.txt"],
    artifact_manifest: [],
    current_diff: [],
    tests_executed: [],
    errors: [],
    decision_candidates: [],
    requested_status: "CLEAN",
    idempotency_scope: "checkpoint-real-provenance",
  });
  assert.equal(retry.checkpoint_id, checkpoint.checkpoint_id);
  assert.equal((db.prepare(
    `SELECT COUNT(*) AS count FROM audit_events
     WHERE kind='continuity.checkpoint.prepared'
       AND json_extract(payload_json, '$.idempotency_key')=?`,
  ).get(checkpoint.idempotency_key) as { count: number }).count, 1);
});

test("checkpoint: un curseur Capsule antérieur à l'événement d'existence est refusé", () => {
  const fixture = createFixture();
  const lease = acquireInitialLease(fixture);
  const prior = db.prepare(
    "SELECT kind FROM audit_events WHERE rowid=?",
  ).get(fixture.capsule.source_event_cursor) as { kind: string };
  assert.notEqual(prior.kind, "continuity.checkpoint.prepared");
  const createdAt = iso(50);
  const mission = db.prepare("SELECT status FROM engine_runs WHERE id=?").get(fixture.missionId) as
    { status: string };
  const fileBytes = readFileSync(fixture.filePath);
  const payload = {
    schema_version: "boby.checkpoint.v1",
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    seq: 1,
    previous_checkpoint_id: null,
    previous_head_generation: 0,
    lease: { lease_id: lease.lease_id, fencing_token: lease.fencing_token },
    mission_state: mission.status,
    capsule: { capsule_id: fixture.capsule.capsule_id, capsule_sha256: fixture.capsule.capsule_sha256 },
    modified_files: [{
      relative_path: "state.txt",
      sha256: createHash("sha256").update(fileBytes).digest("hex"),
      byte_size: fileBytes.byteLength,
    }],
    artifact_manifest: [],
    current_diff: [],
    tests_executed: [],
    errors: [],
    decision_candidates: [],
    next_safe_action: JSON.parse(
      canonicalJson(fixture.capsule.next_safe_action as unknown as JsonValue),
    ) as JsonValue,
    status: "DIRTY_RECOVERABLE",
    source_event_cursor: fixture.capsule.source_event_cursor,
    created_at: createdAt,
  } satisfies Record<string, JsonValue>;
  const checkpointSha256 = sha256Canonical(payload);
  const checkpointId = `checkpoint-${checkpointSha256}`;
  const blob = Buffer.from(canonicalJson({ checkpoint_sha256: checkpointSha256, payload }), "utf8");
  const blobSha256 = createHash("sha256").update(blob).digest("hex");
  const storageRelpath = `blobs/${checkpointSha256}.json`;
  mkdirSync(join(fixture.continuityRoot, "blobs"), { recursive: true, mode: 0o700 });
  writeFileSync(join(fixture.continuityRoot, storageRelpath), blob, { mode: 0o600 });
  db.prepare(
    `INSERT INTO continuity_checkpoints
       (checkpoint_id, mission_id, run_id, seq, previous_checkpoint_id,
        lease_id, fencing_token, capsule_id, capsule_sha256, source_event_cursor,
        status, storage_state, payload_json, checkpoint_sha256, blob_sha256,
        storage_relpath, idempotency_key, created_at, finalized_at, abandoned_reason)
     VALUES (?, ?, ?, 1, NULL, ?, ?, ?, ?, ?, 'DIRTY_RECOVERABLE', 'FINALIZED',
             ?, ?, ?, ?, ?, ?, ?, NULL)`,
  ).run(
    checkpointId,
    fixture.missionId,
    fixture.runId,
    lease.lease_id,
    lease.fencing_token,
    fixture.capsule.capsule_id,
    fixture.capsule.capsule_sha256,
    fixture.capsule.source_event_cursor,
    canonicalJson(payload),
    checkpointSha256,
    blobSha256,
    storageRelpath,
    sha256Canonical({ mission_id: fixture.missionId, scope: "legacy-capsule-cursor" }),
    createdAt,
    createdAt,
  );

  const verification = verifyCheckpoint(
    checkpointId,
    fixture.workspaceRoot,
    fixture.continuityRoot,
  );
  assert.equal(verification.ok, false);
  assert.match(verification.ok ? "" : verification.reason, /ancrage audit checkpoint incohérent/);

  const headCursor = (db.prepare(
    "SELECT COALESCE(MAX(rowid), 0) AS cursor FROM audit_events",
  ).get() as { cursor: number }).cursor;
  assert.ok(headCursor >= fixture.capsule.source_event_cursor);
  assert.throws(
    () => resolveCanonicalSource(
      { checkpoint_id: checkpointId },
      "verified_state",
      {
        mission_id: fixture.missionId,
        project_id: fixture.projectId,
        source_event_cursor: headCursor,
      },
    ),
    /ancrage audit incohérent/,
  );
});

test("dispatch: un lease expiré juste avant l'effet interdit tout appel externe", async () => {
  const fixture = createFixture();
  acquireInitialLease(fixture);
  let clockCalls = 0;
  let effectCalls = 0;
  const dispatch = createReceiptGuardedMissionDispatch({
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    action_id: fixture.capsule.next_safe_action.id,
    clock: () => {
      clockCalls += 1;
      return clockCalls === 1 ? BASE_MS + 100 : BASE_MS + 1_001;
    },
    dispatch: async () => {
      effectCalls += 1;
      return { ok: true, data: { effect_calls: effectCalls } };
    },
  });

  const result = await dispatch("fs.write", {}, {
    user_id: "bibi-test",
    conversation_id: fixture.missionId,
  });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /lease absent, expiré ou obsolète/);
  assert.equal(effectCalls, 0);
});

test("checkpoint: interruption avant promotion ne crée pas de fausse tête et retry finalise une fois", () => {
  const fixture = createFixture();
  const lease = acquireInitialLease(fixture);
  assert.throws(
    () => createAtomicCheckpoint({
      lease,
      clock: () => BASE_MS + 100,
      capsule_id: fixture.capsule.capsule_id,
      workspace_root: fixture.workspaceRoot,
      continuity_root: fixture.continuityRoot,
      modified_file_paths: ["state.txt"],
      artifact_manifest: [],
      current_diff: [],
      tests_executed: [],
      errors: [],
      decision_candidates: [],
      requested_status: "CLEAN",
      idempotency_scope: "crash-before-promote",
      on_failpoint(stage) {
        if (stage === "after_rename_before_finalize") throw new Error("simulated kill boundary");
      },
    }),
    /simulated kill boundary/,
  );
  const before = db.prepare(
    "SELECT storage_state FROM continuity_checkpoints WHERE mission_id=?",
  ).get(fixture.missionId) as { storage_state: string };
  assert.equal(before.storage_state, "PREPARING");
  assert.equal(db.prepare(
    "SELECT current_checkpoint_id FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(fixture.missionId), undefined);

  const finalized = createAtomicCheckpoint({
    lease,
    clock: () => BASE_MS + 100,
    capsule_id: fixture.capsule.capsule_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    modified_file_paths: ["state.txt"],
    artifact_manifest: [],
    current_diff: [],
    tests_executed: [],
    errors: [],
    decision_candidates: [],
    requested_status: "CLEAN",
    idempotency_scope: "crash-before-promote",
  });
  assert.equal(finalized.storage_state, "FINALIZED");
  const head = db.prepare(
    "SELECT current_checkpoint_id, head_generation FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(fixture.missionId) as { current_checkpoint_id: string; head_generation: number };
  assert.equal(head.current_checkpoint_id, finalized.checkpoint_id);
  assert.equal(head.head_generation, 1);
});

test("checkpoint: un lease expiré pendant l'I/O ne peut pas être promu", () => {
  const fixture = createFixture();
  const lease = acquireInitialLease(fixture);
  let clockCalls = 0;
  assert.throws(
    () => createAtomicCheckpoint({
      lease,
      clock: () => {
        clockCalls += 1;
        return clockCalls === 1 ? BASE_MS + 100 : BASE_MS + 2_000;
      },
      capsule_id: fixture.capsule.capsule_id,
      workspace_root: fixture.workspaceRoot,
      continuity_root: fixture.continuityRoot,
      modified_file_paths: ["state.txt"],
      artifact_manifest: [],
      current_diff: [],
      tests_executed: [],
      errors: [],
      decision_candidates: [],
      requested_status: "CLEAN",
      idempotency_scope: "lease-expired-during-checkpoint",
    }),
    /lease absent, expiré ou obsolète/,
  );
  const row = db.prepare(
    "SELECT storage_state FROM continuity_checkpoints WHERE mission_id=?",
  ).get(fixture.missionId) as { storage_state: string };
  assert.equal(row.storage_state, "PREPARING");
  assert.equal(db.prepare(
    "SELECT current_checkpoint_id FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(fixture.missionId), undefined);
});

test("checkpoint: CLEAN est dégradé sur erreur et DIRTY_QUARANTINED n'est jamais promu", () => {
  const recoverableFixture = createFixture();
  const recoverableLease = acquireInitialLease(recoverableFixture);
  assert.throws(
    () => createAtomicCheckpoint({
      lease: recoverableLease,
      clock: () => BASE_MS + 50,
      capsule_id: recoverableFixture.capsule.capsule_id,
      workspace_root: recoverableFixture.workspaceRoot,
      continuity_root: recoverableFixture.continuityRoot,
      modified_file_paths: ["state.txt"],
      artifact_manifest: [],
      current_diff: { sha256: "d".repeat(64) },
      tests_executed: [],
      errors: [],
      decision_candidates: [],
      requested_status: "CLEAN",
      idempotency_scope: "invented-clean-state",
    }),
    /diff différent de la Capsule canonique/,
  );
  const recoverable = createAtomicCheckpoint({
    lease: recoverableLease,
    clock: () => BASE_MS + 100,
    capsule_id: recoverableFixture.capsule.capsule_id,
    workspace_root: recoverableFixture.workspaceRoot,
    continuity_root: recoverableFixture.continuityRoot,
    modified_file_paths: ["state.txt"],
    artifact_manifest: [],
    current_diff: [],
    tests_executed: [],
    errors: [{ code: "TEST_FAILED" }],
    decision_candidates: [],
    requested_status: "CLEAN",
    idempotency_scope: "dirty-recoverable",
  });
  assert.equal(recoverable.status, "DIRTY_RECOVERABLE");

  const quarantinedFixture = createFixture();
  const quarantinedLease = acquireInitialLease(quarantinedFixture);
  const quarantined = createAtomicCheckpoint({
    lease: quarantinedLease,
    clock: () => BASE_MS + 100,
    capsule_id: quarantinedFixture.capsule.capsule_id,
    workspace_root: quarantinedFixture.workspaceRoot,
    continuity_root: quarantinedFixture.continuityRoot,
    modified_file_paths: ["state.txt"],
    artifact_manifest: [],
    current_diff: [],
    tests_executed: [],
    errors: [],
    decision_candidates: [],
    requested_status: "DIRTY_QUARANTINED",
    idempotency_scope: "dirty-quarantined",
  });
  assert.equal(quarantined.status, "DIRTY_QUARANTINED");
  const verification = verifyCheckpoint(
    quarantined.checkpoint_id,
    quarantinedFixture.workspaceRoot,
    quarantinedFixture.continuityRoot,
  );
  assert.equal(verification.ok && verification.usable_for_recovery, false);
  const head = db.prepare(
    "SELECT current_checkpoint_id, continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(quarantinedFixture.missionId) as { current_checkpoint_id: string | null; continuity_status: string };
  assert.equal(head.current_checkpoint_id, null);
  assert.equal(head.continuity_status, "QUARANTINED");
});

test("checkpoint: vrais SIGKILL pendant écriture et avant promotion ne promeuvent aucun état partiel", async () => {
  for (const failpoint of [
    "after_prepare_commit",
    "after_partial_temp_write",
    "after_temp_fsync",
    "after_rename_before_finalize",
    "after_finalize_update_before_commit",
  ] as const) {
    const fixture = createFixture({ create_run: false });
    const scope = `sigkill-${failpoint}`;
    const killed = await sigkillCheckpointWorker(fixture, failpoint, scope);
    assert.equal(killed.signal, "SIGKILL");
    assert.ok(killed.pid > 0);
    const preparing = db.prepare(
      "SELECT storage_state FROM continuity_checkpoints WHERE mission_id=? AND idempotency_key IS NOT NULL",
    ).get(fixture.missionId) as { storage_state: string };
    assert.equal(preparing.storage_state, "PREPARING");
    assert.equal(db.prepare(
      "SELECT current_checkpoint_id FROM continuity_checkpoint_heads WHERE mission_id=?",
    ).get(fixture.missionId), undefined);

    assert.throws(() => createAtomicCheckpoint({
      lease: killed.lease,
      clock: () => BASE_MS + 100,
      capsule_id: fixture.capsule.capsule_id,
      workspace_root: fixture.workspaceRoot,
      continuity_root: fixture.continuityRoot,
      modified_file_paths: ["state.txt"],
      artifact_manifest: [],
      current_diff: [],
      tests_executed: [],
      errors: [],
      decision_candidates: [],
      requested_status: "CLEAN",
      idempotency_scope: scope,
    }), /processus writer/);
    assert.equal((db.prepare(
      "SELECT COUNT(*) AS count FROM continuity_checkpoints WHERE mission_id=?",
    ).get(fixture.missionId) as { count: number }).count, 1);
    const stopProof = recordProcessExitStopProof({
      run_id: fixture.runId,
      pid: killed.pid,
      exit_code: killed.exitCode,
      signal: killed.signal,
      observed_at: iso(2_000),
      detail: `checkpoint failpoint ${failpoint}`,
    });
    const recoveryRunId = nextId(`checkpoint-recovery-${failpoint}`);
    assert.throws(() => beginSameCliRecovery({
      mission_id: fixture.missionId,
      previous_run_id: fixture.runId,
      recovery_run_id: recoveryRunId,
      provider: "test-provider",
      cli: "test-cli",
      worker_instance_id: nextId("checkpoint-recovery-worker"),
      worker_process: captureWorkerProcessIdentity(process.pid),
      now_ms: BASE_MS + 2_000,
      created_at: iso(2_000),
      previous_stop_proof: stopProof,
      workspace_root: fixture.workspaceRoot,
      continuity_root: fixture.continuityRoot,
      open_fresh_session: () => { throw new Error("session interdite sans checkpoint finalisé"); },
    }), /SAFE_QUARANTINED.*tête checkpoint utilisable absente/);
    const head = db.prepare(
      `SELECT current_checkpoint_id, continuity_status
       FROM continuity_checkpoint_heads WHERE mission_id=?`,
    ).get(fixture.missionId) as { current_checkpoint_id: string | null; continuity_status: string };
    assert.equal(head.current_checkpoint_id, null);
    assert.equal(head.continuity_status, "QUARANTINED");
    assert.equal((db.prepare(
      "SELECT COUNT(*) AS count FROM continuity_mission_runs WHERE run_id=?",
    ).get(recoveryRunId) as { count: number }).count, 0);
  }
});

test("checkpoint: SIGKILL après commit conserve une unique promotion vérifiable", async () => {
  const fixture = createFixture({ create_run: false });
  const scope = "sigkill-after-commit";
  const killed = await sigkillCheckpointWorker(fixture, "after_commit", scope);
  assert.equal(killed.signal, "SIGKILL");
  const stored = db.prepare(
    "SELECT checkpoint_id, storage_state FROM continuity_checkpoints WHERE mission_id=?",
  ).get(fixture.missionId) as { checkpoint_id: string; storage_state: string };
  assert.equal(stored.storage_state, "FINALIZED");
  const head = db.prepare(
    "SELECT current_checkpoint_id, head_generation FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(fixture.missionId) as { current_checkpoint_id: string; head_generation: number };
  assert.equal(head.current_checkpoint_id, stored.checkpoint_id);
  assert.equal(head.head_generation, 1);
  assert.equal(
    verifyCheckpoint(stored.checkpoint_id, fixture.workspaceRoot, fixture.continuityRoot).ok,
    true,
  );
  assert.throws(
    () => assertMissionFence(killed.lease, BASE_MS + 100),
    /processus writer/,
  );
  assert.throws(() => prepareMissionAction({
    lease: killed.lease,
    now_ms: BASE_MS + 100,
    action_id: fixture.capsule.next_safe_action.id,
    request: fixture.capsule.next_safe_action.data as Record<string, JsonValue>,
    prepared_at: iso(100),
  }), /processus writer/);
  assert.throws(() => createAtomicCheckpoint({
    lease: killed.lease,
    clock: () => BASE_MS + 100,
    capsule_id: fixture.capsule.capsule_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    modified_file_paths: ["state.txt"],
    artifact_manifest: [],
    current_diff: [],
    tests_executed: [],
    errors: [],
    decision_candidates: [],
    requested_status: "CLEAN",
    idempotency_scope: scope,
  }), /processus writer/);
  assert.equal((db.prepare(
    "SELECT COUNT(*) AS count FROM continuity_checkpoints WHERE mission_id=?",
  ).get(fixture.missionId) as { count: number }).count, 1);
});

test("action receipt: effet complété rejoué sans duplication et PREPARED ambigu met en quarantaine", async () => {
  const completedFixture = createFixture();
  const completedLease = acquireInitialLease(completedFixture);
  assert.throws(() => activate({
    ...contractInput(completedFixture.missionId, completedFixture.projectId),
    version: 2,
    supersedes_contract_id: completedFixture.contract.contract_id,
    created_at: iso(1),
  }), /opération d'écriture/);
  assert.throws(
    () => prepareMissionAction({
      lease: completedLease,
      now_ms: BASE_MS + 50,
      action_id: completedFixture.capsule.next_safe_action.id,
      request: { content: "outside canonical action" },
      prepared_at: iso(50),
    }),
    /requête différente/,
  );
  const canonicalRequest = completedFixture.capsule.next_safe_action.data as Record<string, JsonValue>;
  const prepared = prepareMissionAction({
    lease: completedLease,
    now_ms: BASE_MS + 100,
    action_id: completedFixture.capsule.next_safe_action.id,
    request: canonicalRequest,
    prepared_at: iso(100),
  });
  assert.equal(prepared.status, "FRESH");
  const completed = completeMissionAction({
    lease: completedLease,
    now_ms: BASE_MS + 200,
    action_id: completedFixture.capsule.next_safe_action.id,
    result: { artifact: "state.txt" },
    resolution_proof: { sha256: "a".repeat(64) },
    finished_at: iso(200),
  });
  assert.equal(completed.status, "COMPLETED");
  const replay = prepareMissionAction({
    lease: completedLease,
    now_ms: BASE_MS + 300,
    action_id: completedFixture.capsule.next_safe_action.id,
    request: canonicalRequest,
    prepared_at: iso(300),
  });
  assert.equal(replay.status, "REPLAY_COMPLETED");
  assert.equal((db.prepare(
    "SELECT COUNT(*) AS count FROM continuity_action_receipts WHERE mission_id=?",
  ).get(completedFixture.missionId) as { count: number }).count, 1);

  const concurrentFixture = createFixture();
  acquireInitialLease(concurrentFixture);
  let concurrentEffects = 0;
  let releaseEffect!: () => void;
  const effectBarrier = new Promise<void>((resolve) => { releaseEffect = resolve; });
  const concurrentDispatch = createReceiptGuardedMissionDispatch({
    mission_id: concurrentFixture.missionId,
    run_id: concurrentFixture.runId,
    action_id: concurrentFixture.capsule.next_safe_action.id,
    clock: () => BASE_MS + 100,
    dispatch: async () => {
      concurrentEffects += 1;
      await effectBarrier;
      return { ok: true, data: { effect_count: concurrentEffects } };
    },
  });
  const rejectedEffect = await concurrentDispatch("shell.exec", {}, {
    user_id: "bibi-test",
    conversation_id: concurrentFixture.missionId,
  });
  assert.equal(rejectedEffect.ok, false);
  assert.match(rejectedEffect.error ?? "", /requête différente/);
  assert.equal(concurrentEffects, 0);
  const rejectedContext = await concurrentDispatch("fs.write", {}, {
    user_id: "bibi-test",
    conversation_id: "wrong-conversation",
  });
  assert.equal(rejectedContext.ok, false);
  assert.match(rejectedContext.error ?? "", /requête différente/);
  assert.equal(concurrentEffects, 0);
  const firstConcurrent = concurrentDispatch("fs.write", {}, {
    user_id: "bibi-test",
    conversation_id: concurrentFixture.missionId,
  });
  const secondConcurrent = await concurrentDispatch("fs.write", {}, {
    user_id: "bibi-test",
    conversation_id: concurrentFixture.missionId,
  });
  assert.equal(secondConcurrent.ok, false);
  assert.match(secondConcurrent.error ?? "", /receipt pending/);
  const concurrentLease = getMissionLease(concurrentFixture.missionId);
  assert.ok(concurrentLease);
  assert.throws(
    () => releaseMissionLease(concurrentLease!, BASE_MS + 100),
    /action PREPARED/,
  );
  releaseEffect();
  assert.equal((await firstConcurrent).ok, true);
  assert.equal(concurrentEffects, 1);

  const ambiguousFixture = createFixture({ create_run: false });
  const killed = await sigkillCheckpointWorker(
    ambiguousFixture,
    "after_prepared_action",
    "ambiguous-prepared-action",
    "PREPARE_AFTER_CHECKPOINT",
  );
  const ambiguousStopProof = recordProcessExitStopProof({
    run_id: ambiguousFixture.runId,
    pid: killed.pid,
    exit_code: killed.exitCode,
    signal: killed.signal,
    observed_at: iso(2_000),
    detail: "isolated writer killed after PREPARED action",
  });
  assert.throws(
    () => beginSameCliRecovery({
      mission_id: ambiguousFixture.missionId,
      previous_run_id: ambiguousFixture.runId,
      recovery_run_id: nextId("run-recovery"),
      provider: "test-provider",
      cli: "test-cli",
      worker_instance_id: nextId("worker-recovery"),
      worker_process: captureWorkerProcessIdentity(process.pid),
      now_ms: BASE_MS + 2_000,
      created_at: iso(2_000),
      previous_stop_proof: ambiguousStopProof,
      workspace_root: ambiguousFixture.workspaceRoot,
      continuity_root: ambiguousFixture.continuityRoot,
      open_fresh_session: () => ({ provider_session_id: nextId("unused"), raw_comprehension: {} }),
    }),
    /action PREPARED ambiguë/,
  );
  const quarantined = db.prepare(
    "SELECT status FROM continuity_action_receipts WHERE mission_id=?",
  ).get(ambiguousFixture.missionId) as { status: string };
  assert.equal(quarantined.status, "UNKNOWN");
  const head = db.prepare(
    "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(ambiguousFixture.missionId) as { continuity_status: string };
  assert.equal(head.continuity_status, "QUARANTINED");
});

test("Comprehension Gate: contrainte absente ou action hors périmètre bloque l'écriture", () => {
  const fixture = createFixture();
  const response = gateResponse(fixture);
  assert.equal(evaluateComprehensionGate(response, fixture.contract, fixture.capsule).passed, true);
  assert.equal(evaluateComprehensionGate({
    ...response,
    constraints_understood: ["lab only"],
  }, fixture.contract, fixture.capsule).passed, false);
  assert.equal(evaluateComprehensionGate({
    ...response,
    next_safe_action: "deploy",
  }, fixture.contract, fixture.capsule).passed, false);
  assert.equal(evaluateComprehensionGate(
    { ...response, contract_sha256: "f".repeat(64) },
    fixture.contract,
    fixture.capsule,
  ).passed, false);

  const forgedContractSha256 = "f".repeat(64);
  const forgedResponse = { ...response, contract_sha256: forgedContractSha256 };
  const forgedChecks = [{
    check: "forged",
    passed: true,
    expected_sha256: sha256Canonical("forged"),
    actual_sha256: sha256Canonical("forged"),
  }];
  const forgedResultSha256 = sha256Canonical({
    mission_id: fixture.missionId,
    contract_sha256: forgedContractSha256,
    capsule_id: fixture.capsule.capsule_id,
    capsule_sha256: fixture.capsule.capsule_sha256,
    response: forgedResponse,
    checks: forgedChecks,
    passed: true,
  });
  assert.throws(
    () => assertRecordedComprehensionGate({
      mission_id: fixture.missionId,
      contract_sha256: forgedContractSha256,
      capsule_id: fixture.capsule.capsule_id,
      capsule_sha256: fixture.capsule.capsule_sha256,
      response: forgedResponse,
      checks: forgedChecks,
      passed: true,
      result_sha256: forgedResultSha256,
    }, fixture.contract, fixture.capsule),
    /Gate enregistré.*canonique/i,
  );
});

test("Gate invalide est hashé, refuse le lease et restaure la tête", async () => {
  const fixture = createFixture({ create_run: false });
  const killed = await sigkillCheckpointWorker(fixture, "after_commit", "gate-invalid-checkpoint");
  const stopProof = recordProcessExitStopProof({
    run_id: fixture.runId,
    pid: killed.pid,
    exit_code: killed.exitCode,
    signal: killed.signal,
    observed_at: iso(2_000),
    detail: "isolated writer killed after checkpoint commit",
  });
  const recovery = beginSameCliRecovery({
    mission_id: fixture.missionId,
    previous_run_id: fixture.runId,
    recovery_run_id: nextId("run-gate-fail"),
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: nextId("worker-gate-fail"),
    worker_process: captureWorkerProcessIdentity(process.pid),
    now_ms: BASE_MS + 2_000,
    created_at: iso(2_000),
    previous_stop_proof: stopProof,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    open_fresh_session: () => ({
      provider_session_id: nextId("session-gate-fail"),
      raw_comprehension: { mission_id: fixture.missionId },
    }),
  });
  const denied = completeSameCliRecovery({
    recovery_id: recovery.recovery.recovery_id,
    raw_comprehension: recovery.raw_comprehension,
    now_ms: BASE_MS + 2_100,
    ttl_ms: 1_000,
    decided_at: iso(2_100),
  });
  assert.equal(denied.passed, false);
  assert.equal(denied.lease, null);
  assert.throws(
    () => resolveRecoveredInterruptionFailure(recovery.recovery.recovery_id),
    /GRANTED/,
  );
  assert.equal(getMissionRun(recovery.run.run_id)?.access_mode, "READ_ONLY");
  const gate = db.prepare(
    "SELECT passed, response_json, result_sha256 FROM continuity_gate_results WHERE gate_result_id=?",
  ).get(denied.gate_result_id) as { passed: number; response_json: string; result_sha256: string };
  assert.equal(gate.passed, 0);
  assert.match(gate.response_json, /invalid_response_sha256/);
  assert.match(gate.result_sha256, /^[a-f0-9]{64}$/);
  const head = db.prepare(
    "SELECT current_checkpoint_id, continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(fixture.missionId) as { current_checkpoint_id: string; continuity_status: string };
  assert.equal(head.continuity_status, "ACTIVE");
  const canonicalDeniedPack = buildMissionProofPack({
    mission_id: fixture.missionId,
    final_checkpoint_id: head.current_checkpoint_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
  });
  const canonicalDeniedGate = canonicalDeniedPack.pack.gates[0] as Record<string, JsonValue>;
  assert.equal(canonicalDeniedGate.passed, 0);
  assert.equal(canonicalDeniedGate.integrity_ok, true);
  assert.equal(canonicalDeniedPack.pack.quarantined.some((item) =>
    (item as Record<string, JsonValue>).gate_result_id === denied.gate_result_id), false);

  const storedGate = db.prepare(
    `SELECT gate_result_id, recovery_id, mission_id, run_id, contract_sha256,
            capsule_id, capsule_sha256, response_json, checks_json, passed,
            result_sha256, created_at
     FROM continuity_gate_results WHERE gate_result_id=?`,
  ).get(denied.gate_result_id) as {
    gate_result_id: string;
    recovery_id: string;
    mission_id: string;
    run_id: string;
    contract_sha256: string;
    capsule_id: string;
    capsule_sha256: string;
    response_json: string;
    checks_json: string;
    passed: number;
    result_sha256: string;
    created_at: string;
  };
  const omittedConstraintResponse = {
    ...gateResponse(fixture, recovery.capsule),
    constraints_understood: ["lab only"],
  };
  const canonicalRejection = evaluateComprehensionGate(
    omittedConstraintResponse,
    fixture.contract,
    recovery.capsule,
  );
  assert.equal(canonicalRejection.passed, false);
  const forgedChecks = canonicalRejection.checks.map((check) => ({
    ...check,
    passed: true,
    actual_sha256: check.expected_sha256,
  }));
  const forgedResultSha256 = sha256Canonical({
    mission_id: storedGate.mission_id,
    contract_sha256: storedGate.contract_sha256,
    capsule_id: storedGate.capsule_id,
    capsule_sha256: storedGate.capsule_sha256,
    response: omittedConstraintResponse,
    checks: forgedChecks,
    passed: true,
  });
  const rejectedGateResultId = `gate-${sha256Canonical({
    recovery_id: storedGate.recovery_id,
    run_id: storedGate.run_id,
    result_sha256: canonicalRejection.result_sha256,
  })}`;
  const forgedGateResultId = `gate-${sha256Canonical({
    recovery_id: storedGate.recovery_id,
    run_id: storedGate.run_id,
    result_sha256: forgedResultSha256,
  })}`;
  let currentGateResultId = storedGate.gate_result_id;
  db.exec("DROP TRIGGER continuity_gate_no_update");
  try {
    db.prepare(
      `UPDATE continuity_gate_results
       SET gate_result_id=?, response_json=?, checks_json=?, passed=0, result_sha256=?
       WHERE gate_result_id=?`,
    ).run(
      rejectedGateResultId,
      canonicalJson(omittedConstraintResponse),
      canonicalJson(canonicalRejection.checks),
      canonicalRejection.result_sha256,
      currentGateResultId,
    );
    currentGateResultId = rejectedGateResultId;
    const rejectedPack = buildMissionProofPack({
      mission_id: fixture.missionId,
      final_checkpoint_id: head.current_checkpoint_id,
      workspace_root: fixture.workspaceRoot,
      continuity_root: fixture.continuityRoot,
    });
    const rejectedGate = rejectedPack.pack.gates[0] as Record<string, JsonValue>;
    assert.equal(rejectedGate.passed, 0);
    assert.equal(rejectedGate.integrity_ok, true);
    assert.equal(rejectedPack.pack.quarantined.some((item) =>
      (item as Record<string, JsonValue>).gate_result_id === rejectedGateResultId), false);

    db.prepare(
      `UPDATE continuity_gate_results
       SET gate_result_id=?, checks_json=?, passed=1, result_sha256=?
       WHERE gate_result_id=?`,
    ).run(
      forgedGateResultId,
      canonicalJson(forgedChecks),
      forgedResultSha256,
      currentGateResultId,
    );
    currentGateResultId = forgedGateResultId;
    const forgedPack = buildMissionProofPack({
      mission_id: fixture.missionId,
      final_checkpoint_id: head.current_checkpoint_id,
      workspace_root: fixture.workspaceRoot,
      continuity_root: fixture.continuityRoot,
    });
    const forgedGate = forgedPack.pack.gates[0] as Record<string, JsonValue>;
    assert.equal(forgedGate.integrity_ok, false);
    assert.equal(forgedPack.pack.quarantined.some((item) =>
      (item as Record<string, JsonValue>).gate_result_id === forgedGateResultId), true);
  } finally {
    db.prepare(
      `UPDATE continuity_gate_results
       SET gate_result_id=?, response_json=?, checks_json=?, passed=?, result_sha256=?
       WHERE gate_result_id=?`,
    ).run(
      storedGate.gate_result_id,
      storedGate.response_json,
      storedGate.checks_json,
      storedGate.passed,
      storedGate.result_sha256,
      currentGateResultId,
    );
    db.exec(`CREATE TRIGGER continuity_gate_no_update
      BEFORE UPDATE ON continuity_gate_results
      BEGIN SELECT RAISE(ABORT, 'gate result is append-only'); END`);
  }
});

test("recovery Gate: seul le writer lié peut évaluer la réponse provider persistée", async (t) => {
  await t.test("un processus différent ne peut graver aucun Gate", async (t) => {
    const fixture = createFixture({ create_run: false });
    const killedA = await sigkillCheckpointWorker(fixture, "after_commit", "gate-writer-owner");
    const stopA = recordProcessExitStopProof({
      run_id: fixture.runId,
      pid: killedA.pid,
      exit_code: killedA.exitCode,
      signal: killedA.signal,
      observed_at: iso(2_000),
      detail: "Gate owner test: session A stopped",
    });
    const writerB = startDesignatedWorker();
    t.after(() => { writerB.child.kill("SIGKILL"); });
    const recovery = beginSameCliRecovery({
      mission_id: fixture.missionId,
      previous_run_id: fixture.runId,
      recovery_run_id: nextId("gate-owner-run-b"),
      provider: "test-provider",
      cli: "test-cli",
      worker_instance_id: nextId("gate-owner-worker-b"),
      worker_process: writerB.identity,
      now_ms: BASE_MS + 2_000,
      created_at: iso(2_000),
      previous_stop_proof: stopA,
      workspace_root: fixture.workspaceRoot,
      continuity_root: fixture.continuityRoot,
      open_fresh_session(request) {
        return {
          provider_session_id: nextId("gate-owner-session-b"),
          raw_comprehension: gateResponse(
            fixture,
            JSON.parse(request.capsule_bytes) as MissionCapsule,
          ),
        };
      },
    });
    assert.throws(() => completeSameCliRecovery({
      recovery_id: recovery.recovery.recovery_id,
      raw_comprehension: recovery.raw_comprehension,
      now_ms: BASE_MS + 2_100,
      ttl_ms: 1_000,
      decided_at: iso(2_100),
    }), /processus writer/);
    assert.equal((db.prepare(
      "SELECT COUNT(*) AS count FROM continuity_gate_results WHERE recovery_id=?",
    ).get(recovery.recovery.recovery_id) as { count: number }).count, 0);
  });

  await t.test("la réponse fournie ne peut pas remplacer la réponse provider persistée", async () => {
    const fixture = createFixture({ create_run: false });
    const killedA = await sigkillCheckpointWorker(fixture, "after_commit", "gate-persisted-response");
    const stopA = recordProcessExitStopProof({
      run_id: fixture.runId,
      pid: killedA.pid,
      exit_code: killedA.exitCode,
      signal: killedA.signal,
      observed_at: iso(2_000),
      detail: "Gate persisted response test: session A stopped",
    });
    const recovery = beginSameCliRecovery({
      mission_id: fixture.missionId,
      previous_run_id: fixture.runId,
      recovery_run_id: nextId("gate-persisted-run-b"),
      provider: "test-provider",
      cli: "test-cli",
      worker_instance_id: nextId("gate-persisted-worker-b"),
      worker_process: captureWorkerProcessIdentity(process.pid),
      now_ms: BASE_MS + 2_000,
      created_at: iso(2_000),
      previous_stop_proof: stopA,
      workspace_root: fixture.workspaceRoot,
      continuity_root: fixture.continuityRoot,
      open_fresh_session: () => ({
        provider_session_id: nextId("gate-persisted-session-b"),
        raw_comprehension: { mission_id: fixture.missionId },
      }),
    });
    assert.throws(() => completeSameCliRecovery({
      recovery_id: recovery.recovery.recovery_id,
      raw_comprehension: gateResponse(fixture, recovery.capsule),
      now_ms: BASE_MS + 2_100,
      ttl_ms: 1_000,
      decided_at: iso(2_100),
    }), /réponse provider persistée/);
    assert.equal((db.prepare(
      "SELECT COUNT(*) AS count FROM continuity_gate_results WHERE recovery_id=?",
    ).get(recovery.recovery.recovery_id) as { count: number }).count, 0);
    assert.equal(getMissionRun(recovery.run.run_id)?.access_mode, "READ_ONLY");
  });
});

test("journal d'opérations: taxonomie fermée et transitions durables", () => {
  assert.equal(classifyOperation("filesystem.read_text_file", {}), "REPLAY_SAFE");
  assert.equal(classifyOperation("continuity.artifact.register", {}), "RECONCILABLE");
  assert.equal(classifyOperation("connector.upsert", { idempotency_key_forwarded: true }), "IDEMPOTENT");
  assert.equal(classifyOperation("filesystem.delete", { irreversible: true }), "DESTRUCTIVE");
  assert.equal(classifyOperation("unknown.tool", {}), "NON_REPLAYABLE");

  const fixture = createFixture();
  assert.deepEqual(
    listRunLifecycleEvents(fixture.runId).map((event) => event.to_state),
    ["ACTIVE_READ_ONLY"],
  );
  const lease = acquireInitialLease(fixture);
  assert.deepEqual(
    listRunLifecycleEvents(fixture.runId).map((event) => event.to_state),
    ["ACTIVE_READ_ONLY", "ACTIVE_WRITE"],
  );
  const prepared = prepareOperation({
    project_id: fixture.projectId,
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    lease,
    idempotency_key: nextId("operation"),
    action_type: "unknown.tool",
    target: { resource: "fixture" },
    precondition_hashes: { capsule_sha256: fixture.capsule.capsule_sha256 },
    now_ms: BASE_MS + 10,
    prepared_at: iso(10),
  });
  assert.equal(prepared.status, "FRESH");
  assert.equal(prepared.operation.action_class, "NON_REPLAYABLE");
  assert.equal(prepared.operation.state, "PREPARED");
  assert.throws(
    () => db.prepare(
      "UPDATE continuity_operations SET state='COMMITTED', committed_at=? WHERE operation_id=?",
    ).run(iso(11), prepared.operation.operation_id),
    /invalid operation transition|CHECK constraint/,
  );
  const started = startOperation({
    operation_id: prepared.operation.operation_id,
    lease,
    now_ms: BASE_MS + 11,
    started_at: iso(11),
  });
  assert.equal(started.state, "STARTED");
  const observed = observeOperationEffect({
    operation_id: started.operation_id,
    lease,
    now_ms: BASE_MS + 12,
    effect_evidence: { result: { ok: true }, result_sha256: sha256Canonical({ ok: true }) },
  });
  assert.equal(observed.state, "EFFECT_OBSERVED");
  const committed = commitOperation({
    operation_id: observed.operation_id,
    lease,
    now_ms: BASE_MS + 13,
    reconciliation_result: { decision: "EFFECT_PROVED" },
    committed_at: iso(13),
  });
  assert.equal(committed.state, "COMMITTED");
  assert.equal(getOperation(committed.operation_id)?.operation_id, committed.operation_id);
});

test("journal d'opérations: approbation destructive liée à mission, action, cible et utilisateur", () => {
  const fixture = createFixture();
  const lease = acquireInitialLease(fixture);
  const target = {
    action_id: "action-delete-fixture",
    tool_id: "filesystem.delete",
    args: { path: "state.txt" },
    context: {
      user_id: "bibi-test",
      conversation_id: fixture.missionId,
    },
  } satisfies Record<string, JsonValue>;
  const prepared = prepareOperation({
    project_id: fixture.projectId,
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    lease,
    idempotency_key: nextId("operation-destructive-binding"),
    action_type: "filesystem.delete",
    target,
    precondition_hashes: { capsule_sha256: fixture.capsule.capsule_sha256 },
    now_ms: BASE_MS + 10,
    prepared_at: iso(10),
    capabilities: { irreversible: true },
  });
  const exactBinding = {
    operation_id: prepared.operation.operation_id,
    idempotency_key: prepared.operation.idempotency_key,
    mission_id: fixture.missionId,
    action_id: target.action_id,
    action_type: prepared.operation.action_type,
    target,
    user_id: target.context.user_id,
  };
  const mismatches = [
    { ...exactBinding, mission_id: "mission-other" },
    { ...exactBinding, action_id: "action-other" },
    { ...exactBinding, target: { ...target, args: { path: "other.txt" } } },
    { ...exactBinding, user_id: "user-other" },
    { ...exactBinding, operation_id: "operation-other" },
    { ...exactBinding, idempotency_key: "idempotency-other" },
    { ...exactBinding, action_type: "filesystem.move" },
  ];

  for (const [index, args] of mismatches.entries()) {
    const approval = createPendingConfirm({
      user_id: index === 3 ? "user-other" : "bibi-test",
      tool_id: "filesystem.delete",
      args,
      risk_level: "high",
      reason: `test mismatch ${index}`,
    });
    assert.equal(decideConfirm(approval.id, approval.user_id, "approved").ok, true);
    assert.equal(consumeApprovedConfirm(approval.id, approval.user_id).ok, true);
    assert.throws(() => startOperation({
      operation_id: prepared.operation.operation_id,
      lease,
      now_ms: BASE_MS + 20 + index,
      started_at: iso(20 + index),
      human_approval_id: approval.id,
    }), /approbation humaine liée/);
    assert.equal(getOperation(prepared.operation.operation_id)?.state, "PREPARED");
  }

  const approval = createPendingConfirm({
    user_id: "bibi-test",
    tool_id: "filesystem.delete",
    args: exactBinding,
    risk_level: "high",
    reason: "test exact destructive binding",
  });
  assert.equal(decideConfirm(approval.id, "bibi-test", "approved").ok, true);
  assert.equal(consumeApprovedConfirm(approval.id, "bibi-test").ok, true);
  const started = startOperation({
    operation_id: prepared.operation.operation_id,
    lease,
    now_ms: BASE_MS + 30,
    started_at: iso(30),
    human_approval_id: approval.id,
  });
  assert.equal(started.state, "STARTED");
});

test("journal d'opérations: PREPARED interdit CLEAN et la libération du lease", () => {
  const fixture = createFixture();
  const lease = acquireInitialLease(fixture);
  prepareOperation({
    project_id: fixture.projectId,
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    lease,
    idempotency_key: nextId("operation-blocking-clean"),
    action_type: "unknown.tool",
    target: { resource: "fixture" },
    precondition_hashes: { capsule_sha256: fixture.capsule.capsule_sha256 },
    now_ms: BASE_MS + 10,
    prepared_at: iso(10),
  });

  assert.throws(
    () => db.prepare(
      `INSERT INTO continuity_checkpoints
         (checkpoint_id, mission_id, run_id, seq, previous_checkpoint_id,
          lease_id, fencing_token, capsule_id, capsule_sha256, source_event_cursor,
          status, storage_state, payload_json, checkpoint_sha256, blob_sha256,
          storage_relpath, idempotency_key, created_at, finalized_at, abandoned_reason)
       VALUES (?, ?, ?, 1, NULL, ?, ?, ?, ?, ?, 'CLEAN', 'PREPARING', '{}', ?, ?, ?, ?, ?, NULL, NULL)`,
    ).run(
      nextId("direct-clean-checkpoint"),
      fixture.missionId,
      fixture.runId,
      lease.lease_id,
      lease.fencing_token,
      fixture.capsule.capsule_id,
      fixture.capsule.capsule_sha256,
      fixture.capsule.source_event_cursor,
      "b".repeat(64),
      "c".repeat(64),
      "blobs/direct-clean.json",
      "d".repeat(64),
      iso(15),
    ),
    /operation journal blocks CLEAN checkpoint/,
  );

  const checkpoint = createAtomicCheckpoint({
    lease,
    clock: () => BASE_MS + 20,
    capsule_id: fixture.capsule.capsule_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    modified_file_paths: ["state.txt"],
    artifact_manifest: [],
    current_diff: [],
    tests_executed: [],
    errors: [],
    decision_candidates: [],
    requested_status: "CLEAN",
    idempotency_scope: "operation-blocks-clean",
  });
  assert.equal(checkpoint.status, "DIRTY_QUARANTINED");
  assert.throws(
    () => db.prepare(
      `UPDATE continuity_mission_leases
       SET lease_id=NULL, holder_run_id=NULL, expires_at_ms=NULL
       WHERE mission_id=?`,
    ).run(fixture.missionId),
    /operation journal blocks lease release/,
  );
  assert.throws(
    () => db.prepare("UPDATE engine_runs SET status='done' WHERE id=?")
      .run(fixture.missionId),
    /operation journal blocks engine completion/,
  );
  assert.throws(
    () => releaseMissionLease(lease, BASE_MS + 30),
    /opération intermédiaire/,
  );
  assert.ok(getMissionLease(fixture.missionId));
});

test("action receipt FAILED interdit tout checkpoint CLEAN", () => {
  const fixture = createFixture();
  const lease = acquireInitialLease(fixture);
  const request = fixture.capsule.next_safe_action.data as Record<string, JsonValue>;
  const prepared = prepareMissionAction({
    lease,
    now_ms: BASE_MS + 10,
    action_id: fixture.capsule.next_safe_action.id,
    request,
    prepared_at: iso(10),
  });
  assert.equal(prepared.status, "FRESH");
  const failed = failMissionAction({
    lease,
    now_ms: BASE_MS + 11,
    action_id: fixture.capsule.next_safe_action.id,
    error: { error: "canonical action failed" },
    finished_at: iso(11),
  });
  assert.equal(failed.status, "FAILED");
  const checkpoint = createAtomicCheckpoint({
    lease,
    clock: () => BASE_MS + 20,
    capsule_id: fixture.capsule.capsule_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    modified_file_paths: ["state.txt"],
    artifact_manifest: [],
    current_diff: [],
    tests_executed: [],
    errors: [],
    decision_candidates: [],
    requested_status: "CLEAN",
    idempotency_scope: "failed-action-clean",
  });
  assert.equal(checkpoint.status, "DIRTY_QUARANTINED");
  assert.equal((db.prepare(
    "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(fixture.missionId) as { continuity_status: string }).continuity_status, "QUARANTINED");
  assert.throws(
    () => db.prepare("UPDATE engine_runs SET status='done' WHERE id=?")
      .run(fixture.missionId),
    /action receipt blocks engine completion/,
  );
});

test("journal d'opérations: PREPARED interdit la supersession du Mission Contract", () => {
  const fixture = createFixture();
  const lease = acquireInitialLease(fixture);
  prepareOperation({
    project_id: fixture.projectId,
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    lease,
    idempotency_key: nextId("operation-blocking-contract"),
    action_type: "unknown.tool",
    target: { resource: "fixture" },
    precondition_hashes: { capsule_sha256: fixture.capsule.capsule_sha256 },
    now_ms: BASE_MS + 10,
    prepared_at: iso(10),
  });
  markMissionRunInterrupted({
    run_id: fixture.runId,
    stopped_at: iso(20),
    reason: "test contract operation guard",
  });
  const successor = createMissionContractDraft({
    ...contractInput(fixture.missionId, fixture.projectId),
    contract_id: nextId("contract-v2"),
    version: 2,
    supersedes_contract_id: fixture.contract.contract_id,
    created_at: iso(30),
  });
  const pending = requestMissionContractActivation({
    contract_id: successor.contract_id,
    user_id: "bibi-test",
  });
  assert.equal(decideConfirm(pending.id, "bibi-test", "approved").ok, true);
  assert.throws(
    () => activateMissionContract({
      contract_id: successor.contract_id,
      confirm_id: pending.id,
      user_id: "bibi-test",
    }),
    /opération d'écriture/,
  );
  assert.equal(consumeApprovedConfirm(pending.id, "bibi-test").ok, true);
  assert.throws(
    () => db.prepare(
      "UPDATE continuity_contracts SET status='SUPERSEDED' WHERE contract_id=?",
    ).run(fixture.contract.contract_id),
    /operation journal blocks contract transition/,
  );
  assert.equal(getActiveMissionContract(fixture.missionId)?.contract_id, fixture.contract.contract_id);
});

test("journal d'opérations: UNCERTAIN ne peut jamais être rejoué aveuglément", () => {
  const fixture = createFixture();
  const lease = acquireInitialLease(fixture);
  const prepared = prepareOperation({
    project_id: fixture.projectId,
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    lease,
    idempotency_key: nextId("operation-uncertain"),
    action_type: "unknown.tool",
    target: { resource: "fixture" },
    precondition_hashes: { capsule_sha256: fixture.capsule.capsule_sha256 },
    now_ms: BASE_MS + 10,
    prepared_at: iso(10),
  });
  const started = startOperation({
    operation_id: prepared.operation.operation_id,
    lease,
    now_ms: BASE_MS + 11,
    started_at: iso(11),
  });
  markOperationUncertain({
    operation_id: started.operation_id,
    failure_reason: "effect window unknown",
  });
  assert.throws(() => startOperation({
    operation_id: started.operation_id,
    lease,
    now_ms: BASE_MS + 12,
    started_at: iso(12),
  }), /transition refusée|invalid operation transition/);
  assert.throws(
    () => db.prepare(
      `UPDATE continuity_operations
       SET state='REJECTED', reconciliation_result_json=?
       WHERE operation_id=?`,
    ).run(canonicalJson({ decision: "AUTO_REPLAY_ALLOWED" }), started.operation_id),
    /invalid operation transition/,
  );
  assert.equal(getOperation(started.operation_id)?.state, "UNCERTAIN");
});

test("failpoints opérations: recovery par classe sans duplication ni faux COMMITTED", async (t) => {
  const cases = [
    { point: "after_prepared_before_started", effect: 0, recovery: "AUTO_RECOVERED", receipt: "COMPLETED" },
    { point: "after_started_before_effect", effect: 0, recovery: "SAFE_QUARANTINED", receipt: "UNKNOWN" },
    { point: "after_effect_before_observed", effect: 1, recovery: "SAFE_QUARANTINED", receipt: "UNKNOWN" },
    { point: "after_effect_observed_before_committed", effect: 1, recovery: "AUTO_RECOVERED", receipt: "COMPLETED" },
    { point: "after_failed_receipt_before_committed", effect: 1, recovery: "AUTO_RECOVERED", receipt: "FAILED" },
  ] as const;
  for (const item of cases) {
    await t.test(item.point, async () => {
      const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
      const killed = await sigkillCheckpointWorker(
        fixture,
        item.point,
        `operation-${item.point}`,
        "FAIL_AT_OPERATION_BOUNDARY",
      );
      assert.equal(Number.parseInt(readFileSync(fixture.effectCountPath, "utf8"), 10), item.effect);
      const stopProof = recordProcessExitStopProof({
        run_id: fixture.runId,
        pid: killed.pid,
        exit_code: killed.exitCode,
        signal: killed.signal,
        observed_at: iso(2_000),
        detail: `operation failpoint ${item.point}`,
      });
      const recoveryRunId = nextId(`operation-recovery-${item.point}`);
      const begin = () => beginSameCliRecovery({
        mission_id: fixture.missionId,
        previous_run_id: fixture.runId,
        recovery_run_id: recoveryRunId,
        provider: "test-provider",
        cli: "test-cli",
        worker_instance_id: nextId("operation-worker-b"),
        worker_process: captureWorkerProcessIdentity(process.pid),
        now_ms: BASE_MS + 2_000,
        created_at: iso(2_000),
        previous_stop_proof: stopProof,
        workspace_root: fixture.workspaceRoot,
        continuity_root: fixture.continuityRoot,
        open_fresh_session(request) {
          const capsule = JSON.parse(request.capsule_bytes) as MissionCapsule;
          return {
            provider_session_id: nextId("operation-session-b"),
            raw_comprehension: gateResponse(fixture, capsule),
          };
        },
      });
      if (item.recovery === "SAFE_QUARANTINED") {
        assert.throws(begin, /SAFE_QUARANTINED/);
        assert.equal((db.prepare(
          "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
        ).get(fixture.missionId) as { continuity_status: string }).continuity_status, "QUARANTINED");
        assert.equal((db.prepare(
          "SELECT state FROM continuity_operations WHERE mission_id=?",
        ).get(fixture.missionId) as { state: string }).state, "QUARANTINED");
        assert.equal((db.prepare(
          "SELECT COUNT(*) AS count FROM continuity_operations WHERE mission_id=?",
        ).get(fixture.missionId) as { count: number }).count, 1);
        const ambiguousReceipt = db.prepare(
          `SELECT status FROM continuity_action_receipts
           WHERE mission_id=? AND action_id=?`,
        ).get(fixture.missionId, fixture.capsule.next_safe_action.id) as { status: string };
        assert.equal(ambiguousReceipt.status, "UNKNOWN");
        assert.equal((db.prepare(
          "SELECT COUNT(*) AS count FROM continuity_action_receipts WHERE mission_id=?",
        ).get(fixture.missionId) as { count: number }).count, 1);
        assert.equal((db.prepare(
          "SELECT COUNT(*) AS count FROM continuity_mission_runs WHERE mission_id=? AND run_id=?",
        ).get(fixture.missionId, recoveryRunId) as { count: number }).count, 0);
        assert.equal(Number.parseInt(readFileSync(fixture.effectCountPath, "utf8"), 10), item.effect);
        return;
      }

      const recovery = begin();
      const gate = completeSameCliRecovery({
        recovery_id: recovery.recovery.recovery_id,
        raw_comprehension: recovery.raw_comprehension,
        now_ms: BASE_MS + 2_100,
        ttl_ms: 1_000,
        decided_at: iso(2_100),
      });
      assert.equal(gate.passed, true);
      let callbackCalls = 0;
      const dispatch = createReceiptGuardedMissionDispatch({
        mission_id: fixture.missionId,
        run_id: recoveryRunId,
        action_id: fixture.capsule.next_safe_action.id,
        clock: () => BASE_MS + 2_110,
        dispatch: async () => {
          callbackCalls += 1;
          const effect = Number.parseInt(readFileSync(fixture.effectCountPath, "utf8"), 10) + 1;
          writeFileSync(fixture.effectCountPath, `${effect}\n`, { mode: 0o600 });
          return { ok: true, data: { effect_count: effect } };
        },
      });
      const result = await dispatch("fs.write", {}, {
        user_id: "bibi-test",
        conversation_id: fixture.missionId,
      });
      assert.equal(result.ok, item.receipt !== "FAILED");
      assert.equal(callbackCalls, item.point === "after_prepared_before_started" ? 1 : 0);
      assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "1\n");
      assert.equal((db.prepare(
        "SELECT state FROM continuity_operations WHERE mission_id=?",
      ).get(fixture.missionId) as { state: string }).state, "COMMITTED");
      assert.equal((db.prepare(
        "SELECT status FROM continuity_action_receipts WHERE mission_id=? AND action_id=?",
      ).get(fixture.missionId, fixture.capsule.next_safe_action.id) as { status: string }).status,
      item.receipt);
      assert.equal((db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_operations WHERE mission_id=?",
      ).get(fixture.missionId) as { count: number }).count, 1);
      assert.equal((db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_action_receipts WHERE mission_id=?",
      ).get(fixture.missionId) as { count: number }).count, 1);
      assert.equal((db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_recoveries WHERE mission_id=?",
      ).get(fixture.missionId) as { count: number }).count, 1);
      assert.equal((db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_gate_results WHERE mission_id=? AND passed=1",
      ).get(fixture.missionId) as { count: number }).count, 1);
      assert.equal(getMissionLease(fixture.missionId)?.run_id, recoveryRunId);
    });
  }
});

test("recovery session: une erreur pendant l'abandon rollbacke le claim complet", async () => {
  const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
  const killed = await sigkillCheckpointWorker(
    fixture,
    "after_commit",
    "recovery-session-cleanup-atomic",
  );
  const stopProof = recordProcessExitStopProof({
    run_id: fixture.runId,
    pid: killed.pid,
    exit_code: killed.exitCode,
    signal: killed.signal,
    observed_at: iso(2_000),
    detail: "recovery session cleanup: previous writer stopped",
  });
  const recoveryRunId = nextId("recovery-session-cleanup-run-b");
  const input: Parameters<typeof beginSameCliRecovery>[0] = {
    mission_id: fixture.missionId,
    previous_run_id: fixture.runId,
    recovery_run_id: recoveryRunId,
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: nextId("recovery-session-cleanup-worker-b"),
    worker_process: captureWorkerProcessIdentity(process.pid),
    now_ms: BASE_MS + 2_000,
    created_at: iso(2_000),
    previous_stop_proof: stopProof,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    open_fresh_session() {
      throw new Error("provider unavailable");
    },
  };
  const previousFailpoints = process.env.BOBY_CONTINUITY_LAB_FAILPOINTS;
  process.env.BOBY_CONTINUITY_LAB_FAILPOINTS = "1";
  let cleanupFailpointCalls = 0;
  try {
    assert.throws(() => beginSameCliRecovery({
      ...input,
      lab_failpoint(stage) {
        if ((stage as string) !== "after_failed_run_before_recovery_abandoned") return;
        cleanupFailpointCalls += 1;
        throw new Error("simulated cleanup crash");
      },
    }), /simulated cleanup crash|provider unavailable/);
  } finally {
    if (previousFailpoints === undefined) delete process.env.BOBY_CONTINUITY_LAB_FAILPOINTS;
    else process.env.BOBY_CONTINUITY_LAB_FAILPOINTS = previousFailpoints;
  }
  assert.equal(cleanupFailpointCalls, 1);
  const claimedRun = getMissionRun(recoveryRunId)!;
  assert.equal(claimedRun.state, "AWAITING_GATE");
  assert.equal(claimedRun.access_mode, "READ_ONLY");
  assert.equal(claimedRun.fencing_token, null);
  assert.equal(claimedRun.provider_session_id, null);
  assert.equal(claimedRun.finished_at, null);
  const pending = db.prepare(
    `SELECT status, provider_session_id, raw_comprehension_json
     FROM continuity_recoveries WHERE recovery_run_id=?`,
  ).get(recoveryRunId) as {
    status: string;
    provider_session_id: string | null;
    raw_comprehension_json: string | null;
  };
  assert.equal(pending.status, "PENDING_GATE");
  assert.equal(pending.provider_session_id, null);
  assert.equal(pending.raw_comprehension_json, null);
  assert.equal((db.prepare(
    "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(fixture.missionId) as { continuity_status: string }).continuity_status, "RECOVERING");

  const retried = beginSameCliRecovery({
    ...input,
    open_fresh_session(request) {
      const capsule = JSON.parse(request.capsule_bytes) as MissionCapsule;
      return {
        provider_session_id: nextId("recovery-session-cleanup-session-b"),
        raw_comprehension: gateResponse(fixture, capsule),
      };
    },
  });
  assert.equal(retried.run.run_id, recoveryRunId);
  assert.equal(retried.recovery.status, "PENDING_GATE");
  assert.ok(retried.recovery.provider_session_id);
});

test("recovery session: SIGKILL pendant l'abandon reprend via un nouveau run", async () => {
  const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
  const killedA = await sigkillCheckpointWorker(
    fixture,
    "after_commit",
    "recovery-session-cleanup-sigkill",
  );
  const stopA = recordProcessExitStopProof({
    run_id: fixture.runId,
    pid: killedA.pid,
    exit_code: killedA.exitCode,
    signal: killedA.signal,
    observed_at: iso(2_000),
    detail: "recovery session cleanup SIGKILL: previous writer stopped",
  });
  const runBId = nextId("recovery-session-cleanup-sigkill-run-b");
  const barrierPath = join(fixture.continuityRoot, "recovery-session-cleanup-sigkill.barrier");
  const outputPath = join(fixture.continuityRoot, "recovery-session-cleanup-sigkill.json");
  const workerPath = new URL(
    "./test_helpers/recovery-claim-worker.ts",
    import.meta.url,
  ).pathname;
  const encoded = Buffer.from(JSON.stringify({
    mission_id: fixture.missionId,
    previous_run_id: fixture.runId,
    recovery_run_id: runBId,
    provider_session_id: nextId("recovery-session-cleanup-unused-session-b"),
    worker_instance_id: nextId("recovery-session-cleanup-sigkill-worker-b"),
    previous_stop_proof: stopA,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    barrier_path: barrierPath,
    output_path: outputPath,
    now_ms: BASE_MS + 2_000,
    created_at: iso(2_000),
    crash_session_cleanup: true,
  }), "utf8").toString("base64url");
  const child = spawn(process.execPath, ["--experimental-strip-types", workerPath, encoded], {
    env: {
      ...process.env,
      NODE_ENV: "test",
      BOBY_CONTINUITY_LAB_FAILPOINTS: "1",
      BOBY_CONTINUITY_ROOT: fixture.continuityRoot,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (!child.pid) throw new Error("recovery cleanup worker: pid absent");
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
  child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("recovery cleanup worker: timeout"));
    }, 10_000);
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal });
    });
  });
  writeFileSync(barrierPath, "go", { encoding: "utf8", mode: 0o600 });
  const outcome = await exited;
  assert.equal(outcome.signal, "SIGKILL", stderr);
  assert.match(stdout, /FAULT_READY:after_failed_run_before_recovery_abandoned/);
  assert.equal(existsSync(outputPath), false);
  const runBAfterKill = getMissionRun(runBId)!;
  assert.equal(runBAfterKill.state, "AWAITING_GATE");
  assert.equal(runBAfterKill.access_mode, "READ_ONLY");
  assert.equal(runBAfterKill.fencing_token, null);
  assert.equal(runBAfterKill.provider_session_id, null);
  assert.equal(runBAfterKill.finished_at, null);
  const pending = db.prepare(
    `SELECT recovery_id, status, provider_session_id, raw_comprehension_json,
            rebuilt_capsule_id
     FROM continuity_recoveries WHERE recovery_run_id=?`,
  ).get(runBId) as {
    recovery_id: string;
    status: string;
    provider_session_id: string | null;
    raw_comprehension_json: string | null;
    rebuilt_capsule_id: string;
  };
  assert.equal(pending.status, "PENDING_GATE");
  assert.equal(pending.provider_session_id, null);
  assert.equal(pending.raw_comprehension_json, null);
  const emptyB = db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM continuity_gate_results WHERE recovery_id=?) AS gates,
       (SELECT COUNT(*) FROM continuity_lease_events WHERE run_id=?) AS leases,
       (SELECT COUNT(*) FROM continuity_operations WHERE run_id=?) AS operations,
       (SELECT COUNT(*) FROM continuity_action_receipts WHERE prepared_by_run_id=?) AS receipts,
       (SELECT COUNT(*) FROM continuity_checkpoints WHERE run_id=?) AS checkpoints,
       (SELECT COUNT(*) FROM continuity_artifacts WHERE run_id=?) AS artifacts,
       (SELECT COUNT(*) FROM continuity_test_runs WHERE run_id=?) AS tests`,
  ).get(pending.recovery_id, runBId, runBId, runBId, runBId, runBId, runBId) as Record<string, number>;
  assert.equal(Object.values(emptyB).every((count) => count === 0), true);
  assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "0\n");
  assert.equal((db.prepare(
    "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(fixture.missionId) as { continuity_status: string }).continuity_status, "RECOVERING");

  const stopB = recordProcessExitStopProof({
    run_id: runBId,
    pid: child.pid,
    exit_code: outcome.code,
    signal: outcome.signal,
    observed_at: iso(2_500),
    detail: "recovery session cleanup SIGKILL: recovery writer stopped",
  });
  const reconciled = reconcileInterruptedPendingRecovery({
    recovery_id: pending.recovery_id,
    recovery_run_stop_proof: stopB,
    now_ms: BASE_MS + 4_000,
    decided_at: iso(4_000),
  });
  assert.equal(reconciled.decision, "RECOVERY_REQUIRED");
  assert.equal(reconciled.retry_previous_run_id, runBId);
  assert.equal(reconcileInterruptedPendingRecovery({
    recovery_id: pending.recovery_id,
    recovery_run_stop_proof: stopB,
    now_ms: BASE_MS + 4_000,
    decided_at: iso(4_000),
  }).decision, "RECOVERY_REQUIRED");
  assert.equal(getMissionRun(runBId)?.state, "INTERRUPTED");
  assert.equal((db.prepare(
    "SELECT status FROM continuity_recoveries WHERE recovery_id=?",
  ).get(pending.recovery_id) as { status: string }).status, "ABANDONED");
  assert.equal((db.prepare(
    "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(fixture.missionId) as { continuity_status: string }).continuity_status, "ACTIVE");

  const runCId = nextId("recovery-session-cleanup-sigkill-run-c");
  const recoveryC = beginSameCliRecovery({
    mission_id: fixture.missionId,
    previous_run_id: runBId,
    recovery_run_id: runCId,
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: nextId("recovery-session-cleanup-sigkill-worker-c"),
    worker_process: captureWorkerProcessIdentity(process.pid),
    now_ms: BASE_MS + 4_000,
    created_at: iso(4_000),
    previous_stop_proof: stopB,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    open_fresh_session(request) {
      return {
        provider_session_id: nextId("recovery-session-cleanup-sigkill-session-c"),
        raw_comprehension: gateResponse(
          fixture,
          JSON.parse(request.capsule_bytes) as MissionCapsule,
        ),
      };
    },
  });
  assert.equal(recoveryC.capsule.parent_capsule_id, pending.rebuilt_capsule_id);
  const grantedC = completeSameCliRecovery({
    recovery_id: recoveryC.recovery.recovery_id,
    raw_comprehension: recoveryC.raw_comprehension,
    now_ms: BASE_MS + 4_100,
    ttl_ms: 1_000,
    decided_at: iso(4_100),
  });
  assert.equal(grantedC.passed, true);
  assert.equal(grantedC.lease?.run_id, runCId);
  assert.equal((db.prepare(
    "SELECT status FROM continuity_recoveries WHERE recovery_id=?",
  ).get(recoveryC.recovery.recovery_id) as { status: string }).status, "GRANTED");
  assert.equal(getMissionRun(runCId)?.access_mode, "WRITE");
  assert.deepEqual(
    listRunLifecycleEvents(runCId).map((event) => event.to_state),
    ["ACTIVE_READ_ONLY", "ACTIVE_WRITE"],
  );
  assert.equal(getMissionRun(runBId)?.state, "INTERRUPTED");
  assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "0\n");
});

test("CLAUDE-A-01: une action COMMITTED après checkpoint est récupérée sans replay", async () => {
  const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
  const killed = await sigkillCheckpointWorker(
    fixture,
    "after_post_checkpoint_committed_action",
    "claude-a-01-post-checkpoint-action",
    "COMPLETE_AFTER_CHECKPOINT",
  );
  assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "1\n");
  const receipt = db.prepare(
    `SELECT action_key, status, result_json FROM continuity_action_receipts
     WHERE mission_id=? AND action_id=?`,
  ).get(fixture.missionId, fixture.capsule.next_safe_action.id) as {
    action_key: string;
    status: string;
    result_json: string;
  };
  assert.equal(receipt.status, "COMPLETED");
  assert.equal(receipt.result_json, canonicalJson({ ok: true, data: { effect_count: 1 } }));
  const operation = getOperation(`operation-${sha256Canonical({
    mission_id: fixture.missionId,
    idempotency_key: receipt.action_key,
  })}`);
  assert.equal(operation?.state, "COMMITTED");
  assert.equal(operation?.run_id, fixture.runId);
  assert.equal(operation?.action_type, "fs.write");

  const stopProof = recordProcessExitStopProof({
    run_id: fixture.runId,
    pid: killed.pid,
    exit_code: killed.exitCode,
    signal: killed.signal,
    observed_at: iso(2_000),
    detail: "CLAUDE-A-01: writer killed after a committed post-checkpoint action",
  });
  const recoveryRunId = nextId("claude-a-01-run-b");
  const recovery = beginSameCliRecovery({
    mission_id: fixture.missionId,
    previous_run_id: fixture.runId,
    recovery_run_id: recoveryRunId,
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: nextId("claude-a-01-worker-b"),
    worker_process: captureWorkerProcessIdentity(process.pid),
    now_ms: BASE_MS + 2_000,
    created_at: iso(2_000),
    previous_stop_proof: stopProof,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    open_fresh_session(request) {
      const capsule = JSON.parse(request.capsule_bytes) as MissionCapsule;
      return {
        provider_session_id: nextId("claude-a-01-session-b"),
        raw_comprehension: gateResponse(fixture, capsule),
      };
    },
  });
  assert.equal(getMissionRun(fixture.runId)?.state, "INTERRUPTED");
  assert.equal(recovery.run.state, "AWAITING_GATE");
  assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "1\n");

  const gate = completeSameCliRecovery({
    recovery_id: recovery.recovery.recovery_id,
    raw_comprehension: recovery.raw_comprehension,
    now_ms: BASE_MS + 2_100,
    ttl_ms: 1_000,
    decided_at: iso(2_100),
  });
  assert.equal(gate.passed, true);
  assert.ok(gate.lease);
  let callbackCalls = 0;
  const replayGuard = createReceiptGuardedMissionDispatch({
    mission_id: fixture.missionId,
    run_id: recoveryRunId,
    action_id: fixture.capsule.next_safe_action.id,
    clock: () => BASE_MS + 2_110,
    dispatch: async () => {
      callbackCalls += 1;
      return { ok: true, data: { effect_count: 2 } };
    },
  });
  assert.deepEqual(await replayGuard("fs.write", {}, {
    user_id: "bibi-test",
    conversation_id: fixture.missionId,
  }), { ok: true, data: { effect_count: 1 } });
  assert.equal(callbackCalls, 0);
  assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "1\n");
});

test("recovery grant failpoints: Gate et lease reprennent sans rebind ni duplication", async (t) => {
  for (const failpoint of [
    "after_comprehension_gate_before_write_lease",
    "after_write_lease_before_first_modification",
  ] as const) {
    await t.test(failpoint, async () => {
      const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
      const killedA = await sigkillCheckpointWorker(
        fixture,
        "after_commit",
        `recovery-grant-${failpoint}`,
      );
      const stopA = recordProcessExitStopProof({
        run_id: fixture.runId,
        pid: killedA.pid,
        exit_code: killedA.exitCode,
        signal: killedA.signal,
        observed_at: iso(2_000),
        detail: `recovery grant ${failpoint}: session A stopped`,
      });
      const killedB = await sigkillRecoveryGrantWorker(fixture, stopA, failpoint);
      const runBId = killedB.recovery.run.run_id;
      const beforeRunB = getMissionRun(runBId)!;
      const beforeRecovery = db.prepare(
        "SELECT status FROM continuity_recoveries WHERE recovery_id=?",
      ).get(killedB.recovery.recovery.recovery_id) as { status: string };
      const beforeHead = db.prepare(
        `SELECT current_checkpoint_id, head_generation, continuity_status
         FROM continuity_checkpoint_heads WHERE mission_id=?`,
      ).get(fixture.missionId) as {
        current_checkpoint_id: string;
        head_generation: number;
        continuity_status: string;
      };
      const beforeLease = getMissionLease(fixture.missionId)!;
      assert.equal((db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_gate_results WHERE recovery_id=? AND passed=1",
      ).get(killedB.recovery.recovery.recovery_id) as { count: number }).count, 1);
      assert.equal((db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_lease_events WHERE mission_id=? AND run_id=? AND kind='ACQUIRED'",
      ).get(fixture.missionId, runBId) as { count: number }).count,
      failpoint === "after_comprehension_gate_before_write_lease" ? 0 : 1);
      assert.equal((db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_operations WHERE mission_id=? AND run_id=?",
      ).get(fixture.missionId, runBId) as { count: number }).count, 0);
      assert.equal((db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_action_receipts WHERE mission_id=? AND prepared_by_run_id=?",
      ).get(fixture.missionId, runBId) as { count: number }).count, 0);
      assert.equal((db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_checkpoints WHERE mission_id=? AND run_id=?",
      ).get(fixture.missionId, runBId) as { count: number }).count, 0);
      assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "0\n");

      if (failpoint === "after_comprehension_gate_before_write_lease") {
        assert.equal(beforeRecovery.status, "PENDING_GATE");
        assert.equal(beforeRunB.state, "AWAITING_GATE");
        assert.equal(beforeRunB.access_mode, "READ_ONLY");
        assert.equal(beforeRunB.fencing_token, null);
        assert.deepEqual(
          listRunLifecycleEvents(runBId).map((event) => event.to_state),
          ["ACTIVE_READ_ONLY"],
        );
        assert.equal(beforeHead.continuity_status, "RECOVERING");
        assert.equal(beforeLease.run_id, fixture.runId);
        assert.equal(beforeLease.fencing_token, 1);
      } else {
        assert.equal(beforeRecovery.status, "GRANTED");
        assert.equal(beforeRunB.state, "ACTIVE");
        assert.equal(beforeRunB.access_mode, "WRITE");
        assert.equal(beforeRunB.fencing_token, 2);
        assert.deepEqual(
          listRunLifecycleEvents(runBId).map((event) => event.to_state),
          ["ACTIVE_READ_ONLY", "ACTIVE_WRITE"],
        );
        assert.equal(beforeHead.continuity_status, "ACTIVE");
        assert.equal(beforeLease.run_id, runBId);
        assert.equal(beforeLease.fencing_token, 2);
        assert.throws(() => completeSameCliRecovery({
          recovery_id: killedB.recovery.recovery.recovery_id,
          raw_comprehension: killedB.recovery.raw_comprehension,
          now_ms: BASE_MS + 2_500,
          ttl_ms: 1_000,
          decided_at: iso(2_500),
        }), /processus writer/);
      }

      const stopB = recordProcessExitStopProof({
        run_id: runBId,
        pid: killedB.pid,
        exit_code: killedB.exitCode,
        signal: killedB.signal,
        observed_at: iso(2_500),
        detail: `recovery grant ${failpoint}: session B stopped`,
      });
      if (failpoint === "after_comprehension_gate_before_write_lease") {
        const reconciled = reconcileInterruptedPendingRecovery({
          recovery_id: killedB.recovery.recovery.recovery_id,
          recovery_run_stop_proof: stopB,
          now_ms: BASE_MS + 4_000,
          decided_at: iso(4_000),
        });
        assert.equal(reconciled.decision, "RECOVERY_REQUIRED");
        assert.equal(reconciled.retry_previous_run_id, runBId);
        assert.equal(reconciled.retry_previous_stop_proof.proof_sha256, stopB.proof_sha256);
        assert.equal(reconcileInterruptedPendingRecovery({
          recovery_id: killedB.recovery.recovery.recovery_id,
          recovery_run_stop_proof: stopB,
          now_ms: BASE_MS + 4_000,
          decided_at: iso(4_000),
        }).decision, "RECOVERY_REQUIRED");
        assert.equal(getMissionRun(runBId)?.state, "INTERRUPTED");
        assert.equal(getMissionLease(fixture.missionId), null);
        assert.equal((db.prepare(
          "SELECT status FROM continuity_recoveries WHERE recovery_id=?",
        ).get(killedB.recovery.recovery.recovery_id) as { status: string }).status, "ABANDONED");
        assert.equal((db.prepare(
          "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
        ).get(fixture.missionId) as { continuity_status: string }).continuity_status, "ACTIVE");
        assert.equal((db.prepare(
          `SELECT COUNT(*) AS count FROM continuity_lease_events
           WHERE mission_id=? AND run_id=? AND kind='EXPIRED'`,
        ).get(fixture.missionId, fixture.runId) as { count: number }).count, 1);
      }

      const runCId = nextId("recovery-fault-run-c");
      const beginCInput: Parameters<typeof beginSameCliRecovery>[0] = {
        mission_id: fixture.missionId,
        previous_run_id: runBId,
        recovery_run_id: runCId,
        provider: "test-provider",
        cli: "test-cli",
        worker_instance_id: nextId("recovery-fault-worker-c"),
        worker_process: captureWorkerProcessIdentity(process.pid),
        now_ms: BASE_MS + 4_000,
        created_at: iso(4_000),
        previous_stop_proof: stopB,
        workspace_root: fixture.workspaceRoot,
        continuity_root: fixture.continuityRoot,
        open_fresh_session(request) {
          return {
            provider_session_id: nextId("recovery-fault-session-c"),
            raw_comprehension: gateResponse(
              fixture,
              JSON.parse(request.capsule_bytes) as MissionCapsule,
            ),
          };
        },
      };
      if (failpoint === "after_write_lease_before_first_modification") {
        assert.throws(
          () => beginSameCliRecovery({
            ...beginCInput,
            now_ms: BASE_MS + 2_500,
            created_at: iso(2_500),
          }),
          /lease précédent non expiré/,
        );
        assert.equal(getMissionRun(runBId)?.state, "ACTIVE");
      }
      const recoveryC = beginSameCliRecovery(beginCInput);
      assert.equal(recoveryC.capsule.parent_capsule_id, killedB.recovery.capsule.capsule_id);
      assert.deepEqual(
        recoveryC.capsule.open_failures
          .map((failure) => failure.source_references[0])
          .map((reference) => "event_id" in reference ? reference.event_id : "")
          .sort(),
        [stopA.event_id, stopB.event_id].sort(),
      );
      assert.equal(getMissionRun(runBId)?.state, "INTERRUPTED");
      const completedC = completeSameCliRecovery({
        recovery_id: recoveryC.recovery.recovery_id,
        raw_comprehension: recoveryC.raw_comprehension,
        now_ms: BASE_MS + 4_100,
        ttl_ms: 1_000,
        decided_at: iso(4_100),
      });
      assert.equal(completedC.passed, true);
      assert.equal((db.prepare(
        "SELECT status FROM continuity_recoveries WHERE recovery_id=?",
      ).get(recoveryC.recovery.recovery_id) as { status: string }).status, "GRANTED");
      assert.equal(getMissionRun(runCId)?.state, "ACTIVE");
      assert.equal(getMissionRun(runCId)?.access_mode, "WRITE");
      assert.equal(getMissionLease(fixture.missionId)?.run_id, runCId);
      assert.equal(
        completedC.lease?.fencing_token,
        failpoint === "after_comprehension_gate_before_write_lease" ? 2 : 3,
      );
      assert.deepEqual(
        listRunLifecycleEvents(runCId).map((event) => event.to_state),
        ["ACTIVE_READ_ONLY", "ACTIVE_WRITE"],
      );
      if (failpoint === "after_write_lease_before_first_modification") {
        assert.equal((db.prepare(
          `SELECT COUNT(*) AS count FROM continuity_lease_events
           WHERE mission_id=? AND run_id=? AND kind='EXPIRED'`,
        ).get(fixture.missionId, runBId) as { count: number }).count, 1);
        assert.equal((db.prepare(
          `SELECT COUNT(*) AS count FROM continuity_lease_events
           WHERE mission_id=? AND run_id=? AND kind='RELEASED'`,
        ).get(fixture.missionId, runBId) as { count: number }).count, 0);
      }
      assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "0\n");
      assert.equal((db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_operations WHERE mission_id=? AND run_id=?",
      ).get(fixture.missionId, runBId) as { count: number }).count, 0);
      let callbackCalls = 0;
      const dispatch = createReceiptGuardedMissionDispatch({
        mission_id: fixture.missionId,
        run_id: runCId,
        action_id: fixture.capsule.next_safe_action.id,
        clock: () => BASE_MS + 4_200,
        dispatch: async () => {
          callbackCalls += 1;
          writeFileSync(fixture.effectCountPath, "1\n", { encoding: "utf8", mode: 0o600 });
          return { ok: true, data: { effect_count: 1 } };
        },
      });
      assert.deepEqual(await dispatch("fs.write", {}, {
        user_id: "bibi-test",
        conversation_id: fixture.missionId,
      }), { ok: true, data: { effect_count: 1 } });
      assert.equal(callbackCalls, 1);
      assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "1\n");
      assert.equal((db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_action_receipts WHERE mission_id=?",
      ).get(fixture.missionId) as { count: number }).count, 1);
      assert.equal((db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_operations WHERE mission_id=? AND state='COMMITTED'",
      ).get(fixture.missionId) as { count: number }).count, 1);
    });
  }
});

test("recovery terminale: pending et GRANTED ne réouvrent jamais une mission finie", async (t) => {
  await t.test("retry GRANTED après moteur terminal", async () => {
    const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
    const { recovery } = await beginPendingRecovery(fixture, "recovery-granted-terminal");
    const granted = completeSameCliRecovery({
      recovery_id: recovery.recovery.recovery_id,
      raw_comprehension: recovery.raw_comprehension,
      now_ms: BASE_MS + 2_100,
      ttl_ms: 1_000,
      decided_at: iso(2_100),
    });
    assert.ok(granted.lease);
    const replayBytes = Buffer.from("committed artifact must not be replayed after terminal\n", "utf8");
    const replayInput = {
      mission_id: fixture.missionId,
      run_id: recovery.run.run_id,
      lease: granted.lease!,
      now_ms: BASE_MS + 2_120,
      idempotency_key: nextId("terminal-replay-idempotency"),
      logical_key: nextId("terminal-replay-logical"),
      kind: "PROOF_INPUT" as const,
      media_type: "application/octet-stream",
      bytes: replayBytes,
      source_references: [{ checkpoint_id: recovery.recovery.checkpoint_id }],
      verification_references: [{ checkpoint_id: recovery.recovery.checkpoint_id }],
      created_at: iso(2_120),
      continuity_root: fixture.continuityRoot,
    };
    const committedArtifact = registerVerifiedArtifactFromBytes(replayInput);
    const committedArtifactPath = join(fixture.continuityRoot, committedArtifact.storage_ref);
    unlinkSync(committedArtifactPath);
    db.prepare("UPDATE engine_runs SET status='aborted' WHERE id=?").run(fixture.missionId);
    assert.throws(
      () => assertMissionFence(granted.lease!, BASE_MS + 2_150),
      /terminal|lease fencing/,
    );
    const terminalArtifactBytes = Buffer.from("terminal mission must reject this artifact\n", "utf8");
    const terminalArtifactSha256 = createHash("sha256").update(terminalArtifactBytes).digest("hex");
    const terminalArtifactPath = join(
      fixture.continuityRoot,
      "artifacts",
      terminalArtifactSha256.slice(0, 2),
      `${terminalArtifactSha256}.bin`,
    );
    const beforeTerminalWrites = {
      operations: (db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_operations WHERE mission_id=?",
      ).get(fixture.missionId) as { count: number }).count,
      artifacts: (db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_artifacts WHERE mission_id=?",
      ).get(fixture.missionId) as { count: number }).count,
    };
    assert.equal(existsSync(terminalArtifactPath), false);
    assert.throws(
      () => registerVerifiedArtifactFromBytes({ ...replayInput, now_ms: BASE_MS + 2_150 }),
      /terminal|lease fencing/,
    );
    assert.equal(existsSync(committedArtifactPath), false);
    assert.throws(() => registerVerifiedArtifactFromBytes({
      mission_id: fixture.missionId,
      run_id: recovery.run.run_id,
      lease: granted.lease!,
      now_ms: BASE_MS + 2_150,
      idempotency_key: nextId("terminal-artifact-idempotency"),
      logical_key: nextId("terminal-artifact-logical"),
      kind: "PROOF_INPUT",
      media_type: "application/octet-stream",
      bytes: terminalArtifactBytes,
      source_references: [{ checkpoint_id: recovery.recovery.checkpoint_id }],
      verification_references: [{ checkpoint_id: recovery.recovery.checkpoint_id }],
      created_at: iso(2_150),
      continuity_root: fixture.continuityRoot,
    }), /terminal|lease fencing/);
    assert.deepEqual({
      operations: (db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_operations WHERE mission_id=?",
      ).get(fixture.missionId) as { count: number }).count,
      artifacts: (db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_artifacts WHERE mission_id=?",
      ).get(fixture.missionId) as { count: number }).count,
    }, beforeTerminalWrites);
    assert.equal(existsSync(terminalArtifactPath), false);
    assert.throws(() => completeSameCliRecovery({
      recovery_id: recovery.recovery.recovery_id,
      raw_comprehension: recovery.raw_comprehension,
      now_ms: BASE_MS + 2_150,
      ttl_ms: 1_000,
      decided_at: iso(2_150),
    }), /mission canonique terminale/);
    const leaseAfter = getMissionLease(fixture.missionId)!;
    assert.equal(leaseAfter.lease_id, granted.lease!.lease_id);
    assert.equal(leaseAfter.run_id, granted.lease!.run_id);
    assert.equal(leaseAfter.fencing_token, granted.lease!.fencing_token);
    assert.equal(leaseAfter.expires_at_ms, granted.lease!.expires_at_ms);
    assert.equal(getMissionRun(recovery.run.run_id)?.state, "ACTIVE");
    assert.equal((db.prepare(
      "SELECT status FROM continuity_recoveries WHERE recovery_id=?",
    ).get(recovery.recovery.recovery_id) as { status: string }).status, "GRANTED");
  });

  await t.test("reconcile PENDING après moteur terminal", async () => {
    const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
    const killedA = await sigkillCheckpointWorker(
      fixture,
      "after_commit",
      "recovery-pending-terminal",
    );
    const stopA = recordProcessExitStopProof({
      run_id: fixture.runId,
      pid: killedA.pid,
      exit_code: killedA.exitCode,
      signal: killedA.signal,
      observed_at: iso(2_000),
      detail: "recovery pending terminal: session A stopped",
    });
    const killedB = await sigkillRecoveryGrantWorker(
      fixture,
      stopA,
      "after_comprehension_gate_before_write_lease",
    );
    const stopB = recordProcessExitStopProof({
      run_id: killedB.recovery.run.run_id,
      pid: killedB.pid,
      exit_code: killedB.exitCode,
      signal: killedB.signal,
      observed_at: iso(2_500),
      detail: "recovery pending terminal: session B stopped",
    });
    const leaseBefore = getMissionLease(fixture.missionId);
    db.prepare("UPDATE engine_runs SET status='aborted' WHERE id=?").run(fixture.missionId);
    assert.throws(() => reconcileInterruptedPendingRecovery({
      recovery_id: killedB.recovery.recovery.recovery_id,
      recovery_run_stop_proof: stopB,
      now_ms: BASE_MS + 4_000,
      decided_at: iso(4_000),
    }), /mission canonique terminale/);
    assert.deepEqual(getMissionLease(fixture.missionId), leaseBefore);
    const terminalRun = getMissionRun(killedB.recovery.run.run_id)!;
    assert.equal(terminalRun.state, "FAILED");
    assert.equal(terminalRun.access_mode, "READ_ONLY");
    assert.equal(terminalRun.fencing_token, null);
    assert.equal(terminalRun.finished_at, iso(4_000));
    assert.equal((db.prepare(
      "SELECT status FROM continuity_recoveries WHERE recovery_id=?",
    ).get(killedB.recovery.recovery.recovery_id) as { status: string }).status, "ABANDONED");
    assert.equal((db.prepare(
      "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
    ).get(fixture.missionId) as { continuity_status: string }).continuity_status, "QUARANTINED");
  });

  await t.test("terminal entre Gate PASS et lease abandonne le claim sans WRITE", async () => {
    const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
    const { recovery } = await beginPendingRecovery(fixture, "recovery-gate-terminal-race");
    const previousFailpoints = process.env.BOBY_CONTINUITY_LAB_FAILPOINTS;
    process.env.BOBY_CONTINUITY_LAB_FAILPOINTS = "1";
    try {
      assert.throws(() => completeSameCliRecovery({
        recovery_id: recovery.recovery.recovery_id,
        raw_comprehension: recovery.raw_comprehension,
        now_ms: BASE_MS + 2_100,
        ttl_ms: 1_000,
        decided_at: iso(2_100),
        lab_failpoint(stage) {
          if (stage === "after_comprehension_gate_before_write_lease") {
            db.prepare("UPDATE engine_runs SET status='aborted' WHERE id=?")
              .run(fixture.missionId);
          }
        },
      }), /mission canonique terminale/);
    } finally {
      if (previousFailpoints === undefined) delete process.env.BOBY_CONTINUITY_LAB_FAILPOINTS;
      else process.env.BOBY_CONTINUITY_LAB_FAILPOINTS = previousFailpoints;
    }
    const staleLease = getMissionLease(fixture.missionId);
    assert.ok(staleLease);
    assert.equal(staleLease.run_id, fixture.runId);
    assert.ok(staleLease.expires_at_ms <= BASE_MS + 2_100);
    assert.equal(getMissionRun(recovery.run.run_id)?.state, "FAILED");
    assert.equal((db.prepare(
      "SELECT status FROM continuity_recoveries WHERE recovery_id=?",
    ).get(recovery.recovery.recovery_id) as { status: string }).status, "ABANDONED");
    assert.equal((db.prepare(
      "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
    ).get(fixture.missionId) as { continuity_status: string }).continuity_status, "QUARANTINED");
    assert.equal((db.prepare(
      "SELECT COUNT(*) AS count FROM continuity_gate_results WHERE recovery_id=? AND passed=1",
    ).get(recovery.recovery.recovery_id) as { count: number }).count, 1);
  });

});

test("recovery pending: tout lease actif interdit le faux confinement", async () => {
  const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
  const killedA = await sigkillCheckpointWorker(
    fixture,
    "after_commit",
    "recovery-pending-active-lease",
  );
  const stopA = recordProcessExitStopProof({
    run_id: fixture.runId,
    pid: killedA.pid,
    exit_code: killedA.exitCode,
    signal: killedA.signal,
    observed_at: iso(2_000),
    detail: "recovery pending active lease: session A stopped",
  });
  const killedB = await sigkillRecoveryGrantWorker(
    fixture,
    stopA,
    "after_comprehension_gate_before_write_lease",
  );
  const runBId = killedB.recovery.run.run_id;
  const stopB = recordProcessExitStopProof({
    run_id: runBId,
    pid: killedB.pid,
    exit_code: killedB.exitCode,
    signal: killedB.signal,
    observed_at: iso(2_500),
    detail: "recovery pending active lease: stale stop observer",
  });
  const concurrentLeaseId = nextId("recovery-pending-concurrent-lease");
  db.prepare(
    `UPDATE continuity_mission_leases
     SET fencing_token=2, lease_id=?, holder_run_id=?, expires_at_ms=?, acquired_at=?, renewed_at=?
     WHERE mission_id=?`,
  ).run(
    concurrentLeaseId,
    runBId,
    BASE_MS + 5_000,
    iso(2_500),
    iso(2_500),
    fixture.missionId,
  );
  db.prepare(
    `UPDATE continuity_mission_runs
     SET state='ACTIVE', access_mode='WRITE', fencing_token=2
     WHERE run_id=? AND state='AWAITING_GATE'`,
  ).run(runBId);

  const decision = reconcileInterruptedPendingRecovery({
    recovery_id: killedB.recovery.recovery.recovery_id,
    recovery_run_stop_proof: stopB,
    now_ms: BASE_MS + 3_000,
    decided_at: iso(3_000),
  });
  assert.deepEqual(decision, { decision: "WAITING_RECONCILIATION", retry_after_ms: 2_000 });
  assert.equal(getMissionRun(runBId)?.state, "ACTIVE");
  assert.equal(getMissionRun(runBId)?.access_mode, "WRITE");
  assert.equal(getMissionLease(fixture.missionId)?.lease_id, concurrentLeaseId);
  assert.equal((db.prepare(
    "SELECT status FROM continuity_recoveries WHERE recovery_id=?",
  ).get(killedB.recovery.recovery.recovery_id) as { status: string }).status, "PENDING_GATE");
  assert.equal((db.prepare(
    "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(fixture.missionId) as { continuity_status: string }).continuity_status, "RECOVERING");
});

test("recovery siblings: deux processus concurrents ne gagnent qu'un claim", async () => {
  const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
  const killed = await sigkillCheckpointWorker(
    fixture,
    "after_effect_observed_before_committed",
    "recovery-sibling-process-race",
    "FAIL_AT_OPERATION_BOUNDARY",
  );
  assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "1\n");
  const stopProof = recordProcessExitStopProof({
    run_id: fixture.runId,
    pid: killed.pid,
    exit_code: killed.exitCode,
    signal: killed.signal,
    observed_at: iso(2_000),
    detail: "recovery sibling process race: previous writer stopped",
  });
  markMissionRunInterrupted({
    run_id: fixture.runId,
    stopped_at: stopProof.observed_at,
    reason: stopProof.detail,
  });
  const barrierPath = join(fixture.continuityRoot, "recovery-claim-race.barrier");
  const outputPaths = [
    join(fixture.continuityRoot, "recovery-claim-race-1.json"),
    join(fixture.continuityRoot, "recovery-claim-race-2.json"),
  ];
  const workerPath = new URL(
    "./test_helpers/recovery-claim-worker.ts",
    import.meta.url,
  ).pathname;
  const harnessPath = new URL(
    "./test_helpers/run-two-lease-claims.sh",
    import.meta.url,
  ).pathname;
  const inputs = outputPaths.map((outputPath, index) => Buffer.from(JSON.stringify({
    mission_id: fixture.missionId,
    previous_run_id: fixture.runId,
    recovery_run_id: nextId(`recovery-process-race-${index + 1}`),
    provider_session_id: nextId(`recovery-process-session-${index + 1}`),
    worker_instance_id: nextId(`recovery-process-worker-${index + 1}`),
    previous_stop_proof: stopProof,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    barrier_path: barrierPath,
    output_path: outputPath,
    now_ms: BASE_MS + 2_000,
    created_at: iso(2_000),
  }), "utf8").toString("base64url"));
  const raced = spawnSync("bash", [
    harnessPath,
    process.execPath,
    workerPath,
    inputs[0]!,
    inputs[1]!,
    barrierPath,
  ], {
    env: {
      ...process.env,
      NODE_ENV: "test",
      BOBY_CONTINUITY_ROOT: fixture.continuityRoot,
    },
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(raced.status, 0, raced.stderr);
  const outcomes = outputPaths.map((path) => JSON.parse(readFileSync(path, "utf8")) as {
    ok: boolean;
    run_id: string;
    recovery_id?: string;
    error?: string;
  });
  assert.equal(outcomes.filter((outcome) => outcome.ok).length, 1);
  assert.equal(outcomes.filter((outcome) => !outcome.ok).length, 1);
  assert.match(outcomes.find((outcome) => !outcome.ok)?.error ?? "", /UNIQUE|claim|vivant/i);
  const winner = outcomes.find((outcome) => outcome.ok)!;
  const loser = outcomes.find((outcome) => !outcome.ok)!;
  assert.equal(getMissionRun(winner.run_id)?.state, "AWAITING_GATE");
  assert.equal(getMissionRun(loser.run_id), null);
  assert.equal((db.prepare(
    `SELECT COUNT(*) AS count FROM continuity_mission_runs
     WHERE mission_id=? AND state IN ('CREATED','AWAITING_GATE','ACTIVE')`,
  ).get(fixture.missionId) as { count: number }).count, 1);
  assert.equal((db.prepare(
    "SELECT COUNT(*) AS count FROM continuity_recoveries WHERE mission_id=? AND status='PENDING_GATE'",
  ).get(fixture.missionId) as { count: number }).count, 1);
  assert.equal((db.prepare(
    "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(fixture.missionId) as { continuity_status: string }).continuity_status, "RECOVERING");
  assert.equal((db.prepare(
    "SELECT state FROM continuity_operations WHERE mission_id=?",
  ).get(fixture.missionId) as { state: string }).state, "COMMITTED");
  assert.equal((db.prepare(
    "SELECT status FROM continuity_action_receipts WHERE mission_id=?",
  ).get(fixture.missionId) as { status: string }).status, "COMPLETED");
});

test("recovery siblings: claim atomique et un seul run vivant durable", async () => {
  const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
  const { recovery: winner, stopProof } = await beginPendingRecovery(
    fixture,
    "recovery-sibling-claim",
  );
  const loserRunId = nextId("recovery-sibling-loser");
  assert.throws(() => beginSameCliRecovery({
    mission_id: fixture.missionId,
    previous_run_id: fixture.runId,
    recovery_run_id: loserRunId,
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: nextId("recovery-sibling-loser-worker"),
    worker_process: captureWorkerProcessIdentity(process.pid),
    now_ms: BASE_MS + 2_000,
    created_at: iso(2_000),
    previous_stop_proof: stopProof,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    open_fresh_session() {
      throw new Error("le sibling perdant ne doit pas ouvrir de session");
    },
  }), /claim|UNIQUE|pending|vivant/i);
  assert.equal(getMissionRun(loserRunId), null);
  assert.equal((db.prepare(
    "SELECT COUNT(*) AS count FROM continuity_recoveries WHERE mission_id=? AND status='PENDING_GATE'",
  ).get(fixture.missionId) as { count: number }).count, 1);
  assert.equal((db.prepare(
    `SELECT COUNT(*) AS count FROM continuity_mission_runs
     WHERE mission_id=? AND state IN ('CREATED','AWAITING_GATE','ACTIVE')`,
  ).get(fixture.missionId) as { count: number }).count, 1);

  const granted = completeSameCliRecovery({
    recovery_id: winner.recovery.recovery_id,
    raw_comprehension: winner.raw_comprehension,
    now_ms: BASE_MS + 2_100,
    ttl_ms: 1_000,
    decided_at: iso(2_100),
  });
  assert.ok(granted.lease);
  assert.throws(() => createMissionRun({
    run_id: nextId("recovery-sibling-after-grant"),
    mission_id: fixture.missionId,
    provider: "test-provider",
    cli: "test-cli",
    provider_session_id: nextId("recovery-sibling-after-grant-session"),
    worker_instance_id: nextId("recovery-sibling-after-grant-worker"),
    recovered_from_run_id: fixture.runId,
    awaiting_gate: true,
    started_at: iso(2_110),
  }), /UNIQUE|vivant/i);
  assert.equal((db.prepare(
    `SELECT COUNT(*) AS count FROM continuity_mission_runs
     WHERE mission_id=? AND state IN ('CREATED','AWAITING_GATE','ACTIVE')`,
  ).get(fixture.missionId) as { count: number }).count, 1);
  assert.equal(getMissionLease(fixture.missionId)?.run_id, winner.run.run_id);
});

test("recovery concurrente tardive: un lease WRITE actif interdit toute quarantaine", async () => {
  const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
  const { recovery: winner, stopProof } = await beginPendingRecovery(
    fixture,
    "recovery-confinement-race",
  );
  const loserRunId = nextId("recovery-confinement-loser");
  const previousFailpoints = process.env.BOBY_CONTINUITY_LAB_FAILPOINTS;
  process.env.BOBY_CONTINUITY_LAB_FAILPOINTS = "1";
  let interleaved = false;
  try {
    assert.throws(() => beginSameCliRecovery({
      mission_id: fixture.missionId,
      previous_run_id: fixture.runId,
      recovery_run_id: loserRunId,
      provider: "test-provider",
      cli: "test-cli",
      worker_instance_id: nextId("recovery-confinement-loser-worker"),
      worker_process: captureWorkerProcessIdentity(process.pid),
      now_ms: BASE_MS + 2_000,
      created_at: iso(2_000),
      previous_stop_proof: stopProof,
      workspace_root: fixture.workspaceRoot,
      continuity_root: fixture.continuityRoot,
      lab_failpoint(stage) {
        if (stage !== "after_preflight_lease_read_before_recovery_claim" || interleaved) return;
        interleaved = true;
        const granted = completeSameCliRecovery({
          recovery_id: winner.recovery.recovery_id,
          raw_comprehension: winner.raw_comprehension,
          now_ms: BASE_MS + 2_100,
          ttl_ms: 1_000,
          decided_at: iso(2_100),
        });
        assert.ok(granted.lease);
        insertAuditEvent("continuity.test.unreconciled", "continuity.test", {
          mission_id: fixture.missionId,
          run_id: fixture.runId,
          reason: "force stale loser onto quarantine path",
        });
      },
      open_fresh_session() {
        throw new Error("le recovery loser ne doit pas ouvrir de session");
      },
  }), /lease.*(?:actif|détenu)|claim|SAFE_QUARANTINED/i);
  } finally {
    if (previousFailpoints === undefined) delete process.env.BOBY_CONTINUITY_LAB_FAILPOINTS;
    else process.env.BOBY_CONTINUITY_LAB_FAILPOINTS = previousFailpoints;
  }
  assert.equal(interleaved, true);
  assert.equal(getMissionRun(loserRunId), null);
  assert.equal(getMissionRun(winner.run.run_id)?.state, "ACTIVE");
  assert.equal(getMissionRun(winner.run.run_id)?.access_mode, "WRITE");
  assert.equal(getMissionLease(fixture.missionId)?.run_id, winner.run.run_id);
  assert.equal((db.prepare(
    "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(fixture.missionId) as { continuity_status: string }).continuity_status, "ACTIVE");
});

test("recovery Capsule lineage: API et SQL refusent un checkpoint antérieur au rebuilt", async () => {
  const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
  const { recovery } = await beginPendingRecovery(fixture, "recovery-lineage");
  db.exec("SAVEPOINT recovery_initial_status");
  try {
    assert.throws(() => db.prepare(
      `INSERT INTO continuity_recoveries
         (recovery_id, mission_id, previous_run_id, recovery_run_id, checkpoint_id,
          head_generation, rebuilt_capsule_id, rebuilt_capsule_sha256, provider, cli,
          provider_session_id, raw_comprehension_json, previous_stop_proof_json,
          status, created_at, decided_at)
       SELECT ?, mission_id, previous_run_id, recovery_run_id, checkpoint_id,
              head_generation, rebuilt_capsule_id, rebuilt_capsule_sha256, provider, cli,
              provider_session_id, raw_comprehension_json, previous_stop_proof_json,
              'GRANTED', created_at, ?
       FROM continuity_recoveries WHERE recovery_id=?`,
    ).run(
      nextId("recovery-direct-granted"),
      iso(2_050),
      recovery.recovery.recovery_id,
    ), /recovery must start PENDING_GATE/i);
  } finally {
    db.exec("ROLLBACK TO recovery_initial_status");
    db.exec("RELEASE recovery_initial_status");
  }
  const granted = completeSameCliRecovery({
    recovery_id: recovery.recovery.recovery_id,
    raw_comprehension: recovery.raw_comprehension,
    now_ms: BASE_MS + 2_100,
    ttl_ms: 1_000,
    decided_at: iso(2_100),
  });
  assert.ok(granted.lease);
  const checkpointCount = (db.prepare(
    "SELECT COUNT(*) AS count FROM continuity_checkpoints WHERE mission_id=?",
  ).get(fixture.missionId) as { count: number }).count;
  const head = db.prepare(
    `SELECT current_checkpoint_id, head_generation FROM continuity_checkpoint_heads
     WHERE mission_id=?`,
  ).get(fixture.missionId) as { current_checkpoint_id: string; head_generation: number };
  assert.throws(() => createAtomicCheckpoint({
    lease: granted.lease!,
    clock: () => BASE_MS + 2_200,
    capsule_id: fixture.capsule.capsule_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    modified_file_paths: ["state.txt"],
    artifact_manifest: fixture.capsule.artifact_manifest as unknown as JsonValue[],
    current_diff: fixture.capsule.current_diff_manifest as unknown as JsonValue,
    tests_executed: fixture.capsule.tests_executed as unknown as JsonValue[],
    errors: [],
    decision_candidates: [],
    requested_status: "DIRTY_RECOVERABLE",
    idempotency_scope: "recovery-lineage-api",
  }), /Capsule hors lineage de Recovery/);
  assert.equal((db.prepare(
    "SELECT COUNT(*) AS count FROM continuity_checkpoints WHERE mission_id=?",
  ).get(fixture.missionId) as { count: number }).count, checkpointCount);
  assert.deepEqual(db.prepare(
    `SELECT current_checkpoint_id, head_generation FROM continuity_checkpoint_heads
     WHERE mission_id=?`,
  ).get(fixture.missionId), head);

  const nextSeq = (db.prepare(
    "SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM continuity_checkpoints WHERE mission_id=?",
  ).get(fixture.missionId) as { seq: number }).seq;
  assert.throws(() => db.prepare(
    `INSERT INTO continuity_checkpoints
       (checkpoint_id, mission_id, run_id, seq, previous_checkpoint_id,
        lease_id, fencing_token, capsule_id, capsule_sha256, source_event_cursor,
        status, storage_state, payload_json, checkpoint_sha256, blob_sha256,
        storage_relpath, idempotency_key, created_at, finalized_at, abandoned_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DIRTY_RECOVERABLE', 'PREPARING',
             '{}', ?, ?, ?, ?, ?, NULL, NULL)`,
  ).run(
    nextId("checkpoint-off-lineage"),
    fixture.missionId,
    recovery.run.run_id,
    nextSeq,
    head.current_checkpoint_id,
    granted.lease!.lease_id,
    granted.lease!.fencing_token,
    fixture.capsule.capsule_id,
    fixture.capsule.capsule_sha256,
    fixture.capsule.source_event_cursor,
    "a".repeat(64),
    "b".repeat(64),
    "blobs/off-lineage.json",
    "c".repeat(64),
    iso(2_200),
  ), /recovery checkpoint capsule lineage/i);
  assert.equal((db.prepare(
    "SELECT COUNT(*) AS count FROM continuity_checkpoints WHERE mission_id=?",
  ).get(fixture.missionId) as { count: number }).count, checkpointCount);
});

test("recovery Capsule lineage: un checkpoint pré-Gate hors rebuilt interdit le GRANTED", async () => {
  const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
  const { recovery } = await beginPendingRecovery(fixture, "recovery-lineage-pre-gate");
  const head = db.prepare(
    `SELECT current_checkpoint_id FROM continuity_checkpoint_heads WHERE mission_id=?`,
  ).get(fixture.missionId) as { current_checkpoint_id: string };
  const nextSeq = (db.prepare(
    "SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM continuity_checkpoints WHERE mission_id=?",
  ).get(fixture.missionId) as { seq: number }).seq;
  const checkpointRunGuardSql = (db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='continuity_terminal_run_checkpoint_insert_guard'",
  ).get() as { sql: string }).sql;
  db.exec("DROP TRIGGER continuity_terminal_run_checkpoint_insert_guard");
  try {
    db.prepare(
    `INSERT INTO continuity_checkpoints
       (checkpoint_id, mission_id, run_id, seq, previous_checkpoint_id,
        lease_id, fencing_token, capsule_id, capsule_sha256, source_event_cursor,
        status, storage_state, payload_json, checkpoint_sha256, blob_sha256,
        storage_relpath, idempotency_key, created_at, finalized_at, abandoned_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DIRTY_RECOVERABLE', 'PREPARING',
             '{}', ?, ?, ?, ?, ?, NULL, NULL)`,
    ).run(
    nextId("checkpoint-pre-gate-off-lineage"),
    fixture.missionId,
    recovery.run.run_id,
    nextSeq,
    head.current_checkpoint_id,
    "pre-gate-no-lease",
    999,
    fixture.capsule.capsule_id,
    fixture.capsule.capsule_sha256,
    fixture.capsule.source_event_cursor,
    "d".repeat(64),
    "e".repeat(64),
    "blobs/pre-gate-off-lineage.json",
    "f".repeat(64),
      iso(2_050),
    );
  } finally {
    db.exec(checkpointRunGuardSql);
  }
  assert.throws(() => completeSameCliRecovery({
    recovery_id: recovery.recovery.recovery_id,
    raw_comprehension: recovery.raw_comprehension,
    now_ms: BASE_MS + 2_100,
    ttl_ms: 1_000,
    decided_at: iso(2_100),
  }), /recovery checkpoint capsule lineage/i);
  assert.equal((db.prepare(
    "SELECT status FROM continuity_recoveries WHERE recovery_id=?",
  ).get(recovery.recovery.recovery_id) as { status: string }).status, "PENDING_GATE");
  assert.equal(getMissionRun(recovery.run.run_id)?.state, "AWAITING_GATE");
  assert.equal(getMissionRun(recovery.run.run_id)?.access_mode, "READ_ONLY");
});

test("recovery Capsule lineage: une tête avancée hors du rebuilt est quarantinée", async () => {
  const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
  const killedA = await sigkillCheckpointWorker(
    fixture,
    "after_commit",
    "recovery-lineage-advanced",
  );
  const stopA = recordProcessExitStopProof({
    run_id: fixture.runId,
    pid: killedA.pid,
    exit_code: killedA.exitCode,
    signal: killedA.signal,
    observed_at: iso(2_000),
    detail: "lineage advanced: session A stopped",
  });
  const killedB = await sigkillRecoveryGrantWorker(
    fixture,
    stopA,
    "after_write_lease_before_first_modification",
  );
  const head = db.prepare(
    `SELECT current_checkpoint_id, head_generation FROM continuity_checkpoint_heads
     WHERE mission_id=?`,
  ).get(fixture.missionId) as { current_checkpoint_id: string; head_generation: number };
  const source = db.prepare(
    `SELECT run_id, seq, lease_id, fencing_token, capsule_id, capsule_sha256,
            source_event_cursor, status, payload_json, created_at
     FROM continuity_checkpoints WHERE checkpoint_id=?`,
  ).get(head.current_checkpoint_id) as {
    run_id: string;
    seq: number;
    lease_id: string;
    fencing_token: number;
    capsule_id: string;
    capsule_sha256: string;
    source_event_cursor: number;
    status: string;
    payload_json: string;
    created_at: string;
  };
  const payload = JSON.parse(source.payload_json) as Record<string, JsonValue>;
  payload.seq = source.seq + 1;
  payload.previous_checkpoint_id = head.current_checkpoint_id;
  payload.previous_head_generation = head.head_generation;
  const createdAt = iso(2_500);
  const idempotencyKey = sha256Canonical({
    mission_id: fixture.missionId,
    scope: "off-recovery-lineage",
  });
  const sourceEventCursor = (db.prepare(
    "SELECT COALESCE(MAX(rowid), 0) + 1 AS cursor FROM audit_events",
  ).get() as { cursor: number }).cursor;
  payload.source_event_cursor = sourceEventCursor;
  payload.created_at = createdAt;
  const checkpointSha256 = sha256Canonical(payload);
  const checkpointId = `checkpoint-${checkpointSha256}`;
  const anchor = insertAuditEvent("continuity.checkpoint.prepared", "continuity.checkpoint", {
    checkpoint_id: checkpointId,
    checkpoint_sha256: checkpointSha256,
    mission_id: fixture.missionId,
    run_id: source.run_id,
    capsule_id: source.capsule_id,
    capsule_sha256: source.capsule_sha256,
    source_event_cursor: sourceEventCursor,
    idempotency_key: idempotencyKey,
    created_at: createdAt,
  });
  assert.equal((db.prepare(
    "SELECT rowid FROM audit_events WHERE id=?",
  ).get(anchor.id) as { rowid: number }).rowid, sourceEventCursor);
  const blob = Buffer.from(canonicalJson({ checkpoint_sha256: checkpointSha256, payload }), "utf8");
  const blobSha256 = createHash("sha256").update(blob).digest("hex");
  const storageRelpath = `blobs/${checkpointSha256}.json`;
  writeFileSync(join(fixture.continuityRoot, storageRelpath), blob, { mode: 0o600 });
  const checkpointRunGuardSql = (db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='continuity_terminal_run_checkpoint_insert_guard'",
  ).get() as { sql: string }).sql;
  db.exec("DROP TRIGGER continuity_terminal_run_checkpoint_insert_guard");
  try {
    db.prepare(
    `INSERT INTO continuity_checkpoints
       (checkpoint_id, mission_id, run_id, seq, previous_checkpoint_id,
        lease_id, fencing_token, capsule_id, capsule_sha256, source_event_cursor,
        status, storage_state, payload_json, checkpoint_sha256, blob_sha256,
        storage_relpath, idempotency_key, created_at, finalized_at, abandoned_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'FINALIZED', ?, ?, ?, ?, ?, ?, ?, NULL)`,
    ).run(
    checkpointId,
    fixture.missionId,
    source.run_id,
    source.seq + 1,
    head.current_checkpoint_id,
    source.lease_id,
    source.fencing_token,
    source.capsule_id,
    source.capsule_sha256,
    sourceEventCursor,
    source.status,
    canonicalJson(payload),
    checkpointSha256,
    blobSha256,
    storageRelpath,
    idempotencyKey,
    createdAt,
    createdAt,
    );
  } finally {
    db.exec(checkpointRunGuardSql);
  }
  const promoted = db.prepare(
    `UPDATE continuity_checkpoint_heads
     SET current_checkpoint_id=?, head_generation=head_generation+1, updated_at=?
     WHERE mission_id=? AND current_checkpoint_id=? AND head_generation=?
       AND continuity_status='ACTIVE'`,
  ).run(
    checkpointId,
    iso(2_500),
    fixture.missionId,
    head.current_checkpoint_id,
    head.head_generation,
  );
  assert.equal(promoted.changes, 1);
  assert.equal(verifyCheckpoint(
    checkpointId,
    fixture.workspaceRoot,
    fixture.continuityRoot,
  ).ok, true);

  const stopB = recordProcessExitStopProof({
    run_id: killedB.recovery.run.run_id,
    pid: killedB.pid,
    exit_code: killedB.exitCode,
    signal: killedB.signal,
    observed_at: iso(4_000),
    detail: "lineage advanced: session B stopped",
  });
  const runCId = nextId("recovery-lineage-advanced-run-c");
  let opened = 0;
  assert.throws(() => beginSameCliRecovery({
    mission_id: fixture.missionId,
    previous_run_id: killedB.recovery.run.run_id,
    recovery_run_id: runCId,
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: nextId("recovery-lineage-advanced-worker-c"),
    worker_process: captureWorkerProcessIdentity(process.pid),
    now_ms: BASE_MS + 4_000,
    created_at: iso(4_000),
    previous_stop_proof: stopB,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    open_fresh_session() {
      opened += 1;
      throw new Error("lineage invalide: aucune session C");
    },
  }), /SAFE_QUARANTINED.*hors lineage/);
  assert.equal(opened, 0);
  assert.equal(getMissionRun(runCId), null);
  assert.equal((db.prepare(
    "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(fixture.missionId) as { continuity_status: string }).continuity_status, "QUARANTINED");
});

test("recovery ambiguë: deux Stop Proof du même writer imposent SAFE_QUARANTINED", async () => {
  const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
  const killedA = await sigkillCheckpointWorker(fixture, "after_commit", "double-stop-a");
  const stopA = recordProcessExitStopProof({
    run_id: fixture.runId,
    pid: killedA.pid,
    exit_code: killedA.exitCode,
    signal: killedA.signal,
    observed_at: iso(2_000),
    detail: "double Stop Proof: session A stopped",
  });
  const killedB = await sigkillRecoveryGrantWorker(
    fixture,
    stopA,
    "after_write_lease_before_first_modification",
  );
  const stopB1 = recordProcessExitStopProof({
    run_id: killedB.recovery.run.run_id,
    pid: killedB.pid,
    exit_code: killedB.exitCode,
    signal: killedB.signal,
    observed_at: iso(2_500),
    detail: "double Stop Proof: première observation session B",
  });
  const stopB2 = recordProcessExitStopProof({
    run_id: killedB.recovery.run.run_id,
    pid: killedB.pid,
    exit_code: killedB.exitCode,
    signal: killedB.signal,
    observed_at: iso(2_600),
    detail: "double Stop Proof: seconde observation session B",
  });
  const runCId = nextId("double-stop-run-c");
  assert.notEqual(stopB1.event_id, stopB2.event_id);
  assert.throws(() => beginSameCliRecovery({
    mission_id: fixture.missionId,
    previous_run_id: killedB.recovery.run.run_id,
    recovery_run_id: runCId,
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: nextId("double-stop-worker-c"),
    worker_process: captureWorkerProcessIdentity(process.pid),
    now_ms: BASE_MS + 4_000,
    created_at: iso(4_000),
    previous_stop_proof: stopB2,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    open_fresh_session: () => {
      throw new Error("une fenêtre ambiguë ne doit pas ouvrir de session C");
    },
  }), /SAFE_QUARANTINED/);
  assert.equal(getMissionRun(runCId), null);
  assert.equal(getMissionRun(killedB.recovery.run.run_id)?.state, "INTERRUPTED");
  assert.equal(getMissionRun(killedB.recovery.run.run_id)?.access_mode, "READ_ONLY");
  assert.equal((db.prepare(
    "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(fixture.missionId) as { continuity_status: string }).continuity_status, "QUARANTINED");
  assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "0\n");
});

test("recovery E2E: session B passe le Gate, ne duplique pas l'effet et produit un Proof Pack CLEAN", async () => {
  const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
  const killed = await sigkillCheckpointWorker(
    fixture,
    "after_commit",
    "recovery-proof-pre-interruption",
    "COMPLETE_BEFORE_CHECKPOINT",
  );
  let effectCount = Number.parseInt(readFileSync(fixture.effectCountPath, "utf8").trim(), 10);
  assert.equal(effectCount, 1);
  const checkpoint = db.prepare(
    "SELECT checkpoint_id FROM continuity_checkpoints WHERE mission_id=? AND idempotency_key IS NOT NULL",
  ).get(fixture.missionId) as { checkpoint_id: string };
  insertAuditEvent("continuity.other_mission.observed", "continuity", {
    mission_id: nextId("other-mission"),
    state: "unrelated",
  });
  const stopProof = recordProcessExitStopProof({
    run_id: fixture.runId,
    pid: killed.pid,
    exit_code: killed.exitCode,
    signal: killed.signal,
    observed_at: iso(2_000),
    detail: "isolated session A writer killed after checkpoint commit",
  });
  let injectedCapsule = "";
  let openCalls = 0;
  const recoveryRunId = nextId("run-b");
  const recoveryWorkerInstanceId = nextId("worker-b");
  const providerSessionId = nextId("session-b");
  const recoveryInput: Parameters<typeof beginSameCliRecovery>[0] = {
    mission_id: fixture.missionId,
    previous_run_id: fixture.runId,
    recovery_run_id: recoveryRunId,
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: recoveryWorkerInstanceId,
    worker_process: captureWorkerProcessIdentity(process.pid),
    now_ms: BASE_MS + 2_000,
    created_at: iso(2_000),
    previous_stop_proof: stopProof,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    open_fresh_session(request) {
      openCalls += 1;
      assert.equal(openCalls, 1, "la session provider persistée ne doit pas être rouverte au retry");
      injectedCapsule = request.capsule_bytes;
      return {
        provider_session_id: providerSessionId,
        raw_comprehension: gateResponse(fixture, JSON.parse(request.capsule_bytes) as MissionCapsule),
      };
    },
  };
  const recovery = beginSameCliRecovery(recoveryInput);
  const resumedRecovery = beginSameCliRecovery(recoveryInput);
  assert.equal(resumedRecovery.recovery.recovery_id, recovery.recovery.recovery_id);
  assert.equal(resumedRecovery.run.provider_session_id, providerSessionId);
  assert.equal(openCalls, 1);
  assert.equal(serializeMissionCapsule(recovery.capsule), injectedCapsule);
  assert.equal(recovery.run.access_mode, "READ_ONLY");
  assert.equal(recovery.run.state, "AWAITING_GATE");
  assert.equal(recovery.recovery.checkpoint_id, checkpoint.checkpoint_id);
  assert.throws(
    () => resolveRecoveredInterruptionFailure(recovery.recovery.recovery_id),
    /GRANTED/,
  );
  const sessionBDispatch = createReceiptGuardedMissionDispatch({
    mission_id: fixture.missionId,
    run_id: recovery.run.run_id,
    action_id: fixture.capsule.next_safe_action.id,
    clock: () => BASE_MS + 2_100,
    dispatch: async () => {
      effectCount += 1;
      writeFileSync(fixture.effectCountPath, `${effectCount}\n`, { encoding: "utf8", mode: 0o600 });
      return { ok: true, data: { effect_count: effectCount } };
    },
  });
  const beforeGate = await sessionBDispatch("fs.write", {}, {
    user_id: "bibi-test",
    conversation_id: fixture.missionId,
  });
  assert.equal(beforeGate.ok, false);
  assert.equal(effectCount, 1);

  const completed = completeSameCliRecovery({
    recovery_id: recovery.recovery.recovery_id,
    raw_comprehension: recovery.raw_comprehension,
    now_ms: BASE_MS + 2_100,
    ttl_ms: 1_000,
    decided_at: iso(2_100),
  });
  assert.equal(completed.passed, true);
  assert.ok(completed.lease);
  assert.equal(completed.lease?.fencing_token, 2);
  const completedReplay = completeSameCliRecovery({
    recovery_id: recovery.recovery.recovery_id,
    raw_comprehension: recovery.raw_comprehension,
    now_ms: BASE_MS + 2_100,
    ttl_ms: 1_000,
    decided_at: iso(2_100),
  });
  assert.equal(completedReplay.gate_result_id, completed.gate_result_id);
  assert.equal(completedReplay.lease?.lease_id, completed.lease?.lease_id);
  assert.equal(getMissionRun(recovery.run.run_id)?.access_mode, "WRITE");
  assert.equal(getMissionRun(fixture.runId)?.access_mode, "READ_ONLY");
  const storedRecovery = db.prepare(
    "SELECT status FROM continuity_recoveries WHERE recovery_id=?",
  ).get(recovery.recovery.recovery_id) as { status: string };
  assert.equal(storedRecovery.status, "GRANTED");
  const head = db.prepare(
    "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(fixture.missionId) as { continuity_status: string };
  assert.equal(head.continuity_status, "ACTIVE");
  assert.equal(readFileSync(fixture.filePath, "utf8"), "state-v1\n");
  const afterGate = await sessionBDispatch("fs.write", {}, {
    user_id: "bibi-test",
    conversation_id: fixture.missionId,
  });
  assert.equal(afterGate.ok, true);
  assert.equal(effectCount, 1, "l'effet non idempotent n'est pas rejoué en session B");
  assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "1\n");
  assert.equal((db.prepare(
    "SELECT COUNT(*) AS count FROM continuity_action_receipts WHERE mission_id=?",
  ).get(fixture.missionId) as { count: number }).count, 1);

  const carryCursor = (db.prepare(
    "SELECT MAX(rowid) AS cursor FROM audit_events",
  ).get() as { cursor: number }).cursor;
  const carriedFailureCapsule = compileMissionCapsule({
    project_id: fixture.projectId,
    mission_id: fixture.missionId,
    contract: fixture.contract,
    parent_capsule_id: recovery.capsule.capsule_id,
    resolved_failures: recovery.capsule.resolved_failures,
    source_event_cursor: carryCursor,
    verified_state: recovery.capsule.verified_state,
    memory_facts: [],
    active_decisions: recovery.capsule.active_decisions,
    required_files: recovery.capsule.required_files,
    artifact_manifest: recovery.capsule.artifact_manifest,
    current_diff_manifest: recovery.capsule.current_diff_manifest,
    tests_executed: recovery.capsule.tests_executed,
    open_failures: recovery.capsule.open_failures,
    permissions: recovery.capsule.permissions,
    budget_state: recovery.capsule.budget_state,
    next_safe_action: recovery.capsule.next_safe_action,
  });
  saveMissionCapsule(carriedFailureCapsule);
  const preTestCheckpoint = createAtomicCheckpoint({
    lease: completed.lease!,
    clock: () => BASE_MS + 2_120,
    capsule_id: carriedFailureCapsule.capsule_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    modified_file_paths: ["effect-count.test.mjs", "effect-count.txt", "package.json", "state.txt"],
    artifact_manifest: carriedFailureCapsule.artifact_manifest as unknown as JsonValue[],
    current_diff: carriedFailureCapsule.current_diff_manifest as unknown as JsonValue,
    tests_executed: carriedFailureCapsule.tests_executed as unknown as JsonValue[],
    errors: [],
    decision_candidates: [],
    requested_status: "DIRTY_RECOVERABLE",
    idempotency_scope: "recovery-proof-pre-test",
  });
  const workspaceManifest = registerVerifiedArtifactFromBytes({
    mission_id: fixture.missionId,
    run_id: recovery.run.run_id,
    lease: completed.lease!,
    now_ms: BASE_MS + 2_130,
    idempotency_key: nextId("recovery-workspace-manifest"),
    logical_key: "recovery-workspace-manifest",
    kind: "MANIFEST",
    media_type: "application/json",
    bytes: Buffer.from(canonicalJson(preTestCheckpoint.payload.modified_files), "utf8"),
    source_references: [{ checkpoint_id: preTestCheckpoint.checkpoint_id }],
    verification_references: [{ checkpoint_id: preTestCheckpoint.checkpoint_id }],
    created_at: iso(2_130),
    continuity_root: fixture.continuityRoot,
  });
  const workspaceManifestView = {
    artifact_id: workspaceManifest.artifact_id,
    logical_key: workspaceManifest.logical_key,
    kind: workspaceManifest.kind,
    content_sha256: workspaceManifest.content_sha256,
    byte_size: workspaceManifest.byte_size,
    state: workspaceManifest.state,
  };
  const failureResolution = resolveRecoveredInterruptionFailure(recovery.recovery.recovery_id);
  const preTestCursor = (db.prepare(
    "SELECT MAX(rowid) AS cursor FROM audit_events",
  ).get() as { cursor: number }).cursor;
  const preTestCapsuleInput: CapsuleCompileInput = {
    project_id: fixture.projectId,
    mission_id: fixture.missionId,
    contract: fixture.contract,
    parent_capsule_id: carriedFailureCapsule.capsule_id,
    resolved_failures: [...carriedFailureCapsule.resolved_failures, failureResolution],
    source_event_cursor: preTestCursor,
    verified_state: carriedFailureCapsule.verified_state,
    memory_facts: [],
    active_decisions: carriedFailureCapsule.active_decisions,
    required_files: carriedFailureCapsule.required_files,
    artifact_manifest: carriedFailureCapsule.artifact_manifest,
    current_diff_manifest: [{
      id: "recovery-workspace-manifest",
      data: workspaceManifestView,
      source_references: [{ artifact_id: workspaceManifest.artifact_id }],
    }],
    tests_executed: carriedFailureCapsule.tests_executed,
    open_failures: carriedFailureCapsule.open_failures.filter((failure) =>
      failure.id !== failureResolution.failure_id),
    permissions: carriedFailureCapsule.permissions,
    budget_state: carriedFailureCapsule.budget_state,
    next_safe_action: carriedFailureCapsule.next_safe_action,
  };
  const { resolution_sha256: _resolutionSha256, ...resolutionBody } = failureResolution;
  const forgedResolutionBody = { ...resolutionBody, gate_result_id: "gate-forged" };
  assert.throws(
    () => compileMissionCapsule({
      ...preTestCapsuleInput,
      resolved_failures: [{
        ...forgedResolutionBody,
        resolution_sha256: computeFailureResolutionSha256(forgedResolutionBody),
      }],
    }),
    /Gate PASS exact/,
  );
  const preTestCapsule = compileMissionCapsule(preTestCapsuleInput);
  assert.deepEqual(preTestCapsule.current_diff_manifest, preTestCapsuleInput.current_diff_manifest);
  const mandatoryManifestCapsule = compileMissionCapsule({
    ...preTestCapsuleInput,
    required_files: [],
    artifact_manifest: [],
  });
  assert.throws(
    () => compileMissionCapsule({
      ...preTestCapsuleInput,
      required_files: [],
      artifact_manifest: [],
    }, {
      max_bytes: Buffer.byteLength(serializeMissionCapsule(mandatoryManifestCapsule), "utf8") - 1,
    }),
    /budget insuffisant.*obligatoire/i,
  );
  saveMissionCapsule(preTestCapsule);
  const manifestSha256 = sha256Canonical(preTestCapsule.current_diff_manifest as unknown as JsonValue);
  const verifyResult = await runObservedVerify(fixture.workspaceRoot);
  assert.equal(verifyResult.ok, true, verifyResult.summary);
  const observation = recordTestObservation({
    mission_id: fixture.missionId,
    run_id: recovery.run.run_id,
    lease: completed.lease!,
    now_ms: BASE_MS + 2_150,
    acceptance_test_id: "test-runtime",
    idempotency_key: nextId("recovery-proof-test"),
    command_argv: ["npm", "test", "--silent"],
    cwd_ref: "workspace_root",
    workspace_root: fixture.workspaceRoot,
    input_manifest_sha256: manifestSha256,
    verify_result: verifyResult,
    started_at: iso(2_120),
    finished_at: iso(2_150),
    continuity_root: fixture.continuityRoot,
  });
  const testView = {
    test_run_id: observation.test_run.test_run_id,
    test_id: observation.test_run.acceptance_test_id,
    command: observation.test_run.command_argv,
    outcome: observation.test_run.outcome,
    input_manifest_sha256: observation.test_run.input_manifest_sha256,
    output_artifact_id: observation.test_run.output_artifact_id,
  };
  const cursor = (db.prepare(
    "SELECT MAX(rowid) AS cursor FROM audit_events",
  ).get() as { cursor: number }).cursor;
  const finalCapsule = compileMissionCapsule({
    project_id: fixture.projectId,
    mission_id: fixture.missionId,
    contract: fixture.contract,
    parent_capsule_id: preTestCapsule.capsule_id,
    resolved_failures: preTestCapsule.resolved_failures,
    source_event_cursor: cursor,
    verified_state: preTestCapsule.verified_state,
    memory_facts: [],
    active_decisions: preTestCapsule.active_decisions,
    required_files: preTestCapsule.required_files,
    artifact_manifest: preTestCapsule.artifact_manifest,
    current_diff_manifest: preTestCapsule.current_diff_manifest,
    tests_executed: [{
      id: "test-runtime",
      data: testView,
      source_references: [{ test_run_id: observation.test_run.test_run_id }],
    }],
    open_failures: preTestCapsule.open_failures,
    permissions: preTestCapsule.permissions,
    budget_state: preTestCapsule.budget_state,
    next_safe_action: preTestCapsule.next_safe_action,
  });
  saveMissionCapsule(finalCapsule);
  recordVerifiedTestEvidence({
    mission_id: fixture.missionId,
    lease: completed.lease!,
    now_ms: BASE_MS + 2_160,
    test_run_id: observation.test_run.test_run_id,
    created_at: iso(2_160),
  });
  recordVerifiedCriterionFromTest({
    mission_id: fixture.missionId,
    lease: completed.lease!,
    now_ms: BASE_MS + 2_170,
    criterion_id: "dod-effect-once",
    test_run_id: observation.test_run.test_run_id,
    created_at: iso(2_170),
  });
  const resumedCheckpoint = createAtomicCheckpoint({
    lease: completed.lease!,
    clock: () => BASE_MS + 2_200,
    capsule_id: finalCapsule.capsule_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    modified_file_paths: ["effect-count.test.mjs", "effect-count.txt", "package.json", "state.txt"],
    artifact_manifest: finalCapsule.artifact_manifest as unknown as JsonValue[],
    current_diff: finalCapsule.current_diff_manifest as unknown as JsonValue,
    tests_executed: finalCapsule.tests_executed as unknown as JsonValue[],
    errors: [],
    decision_candidates: [],
    requested_status: "CLEAN",
    idempotency_scope: "recovery-proof-final",
  });
  assert.equal(resumedCheckpoint.status, "CLEAN");
  const finalizing = beginMissionRunFinalization({
    lease: completed.lease!,
    final_checkpoint_id: resumedCheckpoint.checkpoint_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    now_ms: BASE_MS + 2_230,
    finalized_at: iso(2_230),
  });
  assert.equal(finalizing.status, "FINALIZING");
  assert.equal(getMissionRun(recovery.run.run_id)?.access_mode, "WRITE");
  const finalizedRun = completeMissionRunFinalization({
    lease: completed.lease!,
    final_checkpoint_id: resumedCheckpoint.checkpoint_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    now_ms: BASE_MS + 2_250,
    completed_at: iso(2_250),
  });
  assert.equal(finalizedRun.status, "COMPLETED");
  assert.equal(completeMissionRunFinalization({
    lease: completed.lease!,
    final_checkpoint_id: resumedCheckpoint.checkpoint_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    now_ms: BASE_MS + 2_250,
    completed_at: iso(2_250),
  }).status, "ALREADY_COMPLETED");
  assert.deepEqual(
    listRunLifecycleEvents(recovery.run.run_id).map((event) => event.to_state),
    ["ACTIVE_READ_ONLY", "ACTIVE_WRITE", "FINALIZING", "COMPLETED"],
  );
  const durableRunB = getMissionRun(recovery.run.run_id)!;
  assert.equal(durableRunB.state, "COMPLETED");
  assert.equal(durableRunB.access_mode, "READ_ONLY");
  assert.equal(durableRunB.fencing_token, null);
  assert.ok(durableRunB.finished_at);
  assert.equal(getMissionLease(fixture.missionId), null);
  assert.equal((db.prepare(
    "SELECT status FROM engine_runs WHERE id=?",
  ).get(fixture.missionId) as { status: string }).status, "done");
  const terminalHead = db.prepare(
    `SELECT current_checkpoint_id, continuity_status
     FROM continuity_checkpoint_heads WHERE mission_id=?`,
  ).get(fixture.missionId) as { current_checkpoint_id: string; continuity_status: string };
  assert.equal(terminalHead.continuity_status, "COMPLETED");
  assert.equal(terminalHead.current_checkpoint_id, resumedCheckpoint.checkpoint_id);
  assert.equal((db.prepare(
    `SELECT COUNT(*) AS count FROM continuity_lease_events
     WHERE mission_id=? AND run_id=? AND kind='RELEASED'`,
  ).get(fixture.missionId, recovery.run.run_id) as { count: number }).count, 1);
  assert.deepEqual(
    resolveRecoveredInterruptionFailure(recovery.recovery.recovery_id),
    failureResolution,
  );
  const recoveryProof = buildFinalMissionProofPack({
    mission_id: fixture.missionId,
    final_checkpoint_id: resumedCheckpoint.checkpoint_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
  });
  assert.equal(recoveryProof.pack.runs.length, 2);
  const proofRunA = recoveryProof.pack.runs.find((item) =>
    (item as Record<string, JsonValue>).run_id === fixture.runId) as Record<string, JsonValue>;
  const proofRunB = recoveryProof.pack.runs.find((item) =>
    (item as Record<string, JsonValue>).run_id === recovery.run.run_id) as Record<string, JsonValue>;
  assert.equal(proofRunA.state, "INTERRUPTED");
  assert.equal(proofRunA.access_mode, "READ_ONLY");
  assert.equal(proofRunB.access_mode, "READ_ONLY");
  assert.equal(proofRunB.state, "COMPLETED");
  assert.equal(proofRunB.recovered_from_run_id, fixture.runId);
  assert.equal(recoveryProof.pack.recoveries.length, 1);
  assert.equal((recoveryProof.pack.recoveries[0] as Record<string, JsonValue>).status, "GRANTED");
  assert.equal(recoveryProof.pack.gates.length, 1);
  assert.equal((recoveryProof.pack.gates[0] as Record<string, JsonValue>).passed, 1);
  assert.equal((recoveryProof.pack.gates[0] as Record<string, JsonValue>).integrity_ok, true);
  assert.equal(recoveryProof.pack.action_receipts.length, 1);
  const proofReceipt = recoveryProof.pack.action_receipts[0] as Record<string, JsonValue>;
  assert.equal(proofReceipt.status, "COMPLETED");
  assert.equal(proofReceipt.prepared_by_run_id, fixture.runId);
  assert.deepEqual(proofReceipt.result, { ok: true, data: { effect_count: 1 } });
  assert.equal(proofReceipt.integrity_ok, true);
  const proofInitialOperation = recoveryProof.pack.operations.find((item) =>
    (item as Record<string, JsonValue>).action_type === "fs.write") as Record<string, JsonValue>;
  assert.equal(proofInitialOperation.origin_run_id, fixture.runId);
  assert.equal(recoveryProof.pack.operations.every((item) =>
    typeof (item as Record<string, JsonValue>).origin_run_id === "string"), true);
  assert.equal(recoveryProof.pack.tests_executed.length, 1);
  const proofTest = recoveryProof.pack.tests_executed[0] as Record<string, JsonValue>;
  assert.equal(proofTest.run_id, recovery.run.run_id);
  assert.equal(proofTest.outcome, "PASS");
  assert.equal(proofTest.effective_status, "VERIFIED");
  assert.equal(recoveryProof.pack.final_capsule.parent_capsule_id, preTestCapsule.capsule_id);
  assert.deepEqual(recoveryProof.pack.final_capsule.resolved_failures, [failureResolution]);
  assert.equal(
    recoveryProof.pack.final_capsule.resolved_failures[0]?.resolution_sha256,
    computeFailureResolutionSha256(resolutionBody),
  );
  assert.equal(recoveryProof.pack.tests_remaining.length, 0);
  assert.equal(recoveryProof.pack.definition_of_done_remaining.length, 0);
  assert.equal(recoveryProof.pack.claims.verified.length, 2);
  assert.deepEqual(
    recoveryProof.pack.claims.verified.map((item) =>
      (item as Record<string, JsonValue>).claim_key).sort(),
    ["criterion:dod-effect-once", "test:test-runtime"],
  );
  assert.deepEqual(
    recoveryProof.pack.checkpoints.map((item) => (item as Record<string, JsonValue>).status),
    ["DIRTY_RECOVERABLE", "DIRTY_RECOVERABLE", "CLEAN"],
  );
  assert.equal(
    (recoveryProof.pack.checkpoints.at(-1) as Record<string, JsonValue>).run_id,
    recovery.run.run_id,
  );
  assert.deepEqual(recoveryProof.pack.errors, []);
  assert.deepEqual(recoveryProof.pack.quarantined, []);
  assert.deepEqual(recoveryProof.pack.uncertainties, []);
  assert.deepEqual(recoveryProof.pack.reproduction_commands, [{
    test_id: "test-runtime",
    test_run_id: observation.test_run.test_run_id,
    argv: ["npm", "test", "--silent"],
    cwd_ref: "workspace_root",
    input_manifest_sha256: manifestSha256,
  }]);
  assert.equal(verifyFinalMissionProofPack(recoveryProof.bytes, {
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
  }).ok, true);
  const relocatedWorkspace = join(mkdtempSync(join(tmpdir(), "boby-v329-relocated-")), "workspace");
  cpSync(fixture.workspaceRoot, relocatedWorkspace, { recursive: true });
  assert.deepEqual(verifyFinalMissionProofPack(recoveryProof.bytes, {
    workspace_root: relocatedWorkspace,
    continuity_root: fixture.continuityRoot,
  }), {
    ok: true,
    proof_pack_sha256: recoveryProof.proof_pack_sha256,
  });
  writeProofPackAtomic(
    recoveryProof.bytes,
    join(fixture.continuityRoot, "exports"),
    "continuity-proof-pack.json",
  );
  writeFileSync(
    join(fixture.workspaceRoot, "effect-count.test.mjs"),
    "throw new Error('tampered after proof');\n",
    { encoding: "utf8", mode: 0o600 },
  );
  const tamperedVerification = verifyFinalMissionProofPack(recoveryProof.bytes, {
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
  });
  assert.equal(tamperedVerification.ok, false);
  assert.match(tamperedVerification.ok ? "" : tamperedVerification.reason, /manifeste fichiers incohérent/);
  db.exec("DROP TRIGGER continuity_action_terminal_immutable");
  try {
    db.prepare(
      "UPDATE continuity_action_receipts SET status='FAILED' WHERE mission_id=? AND action_id=?",
    ).run(fixture.missionId, fixture.capsule.next_safe_action.id);
    assert.throws(() => completeMissionRunFinalization({
      lease: completed.lease!,
      final_checkpoint_id: resumedCheckpoint.checkpoint_id,
      workspace_root: relocatedWorkspace,
      continuity_root: fixture.continuityRoot,
      now_ms: BASE_MS + 2_250,
      completed_at: iso(2_250),
    }), /action receipt non complété/);
    assert.throws(() => buildFinalMissionProofPack({
      mission_id: fixture.missionId,
      final_checkpoint_id: resumedCheckpoint.checkpoint_id,
      workspace_root: relocatedWorkspace,
      continuity_root: fixture.continuityRoot,
    }), /action receipt non complété/);
  } finally {
    db.prepare(
      "UPDATE continuity_action_receipts SET status='COMPLETED' WHERE mission_id=? AND action_id=?",
    ).run(fixture.missionId, fixture.capsule.next_safe_action.id);
    db.exec(`CREATE TRIGGER continuity_action_terminal_immutable
      BEFORE UPDATE ON continuity_action_receipts WHEN OLD.status IN ('COMPLETED','FAILED','UNKNOWN')
      BEGIN SELECT RAISE(ABORT, 'terminal action receipt is immutable'); END`);
  }
});

test("finalization failpoints: aucun faux COMPLETED et reprise atomique sans duplication", async (t) => {
  for (const failpoint of [
    "after_final_result_before_completed",
    "after_completed_before_lease_release",
  ] as const) {
    await t.test(failpoint, async () => {
      const fixture = createFixture({ create_run: false });
      const killed = await sigkillFinalizationWorker(fixture, failpoint);
      assert.equal(killed.signal, "SIGKILL");
      assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "1\n");
      assert.deepEqual(
        listRunLifecycleEvents(fixture.runId).map((event) => event.to_state),
        ["ACTIVE_READ_ONLY", "ACTIVE_WRITE", "FINALIZING"],
      );
      const beforeRun = getMissionRun(fixture.runId)!;
      assert.equal(beforeRun.state, "ACTIVE");
      assert.equal(beforeRun.access_mode, "WRITE");
      assert.equal(beforeRun.finished_at, null);
      assert.equal((db.prepare(
        "SELECT status FROM engine_runs WHERE id=?",
      ).get(fixture.missionId) as { status: string }).status, "created");
      assert.equal((db.prepare(
        "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
      ).get(fixture.missionId) as { continuity_status: string }).continuity_status, "ACTIVE");
      assert.equal((db.prepare(
        `SELECT COUNT(*) AS count FROM continuity_lease_events
         WHERE mission_id=? AND run_id=? AND kind='RELEASED'`,
      ).get(fixture.missionId, fixture.runId) as { count: number }).count, 0);
      assert.equal((db.prepare(
        `SELECT COUNT(*) AS count FROM continuity_run_lifecycle_events
         WHERE mission_id=? AND run_id=? AND to_state='COMPLETED'`,
      ).get(fixture.missionId, fixture.runId) as { count: number }).count, 0);
      assert.equal(
        verifyCheckpoint(
          killed.finalCheckpointId,
          fixture.workspaceRoot,
          fixture.continuityRoot,
        ).ok,
        true,
      );
      assert.throws(() => buildFinalMissionProofPack({
        mission_id: fixture.missionId,
        final_checkpoint_id: killed.finalCheckpointId,
        workspace_root: fixture.workspaceRoot,
        continuity_root: fixture.continuityRoot,
      }), /Proof Pack final/);

      const stopProof = recordProcessExitStopProof({
        run_id: fixture.runId,
        pid: killed.pid,
        exit_code: killed.exitCode,
        signal: killed.signal,
        observed_at: iso(2_000),
        detail: `finalization failpoint ${failpoint}`,
      });
      assert.throws(() => beginSameCliRecovery({
        mission_id: fixture.missionId,
        previous_run_id: fixture.runId,
        recovery_run_id: nextId("generic-recovery-after-finalizing"),
        provider: "test-provider",
        cli: "test-cli",
        worker_instance_id: nextId("generic-recovery-after-finalizing-worker"),
        worker_process: captureWorkerProcessIdentity(process.pid),
        now_ms: BASE_MS + 2_000,
        created_at: iso(2_000),
        previous_stop_proof: stopProof,
        workspace_root: fixture.workspaceRoot,
        continuity_root: fixture.continuityRoot,
        open_fresh_session() {
          throw new Error("generic recovery must not open a session after FINALIZING");
        },
      }), /finalization déjà engagée/i);
      assert.equal(getMissionRun(fixture.runId)?.state, "ACTIVE");
      const reconciled = reconcileMissionRunFinalization({
        mission_id: fixture.missionId,
        run_id: fixture.runId,
        final_checkpoint_id: killed.finalCheckpointId,
        workspace_root: fixture.workspaceRoot,
        continuity_root: fixture.continuityRoot,
        previous_stop_proof: stopProof,
        now_ms: BASE_MS + 2_000,
        completed_at: iso(2_000),
      });
      assert.equal(reconciled.decision, "AUTO_RECOVERED");
      assert.equal(reconciled.result.status, "COMPLETED");
      assert.deepEqual(
        listRunLifecycleEvents(fixture.runId).map((event) => event.to_state),
        ["ACTIVE_READ_ONLY", "ACTIVE_WRITE", "FINALIZING", "COMPLETED"],
      );
      const completedRun = getMissionRun(fixture.runId)!;
      assert.equal(completedRun.state, "COMPLETED");
      assert.equal(completedRun.access_mode, "READ_ONLY");
      assert.equal(completedRun.fencing_token, null);
      assert.ok(completedRun.finished_at);
      assert.equal(getMissionLease(fixture.missionId), null);
      assert.equal((db.prepare(
        "SELECT status FROM engine_runs WHERE id=?",
      ).get(fixture.missionId) as { status: string }).status, "done");
      assert.equal((db.prepare(
        "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
      ).get(fixture.missionId) as { continuity_status: string }).continuity_status, "COMPLETED");
      assert.equal((db.prepare(
        `SELECT COUNT(*) AS count FROM continuity_lease_events
         WHERE mission_id=? AND run_id=? AND kind='RELEASED'`,
      ).get(fixture.missionId, fixture.runId) as { count: number }).count, 1);
      assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "1\n");

      assert.equal(completeMissionRunFinalization({
        lease: killed.lease,
        final_checkpoint_id: killed.finalCheckpointId,
        workspace_root: fixture.workspaceRoot,
        continuity_root: fixture.continuityRoot,
        now_ms: BASE_MS + 2_000,
        completed_at: iso(2_000),
      }).status, "ALREADY_COMPLETED");
      const proof = buildFinalMissionProofPack({
        mission_id: fixture.missionId,
        final_checkpoint_id: killed.finalCheckpointId,
        workspace_root: fixture.workspaceRoot,
        continuity_root: fixture.continuityRoot,
      });
      assert.equal(verifyFinalMissionProofPack(proof.bytes, {
        workspace_root: fixture.workspaceRoot,
        continuity_root: fixture.continuityRoot,
      }).ok, true);
    });
  }
});

test("recovery tardive: une mission COMPLETED reste terminale et immuable", async () => {
  const fixture = createFixture({ create_run: false });
  const killed = await sigkillFinalizationWorker(
    fixture,
    "after_completed_before_lease_release",
  );
  const stopProof = recordProcessExitStopProof({
    run_id: fixture.runId,
    pid: killed.pid,
    exit_code: killed.exitCode,
    signal: killed.signal,
    observed_at: iso(2_000),
    detail: "late recovery after durable completion",
  });
  const reconciled = reconcileMissionRunFinalization({
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    final_checkpoint_id: killed.finalCheckpointId,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    previous_stop_proof: stopProof,
    now_ms: BASE_MS + 2_000,
    completed_at: iso(2_000),
  });
  assert.equal(reconciled.decision, "AUTO_RECOVERED");
  assert.equal(reconciled.result.status, "COMPLETED");
  const before = {
    capsules: (db.prepare(
      "SELECT COUNT(*) AS count FROM continuity_capsules WHERE mission_id=?",
    ).get(fixture.missionId) as { count: number }).count,
    runs: (db.prepare(
      "SELECT COUNT(*) AS count FROM continuity_mission_runs WHERE mission_id=?",
    ).get(fixture.missionId) as { count: number }).count,
    recoveries: (db.prepare(
      "SELECT COUNT(*) AS count FROM continuity_recoveries WHERE mission_id=?",
    ).get(fixture.missionId) as { count: number }).count,
  };
  writeFileSync(fixture.filePath, "tampered-after-completion\n", { encoding: "utf8", mode: 0o600 });
  let opened = 0;
  assert.throws(() => beginSameCliRecovery({
    mission_id: fixture.missionId,
    previous_run_id: fixture.runId,
    recovery_run_id: nextId("late-recovery-run"),
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: nextId("late-recovery-worker"),
    worker_process: captureWorkerProcessIdentity(process.pid),
    now_ms: BASE_MS + 3_000,
    created_at: iso(3_000),
    previous_stop_proof: stopProof,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    open_fresh_session() {
      opened += 1;
      throw new Error("une mission terminale ne doit pas ouvrir de session");
    },
  }), /terminal/i);
  assert.equal(opened, 0);
  assert.equal(getMissionLease(fixture.missionId), null);
  assert.equal(getMissionRun(fixture.runId)?.state, "COMPLETED");
  assert.equal((db.prepare(
    "SELECT status FROM engine_runs WHERE id=?",
  ).get(fixture.missionId) as { status: string }).status, "done");
  assert.equal((db.prepare(
    "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(fixture.missionId) as { continuity_status: string }).continuity_status, "COMPLETED");
  assert.deepEqual({
    capsules: (db.prepare(
      "SELECT COUNT(*) AS count FROM continuity_capsules WHERE mission_id=?",
    ).get(fixture.missionId) as { count: number }).count,
    runs: (db.prepare(
      "SELECT COUNT(*) AS count FROM continuity_mission_runs WHERE mission_id=?",
    ).get(fixture.missionId) as { count: number }).count,
    recoveries: (db.prepare(
      "SELECT COUNT(*) AS count FROM continuity_recoveries WHERE mission_id=?",
    ).get(fixture.missionId) as { count: number }).count,
  }, before);

  const expectSqlRefused = (operation: () => unknown, pattern: RegExp) => {
    db.exec("SAVEPOINT terminal_sql_invariant");
    try {
      assert.throws(operation, pattern);
    } finally {
      db.exec("ROLLBACK TO terminal_sql_invariant");
      db.exec("RELEASE terminal_sql_invariant");
    }
  };
  expectSqlRefused(
    () => db.prepare(
      "UPDATE continuity_mission_runs SET state='AWAITING_GATE' WHERE run_id=?",
    ).run(fixture.runId),
    /completed run is immutable/i,
  );
  expectSqlRefused(
    () => db.prepare("DELETE FROM continuity_checkpoint_heads WHERE mission_id=?")
      .run(fixture.missionId),
    /checkpoint head is durable/i,
  );
  assert.ok(db.prepare(
    "SELECT 1 AS present FROM continuity_artifacts WHERE mission_id=? AND run_id=? LIMIT 1",
  ).get(fixture.missionId, fixture.runId));
  expectSqlRefused(() => db.prepare(
    `INSERT INTO continuity_artifacts
       (artifact_id, mission_id, run_id, idempotency_key, logical_key, kind,
        storage_kind, storage_ref, media_type, byte_size, content_sha256, state,
        source_refs_json, verification_refs_json, artifact_sha256, created_at)
     SELECT ?, mission_id, run_id, ?, ?, kind, storage_kind, storage_ref, media_type,
            byte_size, content_sha256, state, source_refs_json, verification_refs_json,
            artifact_sha256, ?
     FROM continuity_artifacts WHERE mission_id=? AND run_id=? LIMIT 1`,
  ).run(
    nextId("late-artifact"),
    nextId("late-artifact-idempotency"),
    nextId("late-artifact-logical"),
    iso(3_100),
    fixture.missionId,
    fixture.runId,
  ), /terminal run rejects artifact/i);
  expectSqlRefused(() => db.prepare(
    `INSERT INTO continuity_checkpoints
       (checkpoint_id, mission_id, run_id, seq, previous_checkpoint_id,
        lease_id, fencing_token, capsule_id, capsule_sha256, source_event_cursor,
        status, storage_state, payload_json, checkpoint_sha256, blob_sha256,
        storage_relpath, idempotency_key, created_at, finalized_at, abandoned_reason)
     SELECT ?, mission_id, run_id, seq+1000, checkpoint_id, lease_id, fencing_token,
            capsule_id, capsule_sha256, source_event_cursor, status, storage_state,
            payload_json, checkpoint_sha256, blob_sha256, storage_relpath, ?, ?,
            finalized_at, abandoned_reason
     FROM continuity_checkpoints WHERE checkpoint_id=?`,
  ).run(
    nextId("late-checkpoint"),
    "8".repeat(64),
    iso(3_100),
    killed.finalCheckpointId,
  ), /terminal run rejects checkpoint/i);
  assert.ok(db.prepare(
    "SELECT 1 AS present FROM continuity_test_runs WHERE mission_id=? AND run_id=? LIMIT 1",
  ).get(fixture.missionId, fixture.runId));
  expectSqlRefused(() => db.prepare(
    `INSERT INTO continuity_test_runs
       (test_run_id, mission_id, run_id, contract_id, contract_sha256,
        acceptance_test_id, idempotency_key, command_argv_json, cwd_ref,
        input_manifest_sha256, ran, outcome, exit_code, signal, timed_out, isolated,
        duration_ms, stdout_truncated, stderr_truncated, output_artifact_id,
        source_event_id, test_run_sha256, started_at, finished_at)
     SELECT ?, mission_id, run_id, contract_id, contract_sha256,
            acceptance_test_id, ?, command_argv_json, cwd_ref,
            input_manifest_sha256, ran, outcome, exit_code, signal, timed_out, isolated,
            duration_ms, stdout_truncated, stderr_truncated, output_artifact_id,
            source_event_id, test_run_sha256, started_at, finished_at
     FROM continuity_test_runs WHERE mission_id=? AND run_id=? LIMIT 1`,
  ).run(
    nextId("late-test"),
    nextId("late-test-idempotency"),
    fixture.missionId,
    fixture.runId,
  ), /terminal run rejects test/i);
});

test("Shadow: append-only, idempotent, redacté, fail-open et sans effet métier/réseau", () => {
  const fixture = createFixture();
  const beforeFile = readFileSync(fixture.filePath, "utf8");
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error("network must not be called");
  }) as typeof fetch;
  try {
    const input = {
      mission_id: fixture.missionId,
      run_id: fixture.runId,
      source_key: "run-start",
      kind: "run.started" as const,
      payload: { provider: "test-provider", token: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz" },
      observed_at: iso(),
    };
    const first = recordShadowEvent(input);
    assert.equal(first.status, "RECORDED");
    assert.match(first.status === "RECORDED" ? JSON.stringify(first.event.payload) : "", /REDACTED/);
    assert.equal(recordShadowEvent(input).status, "DUPLICATE");
    assert.equal(recordShadowEvent({ ...input, payload: { provider: "different" } }).status, "CONFLICT");

    const failedTest = recordShadowEvent({
      mission_id: fixture.missionId,
      run_id: fixture.runId,
      source_key: "test-failed",
      kind: "test.executed",
      payload: { test_id: "test-runtime", outcome: "FAIL", exit_code: 1 },
      observed_at: iso(1),
    });
    assert.equal(failedTest.status, "RECORDED");
    assert.equal(failedTest.status === "RECORDED" && failedTest.event.payload.outcome, "FAIL");
    assert.throws(
      () => db.prepare("UPDATE continuity_shadow_events SET kind='run.finished' WHERE run_id=?").run(fixture.runId),
      /append-only/,
    );
    assert.equal(readFileSync(fixture.filePath, "utf8"), beforeFile);
    assert.equal(fetchCalls, 0);

    const unavailable = new DatabaseSync(":memory:");
    assert.equal(recordShadowEvent({ ...input, database: unavailable }).status, "DROPPED");
    unavailable.close();
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Evidence: NOT_RUN reste UNPROVEN; seul PASS isolé, brut hashé et fresh satisfait contrat/DoD", async () => {
  const skippedFixture = createFixture();
  const skippedLease = acquireInitialLease(skippedFixture);
  const emptyWorkspace = mkdtempSync(join(tmpdir(), "boby-v329-empty-verify-"));
  const skippedVerify = await runWorkspaceVerify(emptyWorkspace);
  const skipped = recordTestObservation({
    mission_id: skippedFixture.missionId,
    run_id: skippedFixture.runId,
    lease: skippedLease,
    now_ms: BASE_MS + 10,
    acceptance_test_id: "test-runtime",
    idempotency_key: nextId("test-skipped"),
    command_argv: ["npm", "test", "--silent"],
    cwd_ref: "empty_workspace_root",
    workspace_root: emptyWorkspace,
    input_manifest_sha256: null,
    verify_result: skippedVerify,
    started_at: iso(),
    finished_at: null,
    continuity_root: skippedFixture.continuityRoot,
  });
  assert.equal(skipped.test_run.outcome, "NOT_RUN");
  assert.equal(skipped.output_artifact, null);
  assert.throws(
    () => recordVerifiedTestEvidence({
      mission_id: skippedFixture.missionId,
      lease: skippedLease,
      now_ms: BASE_MS + 20,
      test_run_id: skipped.test_run.test_run_id,
      created_at: iso(),
    }),
    /PASS canonique/,
  );
  assert.throws(() => assertMissionContractComplete(skippedFixture.contract.contract_id), /incomplet/);
  const skippedCheckpoint = createAtomicCheckpoint({
    lease: skippedLease,
    clock: () => BASE_MS + 25,
    capsule_id: skippedFixture.capsule.capsule_id,
    workspace_root: skippedFixture.workspaceRoot,
    continuity_root: skippedFixture.continuityRoot,
    modified_file_paths: ["state.txt"],
    artifact_manifest: skippedFixture.capsule.artifact_manifest as unknown as JsonValue[],
    current_diff: skippedFixture.capsule.current_diff_manifest as unknown as JsonValue,
    tests_executed: skippedFixture.capsule.tests_executed as unknown as JsonValue[],
    errors: [],
    decision_candidates: [],
    requested_status: "DIRTY_RECOVERABLE",
    idempotency_scope: "not-run-proof",
  });
  const skippedProof = buildMissionProofPack({
    mission_id: skippedFixture.missionId,
    final_checkpoint_id: skippedCheckpoint.checkpoint_id,
    workspace_root: skippedFixture.workspaceRoot,
    continuity_root: skippedFixture.continuityRoot,
  });
  const skippedProofTest = skippedProof.pack.tests_executed[0] as Record<string, JsonValue>;
  assert.equal(skippedProofTest.outcome, "NOT_RUN");
  assert.equal(skippedProofTest.integrity_ok, true);
  assert.equal(skippedProofTest.effective_status, "UNPROVEN");

  const fixture = createFixture();
  const lease = acquireInitialLease(fixture);
  const manifestSha256 = sha256Canonical(fixture.capsule.current_diff_manifest as unknown as JsonValue);
  const verifyResult = await runObservedVerify(fixture.workspaceRoot);
  assert.equal(verifyResult.ok, true, verifyResult.summary);
  assert.match(verifyResult.stdout, /effect occurred exactly once/);
  assert.equal(verifyResult.cwd, fixture.workspaceRoot);
  const wrongWorkspace = mkdtempSync(join(tmpdir(), "boby-v329-wrong-cwd-"));
  assert.throws(() => recordTestObservation({
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    lease,
    now_ms: BASE_MS + 35,
    acceptance_test_id: "test-runtime",
    idempotency_key: nextId("wrong-cwd"),
    command_argv: ["npm", "test", "--silent"],
    cwd_ref: "workspace_root",
    workspace_root: wrongWorkspace,
    input_manifest_sha256: manifestSha256,
    verify_result: verifyResult,
    started_at: iso(),
    finished_at: iso(35),
    continuity_root: fixture.continuityRoot,
  }), /workspace.*VERIFY|cwd/i);
  const forgedVerify = Object.freeze({ ...verifyResult });
  assert.throws(() => recordTestObservation({
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    lease,
    now_ms: BASE_MS + 30,
    acceptance_test_id: "test-runtime",
    idempotency_key: nextId("forged-pass"),
    command_argv: ["npm", "test", "--silent"],
    cwd_ref: "workspace_root",
    workspace_root: fixture.workspaceRoot,
    input_manifest_sha256: manifestSha256,
    verify_result: forgedVerify,
    started_at: iso(),
    finished_at: iso(30),
    continuity_root: fixture.continuityRoot,
  }), /receipt runtime authentique/);
  const passKey = nextId("test-pass");
  const passed = recordTestObservation({
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    lease,
    now_ms: BASE_MS + 40,
    acceptance_test_id: "test-runtime",
    idempotency_key: passKey,
    command_argv: ["npm", "test", "--silent"],
    cwd_ref: "workspace_root",
    workspace_root: fixture.workspaceRoot,
    input_manifest_sha256: manifestSha256,
    verify_result: verifyResult,
    started_at: iso(),
    finished_at: iso(42),
    continuity_root: fixture.continuityRoot,
  });
  assert.equal(passed.test_run.outcome, "PASS");
  assert.equal(passed.output_artifact?.state, "VERIFIED");
  assert.throws(() => recordTestObservation({
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    lease,
    now_ms: BASE_MS + 41,
    acceptance_test_id: "test-runtime",
    idempotency_key: passKey,
    command_argv: ["npm", "test", "--silent"],
    cwd_ref: "workspace_root",
    workspace_root: fixture.workspaceRoot,
    input_manifest_sha256: manifestSha256,
    verify_result: verifyResult,
    started_at: iso(1),
    finished_at: iso(42),
    continuity_root: fixture.continuityRoot,
  }), /conflit d'idempotence/);
  const cursor = (db.prepare("SELECT MAX(rowid) AS cursor FROM audit_events").get() as { cursor: number }).cursor;
  const testView = {
    test_run_id: passed.test_run.test_run_id,
    test_id: passed.test_run.acceptance_test_id,
    command: passed.test_run.command_argv,
    outcome: passed.test_run.outcome,
    input_manifest_sha256: passed.test_run.input_manifest_sha256,
    output_artifact_id: passed.test_run.output_artifact_id,
  };
  const capsule = compileMissionCapsule({
    project_id: fixture.projectId,
    mission_id: fixture.missionId,
    contract: fixture.contract,
    parent_capsule_id: fixture.capsule.capsule_id,
    resolved_failures: fixture.capsule.resolved_failures,
    source_event_cursor: cursor,
    verified_state: fixture.capsule.verified_state,
    memory_facts: [],
    active_decisions: fixture.capsule.active_decisions,
    required_files: fixture.capsule.required_files,
    artifact_manifest: [],
    current_diff_manifest: fixture.capsule.current_diff_manifest,
    tests_executed: [{
      id: "test-runtime",
      data: testView,
      source_references: [{ test_run_id: passed.test_run.test_run_id }],
    }],
    open_failures: fixture.capsule.open_failures,
    permissions: fixture.capsule.permissions,
    budget_state: fixture.capsule.budget_state,
    next_safe_action: fixture.capsule.next_safe_action,
  });
  saveMissionCapsule(capsule);
  const testEvidence = recordVerifiedTestEvidence({
    mission_id: fixture.missionId,
    lease,
    now_ms: BASE_MS + 50,
    test_run_id: passed.test_run.test_run_id,
    created_at: iso(50),
  });
  const criterionEvidence = recordVerifiedCriterionFromTest({
    mission_id: fixture.missionId,
    lease,
    now_ms: BASE_MS + 51,
    criterion_id: "dod-effect-once",
    test_run_id: passed.test_run.test_run_id,
    created_at: iso(51),
  });
  assert.equal(testEvidence.classification, "VERIFIED");
  assert.equal(criterionEvidence.classification, "VERIFIED");
  assert.doesNotThrow(() => assertMissionContractComplete(fixture.contract.contract_id));
  assert.doesNotThrow(() => db.prepare("UPDATE engine_runs SET status='done' WHERE id=?").run(fixture.missionId));

  const ai = recordAiReviewCandidate({
    mission_id: fixture.missionId,
    idempotency_key: nextId("ai-review"),
    claim_key: "review:claude",
    claim: { opinion: "looks good" },
    created_at: iso(52),
  });
  assert.equal(ai.classification, "CANDIDATE");
});

test("FI-07: un conflit d'idempotence ne laisse aucun blob non référencé", () => {
  const fixture = createFixture();
  const lease = acquireInitialLease(fixture);
  const source = insertAuditEvent("continuity.artifact.source", "continuity.test", {
    mission_id: fixture.missionId,
    purpose: "FI-07 regression",
  });
  const input = {
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    lease,
    now_ms: BASE_MS + 10,
    idempotency_key: nextId("fi-07"),
    logical_key: nextId("fi-07-logical"),
    kind: "PROOF_INPUT" as const,
    media_type: "application/octet-stream",
    bytes: Buffer.from("artifact-v1\n", "utf8"),
    source_references: [{ event_id: source.id }],
    verification_references: [{ event_id: source.id }],
    created_at: iso(10),
    continuity_root: fixture.continuityRoot,
  };
  const first = registerVerifiedArtifactFromBytes(input);
  const replay = registerVerifiedArtifactFromBytes(input);
  assert.equal(replay.artifact_id, first.artifact_id);
  const firstBlobPath = join(fixture.continuityRoot, first.storage_ref);
  assert.equal(readFileSync(firstBlobPath, "utf8"), "artifact-v1\n");

  const conflictingBytes = Buffer.from("artifact-v2\n", "utf8");
  assert.throws(
    () => registerVerifiedArtifactFromBytes({ ...input, bytes: conflictingBytes }),
    /conflit d'idempotence/,
  );
  assert.equal((db.prepare(
    "SELECT COUNT(*) AS count FROM continuity_artifacts WHERE mission_id=?",
  ).get(fixture.missionId) as { count: number }).count, 1);
  const conflictingSha256 = createHash("sha256").update(conflictingBytes).digest("hex");
  assert.equal(existsSync(join(
    fixture.continuityRoot,
    "artifacts",
    conflictingSha256.slice(0, 2),
    `${conflictingSha256}.bin`,
  )), false);

  const logicalConflictBytes = Buffer.from("artifact-v3\n", "utf8");
  assert.throws(
    () => registerVerifiedArtifactFromBytes({
      ...input,
      idempotency_key: nextId("fi-07-logical-conflict"),
      bytes: logicalConflictBytes,
    }),
    /conflit de clé logique/,
  );
  const logicalConflictSha256 = createHash("sha256").update(logicalConflictBytes).digest("hex");
  assert.equal(existsSync(join(
    fixture.continuityRoot,
    "artifacts",
    logicalConflictSha256.slice(0, 2),
    `${logicalConflictSha256}.bin`,
  )), false);
  assert.equal((db.prepare(
    "SELECT COUNT(*) AS count FROM continuity_operations WHERE mission_id=?",
  ).get(fixture.missionId) as { count: number }).count, 1);
  const firstBlobDirectory = join(fixture.continuityRoot, "artifacts", first.content_sha256!.slice(0, 2));
  assert.equal(readdirSync(firstBlobDirectory).filter((name) => name.endsWith(".bin")).length, 1);
  assert.equal(readdirSync(firstBlobDirectory).filter((name) => name.startsWith(".tmp-")).length, 0);

  writeFileSync(firstBlobPath, "corrupted\n", { mode: 0o600 });
  assert.throws(() => registerVerifiedArtifactFromBytes(input), /collision contenu adressé/);
  writeFileSync(firstBlobPath, input.bytes, { mode: 0o600 });
  assert.equal(readFileSync(firstBlobPath, "utf8"), "artifact-v1\n");
});

test("FI-07: kill après fsync temporaire nettoie l'orphelin puis rejoue une fois", async () => {
  const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
  const scope = nextId("fi-07-pre-rename");
  const killed = await sigkillCheckpointWorker(
    fixture,
    "artifact_after_temp_fsync_before_rename",
    scope,
    "FAIL_ARTIFACT_AFTER_TEMP_FSYNC",
  );
  const contentSha256 = createHash("sha256").update("artifact-crash-window\n").digest("hex");
  const artifactDirectory = join(fixture.continuityRoot, "artifacts", contentSha256.slice(0, 2));
  const blobPath = join(artifactDirectory, `${contentSha256}.bin`);
  assert.equal(existsSync(blobPath), false);
  assert.equal(readdirSync(artifactDirectory).filter((name) => name.startsWith(".tmp-operation-")).length, 1);
  assert.equal((db.prepare(
    "SELECT state FROM continuity_operations WHERE mission_id=?",
  ).get(fixture.missionId) as { state: string }).state, "STARTED");

  const stopProof = recordProcessExitStopProof({
    run_id: fixture.runId,
    pid: killed.pid,
    exit_code: killed.exitCode,
    signal: killed.signal,
    observed_at: iso(2_000),
    detail: "FI-07 writer killed after temp fsync before CAS rename",
  });
  const recovery = beginSameCliRecovery({
    mission_id: fixture.missionId,
    previous_run_id: fixture.runId,
    recovery_run_id: nextId("fi-07-pre-rename-run-b"),
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: nextId("fi-07-pre-rename-worker-b"),
    worker_process: captureWorkerProcessIdentity(process.pid),
    now_ms: BASE_MS + 2_000,
    created_at: iso(2_000),
    previous_stop_proof: stopProof,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    open_fresh_session(request) {
      return {
        provider_session_id: nextId("fi-07-pre-rename-session-b"),
        raw_comprehension: gateResponse(
          fixture,
          JSON.parse(request.capsule_bytes) as MissionCapsule,
        ),
      };
    },
  });
  assert.equal(readdirSync(artifactDirectory).filter((name) => name.startsWith(".tmp-operation-")).length, 0);
  assert.equal(existsSync(blobPath), false);
  assert.equal((db.prepare(
    "SELECT state FROM continuity_operations WHERE mission_id=?",
  ).get(fixture.missionId) as { state: string }).state, "REJECTED");
  const gate = completeSameCliRecovery({
    recovery_id: recovery.recovery.recovery_id,
    raw_comprehension: recovery.raw_comprehension,
    now_ms: BASE_MS + 2_100,
    ttl_ms: 1_000,
    decided_at: iso(2_100),
  });
  assert.ok(gate.lease);
  assert.equal((db.prepare(
    "SELECT status FROM continuity_recoveries WHERE recovery_id=?",
  ).get(recovery.recovery.recovery_id) as { status: string }).status, "GRANTED");
  assert.equal(getMissionRun(recovery.run.run_id)?.state, "ACTIVE");
  assert.equal(getMissionRun(recovery.run.run_id)?.access_mode, "WRITE");
  assert.equal(getMissionLease(fixture.missionId)?.run_id, recovery.run.run_id);
  const checkpoint = db.prepare(
    "SELECT checkpoint_id FROM continuity_checkpoints WHERE mission_id=?",
  ).get(fixture.missionId) as { checkpoint_id: string };
  const artifact = registerVerifiedArtifactFromBytes({
    mission_id: fixture.missionId,
    run_id: recovery.run.run_id,
    lease: gate.lease!,
    now_ms: BASE_MS + 2_110,
    idempotency_key: `artifact-${scope}`,
    logical_key: `artifact-${scope}`,
    kind: "PROOF_INPUT",
    media_type: "application/octet-stream",
    bytes: Buffer.from("artifact-crash-window\n", "utf8"),
    source_references: [{ checkpoint_id: checkpoint.checkpoint_id }],
    verification_references: [{ checkpoint_id: checkpoint.checkpoint_id }],
    created_at: iso(100),
    continuity_root: fixture.continuityRoot,
  });
  assert.equal(artifact.content_sha256, contentSha256);
  assert.equal(artifact.run_id, fixture.runId);
  assert.equal(readFileSync(blobPath, "utf8"), "artifact-crash-window\n");
  assert.equal((db.prepare(
    "SELECT COUNT(*) AS count FROM continuity_artifacts WHERE mission_id=?",
  ).get(fixture.missionId) as { count: number }).count, 1);
  assert.equal((db.prepare(
    "SELECT state FROM continuity_operations WHERE mission_id=?",
  ).get(fixture.missionId) as { state: string }).state, "COMMITTED");
  assert.equal((db.prepare(
    "SELECT COUNT(*) AS count FROM continuity_operations WHERE mission_id=?",
  ).get(fixture.missionId) as { count: number }).count, 1);
  assert.equal(readdirSync(artifactDirectory).filter((name) => name.endsWith(".bin")).length, 1);
  assert.equal(readdirSync(artifactDirectory).filter((name) => name.startsWith(".tmp-")).length, 0);
  assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "0\n");
});

test("FI-07: kill après rename CAS est réconcilié sans second effet", async () => {
  const fixture = createFixture({ create_run: false, initial_effect_count: 0 });
  const scope = nextId("fi-07-post-rename");
  const killed = await sigkillCheckpointWorker(
    fixture,
    "artifact_after_rename_before_sqlite",
    scope,
    "FAIL_ARTIFACT_AFTER_RENAME",
  );
  const contentSha256 = createHash("sha256").update("artifact-crash-window\n").digest("hex");
  const blobPath = join(
    fixture.continuityRoot,
    "artifacts",
    contentSha256.slice(0, 2),
    `${contentSha256}.bin`,
  );
  assert.equal(existsSync(blobPath), true);
  assert.equal((db.prepare(
    "SELECT COUNT(*) AS count FROM continuity_artifacts WHERE mission_id=?",
  ).get(fixture.missionId) as { count: number }).count, 0);
  assert.equal((db.prepare(
    "SELECT state FROM continuity_operations WHERE mission_id=?",
  ).get(fixture.missionId) as { state: string }).state, "STARTED");

  const stopProof = recordProcessExitStopProof({
    run_id: fixture.runId,
    pid: killed.pid,
    exit_code: killed.exitCode,
    signal: killed.signal,
    observed_at: iso(2_000),
    detail: "FI-07 writer killed after CAS rename before SQLite",
  });
  const recoveryRunId = nextId("fi-07-run-b");
  let sessionCalls = 0;
  const recoveryInput: Parameters<typeof beginSameCliRecovery>[0] = {
    mission_id: fixture.missionId,
    previous_run_id: fixture.runId,
    recovery_run_id: recoveryRunId,
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: nextId("fi-07-worker-b"),
    worker_process: captureWorkerProcessIdentity(process.pid),
    now_ms: BASE_MS + 2_000,
    created_at: iso(2_000),
    previous_stop_proof: stopProof,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    open_fresh_session(request) {
      sessionCalls += 1;
      const capsule = JSON.parse(request.capsule_bytes) as MissionCapsule;
      return {
        provider_session_id: nextId("fi-07-session-b"),
        raw_comprehension: gateResponse(fixture, capsule),
      };
    },
  };
  const recovery = beginSameCliRecovery(recoveryInput);
  assert.equal(beginSameCliRecovery(recoveryInput).recovery.recovery_id, recovery.recovery.recovery_id);
  assert.equal(sessionCalls, 1);
  assert.equal((db.prepare(
    "SELECT COUNT(*) AS count FROM continuity_artifacts WHERE mission_id=?",
  ).get(fixture.missionId) as { count: number }).count, 1);
  assert.equal((db.prepare(
    "SELECT state FROM continuity_operations WHERE mission_id=?",
  ).get(fixture.missionId) as { state: string }).state, "COMMITTED");
  assert.equal(readFileSync(blobPath, "utf8"), "artifact-crash-window\n");
  assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "0\n");
  const granted = completeSameCliRecovery({
    recovery_id: recovery.recovery.recovery_id,
    raw_comprehension: recovery.raw_comprehension,
    now_ms: BASE_MS + 2_100,
    ttl_ms: 1_000,
    decided_at: iso(2_100),
  });
  assert.equal(granted.passed, true);
  assert.equal(granted.lease?.run_id, recoveryRunId);
  assert.equal(getMissionRun(recoveryRunId)?.state, "ACTIVE");
  assert.equal(getMissionRun(recoveryRunId)?.access_mode, "WRITE");
  assert.equal((db.prepare(
    "SELECT status FROM continuity_recoveries WHERE recovery_id=?",
  ).get(recovery.recovery.recovery_id) as { status: string }).status, "GRANTED");
  const countsBeforeRetry = db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM continuity_operations WHERE mission_id=?) AS operations,
       (SELECT COUNT(*) FROM continuity_artifacts WHERE mission_id=?) AS artifacts,
       (SELECT COUNT(*) FROM continuity_recoveries WHERE mission_id=?) AS recoveries,
       (SELECT COUNT(*) FROM continuity_gate_results WHERE mission_id=?) AS gates,
       (SELECT COUNT(*) FROM continuity_lease_events WHERE mission_id=?) AS lease_events`,
  ).get(
    fixture.missionId,
    fixture.missionId,
    fixture.missionId,
    fixture.missionId,
    fixture.missionId,
  ) as Record<string, number>;
  assert.deepEqual({ ...countsBeforeRetry }, {
    operations: 1,
    artifacts: 1,
    recoveries: 1,
    gates: 1,
    lease_events: 3,
  });
  const grantedRetry = completeSameCliRecovery({
    recovery_id: recovery.recovery.recovery_id,
    raw_comprehension: recovery.raw_comprehension,
    now_ms: BASE_MS + 2_100,
    ttl_ms: 1_000,
    decided_at: iso(2_100),
  });
  assert.equal(grantedRetry.lease?.lease_id, granted.lease?.lease_id);
  assert.deepEqual({ ...db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM continuity_operations WHERE mission_id=?) AS operations,
       (SELECT COUNT(*) FROM continuity_artifacts WHERE mission_id=?) AS artifacts,
       (SELECT COUNT(*) FROM continuity_recoveries WHERE mission_id=?) AS recoveries,
       (SELECT COUNT(*) FROM continuity_gate_results WHERE mission_id=?) AS gates,
       (SELECT COUNT(*) FROM continuity_lease_events WHERE mission_id=?) AS lease_events`,
  ).get(
    fixture.missionId,
    fixture.missionId,
    fixture.missionId,
    fixture.missionId,
    fixture.missionId,
  ) as Record<string, number> }, { ...countsBeforeRetry });
  assert.equal(readFileSync(fixture.effectCountPath, "utf8"), "0\n");
});

test("Semantic Auditor: interface nulle par défaut et sorties strictes restent candidates", () => {
  assert.equal(semanticAuditor, null);
  assert.throws(() => parseSemanticAuditSuggestion({}), /champs exacts/);
  const parsed = parseSemanticAuditSuggestion({
    contradictions_candidate: [],
    missing_context_candidate: [],
    drift_candidate: [],
    narrative_handoff_candidate: [{
      suggestion_id: "suggestion-1",
      statement: "handoff possible",
      source_references: [{ event_id: "event-source" }],
    }],
    source_references: [{ event_id: "event-source" }],
  });
  assert.equal(parsed.narrative_handoff_candidate[0]?.suggestion_id, "suggestion-1");
});

test("Proof Pack: export byte-identique, hash global, sources brutes et faux PASS refusé", async () => {
  const fixture = createFixture();
  const lease = acquireInitialLease(fixture);
  recordShadowEvent({
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    source_key: "proof-run-start",
    kind: "run.started",
    payload: { provider: "test-provider", cli: "test-cli" },
    observed_at: iso(),
  });
  const manifestSha256 = sha256Canonical(fixture.capsule.current_diff_manifest as unknown as JsonValue);
  const verifyResult = await runObservedVerify(fixture.workspaceRoot);
  assert.equal(verifyResult.ok, true, verifyResult.summary);
  const observation = recordTestObservation({
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    lease,
    now_ms: BASE_MS + 10,
    acceptance_test_id: "test-runtime",
    idempotency_key: nextId("proof-test"),
    command_argv: ["npm", "test", "--silent"],
    cwd_ref: "workspace_root",
    workspace_root: fixture.workspaceRoot,
    input_manifest_sha256: manifestSha256,
    verify_result: verifyResult,
    started_at: iso(),
    finished_at: iso(10),
    continuity_root: fixture.continuityRoot,
  });
  const testView = {
    test_run_id: observation.test_run.test_run_id,
    test_id: observation.test_run.acceptance_test_id,
    command: observation.test_run.command_argv,
    outcome: observation.test_run.outcome,
    input_manifest_sha256: observation.test_run.input_manifest_sha256,
    output_artifact_id: observation.test_run.output_artifact_id,
  };
  const cursor = (db.prepare("SELECT MAX(rowid) AS cursor FROM audit_events").get() as { cursor: number }).cursor;
  const finalCapsule = compileMissionCapsule({
    project_id: fixture.projectId,
    mission_id: fixture.missionId,
    contract: fixture.contract,
    parent_capsule_id: fixture.capsule.capsule_id,
    resolved_failures: fixture.capsule.resolved_failures,
    source_event_cursor: cursor,
    verified_state: fixture.capsule.verified_state,
    memory_facts: [],
    active_decisions: fixture.capsule.active_decisions,
    required_files: fixture.capsule.required_files,
    artifact_manifest: [],
    current_diff_manifest: fixture.capsule.current_diff_manifest,
    tests_executed: [{
      id: "test-runtime",
      data: testView,
      source_references: [{ test_run_id: observation.test_run.test_run_id }],
    }],
    open_failures: [],
    permissions: fixture.capsule.permissions,
    budget_state: fixture.capsule.budget_state,
    next_safe_action: fixture.capsule.next_safe_action,
  });
  saveMissionCapsule(finalCapsule);
  recordVerifiedTestEvidence({
    mission_id: fixture.missionId,
    lease,
    now_ms: BASE_MS + 20,
    test_run_id: observation.test_run.test_run_id,
    created_at: iso(20),
  });
  recordVerifiedCriterionFromTest({
    mission_id: fixture.missionId,
    lease,
    now_ms: BASE_MS + 21,
    criterion_id: "dod-effect-once",
    test_run_id: observation.test_run.test_run_id,
    created_at: iso(21),
  });
  recordAiReviewCandidate({
    mission_id: fixture.missionId,
    idempotency_key: nextId("proof-ai"),
    claim_key: "review:claude-c",
    claim: { verdict_candidate: "PASS" },
    created_at: iso(22),
  });
  const checkpoint = createAtomicCheckpoint({
    lease,
    clock: () => BASE_MS + 100,
    capsule_id: finalCapsule.capsule_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
    modified_file_paths: ["state.txt"],
    artifact_manifest: finalCapsule.artifact_manifest as unknown as JsonValue[],
    current_diff: finalCapsule.current_diff_manifest as unknown as JsonValue,
    tests_executed: finalCapsule.tests_executed as unknown as JsonValue[],
    errors: [],
    decision_candidates: [],
    requested_status: "CLEAN",
    idempotency_scope: "proof-final",
  });
  assert.equal(checkpoint.status, "CLEAN");
  const first = buildMissionProofPack({
    mission_id: fixture.missionId,
    final_checkpoint_id: checkpoint.checkpoint_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
  });
  const second = buildMissionProofPack({
    mission_id: fixture.missionId,
    final_checkpoint_id: checkpoint.checkpoint_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
  });
  assert.equal(first.bytes.equals(second.bytes), true);
  assert.equal(first.proof_pack_sha256, second.proof_pack_sha256);
  assert.equal(first.pack.tests_remaining.length, 0);
  assert.equal(first.pack.definition_of_done_remaining.length, 0);
  assert.equal(first.pack.claims.verified.length, 2);
  assert.equal(first.pack.claims.candidate.length, 1);
  assert.equal(first.pack.review_findings.length, 1);
  const evidenceRow = db.prepare(
    "SELECT evidence_id, claim_json FROM continuity_evidence WHERE mission_id=? AND claim_key='test:test-runtime'",
  ).get(fixture.missionId) as { evidence_id: string; claim_json: string };
  db.exec("DROP TRIGGER continuity_evidence_no_update");
  try {
    db.prepare("UPDATE continuity_evidence SET claim_json=? WHERE evidence_id=?")
      .run(JSON.stringify({ tampered: true }), evidenceRow.evidence_id);
    const corruptedSourcePack = buildMissionProofPack({
      mission_id: fixture.missionId,
      final_checkpoint_id: checkpoint.checkpoint_id,
      workspace_root: fixture.workspaceRoot,
      continuity_root: fixture.continuityRoot,
    });
    assert.equal(corruptedSourcePack.pack.claims.verified.length, 1);
    assert.equal(corruptedSourcePack.pack.quarantined.some((item) =>
      (item as Record<string, JsonValue>).evidence_id === evidenceRow.evidence_id), true);
  } finally {
    db.prepare("UPDATE continuity_evidence SET claim_json=? WHERE evidence_id=?")
      .run(evidenceRow.claim_json, evidenceRow.evidence_id);
    db.exec(`CREATE TRIGGER continuity_evidence_no_update
      BEFORE UPDATE ON continuity_evidence
      BEGIN SELECT RAISE(ABORT, 'evidence is append-only'); END`);
  }
  assert.equal(verifyMissionProofPack(first.bytes, {
    workspace_root: fixture.workspaceRoot,
    continuity_root: fixture.continuityRoot,
  }).ok, true);
  const exportPath = writeProofPackAtomic(
    first.bytes,
    join(fixture.continuityRoot, "exports"),
    "proof-pack.json",
  );
  assert.equal(readFileSync(exportPath).equals(first.bytes), true);

  const tampered = JSON.parse(first.bytes.toString("utf8")) as Record<string, unknown>;
  (tampered.tests_executed as Array<Record<string, unknown>>)[0]!.outcome = "FAIL";
  assert.equal(verifyMissionProofPack(
    Buffer.from(JSON.stringify(tampered), "utf8"),
    { workspace_root: fixture.workspaceRoot, continuity_root: fixture.continuityRoot },
  ).ok, false);
});
