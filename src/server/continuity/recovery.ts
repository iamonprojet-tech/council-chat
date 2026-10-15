import { db } from "../db.ts";
import {
  compileMissionCapsule,
  computeFailureResolutionSha256,
  getMissionCapsule,
  isCapsuleAncestor,
  saveMissionCapsule,
  serializeMissionCapsule,
  type CapsuleCompileInput,
  type FailureResolution,
  type MemoryContextFact,
  type MissionCapsule,
  type ReferencedRecord,
} from "./capsule.ts";
import { canonicalJson, sha256Canonical, type JsonValue } from "./canonical.ts";
import { verifyCheckpoint } from "./checkpoint.ts";
import { getActiveMissionContract } from "./contract.ts";
import { assertRecordedComprehensionGate, recordComprehensionGate } from "./gate.ts";
import {
  acquireMissionLease,
  appendLeaseEvent,
  assertMissionFence,
  assertMissionRunProcessOwner,
  createMissionRun,
  getMissionLease,
  getMissionRun,
  markMissionRunInterrupted,
  type MissionLease,
  type MissionRun,
  type WorkerProcessIdentity,
} from "./lease.ts";
import {
  completeMissionActionFromReconciliation,
  getActionReceipt,
  markMissionActionUnknown,
  quarantineAmbiguousPreparedActions,
} from "./action-receipt.ts";
import { reconcileInterruptedArtifactOperation } from "./evidence.ts";
import {
  commitReconciledOperation,
  getOperation,
  listMissionOperations,
  quarantineOperation,
  rejectOperation,
  type DurableOperation,
} from "./operation-journal.ts";
import { getRunLifecycle } from "./run-lifecycle.ts";
import { resolveProcessExitStopProof, type StopProof } from "./stop-proof.ts";

export interface RecoveryRecord {
  recovery_id: string;
  mission_id: string;
  previous_run_id: string;
  recovery_run_id: string;
  checkpoint_id: string;
  head_generation: number;
  rebuilt_capsule_id: string;
  rebuilt_capsule_sha256: string;
  provider: string;
  cli: string;
  provider_session_id: string | null;
  raw_comprehension: JsonValue | null;
  previous_stop_proof: StopProof;
  status: "PENDING_GATE" | "GRANTED" | "DENIED" | "QUARANTINED" | "ABANDONED";
  created_at: string;
  decided_at: string | null;
}

export type RecoveryFailpoint =
  | "after_preflight_lease_read_before_recovery_claim"
  | "after_comprehension_gate_before_write_lease"
  | "after_write_lease_before_first_modification"
  | "after_failed_run_before_recovery_abandoned";

function runRecoveryLabFailpoint(
  callback: ((stage: RecoveryFailpoint) => void) | undefined,
  stage: RecoveryFailpoint,
): void {
  if (!callback) return;
  if (process.env.NODE_ENV !== "test" || process.env.BOBY_CONTINUITY_LAB_FAILPOINTS !== "1") {
    throw new Error("recovery failpoint: laboratoire test explicite requis");
  }
  callback(stage);
}

interface RecoveryRow extends Omit<RecoveryRecord, "previous_stop_proof" | "raw_comprehension"> {
  raw_comprehension_json: string | null;
  previous_stop_proof_json: string;
}

interface RecoveryHead {
  current_checkpoint_id: string | null;
  head_generation: number;
  continuity_status: string;
}

function getRecoveryHead(missionId: string): RecoveryHead | null {
  return (db.prepare(
    `SELECT current_checkpoint_id, head_generation, continuity_status
     FROM continuity_checkpoint_heads WHERE mission_id=?`,
  ).get(missionId) as RecoveryHead | undefined) ?? null;
}

function assertRecoveryMissionNonTerminal(missionId: string): void {
  const mission = db.prepare("SELECT status FROM engine_runs WHERE id=?")
    .get(missionId) as { status: string } | undefined;
  const head = getRecoveryHead(missionId);
  if (!mission || new Set(["done", "aborted", "error"]).has(mission.status)
      || head?.continuity_status === "COMPLETED") {
    throw new Error("recovery: mission canonique terminale");
  }
}

export function abandonPendingRecoveryForTerminalLocked(
  recovery: RecoveryRecord,
  decidedAt: string,
): void {
  if (!db.isTransaction) throw new Error("recovery: transaction terminale requise");
  const mission = db.prepare("SELECT status FROM engine_runs WHERE id=?")
    .get(recovery.mission_id) as { status: string } | undefined;
  const head = getRecoveryHead(recovery.mission_id);
  if (!mission || (!new Set(["done", "aborted", "error"]).has(mission.status)
      && head?.continuity_status !== "COMPLETED")) {
    throw new Error("recovery: abandon terminal sans état terminal canonique");
  }
  const failedRun = db.prepare(
    `UPDATE continuity_mission_runs
     SET state='FAILED', access_mode='READ_ONLY', fencing_token=NULL,
         finished_at=COALESCE(finished_at, ?),
         interruption_reason='mission became terminal before WRITE lease'
     WHERE run_id=? AND mission_id=? AND state='AWAITING_GATE'
       AND access_mode='READ_ONLY' AND fencing_token IS NULL`,
  ).run(decidedAt, recovery.recovery_run_id, recovery.mission_id);
  const abandoned = db.prepare(
    `UPDATE continuity_recoveries SET status='ABANDONED', decided_at=?
     WHERE recovery_id=? AND mission_id=? AND recovery_run_id=? AND status='PENDING_GATE'`,
  ).run(decidedAt, recovery.recovery_id, recovery.mission_id, recovery.recovery_run_id);
  if (head?.continuity_status === "RECOVERING" && mission.status !== "done") {
    const quarantined = db.prepare(
      `UPDATE continuity_checkpoint_heads SET continuity_status='QUARANTINED', updated_at=?
       WHERE mission_id=? AND current_checkpoint_id IS ? AND head_generation=?
         AND continuity_status='RECOVERING'`,
    ).run(
      decidedAt,
      recovery.mission_id,
      head.current_checkpoint_id,
      head.head_generation,
    );
    if (quarantined.changes !== 1) {
      throw new Error("recovery: quarantaine terminale concurrente refusée");
    }
  }
  if (failedRun.changes !== 1 || abandoned.changes !== 1) {
    throw new Error("recovery: abandon terminal concurrent refusé");
  }
}

function abandonPendingRecoveryForTerminal(
  recovery: RecoveryRecord,
  decidedAt: string,
): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    abandonPendingRecoveryForTerminalLocked(recovery, decidedAt);
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

function quarantineRecoveryHead(input: {
  mission_id: string;
  now_ms: number;
  updated_at: string;
  expected_head?: RecoveryHead | null;
}): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    const mission = db.prepare("SELECT status FROM engine_runs WHERE id=?")
      .get(input.mission_id) as { status: string } | undefined;
    const head = getRecoveryHead(input.mission_id);
    if (!mission || new Set(["done", "aborted", "error"]).has(mission.status)
        || head?.continuity_status === "COMPLETED") {
      throw new Error("recovery: mission canonique terminale; quarantaine refusée");
    }
    const activeLease = db.prepare(
      `SELECT 1 AS present FROM continuity_mission_leases
       WHERE mission_id=? AND lease_id IS NOT NULL AND expires_at_ms>?`,
    ).get(input.mission_id, input.now_ms);
    if (activeLease) throw new Error("recovery: lease canonique actif; quarantaine refusée");
    if (input.expected_head !== undefined) {
      const expected = input.expected_head;
      const exact = expected === null
        ? head === null
        : head !== null
          && head.current_checkpoint_id === expected.current_checkpoint_id
          && head.head_generation === expected.head_generation
          && head.continuity_status === expected.continuity_status;
      if (!exact) throw new Error("recovery: tête modifiée concurremment; quarantaine refusée");
    }
    if (head?.continuity_status === "QUARANTINED") {
      db.exec("COMMIT");
      return;
    }
    const quarantined = head === null
      ? db.prepare(
        `INSERT INTO continuity_checkpoint_heads
           (mission_id, current_checkpoint_id, head_generation, continuity_status, updated_at)
         VALUES (?, NULL, 0, 'QUARANTINED', ?)`,
      ).run(input.mission_id, input.updated_at)
      : db.prepare(
        `UPDATE continuity_checkpoint_heads SET continuity_status='QUARANTINED', updated_at=?
         WHERE mission_id=? AND current_checkpoint_id IS ? AND head_generation=?
           AND continuity_status=? AND continuity_status IN ('ACTIVE','RECOVERING')`,
      ).run(
        input.updated_at,
        input.mission_id,
        head.current_checkpoint_id,
        head.head_generation,
        head.continuity_status,
      );
    if (quarantined.changes !== 1) {
      throw new Error("recovery: CAS de quarantaine refusé");
    }
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

function rowToRecovery(row: RecoveryRow): RecoveryRecord {
  return {
    ...row,
    raw_comprehension: row.raw_comprehension_json === null
      ? null
      : JSON.parse(row.raw_comprehension_json) as JsonValue,
    previous_stop_proof: JSON.parse(row.previous_stop_proof_json) as StopProof,
  };
}

interface StoredGateRow {
  gate_result_id: string;
  mission_id: string;
  run_id: string;
  contract_sha256: string;
  capsule_id: string;
  capsule_sha256: string;
  response_json: string;
  checks_json: string;
  passed: number;
  result_sha256: string;
}

function getCanonicalPassedGate(recovery: RecoveryRecord): StoredGateRow | null {
  const gate = db.prepare(
    `SELECT gate_result_id, mission_id, run_id, contract_sha256, capsule_id,
            capsule_sha256, response_json, checks_json, passed, result_sha256
     FROM continuity_gate_results WHERE recovery_id=?`,
  ).get(recovery.recovery_id) as StoredGateRow | undefined;
  if (!gate || gate.passed !== 1 || gate.mission_id !== recovery.mission_id
      || gate.run_id !== recovery.recovery_run_id) return null;
  const contract = getActiveMissionContract(recovery.mission_id);
  const capsule = getMissionCapsule(recovery.rebuilt_capsule_id);
  if (!contract || !capsule || capsule.capsule_sha256 !== recovery.rebuilt_capsule_sha256) return null;
  try {
    assertRecordedComprehensionGate({
      mission_id: gate.mission_id,
      contract_sha256: gate.contract_sha256,
      capsule_id: gate.capsule_id,
      capsule_sha256: gate.capsule_sha256,
      response: JSON.parse(gate.response_json),
      checks: JSON.parse(gate.checks_json),
      passed: true,
      result_sha256: gate.result_sha256,
    }, contract, capsule);
    return gate;
  } catch {
    return null;
  }
}

export function getRecovery(recoveryId: string): RecoveryRecord | null {
  const row = db.prepare("SELECT * FROM continuity_recoveries WHERE recovery_id=?")
    .get(recoveryId) as RecoveryRow | undefined;
  return row ? rowToRecovery(row) : null;
}

function isMemoryRecord(record: ReferencedRecord): boolean {
  return record.source_references.some((reference) => "memory_id" in reference)
    && record.data !== null
    && typeof record.data === "object"
    && !Array.isArray(record.data)
    && (record.data.tier === "CORE" || record.data.tier === "VERIFIED")
    && typeof record.data.content === "string";
}

function actionIdFromOperation(operation: DurableOperation): string | null {
  return typeof operation.target.action_id === "string" ? operation.target.action_id : null;
}

function quarantineInterruptedOperation(
  operation: DurableOperation,
  detectedAt: string,
  reason: string,
): void {
  const current = getOperation(operation.operation_id)!;
  if (!new Set(["COMMITTED", "QUARANTINED", "REJECTED"]).has(current.state)) {
    quarantineOperation({
      operation_id: current.operation_id,
      failure_reason: reason,
      reconciliation_result: {
        decision: current.action_class === "DESTRUCTIVE"
          ? "HUMAN_RECONCILIATION_REQUIRED"
          : "SAFE_QUARANTINED",
        action_class: current.action_class,
      },
    });
  }
  const actionId = actionIdFromOperation(current);
  const receipt = actionId ? getActionReceipt(current.mission_id, actionId) : null;
  if (actionId && receipt?.status === "PREPARED") {
    markMissionActionUnknown({
      mission_id: current.mission_id,
      action_id: actionId,
      proof: { operation_id: current.operation_id, decision: "SAFE_QUARANTINED" },
      failure_reason: reason,
      detected_at: detectedAt,
      quarantine_head: false,
    });
  }
}

function reconcileInterruptedOperations(input: {
  mission_id: string;
  previous_run_id: string;
  continuity_root: string;
  detected_at: string;
}): { safe: boolean; decisions: Array<Record<string, JsonValue>> } {
  const operations = listMissionOperations(input.mission_id).filter((operation) =>
    operation.run_id === input.previous_run_id
      && !new Set(["COMMITTED", "QUARANTINED", "REJECTED"]).has(operation.state));
  const decisions: Array<Record<string, JsonValue>> = [];
  let safe = true;
  for (const operation of operations) {
    if (operation.state === "PREPARED") {
      const rejected = rejectOperation({
        operation_id: operation.operation_id,
        failure_reason: "writer stopped before STARTED",
        reconciliation_result: { decision: "NO_EFFECT_STARTED" },
      });
      decisions.push({ operation_id: rejected.operation_id, decision: "NO_EFFECT_STARTED" });
      continue;
    }
    if (operation.action_type === "continuity.artifact.register") {
      try {
        const result = reconcileInterruptedArtifactOperation({
          operation,
          continuity_root: input.continuity_root,
          detected_at: input.detected_at,
        });
        decisions.push({ operation_id: operation.operation_id, decision: result.decision });
        if (result.decision === "SAFE_QUARANTINED") safe = false;
        continue;
      } catch (error) {
        quarantineInterruptedOperation(
          operation,
          input.detected_at,
          error instanceof Error ? error.message : String(error),
        );
        decisions.push({ operation_id: operation.operation_id, decision: "SAFE_QUARANTINED" });
        safe = false;
        continue;
      }
    }
    if (operation.state === "EFFECT_OBSERVED") {
      const actionId = actionIdFromOperation(operation);
      const result = operation.effect_evidence?.result;
      const resultSha256 = operation.effect_evidence?.result_sha256;
      if (actionId && result !== undefined && typeof resultSha256 === "string"
          && sha256Canonical(result) === resultSha256) {
        try {
          const receipt = completeMissionActionFromReconciliation({
            mission_id: operation.mission_id,
            action_id: actionId,
            operation_id: operation.operation_id,
            result,
            resolution_proof: {
              operation_id: operation.operation_id,
              decision: "EFFECT_EVIDENCE_PROVED",
              result_sha256: resultSha256,
            },
            finished_at: input.detected_at,
          });
          commitReconciledOperation({
            operation_id: operation.operation_id,
            reconciliation_result: {
              decision: receipt.status === "FAILED"
                ? "TERMINAL_FAILURE_COMMITTED_NO_REPLAY"
                : "EFFECT_EVIDENCE_COMMITTED_NO_REPLAY",
              result_sha256: resultSha256,
            },
            committed_at: input.detected_at,
          });
          decisions.push({
            operation_id: operation.operation_id,
            decision: receipt.status === "FAILED"
              ? "TERMINAL_FAILURE_COMMITTED_NO_REPLAY"
              : "EFFECT_COMMITTED_NO_REPLAY",
          });
          continue;
        } catch (error) {
          quarantineInterruptedOperation(
            operation,
            input.detected_at,
            error instanceof Error ? error.message : String(error),
          );
          decisions.push({ operation_id: operation.operation_id, decision: "SAFE_QUARANTINED" });
          safe = false;
          continue;
        }
      }
    }
    if ((operation.state === "STARTED" || operation.state === "UNCERTAIN")
        && (operation.action_class === "REPLAY_SAFE" || operation.action_class === "IDEMPOTENT")) {
      rejectOperation({
        operation_id: operation.operation_id,
        failure_reason: "replay permitted by deterministic action class",
        reconciliation_result: {
          decision: "AUTO_REPLAY_ALLOWED",
          action_class: operation.action_class,
          idempotency_key: operation.idempotency_key,
        },
      });
      decisions.push({ operation_id: operation.operation_id, decision: "AUTO_REPLAY_ALLOWED" });
      continue;
    }
    quarantineInterruptedOperation(
      operation,
      input.detected_at,
      `${operation.action_class} effect window remains ambiguous`,
    );
    decisions.push({
      operation_id: operation.operation_id,
      decision: operation.action_class === "DESTRUCTIVE"
        ? "HUMAN_RECONCILIATION_REQUIRED"
        : "SAFE_QUARANTINED",
    });
    safe = false;
  }
  if (!safe) {
    db.prepare(
      `UPDATE continuity_mission_runs SET state='QUARANTINED', access_mode='READ_ONLY',
         fencing_token=NULL, interruption_reason=COALESCE(interruption_reason, 'operation reconciliation required')
       WHERE run_id=? AND mission_id=? AND state='INTERRUPTED'`,
    ).run(input.previous_run_id, input.mission_id);
  }
  return { safe, decisions };
}

function assertPostCheckpointWindowRecoverable(
  previous: MissionCapsule,
  stopProof: StopProof,
  checkpointCursor = previous.source_event_cursor,
): number {
  if (!Number.isSafeInteger(checkpointCursor) || checkpointCursor < previous.source_event_cursor) {
    throw new Error("recovery: curseur checkpoint incohérent avec la Capsule");
  }
  const events = db.prepare(
    "SELECT id, kind, actor, payload_json, rowid FROM audit_events WHERE rowid>? ORDER BY rowid ASC",
  ).all(checkpointCursor) as unknown as Array<{
    id: string;
    kind: string;
    actor: string;
    payload_json: string;
    rowid: number;
  }>;
  const missionEvents = events.filter((event) => {
    const payload = JSON.parse(event.payload_json) as Record<string, unknown>;
    return payload.mission_id === previous.mission_id;
  });
  const finalEvent = missionEvents.at(-1);
  if (!finalEvent || finalEvent.id !== stopProof.event_id
      || finalEvent.kind !== "continuity.writer.process_exited"
      || finalEvent.actor !== "continuity.supervisor") {
    throw new Error("recovery: Stop Proof final canonique absent");
  }
  const auditOnlyKinds = new Set([
    "continuity.dispatch.refused",
    "continuity.engine.allowed",
    "continuity.engine.refused",
    "continuity.engine.plan_skipped",
    "continuity.engine.post_dispatch_skipped",
  ]);
  for (const event of missionEvents.slice(0, -1)) {
    const payload = JSON.parse(event.payload_json) as Record<string, unknown>;
    if (payload.run_id !== undefined && payload.run_id !== null
        && payload.run_id !== stopProof.run_id) {
      throw new Error("recovery: événement post-checkpoint lié à un autre run");
    }
    if (auditOnlyKinds.has(event.kind)) continue;
    if (event.kind === "continuity.dispatch.allowed" && typeof payload.action_id === "string"
        && typeof payload.tool_id === "string" && payload.run_id === stopProof.run_id) {
      const receipt = getActionReceipt(previous.mission_id, payload.action_id);
      const operation = receipt ? getOperation(`operation-${sha256Canonical({
        mission_id: previous.mission_id,
        idempotency_key: receipt.action_key,
      })}`) : null;
      if (receipt && (receipt.status === "COMPLETED" || receipt.status === "FAILED")
          && operation?.state === "COMMITTED"
          && operation.run_id === stopProof.run_id
          && operation.action_type === payload.tool_id
          && operation.effect_evidence !== null
          && operation.committed_at !== null) continue;
    }
    throw new Error(`recovery: événement post-checkpoint non réconcilié (${event.kind})`);
  }
  return events.at(-1)?.rowid ?? checkpointCursor;
}

function rebuildCapsule(
  previous: MissionCapsule,
  stopProof: StopProof,
  checkpointCursor: number,
): MissionCapsule {
  const contract = getActiveMissionContract(previous.mission_id);
  if (!contract || contract.contract_id !== previous.contract_id) {
    throw new Error("recovery: contrat actif différent du checkpoint");
  }
  const cursor = assertPostCheckpointWindowRecoverable(
    previous,
    stopProof,
    Math.max(previous.source_event_cursor, checkpointCursor),
  );
  const stopPayload: JsonValue = {
    method: stopProof.method,
    mission_id: stopProof.mission_id,
    run_id: stopProof.run_id,
    worker_instance_id: stopProof.worker_instance_id,
    pid: stopProof.pid,
    worker_start_token: stopProof.worker_start_token,
    exit_code: stopProof.exit_code,
    signal: stopProof.signal,
    observed_at: stopProof.observed_at,
    detail: stopProof.detail,
    proof_sha256: stopProof.proof_sha256,
  };
  const memoryFacts = previous.verified_state.filter(isMemoryRecord).map((record) => {
    const data = record.data as { tier: "CORE" | "VERIFIED"; content: string };
    return {
      memory_id: record.id,
      tier: data.tier,
      content: data.content,
      source_references: record.source_references,
    } satisfies MemoryContextFact;
  });
  const input: CapsuleCompileInput = {
    project_id: previous.project_id,
    mission_id: previous.mission_id,
    contract,
    parent_capsule_id: previous.capsule_id,
    resolved_failures: previous.resolved_failures,
    source_event_cursor: cursor,
    verified_state: previous.verified_state.filter((record) => !isMemoryRecord(record)),
    memory_facts: memoryFacts,
    active_decisions: previous.active_decisions,
    required_files: previous.required_files,
    artifact_manifest: previous.artifact_manifest,
    current_diff_manifest: previous.current_diff_manifest,
    tests_executed: previous.tests_executed,
    open_failures: [
      ...previous.open_failures,
      {
        id: `writer-interruption-${stopProof.event_id}`,
        data: stopPayload,
        source_references: [{ event_id: stopProof.event_id }],
      },
    ],
    permissions: previous.permissions,
    budget_state: previous.budget_state,
    next_safe_action: previous.next_safe_action,
  };
  return compileMissionCapsule(input);
}

function recoveryRunHasNoCanonicalEffect(missionId: string, runId: string): boolean {
  const counts = db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM continuity_lease_events
        WHERE mission_id=? AND run_id=? AND kind='ACQUIRED') AS leases,
       (SELECT COUNT(*) FROM continuity_operations
        WHERE mission_id=? AND run_id=?) AS operations,
       (SELECT COUNT(*) FROM continuity_action_receipts
        WHERE mission_id=? AND prepared_by_run_id=?) AS receipts,
       (SELECT COUNT(*) FROM continuity_checkpoints
        WHERE mission_id=? AND run_id=?) AS checkpoints,
       (SELECT COUNT(*) FROM continuity_artifacts
        WHERE mission_id=? AND run_id=?) AS artifacts,
       (SELECT COUNT(*) FROM continuity_test_runs
        WHERE mission_id=? AND run_id=?) AS test_runs,
       (SELECT COUNT(*) FROM continuity_shadow_events
        WHERE mission_id=? AND run_id=?) AS shadow_events,
       (SELECT COUNT(*) FROM audit_events
        WHERE json_extract(payload_json, '$.mission_id')=?
          AND json_extract(payload_json, '$.run_id')=?
          AND kind!='continuity.writer.process_exited') AS effect_events`,
  ).get(
    missionId, runId,
    missionId, runId,
    missionId, runId,
    missionId, runId,
    missionId, runId,
    missionId, runId,
    missionId, runId,
    missionId, runId,
  ) as Record<string, number>;
  return Object.values(counts).every((count) => count === 0);
}

function selectRecoveryBaseCapsule(input: {
  previous_run: MissionRun;
  checkpoint_id: string;
  checkpoint_capsule_id: string;
  head_generation: number;
}): MissionCapsule {
  const checkpointCapsule = getMissionCapsule(input.checkpoint_capsule_id);
  if (!checkpointCapsule) throw new Error("recovery: Capsule checkpoint absente");
  const rows = db.prepare(
    `SELECT recovery_id FROM continuity_recoveries
     WHERE mission_id=? AND recovery_run_id=? AND status IN ('GRANTED','ABANDONED')
     ORDER BY created_at, recovery_id`,
  ).all(input.previous_run.mission_id, input.previous_run.run_id) as unknown as Array<{
    recovery_id: string;
  }>;
  if (rows.length > 1) throw new Error("recovery: lineage de reprise ambiguë");
  if (rows.length === 1) {
    const incoming = getRecovery(rows[0]!.recovery_id)!;
    if (!isCapsuleAncestor(
      checkpointCapsule.capsule_id,
      incoming.rebuilt_capsule_id,
      input.previous_run.mission_id,
    )) {
      throw new Error("recovery: Capsule reconstruite hors lineage du checkpoint précédent");
    }
    if (incoming.checkpoint_id === input.checkpoint_id
        && incoming.head_generation === input.head_generation) {
      const capsule = getMissionCapsule(incoming.rebuilt_capsule_id);
      const gate = getCanonicalPassedGate(incoming);
      const gateRowCount = (db.prepare(
        "SELECT COUNT(*) AS count FROM continuity_gate_results WHERE recovery_id=?",
      ).get(incoming.recovery_id) as { count: number }).count;
      const acquiredCount = (db.prepare(
        `SELECT COUNT(*) AS count FROM continuity_lease_events
         WHERE mission_id=? AND run_id=? AND kind='ACQUIRED'`,
      ).get(incoming.mission_id, incoming.recovery_run_id) as { count: number }).count;
      const abandonedPreLease = incoming.status === "ABANDONED"
        && input.previous_run.state === "INTERRUPTED"
        && input.previous_run.access_mode === "READ_ONLY"
        && input.previous_run.fencing_token === null
        && acquiredCount === 0
        && getMissionLease(incoming.mission_id) === null
        && recoveryRunHasNoCanonicalEffect(incoming.mission_id, incoming.recovery_run_id);
      const granted = incoming.status === "GRANTED" && acquiredCount === 1;
      const passedGateSessionExact = gate !== null
        && incoming.provider_session_id !== null
        && incoming.raw_comprehension !== null
        && input.previous_run.provider_session_id === incoming.provider_session_id;
      const abandonedSessionWindowExact = abandonedPreLease && gate === null
        && gateRowCount === 0
        && incoming.provider_session_id === null
        && incoming.raw_comprehension === null
        && input.previous_run.provider_session_id === null;
      if (!capsule || capsule.capsule_sha256 !== incoming.rebuilt_capsule_sha256
          || incoming.previous_run_id !== input.previous_run.recovered_from_run_id
          || incoming.provider !== input.previous_run.provider
          || incoming.cli !== input.previous_run.cli
          || (!passedGateSessionExact && !abandonedSessionWindowExact)
          || (!granted && !abandonedPreLease)) {
        throw new Error("recovery: lineage de Capsule précédente non prouvée");
      }
      return capsule;
    }
  }
  if (rows.length === 1) {
    const incoming = getRecovery(rows[0]!.recovery_id)!;
    if (!getCanonicalPassedGate(incoming)
        || incoming.previous_run_id !== input.previous_run.recovered_from_run_id
        || incoming.provider !== input.previous_run.provider
        || incoming.cli !== input.previous_run.cli
        || !isCapsuleAncestor(
          incoming.rebuilt_capsule_id,
          checkpointCapsule.capsule_id,
          input.previous_run.mission_id,
        )) {
      throw new Error("recovery: checkpoint hors lineage de la reprise précédente");
    }
  }
  return checkpointCapsule;
}

function recoveryStopWindowIsExact(recovery: RecoveryRecord, stopProof: StopProof): boolean {
  const capsule = getMissionCapsule(recovery.rebuilt_capsule_id);
  if (!capsule || capsule.capsule_sha256 !== recovery.rebuilt_capsule_sha256) return false;
  try {
    assertPostCheckpointWindowRecoverable(capsule, stopProof);
    return true;
  } catch {
    return false;
  }
}

export type InterruptedPendingRecoveryDecision =
  | {
    decision: "RECOVERY_REQUIRED";
    retry_previous_run_id: string;
    retry_previous_stop_proof: StopProof;
  }
  | { decision: "WAITING_RECONCILIATION"; retry_after_ms: number }
  | { decision: "SAFE_QUARANTINED"; reason: string };

export function reconcileInterruptedPendingRecovery(input: {
  recovery_id: string;
  recovery_run_stop_proof: StopProof;
  now_ms: number;
  decided_at: string;
}): InterruptedPendingRecoveryDecision {
  if (!Number.isSafeInteger(input.now_ms) || input.now_ms < 0 || input.decided_at.trim() === "") {
    throw new Error("recovery pending: horodatage invalide");
  }
  const stopProof = resolveProcessExitStopProof(input.recovery_run_stop_proof);
  db.exec("BEGIN IMMEDIATE");
  try {
    const recovery = getRecovery(input.recovery_id);
    if (!recovery) throw new Error("recovery pending: recovery introuvable");
    if (stopProof.mission_id !== recovery.mission_id
        || stopProof.run_id !== recovery.recovery_run_id) {
      throw new Error("recovery pending: Stop Proof lié à un autre writer");
    }
    try {
      assertRecoveryMissionNonTerminal(recovery.mission_id);
    } catch (error) {
      if (recovery.status === "PENDING_GATE") {
        abandonPendingRecoveryForTerminalLocked(recovery, input.decided_at);
        db.exec("COMMIT");
      }
      throw error;
    }
    const run = getMissionRun(recovery.recovery_run_id, db);
    const head = db.prepare(
      `SELECT current_checkpoint_id, head_generation, continuity_status
       FROM continuity_checkpoint_heads WHERE mission_id=?`,
    ).get(recovery.mission_id) as {
      current_checkpoint_id: string | null;
      head_generation: number;
      continuity_status: string;
    } | undefined;
    const gate = getCanonicalPassedGate(recovery);
    const gateRowCount = (db.prepare(
      "SELECT COUNT(*) AS count FROM continuity_gate_results WHERE recovery_id=?",
    ).get(recovery.recovery_id) as { count: number }).count;
    const exactPreSessionWindow = gate === null && gateRowCount === 0
      && recovery.provider_session_id === null
      && recovery.raw_comprehension === null
      && run?.provider_session_id === null;
    const exactPassedGateWindow = gate !== null
      && recovery.provider_session_id !== null
      && recovery.raw_comprehension !== null
      && run?.provider_session_id === recovery.provider_session_id;
    const exactSessionWindow = exactPreSessionWindow || exactPassedGateWindow;

    if (recovery.status === "ABANDONED") {
      if (run?.state === "QUARANTINED" && run.access_mode === "READ_ONLY"
          && head?.continuity_status === "QUARANTINED") {
        db.exec("COMMIT");
        return {
          decision: "SAFE_QUARANTINED",
          reason: run.interruption_reason ?? "abandoned recovery evidence changed",
        };
      }
      if (run?.state !== "INTERRUPTED" || run.access_mode !== "READ_ONLY"
          || run.fencing_token !== null || !exactSessionWindow
          || head?.current_checkpoint_id !== recovery.checkpoint_id
          || head.head_generation !== recovery.head_generation
          || head.continuity_status !== "ACTIVE" || getMissionLease(recovery.mission_id) !== null) {
        throw new Error("recovery pending: abandon antérieur incohérent");
      }
      if (!recoveryStopWindowIsExact(recovery, stopProof)
          || !recoveryRunHasNoCanonicalEffect(recovery.mission_id, recovery.recovery_run_id)) {
        const quarantinedRun = db.prepare(
          `UPDATE continuity_mission_runs
           SET state='QUARANTINED', interruption_reason='abandoned recovery evidence changed'
           WHERE run_id=? AND mission_id=? AND state='INTERRUPTED' AND access_mode='READ_ONLY'`,
        ).run(recovery.recovery_run_id, recovery.mission_id);
        const quarantinedHead = db.prepare(
          `UPDATE continuity_checkpoint_heads SET continuity_status='QUARANTINED', updated_at=?
           WHERE mission_id=? AND current_checkpoint_id=? AND head_generation=?
             AND continuity_status='ACTIVE'`,
        ).run(
          input.decided_at,
          recovery.mission_id,
          recovery.checkpoint_id,
          recovery.head_generation,
        );
        if (quarantinedRun.changes !== 1 || quarantinedHead.changes !== 1) {
          throw new Error("recovery pending: quarantaine concurrente non prouvée");
        }
        db.exec("COMMIT");
        return {
          decision: "SAFE_QUARANTINED",
          reason: "abandoned recovery evidence changed",
        };
      }
      db.exec("COMMIT");
      return {
        decision: "RECOVERY_REQUIRED",
        retry_previous_run_id: run.run_id,
        retry_previous_stop_proof: stopProof,
      };
    }
    if (recovery.status !== "PENDING_GATE") {
      throw new Error(`recovery pending: état terminal ${recovery.status}`);
    }
    const lifecycle = run ? getRunLifecycle(run.run_id, db) : null;
    const exactReadOnlyWindow = run?.state === "AWAITING_GATE"
      && run.access_mode === "READ_ONLY"
      && run.fencing_token === null
      && lifecycle?.to_state === "ACTIVE_READ_ONLY"
      && exactSessionWindow
      && head?.current_checkpoint_id === recovery.checkpoint_id
      && head.head_generation === recovery.head_generation
      && head.continuity_status === "RECOVERING"
      && recoveryStopWindowIsExact(recovery, stopProof)
      && recoveryRunHasNoCanonicalEffect(recovery.mission_id, recovery.recovery_run_id);
    const lease = getMissionLease(recovery.mission_id, db);
    const exactAncestralLease = lease === null || (
      lease.run_id === recovery.previous_run_id
      && lease.expires_at_ms <= input.now_ms
    );
    if (lease && lease.expires_at_ms > input.now_ms) {
      db.exec("COMMIT");
      return {
        decision: "WAITING_RECONCILIATION",
        retry_after_ms: lease.expires_at_ms - input.now_ms,
      };
    }
    if (!exactReadOnlyWindow || !exactAncestralLease) {
      const quarantinedRun = db.prepare(
        `UPDATE continuity_mission_runs
         SET state='QUARANTINED', access_mode='READ_ONLY', fencing_token=NULL,
             finished_at=COALESCE(finished_at, ?),
             interruption_reason='pending recovery effect window ambiguous'
         WHERE run_id=? AND mission_id=? AND state!='COMPLETED'`,
      ).run(stopProof.observed_at, recovery.recovery_run_id, recovery.mission_id);
      const quarantinedRecovery = db.prepare(
        `UPDATE continuity_recoveries SET status='QUARANTINED', decided_at=?
         WHERE recovery_id=? AND status='PENDING_GATE'`,
      ).run(input.decided_at, recovery.recovery_id);
      const quarantinedHead = db.prepare(
        `UPDATE continuity_checkpoint_heads SET continuity_status='QUARANTINED', updated_at=?
         WHERE mission_id=? AND continuity_status!='COMPLETED'`,
      ).run(input.decided_at, recovery.mission_id);
      if (quarantinedRun.changes !== 1 || quarantinedRecovery.changes !== 1
          || quarantinedHead.changes !== 1) {
        throw new Error("recovery pending: quarantaine concurrente non prouvée");
      }
      db.exec("COMMIT");
      return {
        decision: "SAFE_QUARANTINED",
        reason: "pending recovery effect window ambiguous",
      };
    }
    if (lease) {
      appendLeaseEvent(db, lease, "EXPIRED", input.decided_at);
      const expired = db.prepare(
        `UPDATE continuity_mission_leases
         SET lease_id=NULL, holder_run_id=NULL, expires_at_ms=NULL, renewed_at=?
         WHERE mission_id=? AND holder_run_id=? AND lease_id=? AND fencing_token=?
           AND expires_at_ms<=?`,
      ).run(
        input.decided_at,
        lease.mission_id,
        lease.run_id,
        lease.lease_id,
        lease.fencing_token,
        input.now_ms,
      );
      if (expired.changes !== 1) throw new Error("recovery pending: expiration concurrente du lease");
    }
    const interrupted = db.prepare(
      `UPDATE continuity_mission_runs
       SET state='INTERRUPTED', access_mode='READ_ONLY', fencing_token=NULL,
           finished_at=?, last_heartbeat_at=?, interruption_reason=?
       WHERE run_id=? AND mission_id=? AND state='AWAITING_GATE'
         AND access_mode='READ_ONLY' AND fencing_token IS NULL`,
    ).run(
      stopProof.observed_at,
      stopProof.observed_at,
      stopProof.detail,
      recovery.recovery_run_id,
      recovery.mission_id,
    );
    const abandoned = db.prepare(
      `UPDATE continuity_recoveries SET status='ABANDONED', decided_at=?
       WHERE recovery_id=? AND status='PENDING_GATE'`,
    ).run(input.decided_at, recovery.recovery_id);
    const restored = db.prepare(
      `UPDATE continuity_checkpoint_heads SET continuity_status='ACTIVE', updated_at=?
       WHERE mission_id=? AND current_checkpoint_id=? AND head_generation=?
         AND continuity_status='RECOVERING'`,
    ).run(
      input.decided_at,
      recovery.mission_id,
      recovery.checkpoint_id,
      recovery.head_generation,
    );
    if (interrupted.changes !== 1 || abandoned.changes !== 1 || restored.changes !== 1) {
      throw new Error("recovery pending: transition concurrente refusée");
    }
    db.exec("COMMIT");
    return {
      decision: "RECOVERY_REQUIRED",
      retry_previous_run_id: recovery.recovery_run_id,
      retry_previous_stop_proof: stopProof,
    };
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

export function beginSameCliRecovery(input: {
  mission_id: string;
  previous_run_id: string;
  recovery_run_id: string;
  provider: string;
  cli: string;
  worker_instance_id: string;
  worker_process: WorkerProcessIdentity;
  now_ms: number;
  created_at: string;
  previous_stop_proof: StopProof;
  workspace_root: string;
  continuity_root: string;
  lab_failpoint?: (stage: RecoveryFailpoint) => void;
  open_fresh_session: (request: {
    recovery_id: string;
    provider: string;
    cli: string;
    capsule_bytes: string;
  }) => { provider_session_id: string; raw_comprehension: unknown };
}): {
  recovery: RecoveryRecord;
  run: MissionRun;
  capsule: MissionCapsule;
  raw_comprehension: unknown;
} {
  let previousRun = getMissionRun(input.previous_run_id);
  if (!previousRun || previousRun.mission_id !== input.mission_id) {
    throw new Error("recovery: run précédent introuvable");
  }
  if (previousRun.provider !== input.provider || previousRun.cli !== input.cli) {
    throw new Error("recovery: provider/CLI doit rester identique");
  }
  const stopProof = resolveProcessExitStopProof(input.previous_stop_proof);
  if (stopProof.mission_id !== input.mission_id || stopProof.run_id !== previousRun.run_id) {
    throw new Error("recovery: preuve d'arrêt liée à un autre writer");
  }
  assertRecoveryMissionNonTerminal(input.mission_id);
  const lease = getMissionLease(input.mission_id);
  runRecoveryLabFailpoint(
    input.lab_failpoint,
    "after_preflight_lease_read_before_recovery_claim",
  );
  if (lease && lease.run_id !== previousRun.run_id) {
    throw new Error("recovery: lease canonique détenu par un autre run");
  }
  if (lease && lease.expires_at_ms > input.now_ms) throw new Error("recovery: lease précédent non expiré");
  let operationReconciliation: ReturnType<typeof reconcileInterruptedOperations>;
  let ambiguous: number;
  db.exec("BEGIN IMMEDIATE");
  try {
    assertRecoveryMissionNonTerminal(input.mission_id);
    const latestLease = getMissionLease(input.mission_id, db);
    if (latestLease && latestLease.run_id !== previousRun.run_id) {
      throw new Error("recovery: lease canonique détenu par un autre run");
    }
    if (latestLease && latestLease.expires_at_ms > input.now_ms) {
      throw new Error("recovery: lease précédent non expiré");
    }
    let canonicalPrevious = getMissionRun(previousRun.run_id, db);
    if (!canonicalPrevious) throw new Error("recovery: run précédent introuvable");
    if (getRunLifecycle(canonicalPrevious.run_id, db)?.to_state === "FINALIZING") {
      throw new Error("recovery: finalization déjà engagée; reprise dédiée requise");
    }
    if (canonicalPrevious.state === "ACTIVE" || canonicalPrevious.state === "CREATED"
        || canonicalPrevious.state === "AWAITING_GATE") {
      markMissionRunInterrupted({
        run_id: canonicalPrevious.run_id,
        stopped_at: stopProof.observed_at,
        reason: stopProof.detail,
      });
      canonicalPrevious = getMissionRun(canonicalPrevious.run_id, db);
    }
    if (!canonicalPrevious || canonicalPrevious.state !== "INTERRUPTED"
        || canonicalPrevious.access_mode !== "READ_ONLY") {
      throw new Error("recovery: run précédent non interrompu canoniquement");
    }
    previousRun = canonicalPrevious;
    operationReconciliation = reconcileInterruptedOperations({
      mission_id: input.mission_id,
      previous_run_id: previousRun.run_id,
      continuity_root: input.continuity_root,
      detected_at: input.created_at,
    });
    ambiguous = quarantineAmbiguousPreparedActions({
      mission_id: input.mission_id,
      previous_run_id: previousRun.run_id,
      detected_at: input.created_at,
      proof: stopProof as unknown as JsonValue,
      quarantine_head: false,
    });
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
  if (!operationReconciliation.safe) {
    quarantineRecoveryHead({
      mission_id: input.mission_id,
      now_ms: input.now_ms,
      updated_at: input.created_at,
    });
    throw new Error("recovery: SAFE_QUARANTINED, réconciliation humaine requise");
  }
  if (ambiguous > 0) {
    quarantineRecoveryHead({
      mission_id: input.mission_id,
      now_ms: input.now_ms,
      updated_at: input.created_at,
    });
    throw new Error("recovery: action PREPARED ambiguë, mission quarantinée");
  }

  const head = getRecoveryHead(input.mission_id);
  if (!head?.current_checkpoint_id || head.continuity_status === "QUARANTINED") {
    quarantineRecoveryHead({
      mission_id: input.mission_id,
      now_ms: input.now_ms,
      updated_at: input.created_at,
      expected_head: head,
    });
    throw new Error("recovery: SAFE_QUARANTINED, tête checkpoint utilisable absente");
  }
  const verified = verifyCheckpoint(head.current_checkpoint_id, input.workspace_root, input.continuity_root);
  if (!verified.ok || !verified.usable_for_recovery) {
    quarantineRecoveryHead({
      mission_id: input.mission_id,
      now_ms: input.now_ms,
      updated_at: input.created_at,
      expected_head: head,
    });
    throw new Error(`recovery: checkpoint refusé (${verified.ok ? "quarantined" : verified.reason})`);
  }
  let previousCapsule: MissionCapsule;
  let rebuilt: MissionCapsule;
  try {
    previousCapsule = selectRecoveryBaseCapsule({
      previous_run: getMissionRun(previousRun.run_id)!,
      checkpoint_id: verified.checkpoint.checkpoint_id,
      checkpoint_capsule_id: verified.checkpoint.capsule_id,
      head_generation: head.head_generation,
    });
    rebuilt = rebuildCapsule(previousCapsule, stopProof, verified.checkpoint.source_event_cursor);
    saveMissionCapsule(rebuilt);
  } catch (error) {
    quarantineRecoveryHead({
      mission_id: input.mission_id,
      now_ms: input.now_ms,
      updated_at: input.created_at,
      expected_head: head,
    });
    throw new Error(
      `recovery: SAFE_QUARANTINED, ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const recoveryId = `recovery-${sha256Canonical({
    mission_id: input.mission_id,
    previous_run_id: previousRun.run_id,
    recovery_run_id: input.recovery_run_id,
    checkpoint_sha256: verified.checkpoint.checkpoint_sha256,
    capsule_sha256: rebuilt.capsule_sha256,
  })}`;
  let run: MissionRun;
  let recovery: RecoveryRecord;
  db.exec("BEGIN IMMEDIATE");
  try {
    const mission = db.prepare("SELECT status FROM engine_runs WHERE id=?")
      .get(input.mission_id) as { status: string } | undefined;
    if (!mission || new Set(["done", "aborted", "error"]).has(mission.status)) {
      throw new Error("recovery: mission canonique terminale");
    }
    const latestLease = getMissionLease(input.mission_id, db);
    if (latestLease && latestLease.expires_at_ms > input.now_ms) {
      throw new Error("recovery: lease canonique actif; claim refusé");
    }
    const canonicalPrevious = getMissionRun(previousRun.run_id, db);
    if (!canonicalPrevious || canonicalPrevious.state !== "INTERRUPTED"
        || canonicalPrevious.access_mode !== "READ_ONLY") {
      throw new Error("recovery: run précédent non interrompu canoniquement");
    }

    const existingRun = getMissionRun(input.recovery_run_id, db);
    run = existingRun ?? createMissionRun({
      run_id: input.recovery_run_id,
      mission_id: input.mission_id,
      provider: input.provider,
      cli: input.cli,
      provider_session_id: null,
      worker_instance_id: input.worker_instance_id,
      worker_process: input.worker_process,
      recovered_from_run_id: previousRun.run_id,
      awaiting_gate: true,
      started_at: input.created_at,
    });
    if (run.mission_id !== input.mission_id || run.provider !== input.provider
        || run.cli !== input.cli || run.recovered_from_run_id !== previousRun.run_id
        || run.worker_instance_id !== input.worker_instance_id
        || run.worker_pid !== input.worker_process.pid
        || run.worker_start_token !== input.worker_process.start_token) {
      throw new Error("recovery: run de reprise existant incohérent");
    }

    const existingRecovery = getRecovery(recoveryId);
    if (!existingRecovery) {
      const inserted = db.prepare(
        `INSERT INTO continuity_recoveries
           (recovery_id, mission_id, previous_run_id, recovery_run_id, checkpoint_id,
            head_generation, rebuilt_capsule_id, rebuilt_capsule_sha256, provider, cli,
            provider_session_id, raw_comprehension_json, previous_stop_proof_json,
            status, created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 'PENDING_GATE', ?, NULL)`,
      ).run(
        recoveryId,
        input.mission_id,
        previousRun.run_id,
        run.run_id,
        verified.checkpoint.checkpoint_id,
        head.head_generation,
        rebuilt.capsule_id,
        rebuilt.capsule_sha256,
        input.provider,
        input.cli,
        canonicalJson(stopProof as unknown as JsonValue),
        input.created_at,
      );
      if (inserted.changes !== 1) throw new Error("recovery: claim persistant refusé");
      recovery = getRecovery(recoveryId)!;
    } else {
      recovery = existingRecovery;
    }
    if (recovery.mission_id !== input.mission_id
        || recovery.previous_run_id !== previousRun.run_id
        || recovery.recovery_run_id !== run.run_id
        || recovery.checkpoint_id !== verified.checkpoint.checkpoint_id
        || recovery.head_generation !== head.head_generation
        || recovery.rebuilt_capsule_id !== rebuilt.capsule_id
        || recovery.rebuilt_capsule_sha256 !== rebuilt.capsule_sha256
        || canonicalJson(recovery.previous_stop_proof as unknown as JsonValue)
          !== canonicalJson(stopProof as unknown as JsonValue)) {
      throw new Error("recovery: état persistant incohérent");
    }
    if (recovery.status !== "PENDING_GATE") {
      throw new Error(`recovery: état terminal ${recovery.status}`);
    }

    const latestHead = getRecoveryHead(input.mission_id);
    if (latestHead?.continuity_status === "COMPLETED") {
      throw new Error("recovery: mission canonique terminale");
    }
    if (latestHead?.continuity_status === "ACTIVE") {
      const claimedHead = db.prepare(
        `UPDATE continuity_checkpoint_heads SET continuity_status='RECOVERING', updated_at=?
         WHERE mission_id=? AND current_checkpoint_id=? AND head_generation=?
           AND continuity_status='ACTIVE'`,
      ).run(
        input.created_at,
        input.mission_id,
        recovery.checkpoint_id,
        recovery.head_generation,
      );
      if (claimedHead.changes !== 1) {
        throw new Error("recovery: claim CAS de la tête checkpoint refusé");
      }
    } else if (!existingRecovery || !latestHead
        || latestHead.continuity_status !== "RECOVERING"
        || latestHead.current_checkpoint_id !== recovery.checkpoint_id
        || latestHead.head_generation !== recovery.head_generation) {
      throw new Error("recovery: tête checkpoint persistante incohérente");
    }
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }

  if (recovery.provider_session_id !== null && recovery.raw_comprehension !== null) {
    if (run.provider_session_id !== recovery.provider_session_id) {
      throw new Error("recovery: session persistée incohérente avec le run");
    }
    return { recovery, run, capsule: rebuilt, raw_comprehension: recovery.raw_comprehension };
  }

  try {
    const session = input.open_fresh_session({
      recovery_id: recoveryId,
      provider: input.provider,
      cli: input.cli,
      capsule_bytes: serializeMissionCapsule(rebuilt),
    });
    if (typeof session.provider_session_id !== "string" || session.provider_session_id.trim() === "") {
      throw new Error("session provider id absent");
    }
    if (previousRun.provider_session_id !== null
        && session.provider_session_id === previousRun.provider_session_id) {
      throw new Error("session B doit être fraîche");
    }
    const rawComprehensionJson = canonicalJson(session.raw_comprehension as JsonValue);
    db.exec("BEGIN IMMEDIATE");
    try {
      const updatedRecovery = db.prepare(
        `UPDATE continuity_recoveries
         SET provider_session_id=?, raw_comprehension_json=?
         WHERE recovery_id=? AND status='PENDING_GATE'
           AND provider_session_id IS NULL AND raw_comprehension_json IS NULL`,
      ).run(session.provider_session_id, rawComprehensionJson, recoveryId);
      const updatedRun = db.prepare(
        `UPDATE continuity_mission_runs SET provider_session_id=?
         WHERE run_id=? AND state='AWAITING_GATE' AND provider_session_id IS NULL`,
      ).run(session.provider_session_id, run.run_id);
      if (updatedRecovery.changes !== 1 || updatedRun.changes !== 1) {
        throw new Error("enregistrement session B concurrent refusé");
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    run = getMissionRun(run.run_id)!;
    recovery = getRecovery(recoveryId)!;
    return {
      recovery,
      run,
      capsule: rebuilt,
      raw_comprehension: recovery.raw_comprehension,
    };
  } catch (error) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const failedRun = db.prepare(
        `UPDATE continuity_mission_runs
         SET state='FAILED', finished_at=?, interruption_reason=?
         WHERE run_id=? AND mission_id=? AND state='AWAITING_GATE'
           AND access_mode='READ_ONLY' AND fencing_token IS NULL
           AND provider_session_id IS NULL`,
      ).run(
        input.created_at,
        "fresh session open failed",
        run.run_id,
        input.mission_id,
      );
      runRecoveryLabFailpoint(
        input.lab_failpoint,
        "after_failed_run_before_recovery_abandoned",
      );
      const abandoned = db.prepare(
        `UPDATE continuity_recoveries SET status='ABANDONED', decided_at=?
         WHERE recovery_id=? AND mission_id=? AND recovery_run_id=?
           AND status='PENDING_GATE' AND provider_session_id IS NULL
           AND raw_comprehension_json IS NULL`,
      ).run(input.created_at, recoveryId, input.mission_id, run.run_id);
      const restored = db.prepare(
        `UPDATE continuity_checkpoint_heads SET continuity_status='ACTIVE', updated_at=?
         WHERE mission_id=? AND current_checkpoint_id=? AND head_generation=?
           AND continuity_status='RECOVERING'`,
      ).run(
        input.created_at,
        input.mission_id,
        recovery.checkpoint_id,
        recovery.head_generation,
      );
      if (failedRun.changes !== 1 || abandoned.changes !== 1 || restored.changes !== 1) {
        throw new Error("recovery: abandon de session concurrent refusé");
      }
      db.exec("COMMIT");
    } catch (cleanupError) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw cleanupError;
    }
    throw error;
  }
}

export function completeSameCliRecovery(input: {
  recovery_id: string;
  raw_comprehension: unknown;
  now_ms: number;
  ttl_ms: number;
  decided_at: string;
  lab_failpoint?: (stage: RecoveryFailpoint) => void;
}): { gate_result_id: string; lease: MissionLease | null; passed: boolean } {
  const recovery = getRecovery(input.recovery_id);
  if (!recovery) throw new Error("recovery introuvable");
  try {
    assertRecoveryMissionNonTerminal(recovery.mission_id);
  } catch (error) {
    if (recovery.status === "PENDING_GATE") {
      abandonPendingRecoveryForTerminal(recovery, input.decided_at);
    }
    throw error;
  }
  assertMissionRunProcessOwner(recovery.recovery_run_id);
  if (recovery.raw_comprehension === null) {
    throw new Error("recovery: réponse provider persistée absente");
  }
  try {
    if (canonicalJson(input.raw_comprehension as JsonValue)
        !== canonicalJson(recovery.raw_comprehension)) {
      throw new Error("différente");
    }
  } catch {
    throw new Error("recovery: réponse provider persistée exacte requise");
  }
  if (recovery.status === "GRANTED" || recovery.status === "DENIED") {
    const storedGate = db.prepare(
      "SELECT gate_result_id, passed FROM continuity_gate_results WHERE recovery_id=?",
    ).get(recovery.recovery_id) as { gate_result_id: string; passed: number } | undefined;
    if (!storedGate || storedGate.passed !== (recovery.status === "GRANTED" ? 1 : 0)) {
      throw new Error("recovery: résultat terminal incohérent");
    }
    const storedLease = recovery.status === "GRANTED" ? getMissionLease(recovery.mission_id) : null;
    if (recovery.status === "GRANTED"
        && (!storedLease || storedLease.run_id !== recovery.recovery_run_id
          || storedLease.expires_at_ms <= input.now_ms)) {
      throw new Error("recovery: lease accordé absent ou expiré");
    }
    if (storedLease) assertMissionFence(storedLease, input.now_ms);
    return {
      gate_result_id: storedGate.gate_result_id,
      lease: storedLease,
      passed: recovery.status === "GRANTED",
    };
  }
  if (recovery.status !== "PENDING_GATE") throw new Error(`recovery terminale ${recovery.status}`);
  const contract = getActiveMissionContract(recovery.mission_id);
  const capsule = getMissionCapsule(recovery.rebuilt_capsule_id);
  if (!contract || !capsule) throw new Error("recovery: contrat/Capsule canoniques absents");
  const gate = recordComprehensionGate({
    recovery_id: recovery.recovery_id,
    run_id: recovery.recovery_run_id,
    contract,
    capsule,
    raw_response: recovery.raw_comprehension,
    created_at: input.decided_at,
  });
  if (!gate.evaluation.passed) {
    return { gate_result_id: gate.gate_result_id, lease: null, passed: false };
  }
  let lease: MissionLease;
  try {
    runRecoveryLabFailpoint(
      input.lab_failpoint,
      "after_comprehension_gate_before_write_lease",
    );
    assertRecoveryMissionNonTerminal(recovery.mission_id);
    lease = acquireMissionLease({
      run_id: recovery.recovery_run_id,
      now_ms: input.now_ms,
      ttl_ms: input.ttl_ms,
      previous_writer_stopped: true,
      gate_result_id: gate.gate_result_id,
    });
  } catch (error) {
    try {
      assertRecoveryMissionNonTerminal(recovery.mission_id);
    } catch {
      const pending = getRecovery(recovery.recovery_id);
      if (pending?.status === "PENDING_GATE") {
        abandonPendingRecoveryForTerminal(pending, input.decided_at);
      }
    }
    throw error;
  }
  runRecoveryLabFailpoint(
    input.lab_failpoint,
    "after_write_lease_before_first_modification",
  );
  return { gate_result_id: gate.gate_result_id, lease, passed: true };
}

export function resolveRecoveredInterruptionFailure(recoveryId: string): FailureResolution {
  const recovery = getRecovery(recoveryId);
  if (!recovery || recovery.status !== "GRANTED") {
    throw new Error("recovery resolution: recovery GRANTED requise");
  }
  const proof = resolveProcessExitStopProof(recovery.previous_stop_proof);
  const gate = db.prepare(
    `SELECT gate_result_id, run_id, passed FROM continuity_gate_results
     WHERE recovery_id=?`,
  ).get(recovery.recovery_id) as {
    gate_result_id: string;
    run_id: string;
    passed: number;
  } | undefined;
  if (!gate || gate.passed !== 1 || gate.run_id !== recovery.recovery_run_id) {
    throw new Error("recovery resolution: Gate PASS canonique requis");
  }
  const leaseEvents = db.prepare(
    `SELECT lease_event_id, mission_id, run_id, lease_id, fencing_token,
            payload_json, event_sha256
     FROM continuity_lease_events
     WHERE mission_id=? AND run_id=? AND kind='ACQUIRED'`,
  ).all(recovery.mission_id, recovery.recovery_run_id) as unknown as Array<{
    lease_event_id: string;
    mission_id: string;
    run_id: string;
    lease_id: string;
    fencing_token: number;
    payload_json: string;
    event_sha256: string;
  }>;
  if (leaseEvents.length !== 1) {
    throw new Error("recovery resolution: lease ACQUIRED canonique unique requis");
  }
  const leaseEvent = leaseEvents[0]!;
  const payload = JSON.parse(leaseEvent.payload_json) as JsonValue;
  const payloadRecord = payload !== null && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, JsonValue>
    : null;
  if (!Number.isSafeInteger(leaseEvent.fencing_token) || leaseEvent.fencing_token < 1
      || payloadRecord === null
      || sha256Canonical(payload) !== leaseEvent.event_sha256
      || canonicalJson(payload) !== canonicalJson({
        mission_id: leaseEvent.mission_id,
        run_id: leaseEvent.run_id,
        lease_id: leaseEvent.lease_id,
        fencing_token: leaseEvent.fencing_token,
        expires_at_ms: payloadRecord.expires_at_ms,
        kind: "ACQUIRED",
      })) {
    throw new Error("recovery resolution: lease ACQUIRED canonique unique requis");
  }
  const body = {
    failure_id: `writer-interruption-${proof.event_id}`,
    source_event_id: proof.event_id,
    recovery_id: recovery.recovery_id,
    gate_result_id: gate.gate_result_id,
    lease_event_id: leaseEvent.lease_event_id,
    resolved_by_run_id: recovery.recovery_run_id,
  };
  return { ...body, resolution_sha256: computeFailureResolutionSha256(body) };
}
