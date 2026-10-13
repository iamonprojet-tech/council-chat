import type { DatabaseSync } from "node:sqlite";

import { db } from "../db.ts";
import { canonicalJson, sha256Canonical, type JsonValue } from "./canonical.ts";

export type RunLifecycleState =
  | "ACTIVE_READ_ONLY"
  | "ACTIVE_WRITE"
  | "FINALIZING"
  | "COMPLETED";

export interface RunLifecycleEvent {
  lifecycle_event_id: string;
  mission_id: string;
  run_id: string;
  seq: number;
  from_state: RunLifecycleState | null;
  to_state: RunLifecycleState;
  evidence: Record<string, JsonValue>;
  event_sha256: string;
  created_at: string;
}

interface LifecycleRow extends Omit<RunLifecycleEvent, "evidence"> {
  evidence_json: string;
}

function logicalEvent(input: Omit<RunLifecycleEvent, "lifecycle_event_id" | "event_sha256">): JsonValue {
  return input as unknown as JsonValue;
}

function rowToEvent(row: LifecycleRow): RunLifecycleEvent {
  const event = {
    lifecycle_event_id: row.lifecycle_event_id,
    mission_id: row.mission_id,
    run_id: row.run_id,
    seq: row.seq,
    from_state: row.from_state,
    to_state: row.to_state,
    evidence: JSON.parse(row.evidence_json) as Record<string, JsonValue>,
    event_sha256: row.event_sha256,
    created_at: row.created_at,
  };
  const {
    lifecycle_event_id: _eventId,
    event_sha256: _eventSha256,
    ...logical
  } = event;
  const expected = sha256Canonical(logicalEvent(logical));
  if (expected !== event.event_sha256 || event.lifecycle_event_id !== `lifecycle-${expected}`) {
    throw new Error("run lifecycle: intégrité événement invalide");
  }
  return event;
}

export function listRunLifecycleEvents(
  runId: string,
  database: DatabaseSync = db,
): RunLifecycleEvent[] {
  return (database.prepare(
    "SELECT * FROM continuity_run_lifecycle_events WHERE run_id=? ORDER BY seq ASC",
  ).all(runId) as unknown as LifecycleRow[]).map(rowToEvent);
}

export function getRunLifecycle(
  runId: string,
  database: DatabaseSync = db,
): RunLifecycleEvent | null {
  const row = database.prepare(
    "SELECT * FROM continuity_run_lifecycle_events WHERE run_id=? ORDER BY seq DESC LIMIT 1",
  ).get(runId) as unknown as LifecycleRow | undefined;
  return row ? rowToEvent(row) : null;
}

export function appendRunLifecycleTransition(input: {
  mission_id: string;
  run_id: string;
  to_state: RunLifecycleState;
  evidence: Record<string, JsonValue>;
  created_at: string;
}, database: DatabaseSync = db): RunLifecycleEvent {
  const append = (): RunLifecycleEvent => {
    const previous = getRunLifecycle(input.run_id, database);
    if (previous && previous.mission_id !== input.mission_id) {
      throw new Error("run lifecycle: run hors mission");
    }
    const logical = {
      mission_id: input.mission_id,
      run_id: input.run_id,
      seq: (previous?.seq ?? 0) + 1,
      from_state: previous?.to_state ?? null,
      to_state: input.to_state,
      evidence: input.evidence,
      created_at: input.created_at,
    };
    const eventSha256 = sha256Canonical(logical as unknown as JsonValue);
    const eventId = `lifecycle-${eventSha256}`;
    database.prepare(
      `INSERT INTO continuity_run_lifecycle_events
         (lifecycle_event_id, mission_id, run_id, seq, from_state, to_state,
          evidence_json, event_sha256, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      eventId,
      logical.mission_id,
      logical.run_id,
      logical.seq,
      logical.from_state,
      logical.to_state,
      canonicalJson(logical.evidence as unknown as JsonValue),
      eventSha256,
      logical.created_at,
    );
    return getRunLifecycle(input.run_id, database)!;
  };
  if (database.isTransaction) return append();
  database.exec("BEGIN IMMEDIATE");
  try {
    const event = append();
    database.exec("COMMIT");
    return event;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}
