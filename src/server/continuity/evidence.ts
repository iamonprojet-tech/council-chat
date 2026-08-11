import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, resolve, sep } from "node:path";

import { db, insertAuditEvent } from "../db.ts";
import { redactDeep } from "../redact.ts";
import { getMissionCapsule } from "./capsule.ts";
import { canonicalJson, compareCodeUnits, sha256Canonical, type JsonValue } from "./canonical.ts";
import { getActiveMissionContract } from "./contract.ts";
import { assertAuthenticVerifyResult, type VerifyResult } from "../engine/verify_step.ts";
import { assertMissionFence, getMissionRun, type MissionLease } from "./lease.ts";
import {
  commitOperation,
  commitReconciledOperation,
  getOperation,
  markOperationUncertain,
  observeOperationEffect,
  observeReconciledOperationEffect,
  prepareOperation,
  quarantineOperation,
  rejectOperation,
  startOperation,
  type DurableOperation,
} from "./operation-journal.ts";
import { normalizeSourceReferences, type SourceReference } from "./source-reference.ts";

export type ArtifactKind = "FILE" | "DIFF" | "SNAPSHOT" | "MANIFEST" | "TEST_OUTPUT" | "AUDIT_BUNDLE" | "PROOF_INPUT";
export type ArtifactState = "CANDIDATE" | "VERIFIED" | "QUARANTINED";
export type TestOutcome = "PASS" | "FAIL" | "ERROR" | "INTERRUPTED" | "NOT_RUN";
export type EvidenceClassification = "VERIFIED" | "REJECTED" | "UNPROVEN" | "QUARANTINED" | "CANDIDATE";
export type EvidenceAuthority = "DETERMINISTIC_TEST" | "ARTIFACT_HASH" | "CHECKPOINT_HASH" | "CANONICAL_STATE" | "CANONICAL_DECISION" | "AI_REVIEW" | "SEMANTIC_SUGGESTION";

export interface ContinuityArtifact {
  artifact_id: string;
  mission_id: string;
  run_id: string | null;
  idempotency_key: string;
  logical_key: string;
  kind: ArtifactKind;
  storage_kind: "FILE" | "CONTENT_ADDRESS";
  storage_ref: string;
  media_type: string;
  byte_size: number | null;
  content_sha256: string | null;
  state: ArtifactState;
  source_references: SourceReference[];
  verification_references: SourceReference[];
  artifact_sha256: string;
  created_at: string;
}

export interface ContinuityTestRun {
  test_run_id: string;
  mission_id: string;
  run_id: string;
  contract_id: string;
  contract_sha256: string;
  acceptance_test_id: string;
  idempotency_key: string;
  command_argv: string[];
  cwd_ref: string;
  input_manifest_sha256: string | null;
  ran: boolean;
  outcome: TestOutcome;
  exit_code: number | null;
  signal: string | null;
  timed_out: boolean;
  isolated: boolean;
  duration_ms: number | null;
  stdout_truncated: boolean;
  stderr_truncated: boolean;
  output_artifact_id: string | null;
  source_event_id: string;
  test_run_sha256: string;
  started_at: string;
  finished_at: string | null;
}

export interface ContinuityEvidence {
  evidence_id: string;
  mission_id: string;
  idempotency_key: string;
  claim_key: string;
  claim: Record<string, JsonValue>;
  classification: EvidenceClassification;
  authority_kind: EvidenceAuthority;
  authority_ref_id: string | null;
  source_references: SourceReference[];
  supersedes_evidence_id: string | null;
  evidence_sha256: string;
  created_at: string;
}

interface ArtifactRow extends Omit<ContinuityArtifact, "source_references" | "verification_references"> {
  source_refs_json: string;
  verification_refs_json: string;
}

interface TestRow extends Omit<ContinuityTestRun, "command_argv" | "ran" | "timed_out" | "isolated" | "stdout_truncated" | "stderr_truncated"> {
  command_argv_json: string;
  ran: number;
  timed_out: number;
  isolated: number;
  stdout_truncated: number;
  stderr_truncated: number;
}

interface EvidenceRow extends Omit<ContinuityEvidence, "claim" | "source_references"> {
  claim_json: string;
  source_refs_json: string;
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${field}: valeur non vide requise`);
  return value.trim();
}

function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function artifactLogical(record: Omit<ContinuityArtifact, "artifact_id" | "artifact_sha256">): JsonValue {
  const { created_at: _createdAt, ...logical } = record;
  return logical as unknown as JsonValue;
}

function rowToArtifact(row: ArtifactRow): ContinuityArtifact {
  return {
    ...row,
    source_references: JSON.parse(row.source_refs_json) as SourceReference[],
    verification_references: JSON.parse(row.verification_refs_json) as SourceReference[],
  };
}

function rowToTest(row: TestRow): ContinuityTestRun {
  return {
    ...row,
    command_argv: JSON.parse(row.command_argv_json) as string[],
    ran: row.ran === 1,
    timed_out: row.timed_out === 1,
    isolated: row.isolated === 1,
    stdout_truncated: row.stdout_truncated === 1,
    stderr_truncated: row.stderr_truncated === 1,
  };
}

function rowToEvidence(row: EvidenceRow): ContinuityEvidence {
  return {
    ...row,
    claim: JSON.parse(row.claim_json) as Record<string, JsonValue>,
    source_references: JSON.parse(row.source_refs_json) as SourceReference[],
  };
}

export function getContinuityArtifact(artifactId: string): ContinuityArtifact | null {
  const row = db.prepare("SELECT * FROM continuity_artifacts WHERE artifact_id=?")
    .get(artifactId) as unknown as ArtifactRow | undefined;
  return row ? rowToArtifact(row) : null;
}

export function getContinuityTestRun(testRunId: string): ContinuityTestRun | null {
  const row = db.prepare("SELECT * FROM continuity_test_runs WHERE test_run_id=?")
    .get(testRunId) as unknown as TestRow | undefined;
  return row ? rowToTest(row) : null;
}

function validateRun(missionId: string, runId: string | null): void {
  if (runId === null) return;
  const run = getMissionRun(runId);
  if (!run || run.mission_id !== missionId) throw new Error("artefact/preuve: run hors mission");
  if (new Set(["INTERRUPTED", "COMPLETED", "FAILED", "QUARANTINED", "GATE_REJECTED"])
    .has(run.state)) {
    throw new Error("artefact/preuve: run terminal interdit");
  }
}

function configuredRoot(inputRoot: string): string {
  const configured = process.env.BOBY_CONTINUITY_ROOT;
  if (!configured || resolve(configured) !== resolve(inputRoot)) {
    throw new Error("artefact: BOBY_CONTINUITY_ROOT exact requis");
  }
  mkdirSync(inputRoot, { recursive: true, mode: 0o700 });
  const root = realpathSync.native(inputRoot);
  if (root !== resolve(inputRoot)) throw new Error("artefact: racine symlinkée interdite");
  return root;
}

function writeAll(fd: number, bytes: Uint8Array): void {
  let offset = 0;
  while (offset < bytes.byteLength) offset += writeSync(fd, bytes, offset, bytes.byteLength - offset);
}

function contentAddressedRef(sha256: string): string {
  return `artifacts/${sha256.slice(0, 2)}/${sha256}.bin`;
}

export type ArtifactRegistrationFailpoint =
  | "after_prepared_before_started"
  | "after_started_before_effect"
  | "after_temp_fsync_before_rename"
  | "after_rename_before_sqlite"
  | "after_effect_before_observed"
  | "after_effect_observed_before_committed";

function runArtifactLabFailpoint(
  callback: ((stage: ArtifactRegistrationFailpoint) => void) | undefined,
  stage: ArtifactRegistrationFailpoint,
): void {
  if (!callback) return;
  if (process.env.NODE_ENV !== "test" || process.env.BOBY_CONTINUITY_LAB_FAILPOINTS !== "1") {
    throw new Error("artefact failpoint: laboratoire test explicite requis");
  }
  callback(stage);
}

function writeContentAddressed(
  root: string,
  bytes: Uint8Array,
  sha256: string,
  operationId: string,
  labFailpoint?: (stage: ArtifactRegistrationFailpoint) => void,
): string {
  if (!/^operation-[a-f0-9]{64}$/.test(operationId)) {
    throw new Error("artefact: operation_id canonique requis");
  }
  const relativePath = contentAddressedRef(sha256);
  const finalPath = resolve(root, relativePath);
  if (!finalPath.startsWith(root + sep)) throw new Error("artefact: chemin hors racine");
  const parent = dirname(finalPath);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (realpathSync.native(parent) !== parent) throw new Error("artefact: parent symlinké interdit");
  if (existsSync(finalPath)) {
    if (!lstatSync(finalPath).isFile() || lstatSync(finalPath).isSymbolicLink()
        || sha256Bytes(readFileSync(finalPath)) !== sha256) {
      throw new Error("artefact: collision contenu adressé");
    }
    return relativePath;
  }
  const tempPath = resolve(parent, `.tmp-${operationId}`);
  const fd = openSync(tempPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    writeAll(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  if (sha256Bytes(readFileSync(tempPath)) !== sha256) {
    unlinkSync(tempPath);
    throw new Error("artefact: hash temporaire incorrect");
  }
  runArtifactLabFailpoint(labFailpoint, "after_temp_fsync_before_rename");
  renameSync(tempPath, finalPath);
  const directoryFd = openSync(parent, constants.O_RDONLY | constants.O_DIRECTORY);
  try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
  runArtifactLabFailpoint(labFailpoint, "after_rename_before_sqlite");
  return relativePath;
}

type ArtifactRecord = Omit<ContinuityArtifact, "artifact_id" | "artifact_sha256">;

function artifactIdentity(record: ArtifactRecord): { artifact_id: string; artifact_sha256: string } {
  const logical = artifactLogical(record);
  const artifact_sha256 = sha256Canonical(logical);
  return { artifact_id: `artifact-${artifact_sha256}`, artifact_sha256 };
}

function assertArtifactIdentityAvailable(record: ArtifactRecord): ContinuityArtifact | null {
  const identity = artifactIdentity(record);
  const byIdempotency = db.prepare(
    "SELECT * FROM continuity_artifacts WHERE mission_id=? AND idempotency_key=?",
  ).get(record.mission_id, record.idempotency_key) as unknown as ArtifactRow | undefined;
  if (byIdempotency) {
    if (byIdempotency.artifact_sha256 !== identity.artifact_sha256
        || byIdempotency.artifact_id !== identity.artifact_id) {
      throw new Error("artefact: conflit d'idempotence");
    }
  }
  const byLogicalKey = db.prepare(
    "SELECT * FROM continuity_artifacts WHERE mission_id=? AND logical_key=?",
  ).get(record.mission_id, record.logical_key) as unknown as ArtifactRow | undefined;
  if (byLogicalKey && (byLogicalKey.artifact_sha256 !== identity.artifact_sha256
      || byLogicalKey.artifact_id !== identity.artifact_id)) {
    throw new Error("artefact: conflit de clé logique");
  }
  return byIdempotency ? rowToArtifact(byIdempotency) : null;
}

function saveArtifact(record: ArtifactRecord): ContinuityArtifact {
  const identity = artifactIdentity(record);
  const existing = assertArtifactIdentityAvailable(record);
  if (existing) return existing;
  db.prepare(
    `INSERT INTO continuity_artifacts
       (artifact_id, mission_id, run_id, idempotency_key, logical_key, kind,
        storage_kind, storage_ref, media_type, byte_size, content_sha256, state,
        source_refs_json, verification_refs_json, artifact_sha256, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    identity.artifact_id,
    record.mission_id,
    record.run_id,
    record.idempotency_key,
    record.logical_key,
    record.kind,
    record.storage_kind,
    record.storage_ref,
    record.media_type,
    record.byte_size,
    record.content_sha256,
    record.state,
    canonicalJson(record.source_references as unknown as JsonValue),
    canonicalJson(record.verification_references as unknown as JsonValue),
    identity.artifact_sha256,
    record.created_at,
  );
  return getContinuityArtifact(identity.artifact_id)!;
}

export function registerCandidateArtifact(input: {
  mission_id: string;
  run_id?: string | null;
  idempotency_key: string;
  logical_key: string;
  kind: ArtifactKind;
  storage_ref: string;
  media_type: string;
  source_references: SourceReference[];
  created_at: string;
}): ContinuityArtifact {
  validateRun(input.mission_id, input.run_id ?? null);
  return saveArtifact({
    mission_id: requireText(input.mission_id, "mission_id"),
    run_id: input.run_id ?? null,
    idempotency_key: requireText(input.idempotency_key, "idempotency_key"),
    logical_key: requireText(input.logical_key, "logical_key"),
    kind: input.kind,
    storage_kind: "FILE",
    storage_ref: requireText(input.storage_ref, "storage_ref"),
    media_type: requireText(input.media_type, "media_type"),
    byte_size: null,
    content_sha256: null,
    state: "CANDIDATE",
    source_references: normalizeSourceReferences(input.source_references),
    verification_references: [],
    created_at: requireText(input.created_at, "created_at"),
  });
}

export function registerVerifiedArtifactFromBytes(input: {
  mission_id: string;
  run_id?: string | null;
  lease: MissionLease;
  now_ms: number;
  idempotency_key: string;
  logical_key: string;
  kind: ArtifactKind;
  media_type: string;
  bytes: Uint8Array;
  source_references: SourceReference[];
  verification_references: SourceReference[];
  created_at: string;
  continuity_root: string;
  lab_failpoint?: (stage: ArtifactRegistrationFailpoint) => void;
}): ContinuityArtifact {
  validateRun(input.mission_id, input.run_id ?? null);
  if (input.lease.mission_id !== input.mission_id
      || (input.run_id !== undefined && input.run_id !== null && input.lease.run_id !== input.run_id)) {
    throw new Error("artefact: lease hors run/mission");
  }
  const runId = input.run_id ?? null;
  if (runId === null) throw new Error("artefact: run_id requis pour journal durable");
  const contentSha256 = sha256Bytes(input.bytes);
  let record: ArtifactRecord = {
    mission_id: requireText(input.mission_id, "mission_id"),
    run_id: input.run_id ?? null,
    idempotency_key: requireText(input.idempotency_key, "idempotency_key"),
    logical_key: requireText(input.logical_key, "logical_key"),
    kind: input.kind,
    storage_kind: "CONTENT_ADDRESS",
    storage_ref: contentAddressedRef(contentSha256),
    media_type: requireText(input.media_type, "media_type"),
    byte_size: input.bytes.byteLength,
    content_sha256: contentSha256,
    state: "VERIFIED",
    source_references: normalizeSourceReferences(input.source_references),
    verification_references: normalizeSourceReferences(input.verification_references),
    created_at: requireText(input.created_at, "created_at"),
  };
  const operationId = `operation-${sha256Canonical({
    mission_id: input.mission_id,
    idempotency_key: `artifact:${record.idempotency_key}`,
  })}`;
  const priorOperation = getOperation(operationId);
  if (priorOperation?.state === "REJECTED") {
    const priorArtifact = priorOperation.target.artifact;
    if (priorArtifact === null || typeof priorArtifact !== "object" || Array.isArray(priorArtifact)
        || typeof priorArtifact.run_id !== "string") {
      throw new Error("artefact: retry sans cible canonique");
    }
    const retryRecord = { ...record, run_id: priorArtifact.run_id };
    if (canonicalJson(retryRecord as unknown as JsonValue) !== canonicalJson(priorArtifact)) {
      throw new Error("artefact: retry conflictuel");
    }
    record = retryRecord;
  }
  const existing = assertArtifactIdentityAvailable(record);
  const identity = artifactIdentity(record);
  const contract = getActiveMissionContract(input.mission_id);
  if (!contract) throw new Error("artefact: Mission Contract actif requis");
  const prepared = prepareOperation({
    project_id: contract.project_id,
    mission_id: input.mission_id,
    run_id: runId,
    lease: input.lease,
    idempotency_key: `artifact:${record.idempotency_key}`,
    action_type: "continuity.artifact.register",
    target: {
      artifact_id: identity.artifact_id,
      artifact_sha256: identity.artifact_sha256,
      logical_key: record.logical_key,
      storage_ref: record.storage_ref,
      content_sha256: record.content_sha256,
      byte_size: record.byte_size,
      artifact: record as unknown as JsonValue,
    },
    precondition_hashes: {
      source_references_sha256: sha256Canonical(record.source_references as unknown as JsonValue),
      verification_references_sha256: sha256Canonical(record.verification_references as unknown as JsonValue),
    },
    now_ms: input.now_ms,
    prepared_at: record.created_at,
  });
  if (prepared.operation.operation_id !== operationId) {
    throw new Error("artefact: operation_id incohérent");
  }
  if (prepared.operation.state === "COMMITTED") {
    const root = configuredRoot(input.continuity_root);
    writeContentAddressed(root, input.bytes, contentSha256, operationId);
    if (!existing) throw new Error("artefact: opération COMMITTED sans ligne canonique");
    return existing;
  }
  try {
    runArtifactLabFailpoint(input.lab_failpoint, "after_prepared_before_started");
    assertMissionFence(input.lease, input.now_ms);
    let operation = getOperation(operationId)!;
    if (operation.state === "PREPARED") {
      operation = startOperation({
        operation_id: operationId,
        lease: input.lease,
        now_ms: input.now_ms,
        started_at: input.created_at,
      });
    }
    runArtifactLabFailpoint(input.lab_failpoint, "after_started_before_effect");
    const root = configuredRoot(input.continuity_root);
    if (operation.state === "STARTED") {
      const storageRef = writeContentAddressed(
        root,
        input.bytes,
        contentSha256,
        operationId,
        input.lab_failpoint,
      );
      if (storageRef !== record.storage_ref) throw new Error("artefact: référence de stockage incohérente");
      runArtifactLabFailpoint(input.lab_failpoint, "after_effect_before_observed");
      operation = observeOperationEffect({
        operation_id: operationId,
        lease: input.lease,
        now_ms: input.now_ms,
        effect_evidence: {
          storage_ref: storageRef,
          content_sha256: sha256Bytes(readFileSync(resolve(root, storageRef))),
          byte_size: input.bytes.byteLength,
        },
      });
    }
    if (operation.state !== "EFFECT_OBSERVED") {
      throw new Error(`artefact: état opération non réconciliable ${operation.state}`);
    }
    runArtifactLabFailpoint(input.lab_failpoint, "after_effect_observed_before_committed");
    const artifact = saveArtifact(record);
    commitOperation({
      operation_id: operationId,
      lease: input.lease,
      now_ms: input.now_ms,
      reconciliation_result: {
        decision: "CAS_AND_SQLITE_PROVED",
        artifact_id: artifact.artifact_id,
      },
      committed_at: input.created_at,
    });
    return artifact;
  } catch (error) {
    if (getOperation(operationId)?.state === "STARTED") {
      markOperationUncertain({
        operation_id: operationId,
        failure_reason: error instanceof Error ? error.message : String(error),
      });
    }
    throw error;
  }
}

export function reconcileInterruptedArtifactOperation(input: {
  operation: DurableOperation;
  continuity_root: string;
  detected_at: string;
}): { decision: "AUTO_RECOVERED" | "RETRY_SAFE" | "SAFE_QUARANTINED"; operation: DurableOperation } {
  const operation = getOperation(input.operation.operation_id);
  if (!operation || operation.action_type !== "continuity.artifact.register"
      || operation.action_class !== "RECONCILABLE") {
    throw new Error("artefact reconciliation: opération incompatible");
  }
  if (operation.state === "COMMITTED") return { decision: "AUTO_RECOVERED", operation };
  const rawArtifact = operation.target.artifact;
  if (rawArtifact === null || typeof rawArtifact !== "object" || Array.isArray(rawArtifact)) {
    throw new Error("artefact reconciliation: cible canonique absente");
  }
  const record = rawArtifact as unknown as ArtifactRecord;
  const identity = artifactIdentity(record);
  if (operation.target.artifact_id !== identity.artifact_id
      || operation.target.artifact_sha256 !== identity.artifact_sha256
      || operation.target.logical_key !== record.logical_key
      || operation.target.storage_ref !== record.storage_ref
      || operation.target.content_sha256 !== record.content_sha256) {
    throw new Error("artefact reconciliation: identité cible incohérente");
  }
  const root = configuredRoot(input.continuity_root);
  const finalPath = resolve(root, record.storage_ref);
  if (!finalPath.startsWith(root + sep)) throw new Error("artefact reconciliation: chemin hors racine");
  const parent = dirname(finalPath);
  const tempPath = resolve(parent, `.tmp-${operation.operation_id}`);
  const stored = getContinuityArtifact(identity.artifact_id);
  const blobPresent = existsSync(finalPath);
  const blobExact = blobPresent && lstatSync(finalPath).isFile()
    && !lstatSync(finalPath).isSymbolicLink()
    && sha256Bytes(readFileSync(finalPath)) === record.content_sha256;
  const tempPresent = existsSync(tempPath);
  const tempExact = tempPresent && lstatSync(tempPath).isFile()
    && !lstatSync(tempPath).isSymbolicLink()
    && sha256Bytes(readFileSync(tempPath)) === record.content_sha256;
  try {
    if (blobExact) {
      if (tempPresent) {
        if (!tempExact) throw new Error("artefact reconciliation: temporaire divergent");
        unlinkSync(tempPath);
        const directoryFd = openSync(parent, constants.O_RDONLY | constants.O_DIRECTORY);
        try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
      }
      assertArtifactIdentityAvailable(record);
      let reconciled = getOperation(operation.operation_id)!;
      if (reconciled.state === "STARTED" || reconciled.state === "UNCERTAIN") {
        reconciled = observeReconciledOperationEffect({
          operation_id: reconciled.operation_id,
          effect_evidence: {
            storage_ref: record.storage_ref,
            content_sha256: record.content_sha256,
            byte_size: record.byte_size,
            reconciliation: "CAS_HASH_VERIFIED",
          },
        });
      }
      if (reconciled.state !== "EFFECT_OBSERVED") {
        throw new Error(`artefact reconciliation: état inattendu ${reconciled.state}`);
      }
      const artifact = stored ?? saveArtifact(record);
      reconciled = commitReconciledOperation({
        operation_id: reconciled.operation_id,
        reconciliation_result: {
          decision: "CAS_PRESENT_SQLITE_ATTACHED",
          artifact_id: artifact.artifact_id,
          content_sha256: record.content_sha256,
        },
        committed_at: input.detected_at,
      });
      return { decision: "AUTO_RECOVERED", operation: reconciled };
    }
    if (!blobPresent && !stored && (!tempPresent || tempExact)) {
      if (tempExact) {
        unlinkSync(tempPath);
        const directoryFd = openSync(parent, constants.O_RDONLY | constants.O_DIRECTORY);
        try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
      }
      const rejected = rejectOperation({
        operation_id: operation.operation_id,
        failure_reason: "CAS and SQLite effect absent",
        reconciliation_result: { decision: "EFFECT_ABSENT_RETRY_SAFE" },
      });
      return { decision: "RETRY_SAFE", operation: rejected };
    }
  } catch (error) {
    const current = getOperation(operation.operation_id)!;
    if (current.state === "COMMITTED" || current.state === "REJECTED") throw error;
  }
  const quarantined = quarantineOperation({
    operation_id: operation.operation_id,
    failure_reason: blobPresent ? "CAS divergent ou conflit SQLite" : "SQLite sans CAS exact",
      reconciliation_result: {
        decision: "SAFE_QUARANTINED",
        blob_present: blobPresent,
        blob_exact: blobExact,
        temp_present: tempPresent,
        temp_exact: tempExact,
        sqlite_present: stored !== null,
    },
  });
  return { decision: "SAFE_QUARANTINED", operation: quarantined };
}

function deriveOutcome(result: VerifyResult): TestOutcome {
  if (!result.ran) return "NOT_RUN";
  if (result.timedOut || result.signal !== null) return "INTERRUPTED";
  if (result.exitCode === null) return "ERROR";
  if (result.exitCode === 0 && result.isolated
      && !result.stdoutTruncated && !result.stderrTruncated) return "PASS";
  return "FAIL";
}

export function recordTestObservation(input: {
  mission_id: string;
  run_id: string;
  lease: MissionLease;
  now_ms: number;
  acceptance_test_id: string;
  idempotency_key: string;
  command_argv: string[];
  cwd_ref: string;
  workspace_root: string;
  input_manifest_sha256: string | null;
  verify_result: VerifyResult;
  started_at: string;
  finished_at: string | null;
  continuity_root: string;
}): { test_run: ContinuityTestRun; output_artifact: ContinuityArtifact | null } {
  validateRun(input.mission_id, input.run_id);
  if (input.lease.mission_id !== input.mission_id || input.lease.run_id !== input.run_id) {
    throw new Error("test evidence: lease hors run/mission");
  }
  assertMissionFence(input.lease, input.now_ms);
  assertAuthenticVerifyResult(input.verify_result);
  const cwdRef = requireText(input.cwd_ref, "cwd_ref");
  if (input.verify_result.ran) {
    let workspaceRoot: string;
    try {
      workspaceRoot = realpathSync.native(input.workspace_root);
    } catch {
      throw new Error("test evidence: workspace_root canonique requis");
    }
    if (cwdRef !== "workspace_root" || input.verify_result.cwd !== workspaceRoot) {
      throw new Error("test evidence: cwd du receipt VERIFY différent du workspace_root");
    }
  }
  const contract = getActiveMissionContract(input.mission_id);
  const expected = contract?.acceptance_tests.find((test) => test.test_id === input.acceptance_test_id);
  if (!contract || !expected || canonicalJson(expected.command) !== canonicalJson(input.command_argv)) {
    throw new Error("test evidence: commande différente du Mission Contract");
  }
  if (input.verify_result.ran && input.verify_result.command !== input.command_argv.join(" ")) {
    throw new Error("test evidence: commande VERIFY différente du Mission Contract");
  }
  const result = input.verify_result;
  const outcome = deriveOutcome(result);
  const redacted = redactDeep({ stdout: result.stdout, stderr: result.stderr });
  const outputBytes = Buffer.from(canonicalJson(redacted), "utf8");
  const outputSha256 = sha256Bytes(outputBytes);
  const existing = db.prepare(
    "SELECT * FROM continuity_test_runs WHERE mission_id=? AND idempotency_key=?",
  ).get(input.mission_id, input.idempotency_key) as unknown as TestRow | undefined;
  if (existing) {
    const artifact = existing.output_artifact_id ? getContinuityArtifact(existing.output_artifact_id) : null;
    const same = existing.run_id === input.run_id
      && existing.contract_id === contract.contract_id
      && existing.contract_sha256 === contract.contract_sha256
      && existing.acceptance_test_id === input.acceptance_test_id
      && existing.command_argv_json === canonicalJson(input.command_argv)
      && existing.cwd_ref === cwdRef
      && existing.input_manifest_sha256 === input.input_manifest_sha256
      && existing.ran === (result.ran ? 1 : 0)
      && existing.outcome === outcome
      && existing.exit_code === result.exitCode
      && existing.signal === result.signal
      && existing.timed_out === (result.timedOut ? 1 : 0)
      && existing.isolated === (result.isolated ? 1 : 0)
      && existing.duration_ms === result.durationMs
      && existing.stdout_truncated === (result.stdoutTruncated ? 1 : 0)
      && existing.stderr_truncated === (result.stderrTruncated ? 1 : 0)
      && existing.started_at === input.started_at
      && existing.finished_at === input.finished_at
      && (result.ran ? artifact?.content_sha256 === outputSha256 : artifact === null);
    if (!same) throw new Error("test evidence: conflit d'idempotence");
    return { test_run: rowToTest(existing), output_artifact: artifact };
  }
  if (!result.ran && (result.exitCode !== null || input.input_manifest_sha256 !== null)) {
    throw new Error("test evidence: NOT_RUN ne peut porter résultat/manifeste");
  }
  if (outcome === "PASS" && (!input.input_manifest_sha256 || input.finished_at === null)) {
    throw new Error("test evidence: PASS exige manifeste et fin observée");
  }
  const eventPayload: Record<string, JsonValue> = {
    mission_id: input.mission_id,
    run_id: input.run_id,
    acceptance_test_id: input.acceptance_test_id,
    contract_id: contract.contract_id,
    contract_sha256: contract.contract_sha256,
    command_argv: input.command_argv,
    cwd_ref: cwdRef,
    ran: result.ran,
    outcome,
    exit_code: result.exitCode,
    signal: result.signal,
    timed_out: result.timedOut,
    isolated: result.isolated,
    stdout_truncated: result.stdoutTruncated,
    stderr_truncated: result.stderrTruncated,
    input_manifest_sha256: input.input_manifest_sha256,
    output_sha256: outputSha256,
  };
  const event = insertAuditEvent("continuity.test.observed", "continuity.verifier", eventPayload);
  const outputArtifact = result.ran
    ? registerVerifiedArtifactFromBytes({
        mission_id: input.mission_id,
        run_id: input.run_id,
        lease: input.lease,
        now_ms: input.now_ms,
        idempotency_key: `test-output:${input.idempotency_key}`,
        logical_key: `test-output:${input.acceptance_test_id}:${input.idempotency_key}`,
        kind: "TEST_OUTPUT",
        media_type: "application/json",
        bytes: outputBytes,
        source_references: [{ event_id: event.id }],
        verification_references: [{ event_id: event.id }],
        created_at: input.finished_at ?? input.started_at,
        continuity_root: input.continuity_root,
      })
    : null;
  const logical: JsonValue = {
    mission_id: input.mission_id,
    run_id: input.run_id,
    contract_id: contract.contract_id,
    contract_sha256: contract.contract_sha256,
    acceptance_test_id: input.acceptance_test_id,
    idempotency_key: requireText(input.idempotency_key, "idempotency_key"),
    command_argv: input.command_argv,
    cwd_ref: cwdRef,
    input_manifest_sha256: input.input_manifest_sha256,
    ran: result.ran,
    outcome,
    exit_code: result.exitCode,
    signal: result.signal,
    timed_out: result.timedOut,
    isolated: result.isolated,
    duration_ms: result.durationMs,
    stdout_truncated: result.stdoutTruncated,
    stderr_truncated: result.stderrTruncated,
    output_sha256: outputSha256,
    output_artifact_id: outputArtifact?.artifact_id ?? null,
    source_event_id: event.id,
    started_at: input.started_at,
    finished_at: input.finished_at,
  };
  const testRunSha256 = sha256Canonical(logical);
  const testRunId = `test-${testRunSha256}`;
  db.prepare(
    `INSERT INTO continuity_test_runs
       (test_run_id, mission_id, run_id, acceptance_test_id, idempotency_key,
        contract_id, contract_sha256, command_argv_json, cwd_ref, input_manifest_sha256, ran, outcome, exit_code,
        signal, timed_out, isolated, duration_ms, stdout_truncated, stderr_truncated,
        output_artifact_id, source_event_id, test_run_sha256, started_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    testRunId,
    input.mission_id,
    input.run_id,
    input.acceptance_test_id,
    input.idempotency_key,
    contract.contract_id,
    contract.contract_sha256,
    canonicalJson(input.command_argv),
    cwdRef,
    input.input_manifest_sha256,
    result.ran ? 1 : 0,
    outcome,
    result.exitCode,
    result.signal,
    result.timedOut ? 1 : 0,
    result.isolated ? 1 : 0,
    result.durationMs,
    result.stdoutTruncated ? 1 : 0,
    result.stderrTruncated ? 1 : 0,
    outputArtifact?.artifact_id ?? null,
    event.id,
    testRunSha256,
    input.started_at,
    input.finished_at,
  );
  return { test_run: getContinuityTestRun(testRunId)!, output_artifact: outputArtifact };
}

function saveEvidence(input: {
  mission_id: string;
  idempotency_key: string;
  claim_key: string;
  claim: Record<string, JsonValue>;
  classification: EvidenceClassification;
  authority_kind: EvidenceAuthority;
  authority_ref_id: string | null;
  source_references: SourceReference[];
  supersedes_evidence_id?: string | null;
  created_at: string;
}): ContinuityEvidence {
  const references = input.source_references.length === 0 ? [] : normalizeSourceReferences(input.source_references);
  const logical: JsonValue = {
    mission_id: input.mission_id,
    idempotency_key: input.idempotency_key,
    claim_key: input.claim_key,
    claim: input.claim,
    classification: input.classification,
    authority_kind: input.authority_kind,
    authority_ref_id: input.authority_ref_id,
    source_references: references,
    supersedes_evidence_id: input.supersedes_evidence_id ?? null,
  };
  const evidenceSha256 = sha256Canonical(logical);
  const evidenceId = `evidence-${evidenceSha256}`;
  const existing = db.prepare(
    "SELECT * FROM continuity_evidence WHERE mission_id=? AND idempotency_key=?",
  ).get(input.mission_id, input.idempotency_key) as unknown as EvidenceRow | undefined;
  if (existing) {
    if (existing.evidence_sha256 !== evidenceSha256) throw new Error("evidence: conflit d'idempotence");
    return rowToEvidence(existing);
  }
  db.prepare(
    `INSERT INTO continuity_evidence
       (evidence_id, mission_id, idempotency_key, claim_key, claim_json,
        classification, authority_kind, authority_ref_id, source_refs_json,
        supersedes_evidence_id, evidence_sha256, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    evidenceId,
    input.mission_id,
    input.idempotency_key,
    input.claim_key,
    canonicalJson(input.claim),
    input.classification,
    input.authority_kind,
    input.authority_ref_id,
    canonicalJson(references as unknown as JsonValue),
    input.supersedes_evidence_id ?? null,
    evidenceSha256,
    input.created_at,
  );
  return rowToEvidence(db.prepare("SELECT * FROM continuity_evidence WHERE evidence_id=?")
    .get(evidenceId) as unknown as EvidenceRow);
}

function assertFreshPassingTest(missionId: string, testRunId: string): ContinuityTestRun {
  const testRun = getContinuityTestRun(testRunId);
  if (!testRun || testRun.mission_id !== missionId || testRun.outcome !== "PASS"
      || !testRun.ran || !testRun.isolated || testRun.exit_code !== 0 || testRun.timed_out
      || testRun.stdout_truncated || testRun.stderr_truncated) {
    throw new Error("evidence: test PASS canonique isolé requis");
  }
  const contract = getActiveMissionContract(missionId);
  if (!contract || testRun.contract_id !== contract.contract_id
      || testRun.contract_sha256 !== contract.contract_sha256) {
    throw new Error("evidence: test lié à un ancien Mission Contract");
  }
  const latest = db.prepare(
    `SELECT capsule_id FROM continuity_capsules WHERE mission_id=?
     ORDER BY source_event_cursor DESC, capsule_id COLLATE BINARY DESC LIMIT 1`,
  ).get(missionId) as { capsule_id: string } | undefined;
  const capsule = latest ? getMissionCapsule(latest.capsule_id) : null;
  if (!capsule || testRun.input_manifest_sha256 !== sha256Canonical(capsule.current_diff_manifest as unknown as JsonValue)) {
    throw new Error("evidence: résultat de test stale ou Capsule absente");
  }
  return testRun;
}

export function recordVerifiedTestEvidence(input: {
  mission_id: string;
  lease: MissionLease;
  now_ms: number;
  test_run_id: string;
  created_at: string;
}): ContinuityEvidence {
  if (input.lease.mission_id !== input.mission_id) throw new Error("evidence: lease hors mission");
  assertMissionFence(input.lease, input.now_ms);
  const testRun = assertFreshPassingTest(input.mission_id, input.test_run_id);
  return saveEvidence({
    mission_id: input.mission_id,
    idempotency_key: `verified-test:${testRun.acceptance_test_id}:${testRun.test_run_id}`,
    claim_key: `test:${testRun.acceptance_test_id}`,
    claim: { test_id: testRun.acceptance_test_id, outcome: "PASS", test_run_id: testRun.test_run_id },
    classification: "VERIFIED",
    authority_kind: "DETERMINISTIC_TEST",
    authority_ref_id: testRun.test_run_id,
    source_references: [{ test_run_id: testRun.test_run_id }],
    created_at: input.created_at,
  });
}

export function recordVerifiedCriterionFromTest(input: {
  mission_id: string;
  lease: MissionLease;
  now_ms: number;
  criterion_id: string;
  test_run_id: string;
  created_at: string;
}): ContinuityEvidence {
  if (input.lease.mission_id !== input.mission_id) throw new Error("evidence: lease hors mission");
  assertMissionFence(input.lease, input.now_ms);
  const testRun = assertFreshPassingTest(input.mission_id, input.test_run_id);
  const contract = getActiveMissionContract(input.mission_id);
  const criterion = contract?.definition_of_done.find((item) => item.criterion_id === input.criterion_id && item.required);
  if (!criterion) throw new Error("evidence: critère DoD obligatoire introuvable");
  if (!criterion.acceptance_test_ids.includes(testRun.acceptance_test_id)) {
    throw new Error("evidence: test non lié au critère DoD");
  }
  return saveEvidence({
    mission_id: input.mission_id,
    idempotency_key: `verified-criterion:${input.criterion_id}:${testRun.test_run_id}`,
    claim_key: `criterion:${input.criterion_id}`,
    claim: { criterion_id: input.criterion_id, satisfied_by_test_run_id: testRun.test_run_id },
    classification: "VERIFIED",
    authority_kind: "DETERMINISTIC_TEST",
    authority_ref_id: testRun.test_run_id,
    source_references: [{ test_run_id: testRun.test_run_id }],
    created_at: input.created_at,
  });
}

export function recordUnprovenEvidence(input: {
  mission_id: string;
  idempotency_key: string;
  claim_key: string;
  claim: Record<string, JsonValue>;
  source_references?: SourceReference[];
  created_at: string;
}): ContinuityEvidence {
  return saveEvidence({
    ...input,
    classification: "UNPROVEN",
    authority_kind: "CANONICAL_STATE",
    authority_ref_id: null,
    source_references: input.source_references ?? [],
  });
}

export function recordAiReviewCandidate(input: {
  mission_id: string;
  idempotency_key: string;
  claim_key: string;
  claim: Record<string, JsonValue>;
  source_references?: SourceReference[];
  created_at: string;
}): ContinuityEvidence {
  return saveEvidence({
    ...input,
    classification: "CANDIDATE",
    authority_kind: "AI_REVIEW",
    authority_ref_id: null,
    source_references: input.source_references ?? [],
  });
}

export function recordSemanticCandidate(input: {
  mission_id: string;
  idempotency_key: string;
  claim_key: string;
  claim: Record<string, JsonValue>;
  source_references?: SourceReference[];
  created_at: string;
}): ContinuityEvidence {
  return saveEvidence({
    ...input,
    classification: "CANDIDATE",
    authority_kind: "SEMANTIC_SUGGESTION",
    authority_ref_id: null,
    source_references: input.source_references ?? [],
  });
}

export function listEffectiveEvidence(missionId: string): ContinuityEvidence[] {
  const rows = db.prepare(
    `SELECT e.* FROM continuity_evidence e
     WHERE e.mission_id=? AND NOT EXISTS (
       SELECT 1 FROM continuity_evidence successor WHERE successor.supersedes_evidence_id=e.evidence_id
     )
     ORDER BY e.claim_key COLLATE BINARY, e.evidence_id COLLATE BINARY`,
  ).all(missionId) as unknown as EvidenceRow[];
  return rows.map(rowToEvidence).sort((a, b) =>
    compareCodeUnits(a.claim_key, b.claim_key) || compareCodeUnits(a.evidence_id, b.evidence_id));
}
