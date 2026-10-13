import type { DatabaseSync } from "node:sqlite";

import { db } from "../db.ts";
import { log } from "../logger.ts";
import { redactDeep } from "../redact.ts";
import { canonicalJson, compareCodeUnits, sha256Canonical, type JsonValue } from "./canonical.ts";
import {
  sourceReferenceKey,
  sourceReferenceKind,
  type SourceReference,
} from "./source-reference.ts";

export const SHADOW_EVENT_KINDS = [
  "run.started",
  "run.finished",
  "run.interrupted",
  "tool.observed",
  "command.executed",
  "file.modified",
  "test.executed",
  "error.observed",
  "context.compacted",
  "session.changed",
  "usage.observed",
  "checkpoint.created",
] as const;

export type ShadowEventKind = (typeof SHADOW_EVENT_KINDS)[number];

export interface ShadowEvent {
  shadow_event_id: string;
  mission_id: string;
  run_id: string;
  seq: number;
  source_key: string;
  kind: ShadowEventKind;
  payload: Record<string, JsonValue>;
  source_references: SourceReference[];
  payload_sha256: string;
  event_sha256: string;
  observed_at: string;
}

interface ShadowRow {
  shadow_event_id: string;
  mission_id: string;
  run_id: string;
  seq: number;
  source_key: string;
  kind: ShadowEventKind;
  payload_json: string;
  source_refs_json: string;
  payload_sha256: string;
  event_sha256: string;
  observed_at: string;
}

export type ShadowRecordResult =
  | { status: "RECORDED" | "DUPLICATE"; event: ShadowEvent }
  | { status: "CONFLICT"; code: "IDEMPOTENCY_MISMATCH" }
  | { status: "DROPPED"; code: "INVALID_EVENT" | "STORE_UNAVAILABLE" };

function rowToEvent(row: ShadowRow): ShadowEvent {
  return {
    shadow_event_id: row.shadow_event_id,
    mission_id: row.mission_id,
    run_id: row.run_id,
    seq: row.seq,
    source_key: row.source_key,
    kind: row.kind,
    payload: JSON.parse(row.payload_json) as Record<string, JsonValue>,
    source_references: JSON.parse(row.source_refs_json) as SourceReference[],
    payload_sha256: row.payload_sha256,
    event_sha256: row.event_sha256,
    observed_at: row.observed_at,
  };
}

function normalizeReferences(references: SourceReference[]): SourceReference[] {
  const byKey = new Map<string, SourceReference>();
  for (const reference of references) {
    sourceReferenceKind(reference);
    byKey.set(sourceReferenceKey(reference), reference);
  }
  return [...byKey.entries()].sort(([a], [b]) => compareCodeUnits(a, b)).map(([, value]) => value);
}

function requireInput(input: {
  mission_id: string;
  run_id: string;
  source_key: string;
  kind: ShadowEventKind;
  payload: Record<string, JsonValue>;
  observed_at: string;
}): void {
  for (const [field, value] of Object.entries({
    mission_id: input.mission_id,
    run_id: input.run_id,
    source_key: input.source_key,
    observed_at: input.observed_at,
  })) {
    if (typeof value !== "string" || value.trim() === "") throw new Error(`Shadow ${field}: requis`);
  }
  if (!SHADOW_EVENT_KINDS.includes(input.kind)) throw new Error("Shadow kind: invalide");
  if (input.payload === null || typeof input.payload !== "object" || Array.isArray(input.payload)) {
    throw new Error("Shadow payload: objet requis");
  }
  canonicalJson(input.payload);
}

export function recordShadowEvent(input: {
  mission_id: string;
  run_id: string;
  source_key: string;
  kind: ShadowEventKind;
  payload: Record<string, JsonValue>;
  source_references?: SourceReference[];
  observed_at: string;
  database?: DatabaseSync;
}): ShadowRecordResult {
  let database = input.database ?? db;
  try {
    requireInput(input);
    const payload = redactDeep(input.payload);
    const references = normalizeReferences(input.source_references ?? []);
    const payloadSha256 = sha256Canonical(payload);
    database.exec("BEGIN IMMEDIATE");
    try {
      const run = database.prepare(
        "SELECT 1 AS present FROM continuity_mission_runs WHERE run_id=? AND mission_id=?",
      ).get(input.run_id, input.mission_id);
      if (!run) throw new Error("Shadow run/mission introuvable");
      const existing = database.prepare(
        "SELECT * FROM continuity_shadow_events WHERE run_id=? AND source_key=?",
      ).get(input.run_id, input.source_key) as unknown as ShadowRow | undefined;
      if (existing) {
        const eventSha256 = sha256Canonical({
          mission_id: input.mission_id,
          run_id: input.run_id,
          seq: existing.seq,
          source_key: input.source_key,
          kind: input.kind,
          payload,
          source_references: references,
          observed_at: input.observed_at,
        });
        database.exec("COMMIT");
        if (existing.event_sha256 !== eventSha256 || existing.payload_sha256 !== payloadSha256) {
          return { status: "CONFLICT", code: "IDEMPOTENCY_MISMATCH" };
        }
        return { status: "DUPLICATE", event: rowToEvent(existing) };
      }
      const seq = (database.prepare(
        "SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM continuity_shadow_events WHERE run_id=?",
      ).get(input.run_id) as { seq: number }).seq;
      const eventSha256 = sha256Canonical({
        mission_id: input.mission_id,
        run_id: input.run_id,
        seq,
        source_key: input.source_key,
        kind: input.kind,
        payload,
        source_references: references,
        observed_at: input.observed_at,
      });
      const eventId = `shadow-${sha256Canonical({ run_id: input.run_id, source_key: input.source_key })}`;
      database.prepare(
        `INSERT INTO continuity_shadow_events
           (shadow_event_id, mission_id, run_id, seq, source_key, kind, payload_json,
            payload_sha256, source_refs_json, event_sha256, observed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        eventId,
        input.mission_id,
        input.run_id,
        seq,
        input.source_key,
        input.kind,
        canonicalJson(payload),
        payloadSha256,
        canonicalJson(references as unknown as JsonValue),
        eventSha256,
        input.observed_at,
      );
      const row = database.prepare("SELECT * FROM continuity_shadow_events WHERE shadow_event_id=?")
        .get(eventId) as unknown as ShadowRow;
      database.exec("COMMIT");
      return { status: "RECORDED", event: rowToEvent(row) };
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  } catch (error) {
    log("error", {
      component: "continuity.shadow",
      code: "shadow_event_dropped",
      shadow_kind: input.kind,
      error: error instanceof Error ? error.message : String(error),
    });
    const invalid = error instanceof Error && /Shadow .*invalide|Shadow .*requis|Shadow payload/.test(error.message);
    return { status: "DROPPED", code: invalid ? "INVALID_EVENT" : "STORE_UNAVAILABLE" };
  }
}

export function listShadowEvents(missionId: string, database: DatabaseSync = db): ShadowEvent[] {
  const rows = database.prepare(
    `SELECT * FROM continuity_shadow_events WHERE mission_id=?
     ORDER BY run_id COLLATE BINARY, seq ASC, shadow_event_id COLLATE BINARY`,
  ).all(missionId) as unknown as ShadowRow[];
  return rows.map(rowToEvent);
}
