import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { resolve, sep } from "node:path";

import { db, verifyAuditChain } from "../db.ts";
import { verifyArgsSignature } from "../mcp/gateway/human_confirm.ts";
import { canonicalJson, compareCodeUnits, isSha256, sha256Canonical, type JsonValue } from "./canonical.ts";

export const SOURCE_REFERENCE_KEYS = [
  "event_id", "artifact_id", "test_run_id", "decision_id", "checkpoint_id", "memory_id",
] as const;

export type SourceReference =
  | { event_id: string }
  | { artifact_id: string }
  | { test_run_id: string }
  | { decision_id: string }
  | { checkpoint_id: string }
  | { memory_id: string };

export type CapsuleCategory =
  | "verified_state"
  | "active_decision"
  | "required_file"
  | "artifact_manifest"
  | "current_diff_manifest"
  | "test_executed"
  | "test_remaining"
  | "open_failure"
  | "permission"
  | "budget_state"
  | "next_safe_action"
  | "memory_core"
  | "memory_verified";

export interface SourceResolutionContext {
  mission_id: string;
  project_id: string;
  source_event_cursor: number;
}

export interface ResolvedCanonicalSource {
  reference: SourceReference;
  canonical_sha256: string;
  status: "OBSERVED" | "CORE" | "VERIFIED" | "CANDIDATE" | "REJECTED";
  occurred_at: string;
  payload_sha256: string | null;
}

const ALLOWED_REFERENCE_KINDS: Record<CapsuleCategory, ReadonlySet<string>> = {
  verified_state: new Set(["checkpoint_id"]),
  active_decision: new Set(["decision_id"]),
  required_file: new Set(["decision_id", "checkpoint_id"]),
  artifact_manifest: new Set(["artifact_id", "checkpoint_id"]),
  current_diff_manifest: new Set(["artifact_id", "checkpoint_id"]),
  test_executed: new Set(["test_run_id"]),
  test_remaining: new Set(["decision_id"]),
  open_failure: new Set(["event_id", "test_run_id", "checkpoint_id"]),
  permission: new Set(["decision_id"]),
  budget_state: new Set(["event_id", "decision_id"]),
  next_safe_action: new Set(["decision_id", "checkpoint_id"]),
  memory_core: new Set(["memory_id", "decision_id"]),
  memory_verified: new Set(["memory_id", "decision_id", "test_run_id", "artifact_id", "checkpoint_id"]),
};

function requireIdentifier(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error("source canonique: identifiant requis");
  return value.trim();
}

export function sourceReferenceKind(reference: SourceReference): (typeof SOURCE_REFERENCE_KEYS)[number] {
  if (reference === null || typeof reference !== "object" || Array.isArray(reference)) {
    throw new Error("source canonique unique requise");
  }
  const keys = Object.keys(reference);
  if (keys.length !== 1 || !SOURCE_REFERENCE_KEYS.includes(keys[0] as (typeof SOURCE_REFERENCE_KEYS)[number])) {
    throw new Error("source canonique unique requise");
  }
  const kind = keys[0] as (typeof SOURCE_REFERENCE_KEYS)[number];
  requireIdentifier((reference as unknown as Record<string, unknown>)[kind]);
  return kind;
}

export function sourceReferenceKey(reference: SourceReference): string {
  const key = sourceReferenceKind(reference);
  return `${key}:${(reference as unknown as Record<string, string>)[key]}`;
}

export function normalizeSourceReferences(references: SourceReference[]): SourceReference[] {
  if (!Array.isArray(references) || references.length === 0) {
    throw new Error("source canonique requise");
  }
  const byKey = new Map<string, SourceReference>();
  for (const reference of references) byKey.set(sourceReferenceKey(reference), reference);
  return [...byKey.entries()].sort(([a], [b]) => compareCodeUnits(a, b)).map(([, value]) => value);
}

export function assertAuditSnapshot(
  sourceEventCursor: number,
  options: { require_head?: boolean } = {},
): { cursor_created_at: string | null } {
  if (!Number.isInteger(sourceEventCursor) || sourceEventCursor < 0) {
    throw new Error("source_event_cursor invalide");
  }
  const result = verifyAuditChain();
  if (!result.ok) {
    throw new Error(`chaîne d'audit invalide: ${result.firstBreak?.reason ?? `${result.breaks} rupture(s)`}`);
  }
  const head = db.prepare(
    "SELECT COALESCE(MAX(rowid), 0) AS cursor FROM audit_events",
  ).get() as { cursor: number };
  if (sourceEventCursor > head.cursor) throw new Error("source_event_cursor au-delà de la tête canonique");
  if (options.require_head && sourceEventCursor !== head.cursor) {
    throw new Error("source_event_cursor différent de la tête canonique");
  }
  if (sourceEventCursor === 0) return { cursor_created_at: null };
  const cursor = db.prepare("SELECT ts FROM audit_events WHERE rowid=?").get(sourceEventCursor) as
    | { ts: string }
    | undefined;
  if (!cursor) throw new Error("source_event_cursor ne référence aucun événement canonique");
  return { cursor_created_at: cursor.ts };
}

function parseObject(value: string, field: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`${field}: JSON invalide`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${field}: objet JSON requis`);
  }
  return parsed as Record<string, unknown>;
}

function bindMission(payload: Record<string, unknown>, context: SourceResolutionContext, label: string): void {
  if (payload.mission_id !== undefined && payload.mission_id !== context.mission_id) {
    throw new Error(`${label}: source hors mission`);
  }
  if (payload.mission_id === context.mission_id || payload.run_id === context.mission_id) return;
  if (typeof payload.run_id === "string") {
    const run = db.prepare("SELECT mission_id FROM continuity_mission_runs WHERE run_id=?")
      .get(payload.run_id) as { mission_id: string } | undefined;
    if (run?.mission_id === context.mission_id) return;
  }
  throw new Error(`${label}: source sans liaison mission`);
}

function resolveAuditEvent(
  reference: { event_id: string } | { test_run_id: string },
  context: SourceResolutionContext,
  testOnly: boolean,
): ResolvedCanonicalSource {
  const id = "event_id" in reference ? reference.event_id : reference.test_run_id;
  const row = db.prepare(
    `SELECT rowid, id, ts, kind, actor, payload_json, event_hash
     FROM audit_events WHERE id=?`,
  ).get(id) as {
    rowid: number;
    id: string;
    ts: string;
    kind: string;
    actor: string;
    payload_json: string;
    event_hash: string | null;
  } | undefined;
  if (!row || !isSha256(row.event_hash)) throw new Error(`source audit introuvable ou non hashée: ${id}`);
  if (row.rowid > context.source_event_cursor) throw new Error(`source audit après cursor: ${id}`);
  const payload = parseObject(row.payload_json, `event ${id}`);
  bindMission(payload, context, `event ${id}`);
  if (testOnly) {
    throw new Error(`test_run_id ${id}: engine.verify legacy sans sortie brute reste UNPROVEN`);
  }
  const payloadSha256 = sha256Canonical(payload as unknown as JsonValue);
  return {
    reference,
    canonical_sha256: row.event_hash,
    status: "OBSERVED",
    occurred_at: row.ts,
    payload_sha256: payloadSha256,
  };
}

function resolveDecision(
  reference: { decision_id: string },
  category: CapsuleCategory,
  context: SourceResolutionContext,
): ResolvedCanonicalSource {
  const row = db.prepare(
    `SELECT id, user_id, tool_id, args_json, status, decided_at
     FROM tools_pending_confirm WHERE id=?`,
  ).get(reference.decision_id) as {
    id: string;
    user_id: string;
    tool_id: string;
    args_json: string;
    status: string;
    decided_at: string | null;
  } | undefined;
  if (!row || !["approved", "used"].includes(row.status) || !row.decided_at) {
    throw new Error(`decision_id non approuvée: ${reference.decision_id}`);
  }
  const envelope = parseObject(row.args_json, `decision ${row.id}`);
  const args = envelope.args;
  const signature = envelope.sig;
  if (args === null || typeof args !== "object" || Array.isArray(args) || typeof signature !== "string") {
    throw new Error(`decision_id ${row.id}: enveloppe invalide`);
  }
  const argsObject = args as Record<string, unknown>;
  if (!verifyArgsSignature(argsObject, signature)) throw new Error(`decision_id ${row.id}: signature invalide`);
  const approvalEvent = db.prepare(
    `SELECT rowid, payload_json FROM audit_events
     WHERE kind='mcp.tool.confirm.allow'
       AND json_extract(payload_json, '$.confirm_id')=?
       AND rowid<=?
     ORDER BY rowid DESC LIMIT 1`,
  ).get(row.id, context.source_event_cursor) as { rowid: number; payload_json: string } | undefined;
  if (!approvalEvent) {
    throw new Error(`decision_id ${row.id}: approbation postérieure au snapshot ou absente`);
  }
  const approvalPayload = parseObject(approvalEvent.payload_json, `decision audit ${row.id}`);
  if (approvalPayload.user_id !== row.user_id || approvalPayload.tool_id !== row.tool_id) {
    throw new Error(`decision_id ${row.id}: événement d'approbation incohérent`);
  }
  if (argsObject.mission_id !== undefined && argsObject.mission_id !== context.mission_id) {
    throw new Error(`decision ${row.id}: source hors mission`);
  }
  if (argsObject.project_id !== undefined && argsObject.project_id !== context.project_id) {
    throw new Error(`decision ${row.id}: source hors projet`);
  }
  if (row.tool_id === "continuity.context.decision"
      && (argsObject.mission_id !== context.mission_id || argsObject.project_id !== context.project_id)) {
    throw new Error(`decision ${row.id}: mission/projet exact requis`);
  }
  if (row.tool_id === "continuity.context.decision" && argsObject.category !== category) {
    throw new Error(`decision ${row.id}: catégorie différente`);
  }
  if (row.tool_id === "continuity.contract.activate" && category !== "test_remaining") {
    throw new Error(`decision ${row.id}: activation de contrat invalide pour ${category}`);
  }
  if (row.tool_id === "continuity.memory.qualify"
      && category !== "memory_core" && category !== "memory_verified") {
    throw new Error(`decision ${row.id}: qualification mémoire invalide pour ${category}`);
  }
  if (!new Set([
    "continuity.context.decision",
    "continuity.contract.activate",
    "continuity.memory.qualify",
  ]).has(row.tool_id)) {
    throw new Error(`decision ${row.id}: tool_id non autorisé`);
  }
  const payload = row.tool_id === "continuity.context.decision" ? argsObject.data : null;
  const payloadSha256 = payload === undefined || payload === null ? null : sha256Canonical(payload);
  return {
    reference,
    canonical_sha256: sha256Canonical({
      id: row.id,
      user_id: row.user_id,
      tool_id: row.tool_id,
      args: argsObject,
      decided_at: row.decided_at,
    }),
    status: "VERIFIED",
    occurred_at: row.decided_at,
    payload_sha256: payloadSha256,
  };
}

function parseArray(value: string, field: string): JsonValue[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error(`${field}: JSON invalide`);
  }
  if (!Array.isArray(parsed)) throw new Error(`${field}: tableau JSON requis`);
  return parsed as JsonValue[];
}

function resolveContinuityArtifact(
  reference: { artifact_id: string },
  category: CapsuleCategory,
  context: SourceResolutionContext,
): ResolvedCanonicalSource | null {
  const row = db.prepare(
    `SELECT artifact_id, mission_id, run_id, idempotency_key, logical_key, kind,
            storage_kind, storage_ref, media_type, byte_size, content_sha256, state,
            source_refs_json, verification_refs_json, artifact_sha256, created_at
     FROM continuity_artifacts WHERE artifact_id=?`,
  ).get(reference.artifact_id) as {
    artifact_id: string;
    mission_id: string;
    run_id: string | null;
    idempotency_key: string;
    logical_key: string;
    kind: string;
    storage_kind: string;
    storage_ref: string;
    media_type: string;
    byte_size: number | null;
    content_sha256: string | null;
    state: "CANDIDATE" | "VERIFIED" | "QUARANTINED";
    source_refs_json: string;
    verification_refs_json: string;
    artifact_sha256: string;
    created_at: string;
  } | undefined;
  if (!row) return null;
  if (row.mission_id !== context.mission_id || row.state === "QUARANTINED") {
    throw new Error(`artifact_id hors mission ou quarantiné: ${row.artifact_id}`);
  }
  const sourceReferences = parseArray(row.source_refs_json, `artifact ${row.artifact_id} sources`);
  const verificationReferences = parseArray(row.verification_refs_json, `artifact ${row.artifact_id} vérifications`);
  const logical: JsonValue = {
    mission_id: row.mission_id,
    run_id: row.run_id,
    idempotency_key: row.idempotency_key,
    logical_key: row.logical_key,
    kind: row.kind,
    storage_kind: row.storage_kind,
    storage_ref: row.storage_ref,
    media_type: row.media_type,
    byte_size: row.byte_size,
    content_sha256: row.content_sha256,
    state: row.state,
    source_references: sourceReferences,
    verification_references: verificationReferences,
  };
  if (!isSha256(row.artifact_sha256) || sha256Canonical(logical) !== row.artifact_sha256
      || row.artifact_id !== `artifact-${row.artifact_sha256}`) {
    throw new Error(`artifact_id ${row.artifact_id}: hash logique incorrect`);
  }
  if (row.state === "VERIFIED") {
    const rootValue = process.env.BOBY_CONTINUITY_ROOT;
    if (!rootValue || row.storage_kind !== "CONTENT_ADDRESS" || !row.content_sha256) {
      throw new Error(`artifact_id ${row.artifact_id}: stockage vérifiable absent`);
    }
    const root = realpathSync.native(rootValue);
    const path = resolve(root, row.storage_ref);
    if (!path.startsWith(root + sep) || realpathSync.native(path) !== path
        || !lstatSync(path).isFile() || lstatSync(path).isSymbolicLink()
        || createHash("sha256").update(readFileSync(path)).digest("hex") !== row.content_sha256) {
      throw new Error(`artifact_id ${row.artifact_id}: contenu divergent`);
    }
  }
  if (category === "artifact_manifest" && row.state !== "VERIFIED") {
    throw new Error(`artifact_id ${row.artifact_id}: artefact VERIFIED requis`);
  }
  const view: JsonValue = {
    artifact_id: row.artifact_id,
    logical_key: row.logical_key,
    kind: row.kind,
    content_sha256: row.content_sha256,
    byte_size: row.byte_size,
    state: row.state,
  };
  return {
    reference,
    canonical_sha256: row.artifact_sha256,
    status: row.state === "VERIFIED" ? "VERIFIED" : "CANDIDATE",
    occurred_at: row.created_at,
    payload_sha256: sha256Canonical(view),
  };
}

function resolveArtifact(
  reference: { artifact_id: string },
  category: CapsuleCategory,
  context: SourceResolutionContext,
): ResolvedCanonicalSource {
  const continuity = resolveContinuityArtifact(reference, category, context);
  if (continuity) return continuity;
  const row = db.prepare(
    `SELECT id, project_id, diff_text, base_ref, status, created_at
     FROM patch_proposals WHERE id=?`,
  ).get(reference.artifact_id) as {
    id: string;
    project_id: string;
    diff_text: string;
    base_ref: string | null;
    status: string;
    created_at: string;
  } | undefined;
  if (!row || row.project_id !== context.project_id) throw new Error(`artifact_id hors projet: ${reference.artifact_id}`);
  if (category !== "current_diff_manifest") throw new Error(`artifact_id legacy non probant: ${row.id}`);
  if (!new Set(["approved", "pending"]).has(row.status)) throw new Error(`artifact_id ${row.id}: statut refusé`);
  const view: JsonValue = {
    artifact_id: row.id,
    base_ref: row.base_ref,
    diff_sha256: createHash("sha256").update(row.diff_text, "utf8").digest("hex"),
    status: "CANDIDATE",
  };
  const payloadSha256 = sha256Canonical(view);
  return {
    reference,
    canonical_sha256: sha256Canonical({ project_id: row.project_id, ...view }),
    status: "CANDIDATE",
    occurred_at: row.created_at,
    payload_sha256: payloadSha256,
  };
}

function resolveContinuityTestRun(
  reference: { test_run_id: string },
  context: SourceResolutionContext,
  requirePass: boolean,
): ResolvedCanonicalSource | null {
  const row = db.prepare(
    `SELECT test_run_id, mission_id, run_id, contract_id, contract_sha256,
            acceptance_test_id, idempotency_key,
            command_argv_json, cwd_ref, input_manifest_sha256, ran, outcome,
            exit_code, signal, timed_out, isolated, duration_ms, stdout_truncated, stderr_truncated,
            output_artifact_id, source_event_id, test_run_sha256, started_at, finished_at
     FROM continuity_test_runs WHERE test_run_id=?`,
  ).get(reference.test_run_id) as {
    test_run_id: string;
    mission_id: string;
    run_id: string;
    contract_id: string;
    contract_sha256: string;
    acceptance_test_id: string;
    idempotency_key: string;
    command_argv_json: string;
    cwd_ref: string;
    input_manifest_sha256: string | null;
    ran: number;
    outcome: string;
    exit_code: number | null;
    signal: string | null;
    timed_out: number;
    isolated: number;
    duration_ms: number | null;
    stdout_truncated: number;
    stderr_truncated: number;
    output_artifact_id: string | null;
    source_event_id: string;
    test_run_sha256: string;
    started_at: string;
    finished_at: string | null;
  } | undefined;
  if (!row) return null;
  if (row.mission_id !== context.mission_id) throw new Error(`test_run_id hors mission: ${row.test_run_id}`);
  const command = parseArray(row.command_argv_json, `test ${row.test_run_id} commande`);
  const artifact = row.output_artifact_id
    ? resolveContinuityArtifact({ artifact_id: row.output_artifact_id }, "artifact_manifest", context)
    : null;
  const artifactContent = row.output_artifact_id
    ? db.prepare("SELECT content_sha256 FROM continuity_artifacts WHERE artifact_id=? AND mission_id=?")
      .get(row.output_artifact_id, context.mission_id) as { content_sha256: string | null } | undefined
    : null;
  const outputSha256 = artifactContent?.content_sha256 ?? sha256Canonical({ stdout: "", stderr: "" });
  const logical: JsonValue = {
    mission_id: row.mission_id,
    run_id: row.run_id,
    contract_id: row.contract_id,
    contract_sha256: row.contract_sha256,
    acceptance_test_id: row.acceptance_test_id,
    idempotency_key: row.idempotency_key,
    command_argv: command,
    cwd_ref: row.cwd_ref,
    input_manifest_sha256: row.input_manifest_sha256,
    ran: row.ran === 1,
    outcome: row.outcome,
    exit_code: row.exit_code,
    signal: row.signal,
    timed_out: row.timed_out === 1,
    isolated: row.isolated === 1,
    duration_ms: row.duration_ms,
    stdout_truncated: row.stdout_truncated === 1,
    stderr_truncated: row.stderr_truncated === 1,
    output_sha256: outputSha256,
    output_artifact_id: row.output_artifact_id,
    source_event_id: row.source_event_id,
    started_at: row.started_at,
    finished_at: row.finished_at,
  };
  if (!isSha256(row.test_run_sha256) || sha256Canonical(logical) !== row.test_run_sha256
      || row.test_run_id !== `test-${row.test_run_sha256}`) {
    throw new Error(`test_run_id ${row.test_run_id}: hash incorrect`);
  }
  if (row.output_artifact_id && (!artifact || artifact.status !== "VERIFIED")) {
    throw new Error(`test_run_id ${row.test_run_id}: output non vérifié`);
  }
  const eventRow = db.prepare(
    "SELECT rowid, kind, actor, payload_json FROM audit_events WHERE id=?",
  ).get(row.source_event_id) as { rowid: number; kind: string; actor: string; payload_json: string } | undefined;
  const expectedEvent: JsonValue = {
    mission_id: row.mission_id,
    run_id: row.run_id,
    acceptance_test_id: row.acceptance_test_id,
    contract_id: row.contract_id,
    contract_sha256: row.contract_sha256,
    command_argv: command,
    cwd_ref: row.cwd_ref,
    ran: row.ran === 1,
    outcome: row.outcome,
    exit_code: row.exit_code,
    signal: row.signal,
    timed_out: row.timed_out === 1,
    isolated: row.isolated === 1,
    stdout_truncated: row.stdout_truncated === 1,
    stderr_truncated: row.stderr_truncated === 1,
    input_manifest_sha256: row.input_manifest_sha256,
    output_sha256: outputSha256,
  };
  if (!eventRow || eventRow.rowid > context.source_event_cursor
      || eventRow.kind !== "continuity.test.observed" || eventRow.actor !== "continuity.verifier"
      || canonicalJson(parseObject(eventRow.payload_json, `event ${row.source_event_id}`) as unknown as JsonValue)
        !== canonicalJson(expectedEvent)) {
    throw new Error(`test_run_id ${row.test_run_id}: événement source incohérent`);
  }
  const passed = row.ran === 1 && row.outcome === "PASS" && row.exit_code === 0
    && row.timed_out === 0 && row.isolated === 1 && row.stdout_truncated === 0
    && row.stderr_truncated === 0 && row.output_artifact_id !== null;
  if (requirePass && !passed) throw new Error(`test_run_id ${row.test_run_id}: PASS isolé réel requis`);
  const view: JsonValue = {
    test_run_id: row.test_run_id,
    test_id: row.acceptance_test_id,
    command,
    outcome: row.outcome,
    input_manifest_sha256: row.input_manifest_sha256,
    output_artifact_id: row.output_artifact_id,
  };
  return {
    reference,
    canonical_sha256: row.test_run_sha256,
    status: passed ? "VERIFIED" : "REJECTED",
    occurred_at: row.started_at,
    payload_sha256: sha256Canonical(view),
  };
}

function resolveMemory(
  reference: { memory_id: string },
  context: SourceResolutionContext,
): ResolvedCanonicalSource {
  const row = db.prepare(
    `SELECT m.id, m.project_id, m.title, m.content, m.source_type, m.source_id, m.status,
            q.tier, q.evidence_ref_json, q.content_sha256, q.qualified_at
     FROM memory_items m
     JOIN continuity_memory_qualifications q ON q.memory_id=m.id
     WHERE m.id=?`,
  ).get(reference.memory_id) as {
    id: string;
    project_id: string;
    title: string;
    content: string;
    source_type: string;
    source_id: string | null;
    status: string;
    tier: "CORE" | "VERIFIED";
    evidence_ref_json: string;
    content_sha256: string;
    qualified_at: string;
  } | undefined;
  if (!row || row.project_id !== context.project_id || row.status !== "active") {
    throw new Error(`memory_id non qualifiée ou hors projet: ${reference.memory_id}`);
  }
  const currentHash = sha256Canonical({
    title: row.title,
    content: row.content,
    source_type: row.source_type,
    source_id: row.source_id,
  });
  if (currentHash !== row.content_sha256) throw new Error(`memory_id ${row.id}: contenu modifié`);
  if (row.tier === "VERIFIED") {
    const evidenceReferences = parseArray(row.evidence_ref_json, `memory ${row.id} preuves`) as unknown as SourceReference[];
    if (evidenceReferences.length === 0) throw new Error(`memory_id ${row.id}: preuve VERIFIED absente`);
    const proofs = evidenceReferences.map((proof) => {
      sourceReferenceKind(proof);
      if ("memory_id" in proof || "decision_id" in proof || "event_id" in proof) {
        throw new Error(`memory_id ${row.id}: type de preuve VERIFIED insuffisant`);
      }
      return resolveCanonicalSource(proof, "memory_verified", context);
    });
    if (!proofs.some((proof) => proof.status === "VERIFIED")) {
      throw new Error(`memory_id ${row.id}: aucune preuve VERIFIED canonique`);
    }
  }
  const payload: JsonValue = { tier: row.tier, content: row.content };
  return {
    reference,
    canonical_sha256: row.content_sha256,
    status: row.tier,
    occurred_at: row.qualified_at,
    payload_sha256: sha256Canonical(payload),
  };
}

function resolveCheckpoint(
  reference: { checkpoint_id: string },
  context: SourceResolutionContext,
): ResolvedCanonicalSource {
  const table = db.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='continuity_checkpoints'",
  ).get();
  if (!table) throw new Error(`checkpoint_id non supporté avant migration runtime: ${reference.checkpoint_id}`);
  const row = db.prepare(
    `SELECT checkpoint_id, mission_id, run_id, status, storage_state, payload_json,
            checkpoint_sha256, blob_sha256, storage_relpath, capsule_id, capsule_sha256,
            source_event_cursor, idempotency_key, created_at
     FROM continuity_checkpoints WHERE checkpoint_id=?`,
  ).get(reference.checkpoint_id) as {
    checkpoint_id: string;
    mission_id: string;
    run_id: string;
    status: string;
    storage_state: string;
    payload_json: string;
    checkpoint_sha256: string;
    blob_sha256: string;
    storage_relpath: string;
    capsule_id: string;
    capsule_sha256: string;
    source_event_cursor: number;
    idempotency_key: string;
    created_at: string;
  } | undefined;
  if (!row || row.mission_id !== context.mission_id || row.storage_state !== "FINALIZED"
      || row.status === "DIRTY_QUARANTINED" || !isSha256(row.checkpoint_sha256)) {
    throw new Error(`checkpoint_id non vérifié: ${reference.checkpoint_id}`);
  }
  if (!Number.isSafeInteger(row.source_event_cursor) || row.source_event_cursor < 1) {
    throw new Error(`checkpoint_id ${row.checkpoint_id}: curseur réel invalide`);
  }
  if (row.source_event_cursor > context.source_event_cursor) {
    throw new Error(`checkpoint_id après cursor: ${row.checkpoint_id}`);
  }
  assertAuditSnapshot(context.source_event_cursor);
  const payload = parseObject(row.payload_json, `checkpoint ${row.checkpoint_id}`);
  if (sha256Canonical(payload as unknown as JsonValue) !== row.checkpoint_sha256
      || row.checkpoint_id !== `checkpoint-${row.checkpoint_sha256}`) {
    throw new Error(`checkpoint_id ${row.checkpoint_id}: hash logique incorrect`);
  }
  if (payload.source_event_cursor !== row.source_event_cursor || payload.created_at !== row.created_at) {
    throw new Error(`checkpoint_id ${row.checkpoint_id}: provenance logique incohérente`);
  }
  const anchor = db.prepare(
    `SELECT kind, actor, payload_json, event_hash FROM audit_events WHERE rowid=?`,
  ).get(row.source_event_cursor) as {
    kind: string;
    actor: string;
    payload_json: string;
    event_hash: string | null;
  } | undefined;
  const expectedAnchor = {
    checkpoint_id: row.checkpoint_id,
    checkpoint_sha256: row.checkpoint_sha256,
    mission_id: row.mission_id,
    run_id: row.run_id,
    capsule_id: row.capsule_id,
    capsule_sha256: row.capsule_sha256,
    source_event_cursor: row.source_event_cursor,
    idempotency_key: row.idempotency_key,
    created_at: row.created_at,
  };
  if (!anchor || anchor.kind !== "continuity.checkpoint.prepared"
      || anchor.actor !== "continuity.checkpoint" || !isSha256(anchor.event_hash)
      || canonicalJson(parseObject(anchor.payload_json, `ancrage checkpoint ${row.checkpoint_id}`) as JsonValue)
        !== canonicalJson(expectedAnchor as unknown as JsonValue)) {
    throw new Error(`checkpoint_id ${row.checkpoint_id}: ancrage audit incohérent`);
  }
  const rootValue = process.env.BOBY_CONTINUITY_ROOT;
  if (!rootValue) throw new Error(`checkpoint_id ${row.checkpoint_id}: racine continuity absente`);
  const root = realpathSync.native(rootValue);
  const blobPath = resolve(root, row.storage_relpath);
  if (!blobPath.startsWith(root + sep) || realpathSync.native(blobPath) !== blobPath
      || !lstatSync(blobPath).isFile() || lstatSync(blobPath).isSymbolicLink()) {
    throw new Error(`checkpoint_id ${row.checkpoint_id}: blob invalide`);
  }
  const blob = readFileSync(blobPath);
  if (createHash("sha256").update(blob).digest("hex") !== row.blob_sha256) {
    throw new Error(`checkpoint_id ${row.checkpoint_id}: hash blob incorrect`);
  }
  const envelope = JSON.parse(blob.toString("utf8")) as { checkpoint_sha256?: unknown; payload?: unknown };
  if (envelope.checkpoint_sha256 !== row.checkpoint_sha256
      || canonicalJson(envelope.payload as JsonValue) !== canonicalJson(payload as unknown as JsonValue)) {
    throw new Error(`checkpoint_id ${row.checkpoint_id}: enveloppe blob incorrecte`);
  }
  const capsule = db.prepare(
    "SELECT capsule_sha256 FROM continuity_capsules WHERE capsule_id=?",
  ).get(row.capsule_id) as { capsule_sha256: string } | undefined;
  if (!capsule || capsule.capsule_sha256 !== row.capsule_sha256) {
    throw new Error(`checkpoint_id ${row.checkpoint_id}: Capsule incohérente`);
  }
  return {
    reference,
    canonical_sha256: row.checkpoint_sha256,
    status: "VERIFIED",
    occurred_at: row.created_at,
    payload_sha256: sha256Canonical(payload as unknown as JsonValue),
  };
}

export function resolveCanonicalSource(
  reference: SourceReference,
  category: CapsuleCategory,
  context: SourceResolutionContext,
): ResolvedCanonicalSource {
  const kind = sourceReferenceKind(reference);
  if (!ALLOWED_REFERENCE_KINDS[category].has(kind)) {
    throw new Error(`source ${kind} interdite pour ${category}`);
  }
  if ("event_id" in reference) return resolveAuditEvent(reference, context, false);
  if ("test_run_id" in reference) {
    const continuity = resolveContinuityTestRun(
      reference,
      context,
      category === "test_executed" || category === "memory_verified",
    );
    return continuity ?? resolveAuditEvent(
      reference,
      context,
      category === "test_executed" || category === "memory_verified",
    );
  }
  if ("decision_id" in reference) return resolveDecision(reference, category, context);
  if ("artifact_id" in reference) return resolveArtifact(reference, category, context);
  if ("memory_id" in reference) return resolveMemory(reference, context);
  return resolveCheckpoint(reference, context);
}

export function assertRecordSources(
  category: CapsuleCategory,
  data: JsonValue,
  references: SourceReference[],
  context: SourceResolutionContext,
): ResolvedCanonicalSource[] {
  const normalized = normalizeSourceReferences(references);
  const resolved = normalized.map((reference) => resolveCanonicalSource(reference, category, context));
  const dataSha256 = sha256Canonical(data);
  const payloadBound = resolved.some((source) => source.payload_sha256 === dataSha256);
  const contractBoundRemainingTest = category === "test_remaining"
    && resolved.some((source) => "decision_id" in source.reference && source.payload_sha256 === null);
  if (!payloadBound && !contractBoundRemainingTest) {
    throw new Error(`source canonique non liée au contenu pour ${category}`);
  }
  if (category === "verified_state" && resolved.some((source) => source.status !== "VERIFIED")) {
    throw new Error("verified_state: toutes les sources doivent être VERIFIED");
  }
  if ((category === "test_executed" || category === "artifact_manifest")
      && !resolved.some((source) => source.status === "VERIFIED")) {
    throw new Error(`${category}: preuve VERIFIED requise`);
  }
  if (category === "memory_verified") {
    const proof = resolved.find((source) =>
      ("test_run_id" in source.reference || "artifact_id" in source.reference || "checkpoint_id" in source.reference)
      && source.status === "VERIFIED");
    if (!proof) throw new Error("memory_verified: preuve canonique VERIFIED requise");
  }
  return resolved;
}
