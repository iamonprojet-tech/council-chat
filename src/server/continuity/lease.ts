import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";

import { db } from "../db.ts";
import { canonicalJson, sha256Canonical, type JsonValue } from "./canonical.ts";
import { getActiveMissionContract } from "./contract.ts";
import {
  appendRunLifecycleTransition,
  getRunLifecycle,
} from "./run-lifecycle.ts";

export type MissionRunState =
  | "CREATED"
  | "AWAITING_GATE"
  | "ACTIVE"
  | "GATE_REJECTED"
  | "INTERRUPTED"
  | "COMPLETED"
  | "FAILED"
  | "QUARANTINED";

export interface MissionRun {
  run_id: string;
  mission_id: string;
  provider: string;
  cli: string;
  provider_session_id: string | null;
  state: MissionRunState;
  access_mode: "READ_ONLY" | "WRITE";
  fencing_token: number | null;
  worker_instance_id: string;
  worker_pid: number;
  worker_start_token: string;
  recovered_from_run_id: string | null;
  started_at: string;
  last_heartbeat_at: string;
  finished_at: string | null;
  interruption_reason: string | null;
}

export interface MissionLease {
  mission_id: string;
  run_id: string;
  lease_id: string;
  fencing_token: number;
  expires_at_ms: number;
  acquired_at: string;
  renewed_at: string;
}

export interface WorkerProcessIdentity {
  pid: number;
  start_token: string;
}

export function captureWorkerProcessIdentity(pid: number): WorkerProcessIdentity {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error("worker process: pid invalide");
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") throw new Error("worker process: processus absent");
  }
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const close = stat.lastIndexOf(")");
  const fields = close >= 0 ? stat.slice(close + 1).trim().split(/\s+/) : [];
  const startToken = fields[19];
  if (!startToken || !/^\d+$/.test(startToken)) throw new Error("worker process: start token indisponible");
  return { pid, start_token: startToken };
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${field}: valeur non vide requise`);
  return value.trim();
}

function assertTtl(ttlMs: number): void {
  if (!Number.isInteger(ttlMs) || ttlMs < 1) throw new Error("lease ttl_ms: entier positif requis");
}

function isoFromMs(nowMs: number): string {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new Error("lease now_ms invalide");
  return new Date(nowMs).toISOString();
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

export function createMissionRun(input: {
  run_id: string;
  mission_id: string;
  provider: string;
  cli: string;
  provider_session_id?: string | null;
  worker_instance_id: string;
  worker_process?: WorkerProcessIdentity;
  recovered_from_run_id?: string | null;
  awaiting_gate?: boolean;
  started_at: string;
}): MissionRun {
  const missionId = requireText(input.mission_id, "mission_id");
  if (!getActiveMissionContract(missionId)) throw new Error("mission run: Mission Contract actif requis");
  return withImmediate(db, () => {
    const mission = db.prepare("SELECT status FROM engine_runs WHERE id=?").get(missionId) as
      | { status: string }
      | undefined;
    if (!mission || new Set(["done", "aborted", "error"]).has(mission.status)) {
      throw new Error("mission run: état mission canonique terminal");
    }
    const provider = requireText(input.provider, "provider");
    const cli = requireText(input.cli, "cli");
    const recoveredFrom = input.recovered_from_run_id ?? null;
    if (recoveredFrom === null) {
      if (input.awaiting_gate) throw new Error("mission run: recovery source requise pour AWAITING_GATE");
      const prior = db.prepare(
        "SELECT 1 AS present FROM continuity_mission_runs WHERE mission_id=? LIMIT 1",
      ).get(missionId);
      if (prior) throw new Error("mission run: toute succession exige Recovery et Gate");
    } else {
      if (!input.awaiting_gate) throw new Error("mission run: recovery doit attendre le Gate");
      const previous = getMissionRun(recoveredFrom, db);
      if (!previous || previous.mission_id !== missionId
          || previous.provider !== provider || previous.cli !== cli
          || previous.state !== "INTERRUPTED" || previous.access_mode !== "READ_ONLY") {
        throw new Error("mission run: recovery same-provider/same-CLI invalide");
      }
    }
    const runId = requireText(input.run_id, "run_id");
    const startedAt = requireText(input.started_at, "started_at");
    const suppliedProcess = input.worker_process ?? captureWorkerProcessIdentity(process.pid);
    const observedProcess = captureWorkerProcessIdentity(suppliedProcess.pid);
    if (observedProcess.start_token !== suppliedProcess.start_token) {
      throw new Error("mission run: identité processus writer incohérente");
    }
    db.prepare(
      `INSERT INTO continuity_mission_runs
         (run_id, mission_id, provider, cli, provider_session_id, state, access_mode,
          fencing_token, worker_instance_id, worker_pid, worker_start_token,
          recovered_from_run_id, started_at, last_heartbeat_at, finished_at, interruption_reason)
       VALUES (?, ?, ?, ?, ?, ?, 'READ_ONLY', NULL, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
    ).run(
      runId,
      missionId,
      provider,
      cli,
      input.provider_session_id === undefined || input.provider_session_id === null
        ? null
        : requireText(input.provider_session_id, "provider_session_id"),
      input.awaiting_gate ? "AWAITING_GATE" : "CREATED",
      requireText(input.worker_instance_id, "worker_instance_id"),
      observedProcess.pid,
      observedProcess.start_token,
      recoveredFrom,
      startedAt,
      startedAt,
    );
    appendRunLifecycleTransition({
      mission_id: missionId,
      run_id: runId,
      to_state: "ACTIVE_READ_ONLY",
      evidence: { access_mode: "READ_ONLY", reason: "MISSION_RUN_CREATED" },
      created_at: startedAt,
    }, db);
    return getMissionRun(runId, db)!;
  });
}

export function getMissionRun(runId: string, database: DatabaseSync = db): MissionRun | null {
  return (database.prepare("SELECT * FROM continuity_mission_runs WHERE run_id=?").get(runId) as
    | MissionRun
    | undefined) ?? null;
}

function assertCurrentProcessOwnsRun(
  run: Pick<MissionRun, "worker_pid" | "worker_start_token">,
  operation: string,
): void {
  const caller = captureWorkerProcessIdentity(process.pid);
  if (run.worker_pid !== caller.pid || run.worker_start_token !== caller.start_token) {
    throw new Error(`${operation}: appelant différent du processus writer`);
  }
}

export function assertMissionRunProcessOwner(
  runId: string,
  database: DatabaseSync = db,
): MissionRun {
  const run = getMissionRun(runId, database);
  if (!run) throw new Error("mission run: processus writer introuvable");
  assertCurrentProcessOwnsRun(run, "mission run");
  return run;
}

export function appendLeaseEvent(
  database: DatabaseSync,
  lease: MissionLease,
  kind: "ACQUIRED" | "RENEWED" | "RELEASED" | "EXPIRED",
  createdAt: string,
): void {
  const payload = {
    mission_id: lease.mission_id,
    run_id: lease.run_id,
    lease_id: lease.lease_id,
    fencing_token: lease.fencing_token,
    expires_at_ms: lease.expires_at_ms,
    kind,
  };
  database.prepare(
    `INSERT INTO continuity_lease_events
       (lease_event_id, mission_id, run_id, lease_id, fencing_token, kind,
        payload_json, event_sha256, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    lease.mission_id,
    lease.run_id,
    lease.lease_id,
    lease.fencing_token,
    kind,
    canonicalJson(payload),
    sha256Canonical(payload),
    createdAt,
  );
}

export function acquireMissionLease(input: {
  run_id: string;
  now_ms: number;
  ttl_ms: number;
  previous_writer_stopped: boolean;
  gate_result_id?: string;
}): MissionLease {
  assertTtl(input.ttl_ms);
  const nowIso = isoFromMs(input.now_ms);
  return withImmediate(db, () => {
    const run = getMissionRun(input.run_id, db);
    if (!run) throw new Error("lease: mission run introuvable");
    assertCurrentProcessOwnsRun(run, "lease");
    const mission = db.prepare("SELECT status FROM engine_runs WHERE id=?").get(run.mission_id) as
      | { status: string }
      | undefined;
    if (!mission || new Set(["done", "aborted", "error"]).has(mission.status)) {
      throw new Error("lease: mission canonique terminale");
    }
    if (run.access_mode === "WRITE") {
      const current = getMissionLease(run.mission_id, db);
      if (current && current.run_id === run.run_id && current.expires_at_ms > input.now_ms) return current;
    }
    if (getRunLifecycle(run.run_id, db)?.to_state !== "ACTIVE_READ_ONLY") {
      throw new Error("lease: lifecycle ACTIVE_READ_ONLY requis");
    }
    if (!new Set<MissionRunState>(["CREATED", "AWAITING_GATE"]).has(run.state)) {
      throw new Error(`lease: état run non autorisé ${run.state}`);
    }
    if (run.state === "AWAITING_GATE") {
      if (!run.recovered_from_run_id) throw new Error("lease recovery: run source requis");
      if (!input.gate_result_id) throw new Error("lease recovery: Comprehension Gate PASS requis");
      const gate = db.prepare(
        `SELECT passed FROM continuity_gate_results
         WHERE gate_result_id=? AND mission_id=? AND run_id=?`,
      ).get(input.gate_result_id, run.mission_id, run.run_id) as { passed: number } | undefined;
      if (!gate || gate.passed !== 1) throw new Error("lease recovery: Gate PASS canonique introuvable");
    } else if (run.recovered_from_run_id !== null || input.gate_result_id !== undefined) {
      throw new Error("lease: run initial incohérent avec Recovery/Gate");
    }
    const row = db.prepare(
      "SELECT * FROM continuity_mission_leases WHERE mission_id=?",
    ).get(run.mission_id) as {
      mission_id: string;
      fencing_token: number;
      lease_id: string | null;
      holder_run_id: string | null;
      expires_at_ms: number | null;
      acquired_at: string | null;
      renewed_at: string | null;
    } | undefined;
    if (row?.lease_id && row.expires_at_ms !== null && row.expires_at_ms > input.now_ms) {
      throw new Error("lease: déjà détenu et non expiré");
    }
    if (row?.lease_id && row.holder_run_id !== run.run_id && !input.previous_writer_stopped) {
      throw new Error("lease: ancien writer non démontré arrêté");
    }
    if (row?.lease_id && row.holder_run_id && row.expires_at_ms !== null
        && row.expires_at_ms <= input.now_ms) {
      if (!row.acquired_at || !row.renewed_at) {
        throw new Error("lease: ancien lease expiré incomplet");
      }
      appendLeaseEvent(db, {
        mission_id: run.mission_id,
        run_id: row.holder_run_id,
        lease_id: row.lease_id,
        fencing_token: row.fencing_token,
        expires_at_ms: row.expires_at_ms,
        acquired_at: row.acquired_at,
        renewed_at: row.renewed_at,
      }, "EXPIRED", nowIso);
    }
    if (row?.lease_id && row.holder_run_id && row.holder_run_id !== run.run_id) {
      db.prepare(
        `UPDATE continuity_mission_runs
         SET access_mode='READ_ONLY', fencing_token=NULL,
             state=CASE WHEN state='ACTIVE' THEN 'INTERRUPTED' ELSE state END,
             finished_at=COALESCE(finished_at, ?),
             interruption_reason=COALESCE(interruption_reason, 'lease expired; writer stop proved')
         WHERE run_id=? AND mission_id=? AND state='ACTIVE'`,
      ).run(nowIso, row.holder_run_id, run.mission_id);
      if (getRunLifecycle(row.holder_run_id, db)?.to_state === "ACTIVE_WRITE") {
        appendRunLifecycleTransition({
          mission_id: run.mission_id,
          run_id: row.holder_run_id,
          to_state: "ACTIVE_READ_ONLY",
          evidence: { reason: "EXPIRED_WRITER_STOP_PROVED" },
          created_at: nowIso,
        }, db);
      }
    }
    const fencingToken = (row?.fencing_token ?? 0) + 1;
    const lease: MissionLease = {
      mission_id: run.mission_id,
      run_id: run.run_id,
      lease_id: randomUUID(),
      fencing_token: fencingToken,
      expires_at_ms: input.now_ms + input.ttl_ms,
      acquired_at: nowIso,
      renewed_at: nowIso,
    };
    if (row) {
      db.prepare(
        `UPDATE continuity_mission_leases
         SET fencing_token=?, lease_id=?, holder_run_id=?, expires_at_ms=?, acquired_at=?, renewed_at=?
         WHERE mission_id=?`,
      ).run(
        lease.fencing_token,
        lease.lease_id,
        lease.run_id,
        lease.expires_at_ms,
        lease.acquired_at,
        lease.renewed_at,
        lease.mission_id,
      );
    } else {
      db.prepare(
        `INSERT INTO continuity_mission_leases
           (mission_id, fencing_token, lease_id, holder_run_id, expires_at_ms, acquired_at, renewed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        lease.mission_id,
        lease.fencing_token,
        lease.lease_id,
        lease.run_id,
        lease.expires_at_ms,
        lease.acquired_at,
        lease.renewed_at,
      );
    }
    const updated = db.prepare(
      `UPDATE continuity_mission_runs
       SET access_mode='WRITE', state='ACTIVE', fencing_token=?, last_heartbeat_at=?
       WHERE run_id=? AND mission_id=? AND access_mode='READ_ONLY'`,
    ).run(lease.fencing_token, nowIso, lease.run_id, lease.mission_id);
    if (updated.changes !== 1) throw new Error("lease: attribution concurrente refusée");
    if (input.gate_result_id) {
      const granted = db.prepare(
        `UPDATE continuity_recoveries
         SET status='GRANTED', decided_at=?
         WHERE recovery_id=(
           SELECT recovery_id FROM continuity_gate_results WHERE gate_result_id=?
         ) AND mission_id=? AND recovery_run_id=? AND status='PENDING_GATE'`,
      ).run(nowIso, input.gate_result_id, lease.mission_id, lease.run_id);
      if (granted.changes !== 1) throw new Error("lease recovery: transition GRANTED concurrente refusée");
      const restoredHead = db.prepare(
        `UPDATE continuity_checkpoint_heads
         SET continuity_status='ACTIVE', updated_at=?
         WHERE mission_id=? AND continuity_status='RECOVERING'
           AND current_checkpoint_id=(
             SELECT checkpoint_id FROM continuity_recoveries
             WHERE recovery_id=(
               SELECT recovery_id FROM continuity_gate_results WHERE gate_result_id=?
             )
           )
           AND head_generation=(
             SELECT head_generation FROM continuity_recoveries
             WHERE recovery_id=(
               SELECT recovery_id FROM continuity_gate_results WHERE gate_result_id=?
             )
           )`,
      ).run(nowIso, lease.mission_id, input.gate_result_id, input.gate_result_id);
      if (restoredHead.changes !== 1) throw new Error("lease recovery: tête checkpoint modifiée ou non récupérable");
    }
    appendLeaseEvent(db, lease, "ACQUIRED", nowIso);
    appendRunLifecycleTransition({
      mission_id: lease.mission_id,
      run_id: lease.run_id,
      to_state: "ACTIVE_WRITE",
      evidence: {
        lease_id: lease.lease_id,
        fencing_token: lease.fencing_token,
        access_mode: "WRITE",
      },
      created_at: nowIso,
    }, db);
    return lease;
  });
}

export function getMissionLease(missionId: string, database: DatabaseSync = db): MissionLease | null {
  const row = database.prepare(
    `SELECT mission_id, holder_run_id AS run_id, lease_id, fencing_token,
            expires_at_ms, acquired_at, renewed_at
     FROM continuity_mission_leases WHERE mission_id=? AND lease_id IS NOT NULL`,
  ).get(missionId) as MissionLease | undefined;
  return row ?? null;
}

function assertMissionFenceForHead(
  lease: MissionLease,
  nowMs: number,
  database: DatabaseSync,
  allowQuarantinedHead: boolean,
): void {
  const row = database.prepare(
    `SELECT r.worker_pid, r.worker_start_token FROM continuity_mission_leases l
     JOIN continuity_mission_runs r
       ON r.run_id=l.holder_run_id AND r.mission_id=l.mission_id
     JOIN engine_runs engine ON engine.id=l.mission_id
     LEFT JOIN continuity_checkpoint_heads head ON head.mission_id=l.mission_id
     WHERE l.mission_id=? AND l.holder_run_id=? AND l.lease_id=?
       AND l.fencing_token=? AND l.expires_at_ms>?
       AND r.access_mode='WRITE' AND r.fencing_token=? AND r.state='ACTIVE'
       AND engine.status NOT IN ('done','aborted','error')
       AND (head.mission_id IS NULL OR head.continuity_status='ACTIVE'
            OR (?=1 AND head.continuity_status='QUARANTINED'))`,
  ).get(
    lease.mission_id,
    lease.run_id,
    lease.lease_id,
    lease.fencing_token,
    nowMs,
    lease.fencing_token,
    allowQuarantinedHead ? 1 : 0,
  ) as { worker_pid: number; worker_start_token: string } | undefined;
  if (!row) throw new Error("lease fencing: lease absent, expiré ou obsolète");
  if (getRunLifecycle(lease.run_id, database)?.to_state !== "ACTIVE_WRITE") {
    throw new Error("lease fencing: lifecycle non inscriptible");
  }
  assertCurrentProcessOwnsRun(row, "lease fencing");
}

export function assertMissionFence(
  lease: MissionLease,
  nowMs: number,
  database: DatabaseSync = db,
): void {
  assertMissionFenceForHead(lease, nowMs, database, false);
}

export function assertMissionFinalizationFence(
  lease: MissionLease,
  nowMs: number,
  database: DatabaseSync = db,
): void {
  const row = database.prepare(
    `SELECT r.worker_pid, r.worker_start_token FROM continuity_mission_leases l
     JOIN continuity_mission_runs r
       ON r.run_id=l.holder_run_id AND r.mission_id=l.mission_id
     JOIN engine_runs engine ON engine.id=l.mission_id
     LEFT JOIN continuity_checkpoint_heads head ON head.mission_id=l.mission_id
     WHERE l.mission_id=? AND l.holder_run_id=? AND l.lease_id=?
       AND l.fencing_token=? AND l.expires_at_ms>?
       AND r.access_mode='WRITE' AND r.fencing_token=? AND r.state='ACTIVE'
       AND engine.status NOT IN ('done','aborted','error')
       AND (head.mission_id IS NULL OR head.continuity_status='ACTIVE')`,
  ).get(
    lease.mission_id,
    lease.run_id,
    lease.lease_id,
    lease.fencing_token,
    nowMs,
    lease.fencing_token,
  ) as { worker_pid: number; worker_start_token: string } | undefined;
  if (!row || getRunLifecycle(lease.run_id, database)?.to_state !== "FINALIZING") {
    throw new Error("mission finalization: fence FINALIZING absent, expiré ou obsolète");
  }
  assertCurrentProcessOwnsRun(row, "mission finalization");
}

export function renewMissionLease(lease: MissionLease, nowMs: number, ttlMs: number): MissionLease {
  assertTtl(ttlMs);
  const nowIso = isoFromMs(nowMs);
  return withImmediate(db, () => {
    assertMissionFence(lease, nowMs, db);
    const expiresAt = nowMs + ttlMs;
    const updated = db.prepare(
      `UPDATE continuity_mission_leases SET expires_at_ms=?, renewed_at=?
       WHERE mission_id=? AND holder_run_id=? AND lease_id=? AND fencing_token=?`,
    ).run(expiresAt, nowIso, lease.mission_id, lease.run_id, lease.lease_id, lease.fencing_token);
    if (updated.changes !== 1) throw new Error("lease: renouvellement concurrent refusé");
    db.prepare(
      "UPDATE continuity_mission_runs SET last_heartbeat_at=? WHERE run_id=? AND mission_id=?",
    ).run(nowIso, lease.run_id, lease.mission_id);
    const renewed = { ...lease, expires_at_ms: expiresAt, renewed_at: nowIso };
    appendLeaseEvent(db, renewed, "RENEWED", nowIso);
    return renewed;
  });
}

export function releaseMissionLease(lease: MissionLease, nowMs: number): boolean {
  const nowIso = isoFromMs(nowMs);
  return withImmediate(db, () => {
    assertMissionFenceForHead(lease, nowMs, db, true);
    const preparedAction = db.prepare(
      `SELECT 1 AS present FROM continuity_action_receipts
       WHERE mission_id=? AND prepared_by_run_id=? AND status='PREPARED' LIMIT 1`,
    ).get(lease.mission_id, lease.run_id);
    if (preparedAction) throw new Error("lease: release interdite pendant une action PREPARED");
    const unsafeOperation = db.prepare(
      `SELECT 1 AS present FROM continuity_operations
       WHERE mission_id=? AND state IN (
         'PREPARED','STARTED','EFFECT_OBSERVED','UNCERTAIN'
       ) LIMIT 1`,
    ).get(lease.mission_id);
    if (unsafeOperation) {
      throw new Error("lease: release interdite avec une opération intermédiaire");
    }
    db.prepare(
      `UPDATE continuity_mission_runs
       SET access_mode='READ_ONLY', fencing_token=NULL, last_heartbeat_at=?
       WHERE run_id=? AND mission_id=?`,
    ).run(nowIso, lease.run_id, lease.mission_id);
    const released = db.prepare(
      `UPDATE continuity_mission_leases
       SET lease_id=NULL, holder_run_id=NULL, expires_at_ms=NULL, renewed_at=?
       WHERE mission_id=? AND holder_run_id=? AND lease_id=? AND fencing_token=?`,
    ).run(nowIso, lease.mission_id, lease.run_id, lease.lease_id, lease.fencing_token);
    if (released.changes !== 1) throw new Error("lease: release concurrent refusé");
    appendLeaseEvent(db, lease, "RELEASED", nowIso);
    appendRunLifecycleTransition({
      mission_id: lease.mission_id,
      run_id: lease.run_id,
      to_state: "ACTIVE_READ_ONLY",
      evidence: { lease_id: lease.lease_id, reason: "LEASE_RELEASED" },
      created_at: nowIso,
    }, db);
    return true;
  });
}

export function markMissionRunInterrupted(input: {
  run_id: string;
  stopped_at: string;
  reason: string;
}): MissionRun {
  return withImmediate(db, () => {
    const run = getMissionRun(input.run_id, db);
    if (!run) throw new Error("mission run: interruption impossible");
    const updated = db.prepare(
      `UPDATE continuity_mission_runs
       SET state='INTERRUPTED', access_mode='READ_ONLY', fencing_token=NULL,
           finished_at=?, last_heartbeat_at=?, interruption_reason=?
       WHERE run_id=? AND state IN ('CREATED','AWAITING_GATE','ACTIVE')`,
    ).run(input.stopped_at, input.stopped_at, requireText(input.reason, "reason"), input.run_id);
    if (updated.changes !== 1) throw new Error("mission run: interruption impossible");
    if (getRunLifecycle(input.run_id, db)?.to_state === "ACTIVE_WRITE") {
      appendRunLifecycleTransition({
        mission_id: run.mission_id,
        run_id: run.run_id,
        to_state: "ACTIVE_READ_ONLY",
        evidence: { reason: "WRITER_INTERRUPTED" },
        created_at: input.stopped_at,
      }, db);
    }
    return getMissionRun(input.run_id, db)!;
  });
}

export function leaseToJson(lease: MissionLease): JsonValue {
  return JSON.parse(canonicalJson(lease)) as JsonValue;
}
