import { createHash, randomUUID } from "node:crypto";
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
import { dirname, join, relative, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import {
  beginAuditJsonlBuffering,
  db,
  discardAuditJsonlBuffer,
  flushAuditJsonlBuffer,
  insertAuditEvent,
} from "../db.ts";
import { getMissionCapsule, isCapsuleAncestor, type MissionCapsule } from "./capsule.ts";
import { canonicalJson, compareCodeUnits, isSha256, sha256Canonical, type JsonValue } from "./canonical.ts";
import { assertMissionContractComplete, getActiveMissionContract } from "./contract.ts";
import { assertMissionFence, type MissionLease } from "./lease.ts";

export type CheckpointStatus = "CLEAN" | "DIRTY_RECOVERABLE" | "DIRTY_QUARANTINED";
export type CheckpointFailpoint =
  | "after_prepare_commit"
  | "after_partial_temp_write"
  | "after_temp_fsync"
  | "after_rename_before_finalize"
  | "after_finalize_update_before_commit"
  | "after_commit";

export interface CheckpointFile {
  relative_path: string;
  sha256: string;
  byte_size: number;
}

export interface ContinuityCheckpoint {
  checkpoint_id: string;
  mission_id: string;
  run_id: string;
  seq: number;
  previous_checkpoint_id: string | null;
  lease_id: string;
  fencing_token: number;
  capsule_id: string;
  capsule_sha256: string;
  source_event_cursor: number;
  status: CheckpointStatus;
  storage_state: "PREPARING" | "FINALIZED" | "ABANDONED";
  payload: Record<string, JsonValue>;
  checkpoint_sha256: string;
  blob_sha256: string;
  storage_relpath: string;
  idempotency_key: string;
  created_at: string;
  finalized_at: string | null;
  abandoned_reason: string | null;
}

interface CheckpointRow {
  checkpoint_id: string;
  mission_id: string;
  run_id: string;
  seq: number;
  previous_checkpoint_id: string | null;
  lease_id: string;
  fencing_token: number;
  capsule_id: string;
  capsule_sha256: string;
  source_event_cursor: number;
  status: CheckpointStatus;
  storage_state: "PREPARING" | "FINALIZED" | "ABANDONED";
  payload_json: string;
  checkpoint_sha256: string;
  blob_sha256: string;
  storage_relpath: string;
  idempotency_key: string;
  created_at: string;
  finalized_at: string | null;
  abandoned_reason: string | null;
}

function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function withImmediate<T>(database: DatabaseSync, operation: () => T): T {
  beginAuditJsonlBuffering();
  try {
    database.exec("BEGIN IMMEDIATE");
    const value = operation();
    database.exec("COMMIT");
    flushAuditJsonlBuffer();
    return value;
  } catch (error) {
    if (database.isTransaction) database.exec("ROLLBACK");
    discardAuditJsonlBuffer();
    throw error;
  }
}

function rowToCheckpoint(row: CheckpointRow): ContinuityCheckpoint {
  return { ...row, payload: JSON.parse(row.payload_json) as Record<string, JsonValue> };
}

export function getCheckpoint(checkpointId: string, database: DatabaseSync = db): ContinuityCheckpoint | null {
  const row = database.prepare("SELECT * FROM continuity_checkpoints WHERE checkpoint_id=?")
    .get(checkpointId) as CheckpointRow | undefined;
  return row ? rowToCheckpoint(row) : null;
}

function configuredRoot(inputRoot: string): string {
  const configured = process.env.BOBY_CONTINUITY_ROOT;
  if (!configured) throw new Error("checkpoint: BOBY_CONTINUITY_ROOT requis");
  const expected = resolve(configured);
  const provided = resolve(inputRoot);
  if (provided !== expected) throw new Error("checkpoint: racine différente de BOBY_CONTINUITY_ROOT");
  mkdirSync(provided, { recursive: true, mode: 0o700 });
  const canonical = realpathSync.native(provided);
  if (canonical !== provided) throw new Error("checkpoint: racine symlinkée interdite");
  return canonical;
}

function canonicalFile(workspaceRoot: string, relativePath: string): string {
  if (relativePath === "" || relativePath.startsWith("/") || relativePath.split(/[\\/]/).includes("..")) {
    throw new Error(`checkpoint fichier: chemin relatif invalide ${relativePath}`);
  }
  const root = realpathSync.native(workspaceRoot);
  const candidate = resolve(root, relativePath);
  const canonical = realpathSync.native(candidate);
  if (canonical !== root && !canonical.startsWith(root + sep)) {
    throw new Error(`checkpoint fichier: symlink/traversal hors workspace ${relativePath}`);
  }
  if (!lstatSync(canonical).isFile()) throw new Error(`checkpoint fichier: fichier régulier requis ${relativePath}`);
  return canonical;
}

export function buildFileManifest(workspaceRoot: string, relativePaths: string[]): CheckpointFile[] {
  const requestedRoot = resolve(workspaceRoot);
  if (realpathSync.native(workspaceRoot) !== requestedRoot) {
    throw new Error("checkpoint fichier: workspace_root symlinké interdit");
  }
  const unique = [...new Set(relativePaths)].sort(compareCodeUnits);
  return unique.map((relativePath) => {
    const canonical = canonicalFile(workspaceRoot, relativePath);
    const bytes = readFileSync(canonical);
    return {
      relative_path: relativePath,
      sha256: sha256Bytes(bytes),
      byte_size: bytes.byteLength,
    };
  });
}

function verifyFileManifest(workspaceRoot: string, manifest: CheckpointFile[]): void {
  const rebuilt = buildFileManifest(workspaceRoot, manifest.map((file) => file.relative_path));
  if (canonicalJson(rebuilt) !== canonicalJson(manifest)) {
    throw new Error("checkpoint: manifeste fichiers incohérent");
  }
}

function writeAll(fd: number, bytes: Uint8Array): void {
  let offset = 0;
  while (offset < bytes.byteLength) {
    offset += writeSync(fd, bytes, offset, bytes.byteLength - offset);
  }
}

function syncDirectory(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function writeBlobAtomic(
  root: string,
  relativePath: string,
  bytes: Buffer,
  expectedSha256: string,
  onFailpoint: ((stage: CheckpointFailpoint) => void) | undefined,
): void {
  const finalPath = resolve(root, relativePath);
  if (finalPath !== root && !finalPath.startsWith(root + sep)) throw new Error("checkpoint: storage_relpath hors racine");
  const parent = dirname(finalPath);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const canonicalParent = realpathSync.native(parent);
  if (canonicalParent !== parent || (canonicalParent !== root && !canonicalParent.startsWith(root + sep))) {
    throw new Error("checkpoint: répertoire de blob symlinké ou hors racine");
  }
  if (existsSync(finalPath)) {
    if (!lstatSync(finalPath).isFile() || lstatSync(finalPath).isSymbolicLink()) {
      throw new Error("checkpoint: blob final doit être un fichier régulier non symlinké");
    }
    const existing = readFileSync(finalPath);
    if (sha256Bytes(existing) !== expectedSha256 || !existing.equals(bytes)) {
      throw new Error("checkpoint: blob final conflictuel");
    }
    return;
  }
  const tempPath = join(parent, `.tmp-${process.pid}-${randomUUID()}`);
  const fd = openSync(
    tempPath,
    constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    const split = Math.max(1, Math.floor(bytes.byteLength / 2));
    writeAll(fd, bytes.subarray(0, split));
    onFailpoint?.("after_partial_temp_write");
    writeAll(fd, bytes.subarray(split));
    fsyncSync(fd);
    onFailpoint?.("after_temp_fsync");
  } catch (error) {
    closeSync(fd);
    try { unlinkSync(tempPath); } catch { /* killed processes leave an unreferenced temp */ }
    throw error;
  }
  closeSync(fd);
  if (sha256Bytes(readFileSync(tempPath)) !== expectedSha256) {
    unlinkSync(tempPath);
    throw new Error("checkpoint: hash temp incorrect");
  }
  if (existsSync(finalPath)) {
    const existing = readFileSync(finalPath);
    unlinkSync(tempPath);
    if (sha256Bytes(existing) !== expectedSha256 || !existing.equals(bytes)) {
      throw new Error("checkpoint: collision après écriture temp");
    }
  } else {
    renameSync(tempPath, finalPath);
  }
  syncDirectory(parent);
  onFailpoint?.("after_rename_before_finalize");
}

function checkpointStatus(
  requested: CheckpointStatus,
  missionId: string,
  errors: JsonValue[],
  capsule: MissionCapsule,
  database: DatabaseSync,
): CheckpointStatus {
  const ambiguous = database.prepare(
    `SELECT 1 AS present FROM continuity_action_receipts
     WHERE mission_id=? AND status!='COMPLETED' LIMIT 1`,
  ).get(missionId);
  const unsafeOperation = database.prepare(
    `SELECT 1 AS present FROM continuity_operations
     WHERE mission_id=? AND state IN (
       'PREPARED','STARTED','EFFECT_OBSERVED','UNCERTAIN','QUARANTINED'
     ) LIMIT 1`,
  ).get(missionId);
  if (ambiguous || unsafeOperation) return "DIRTY_QUARANTINED";
  const failedOrInvalidTest = capsule.tests_executed.some((entry) => entry.data === null
    || typeof entry.data !== "object"
    || Array.isArray(entry.data)
    || entry.data.outcome !== "PASS");
  const passedTestIds = new Set(capsule.tests_executed.flatMap((entry) => {
    if (entry.data === null || typeof entry.data !== "object" || Array.isArray(entry.data)) return [];
    return entry.data.outcome === "PASS" && typeof entry.data.test_id === "string"
      ? [entry.data.test_id]
      : [];
  }));
  const contract = getActiveMissionContract(missionId);
  const requiredTestMissing = !contract || contract.acceptance_tests
    .some((test) => test.required && !passedTestIds.has(test.test_id));
  let completionEvidenceMissing = contract === null;
  if (contract) {
    try {
      assertMissionContractComplete(contract.contract_id);
    } catch {
      completionEvidenceMissing = true;
    }
  }
  if (requested === "CLEAN"
      && (errors.length > 0 || capsule.open_failures.length > 0
        || failedOrInvalidTest || requiredTestMissing || completionEvidenceMissing)) {
    return "DIRTY_RECOVERABLE";
  }
  return requested;
}

function assertCheckpointSnapshotMatchesCapsule(
  capsule: MissionCapsule,
  input: {
    artifact_manifest: JsonValue[];
    current_diff: JsonValue;
    tests_executed: JsonValue[];
  },
): void {
  const expectedArtifacts = capsule.artifact_manifest as unknown as JsonValue[];
  const expectedDiff = capsule.current_diff_manifest as unknown as JsonValue;
  const expectedTests = capsule.tests_executed as unknown as JsonValue[];
  if (canonicalJson(input.artifact_manifest) !== canonicalJson(expectedArtifacts)) {
    throw new Error("checkpoint: manifeste artefacts différent de la Capsule canonique");
  }
  if (canonicalJson(input.current_diff) !== canonicalJson(expectedDiff)) {
    throw new Error("checkpoint: diff différent de la Capsule canonique");
  }
  if (canonicalJson(input.tests_executed) !== canonicalJson(expectedTests)) {
    throw new Error("checkpoint: tests différents de la Capsule canonique");
  }
}

function assertRecoveryCapsuleLineage(
  missionId: string,
  runId: string,
  capsuleId: string,
  database: DatabaseSync,
): void {
  const recoveries = database.prepare(
    `SELECT rebuilt_capsule_id FROM continuity_recoveries
     WHERE mission_id=? AND recovery_run_id=? AND status='GRANTED'`,
  ).all(missionId, runId) as unknown as Array<{ rebuilt_capsule_id: string }>;
  if (recoveries.length > 1) throw new Error("checkpoint: lineage Recovery ambiguë");
  if (recoveries.length === 1
      && !isCapsuleAncestor(recoveries[0]!.rebuilt_capsule_id, capsuleId, missionId)) {
    throw new Error("checkpoint: Capsule hors lineage de Recovery");
  }
}

export function createAtomicCheckpoint(input: {
  lease: MissionLease;
  clock?: () => number;
  capsule_id: string;
  workspace_root: string;
  continuity_root: string;
  modified_file_paths: string[];
  artifact_manifest: JsonValue[];
  current_diff: JsonValue;
  tests_executed: JsonValue[];
  errors: JsonValue[];
  decision_candidates: JsonValue[];
  requested_status: CheckpointStatus;
  idempotency_scope: string;
  on_failpoint?: (stage: CheckpointFailpoint) => void;
}): ContinuityCheckpoint {
  const clock = input.clock ?? Date.now;
  const root = configuredRoot(input.continuity_root);
  const capsule = getMissionCapsule(input.capsule_id);
  if (!capsule || capsule.mission_id !== input.lease.mission_id) {
    throw new Error("checkpoint: Capsule canonique de la mission requise");
  }
  assertCheckpointSnapshotMatchesCapsule(capsule, input);
  const manifest = buildFileManifest(input.workspace_root, input.modified_file_paths);
  const idempotencyKey = sha256Canonical({
    mission_id: input.lease.mission_id,
    run_id: input.lease.run_id,
    capsule_sha256: capsule.capsule_sha256,
    scope: input.idempotency_scope,
  });

  const prepared = withImmediate(db, () => {
    const checkpointNowMs = clock();
    assertMissionFence(input.lease, checkpointNowMs, db);
    assertRecoveryCapsuleLineage(
      input.lease.mission_id,
      input.lease.run_id,
      capsule.capsule_id,
      db,
    );
    const status = checkpointStatus(
      input.requested_status,
      input.lease.mission_id,
      input.errors,
      capsule,
      db,
    );
    const existing = db.prepare(
      "SELECT * FROM continuity_checkpoints WHERE mission_id=? AND idempotency_key=?",
    ).get(input.lease.mission_id, idempotencyKey) as CheckpointRow | undefined;
    const head = db.prepare(
      "SELECT current_checkpoint_id, head_generation FROM continuity_checkpoint_heads WHERE mission_id=?",
    ).get(input.lease.mission_id) as { current_checkpoint_id: string | null; head_generation: number } | undefined;
    const existingPayload = existing
      ? JSON.parse(existing.payload_json) as Record<string, JsonValue>
      : null;
    const seq = existing?.seq ?? ((db.prepare(
      "SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM continuity_checkpoints WHERE mission_id=?",
    ).get(input.lease.mission_id) as { seq: number }).seq);
    const mission = db.prepare("SELECT status FROM engine_runs WHERE id=?").get(input.lease.mission_id) as
      | { status: string }
      | undefined;
    if (!mission) throw new Error("checkpoint: mission canonique introuvable");
    const createdAt = existing?.created_at ?? new Date(checkpointNowMs).toISOString();
    const sourceEventCursor = existing?.source_event_cursor ?? (db.prepare(
      "SELECT COALESCE(MAX(rowid), 0) + 1 AS cursor FROM audit_events",
    ).get() as { cursor: number }).cursor;
    const payload = {
      schema_version: "boby.checkpoint.v1",
      mission_id: input.lease.mission_id,
      run_id: input.lease.run_id,
      seq,
      previous_checkpoint_id: existing
        ? existing.previous_checkpoint_id
        : head?.current_checkpoint_id ?? null,
      previous_head_generation: existingPayload?.previous_head_generation ?? head?.head_generation ?? 0,
      lease: {
        lease_id: input.lease.lease_id,
        fencing_token: input.lease.fencing_token,
      },
      mission_state: mission.status,
      capsule: { capsule_id: capsule.capsule_id, capsule_sha256: capsule.capsule_sha256 },
      modified_files: manifest.map((file) => ({
        relative_path: file.relative_path,
        sha256: file.sha256,
        byte_size: file.byte_size,
      })),
      artifact_manifest: capsule.artifact_manifest as unknown as JsonValue[],
      current_diff: capsule.current_diff_manifest as unknown as JsonValue,
      tests_executed: capsule.tests_executed as unknown as JsonValue[],
      errors: input.errors,
      decision_candidates: input.decision_candidates,
      next_safe_action: JSON.parse(
        canonicalJson(capsule.next_safe_action as unknown as JsonValue),
      ) as JsonValue,
      status,
      source_event_cursor: sourceEventCursor,
      created_at: createdAt,
    } satisfies Record<string, JsonValue>;
    const checkpointSha256 = sha256Canonical(payload);
    const checkpointId = `checkpoint-${checkpointSha256}`;
    const envelope = { checkpoint_sha256: checkpointSha256, payload };
    const blob = Buffer.from(canonicalJson(envelope), "utf8");
    const blobSha256 = sha256Bytes(blob);
    const storageRelpath = `blobs/${checkpointSha256}.json`;
    if (existing) {
      if (existing.checkpoint_sha256 !== checkpointSha256
          || existing.blob_sha256 !== blobSha256
          || existing.storage_relpath !== storageRelpath) {
        throw new Error("checkpoint: conflit d'idempotence");
      }
      return { row: existing, blob };
    }
    const anchor = insertAuditEvent("continuity.checkpoint.prepared", "continuity.checkpoint", {
      checkpoint_id: checkpointId,
      checkpoint_sha256: checkpointSha256,
      mission_id: input.lease.mission_id,
      run_id: input.lease.run_id,
      capsule_id: capsule.capsule_id,
      capsule_sha256: capsule.capsule_sha256,
      source_event_cursor: sourceEventCursor,
      idempotency_key: idempotencyKey,
      created_at: createdAt,
    });
    const anchorCursor = (db.prepare(
      "SELECT rowid FROM audit_events WHERE id=?",
    ).get(anchor.id) as { rowid: number }).rowid;
    if (anchorCursor !== sourceEventCursor) {
      throw new Error("checkpoint: curseur d'ancrage audit incohérent");
    }
    db.prepare(
      `INSERT INTO continuity_checkpoints
         (checkpoint_id, mission_id, run_id, seq, previous_checkpoint_id,
          lease_id, fencing_token, capsule_id, capsule_sha256, source_event_cursor,
          status, storage_state, payload_json, checkpoint_sha256, blob_sha256,
          storage_relpath, idempotency_key, created_at, finalized_at, abandoned_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PREPARING', ?, ?, ?, ?, ?, ?, NULL, NULL)`,
    ).run(
      checkpointId,
      input.lease.mission_id,
      input.lease.run_id,
      seq,
      payload.previous_checkpoint_id,
      input.lease.lease_id,
      input.lease.fencing_token,
      capsule.capsule_id,
      capsule.capsule_sha256,
      sourceEventCursor,
      status,
      canonicalJson(payload),
      checkpointSha256,
      blobSha256,
      storageRelpath,
      idempotencyKey,
      createdAt,
    );
    return {
      row: db.prepare("SELECT * FROM continuity_checkpoints WHERE checkpoint_id=?")
        .get(checkpointId) as unknown as CheckpointRow,
      blob,
    };
  });

  input.on_failpoint?.("after_prepare_commit");
  if (prepared.row.storage_state === "FINALIZED") {
    const verification = verifyCheckpoint(prepared.row.checkpoint_id, input.workspace_root, root);
    if (!verification.ok) throw new Error(`checkpoint existant invalide: ${verification.reason}`);
    return rowToCheckpoint(prepared.row);
  }
  writeBlobAtomic(root, prepared.row.storage_relpath, prepared.blob, prepared.row.blob_sha256, input.on_failpoint);
  verifyFileManifest(input.workspace_root, manifest);

  const finalized = withImmediate(db, () => {
    assertMissionFence(input.lease, clock(), db);
    verifyFileManifest(input.workspace_root, manifest);
    const finalPath = resolve(root, prepared.row.storage_relpath);
    const finalBytes = readFileSync(finalPath);
    if (sha256Bytes(finalBytes) !== prepared.row.blob_sha256 || !finalBytes.equals(prepared.blob)) {
      throw new Error("checkpoint: blob final incohérent");
    }
    const payload = JSON.parse(prepared.row.payload_json) as Record<string, JsonValue>;
    const expectedGeneration = payload.previous_head_generation as number;
    const expectedPrevious = payload.previous_checkpoint_id as string | null;
    const head = db.prepare(
      "SELECT current_checkpoint_id, head_generation FROM continuity_checkpoint_heads WHERE mission_id=?",
    ).get(input.lease.mission_id) as { current_checkpoint_id: string | null; head_generation: number } | undefined;
    if ((head?.head_generation ?? 0) !== expectedGeneration
        || (head?.current_checkpoint_id ?? null) !== expectedPrevious) {
      throw new Error("checkpoint: tête mission modifiée pendant la préparation");
    }
    const updated = db.prepare(
      `UPDATE continuity_checkpoints SET storage_state='FINALIZED', finalized_at=?
       WHERE checkpoint_id=? AND storage_state='PREPARING'`,
    ).run(prepared.row.created_at, prepared.row.checkpoint_id);
    if (updated.changes !== 1) throw new Error("checkpoint: finalisation concurrente refusée");
    if (prepared.row.status === "DIRTY_QUARANTINED") {
      db.prepare(
        `INSERT INTO continuity_checkpoint_heads
           (mission_id, current_checkpoint_id, head_generation, continuity_status, updated_at)
         VALUES (?, ?, ?, 'QUARANTINED', ?)
         ON CONFLICT(mission_id) DO UPDATE SET
           continuity_status='QUARANTINED', updated_at=excluded.updated_at`,
      ).run(input.lease.mission_id, expectedPrevious, expectedGeneration, prepared.row.created_at);
    } else {
      db.prepare(
        `INSERT INTO continuity_checkpoint_heads
           (mission_id, current_checkpoint_id, head_generation, continuity_status, updated_at)
         VALUES (?, ?, ?, 'ACTIVE', ?)
         ON CONFLICT(mission_id) DO UPDATE SET
           current_checkpoint_id=excluded.current_checkpoint_id,
           head_generation=excluded.head_generation,
           continuity_status='ACTIVE', updated_at=excluded.updated_at`,
      ).run(input.lease.mission_id, prepared.row.checkpoint_id, expectedGeneration + 1, prepared.row.created_at);
    }
    input.on_failpoint?.("after_finalize_update_before_commit");
    return db.prepare("SELECT * FROM continuity_checkpoints WHERE checkpoint_id=?")
      .get(prepared.row.checkpoint_id) as unknown as CheckpointRow;
  });
  input.on_failpoint?.("after_commit");
  return rowToCheckpoint(finalized);
}

export type CheckpointVerification =
  | { ok: true; checkpoint: ContinuityCheckpoint; usable_for_recovery: boolean }
  | { ok: false; reason: string };

export function verifyCheckpoint(
  checkpointId: string,
  workspaceRoot: string,
  continuityRoot: string,
): CheckpointVerification {
  try {
    const root = configuredRoot(continuityRoot);
    const checkpoint = getCheckpoint(checkpointId);
    if (!checkpoint || checkpoint.storage_state !== "FINALIZED") {
      return { ok: false, reason: "checkpoint absent ou non finalisé" };
    }
    if (sha256Canonical(checkpoint.payload) !== checkpoint.checkpoint_sha256
        || checkpoint.checkpoint_id !== `checkpoint-${checkpoint.checkpoint_sha256}`) {
      return { ok: false, reason: "hash checkpoint incorrect" };
    }
    if (checkpoint.payload.source_event_cursor !== checkpoint.source_event_cursor
        || checkpoint.payload.created_at !== checkpoint.created_at) {
      return { ok: false, reason: "provenance checkpoint incohérente" };
    }
    // Fail-closed: BASE ancre le curseur Capsule, antérieur à l'existence du
    // checkpoint. Seul `continuity.checkpoint.prepared` est un événement d'existence.
    const anchor = db.prepare(
      "SELECT kind, actor, payload_json, event_hash FROM audit_events WHERE rowid=?",
    ).get(checkpoint.source_event_cursor) as {
      kind: string;
      actor: string;
      payload_json: string;
      event_hash: string | null;
    } | undefined;
    const expectedAnchor = {
      checkpoint_id: checkpoint.checkpoint_id,
      checkpoint_sha256: checkpoint.checkpoint_sha256,
      mission_id: checkpoint.mission_id,
      run_id: checkpoint.run_id,
      capsule_id: checkpoint.capsule_id,
      capsule_sha256: checkpoint.capsule_sha256,
      source_event_cursor: checkpoint.source_event_cursor,
      idempotency_key: checkpoint.idempotency_key,
      created_at: checkpoint.created_at,
    };
    if (!anchor || anchor.kind !== "continuity.checkpoint.prepared"
        || anchor.actor !== "continuity.checkpoint" || !isSha256(anchor.event_hash)
        || canonicalJson(JSON.parse(anchor.payload_json) as JsonValue)
          !== canonicalJson(expectedAnchor as unknown as JsonValue)) {
      return { ok: false, reason: "ancrage audit checkpoint incohérent" };
    }
    const blobPath = resolve(root, checkpoint.storage_relpath);
    if (blobPath !== root && !blobPath.startsWith(root + sep)) return { ok: false, reason: "chemin blob hors racine" };
    if (!lstatSync(blobPath).isFile() || lstatSync(blobPath).isSymbolicLink()
        || realpathSync.native(blobPath) !== blobPath) {
      return { ok: false, reason: "blob symlinké ou irrégulier" };
    }
    const blob = readFileSync(blobPath);
    if (sha256Bytes(blob) !== checkpoint.blob_sha256) return { ok: false, reason: "hash blob incorrect" };
    const envelope = JSON.parse(blob.toString("utf8")) as { checkpoint_sha256: string; payload: Record<string, JsonValue> };
    if (envelope.checkpoint_sha256 !== checkpoint.checkpoint_sha256
        || canonicalJson(envelope.payload) !== canonicalJson(checkpoint.payload)) {
      return { ok: false, reason: "enveloppe checkpoint incohérente" };
    }
    verifyFileManifest(workspaceRoot, checkpoint.payload.modified_files as unknown as CheckpointFile[]);
    const capsule = getMissionCapsule(checkpoint.capsule_id);
    if (!capsule || capsule.capsule_sha256 !== checkpoint.capsule_sha256) {
      return { ok: false, reason: "Capsule checkpoint incohérente" };
    }
    return {
      ok: true,
      checkpoint,
      usable_for_recovery: checkpoint.status !== "DIRTY_QUARANTINED",
    };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export function relativeCheckpointBlobPath(root: string, absolutePath: string): string {
  return relative(realpathSync.native(root), realpathSync.native(absolutePath));
}
