import { db } from "../db.ts";
import { canonicalJson, compareCodeUnits, sha256Canonical, type JsonValue } from "./canonical.ts";
import {
  computeContractSha256,
  getActiveMissionContract,
  getMissionContract,
  type MissionContract,
} from "./contract.ts";
import { assertRecordedComprehensionGate } from "./gate.ts";
import { assertQualifiedMemoryFact } from "./memory.ts";
import { resolveProcessExitStopProof, type StopProof } from "./stop-proof.ts";
import {
  assertAuditSnapshot,
  assertRecordSources,
  normalizeSourceReferences,
  sourceReferenceKey,
  type CapsuleCategory,
  type SourceResolutionContext,
  type SourceReference,
} from "./source-reference.ts";

export type { SourceReference } from "./source-reference.ts";

export interface ReferencedRecord {
  id: string;
  data: JsonValue;
  source_references: SourceReference[];
}

export type RankedReferencedRecord = ReferencedRecord;

export interface FailureResolution {
  failure_id: string;
  source_event_id: string;
  recovery_id: string;
  gate_result_id: string;
  lease_event_id: string;
  resolved_by_run_id: string;
  resolution_sha256: string;
}

export interface MemoryContextFact {
  memory_id: string;
  tier: "CORE" | "VERIFIED" | "CANDIDATE" | "ARCHIVE";
  content: string;
  source_references: SourceReference[];
}

export interface CapsuleCompileInput {
  project_id: string;
  mission_id: string;
  contract: MissionContract;
  parent_capsule_id: string | null;
  resolved_failures: FailureResolution[];
  source_event_cursor: number;
  verified_state: ReferencedRecord[];
  memory_facts: MemoryContextFact[];
  active_decisions: ReferencedRecord[];
  required_files: RankedReferencedRecord[];
  artifact_manifest: RankedReferencedRecord[];
  current_diff_manifest: RankedReferencedRecord[];
  tests_executed: ReferencedRecord[];
  open_failures: ReferencedRecord[];
  permissions: ReferencedRecord[];
  budget_state: ReferencedRecord;
  next_safe_action: ReferencedRecord;
}

export interface MissionCapsule {
  capsule_id: string;
  capsule_schema_version: 2;
  project_id: string;
  mission_id: string;
  parent_capsule_id: string | null;
  contract_id: string;
  contract_sha256: string;
  mission_contract: MissionContract;
  source_event_cursor: number;
  verified_state: ReferencedRecord[];
  active_decisions: ReferencedRecord[];
  required_files: ReferencedRecord[];
  artifact_manifest: ReferencedRecord[];
  current_diff_manifest: ReferencedRecord[];
  tests_executed: ReferencedRecord[];
  tests_remaining: ReferencedRecord[];
  open_failures: ReferencedRecord[];
  resolved_failures: FailureResolution[];
  permissions: ReferencedRecord[];
  forbidden_actions: string[];
  budget_state: ReferencedRecord;
  next_safe_action: ReferencedRecord;
  source_references: SourceReference[];
  capsule_sha256: string;
  created_at: string;
}

type CapsuleLogical = Omit<MissionCapsule, "capsule_id" | "capsule_sha256">;

function requireId(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`Mission Capsule ${field}: identifiant requis`);
  return value.trim();
}

function cloneJson(value: JsonValue): JsonValue {
  return JSON.parse(canonicalJson(value)) as JsonValue;
}

function normalizeRecord(
  record: ReferencedRecord,
  category: CapsuleCategory,
  context: SourceResolutionContext,
): ReferencedRecord {
  const normalized = {
    id: requireId(record.id, "record.id"),
    data: cloneJson(record.data),
    source_references: normalizeSourceReferences(record.source_references),
  };
  assertRecordSources(category, normalized.data, normalized.source_references, context);
  return normalized;
}

function normalizeRecords(
  records: ReferencedRecord[],
  category: CapsuleCategory,
  context: SourceResolutionContext,
): ReferencedRecord[] {
  const normalized = records
    .map((record) => normalizeRecord(record, category, context))
    .sort((a, b) => compareCodeUnits(a.id, b.id));
  if (new Set(normalized.map((record) => record.id)).size !== normalized.length) {
    throw new Error("Mission Capsule: id de fait dupliqué");
  }
  return normalized;
}

type FailureResolutionBody = Omit<FailureResolution, "resolution_sha256">;

export function computeFailureResolutionSha256(resolution: FailureResolutionBody): string {
  return sha256Canonical(resolution as unknown as JsonValue);
}

function normalizeFailureResolution(value: FailureResolution): FailureResolution {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Mission Capsule: résolution de failure objet requise");
  }
  const expectedKeys = [
    "failure_id",
    "source_event_id",
    "recovery_id",
    "gate_result_id",
    "lease_event_id",
    "resolved_by_run_id",
    "resolution_sha256",
  ].sort(compareCodeUnits);
  if (canonicalJson(Object.keys(value).sort(compareCodeUnits)) !== canonicalJson(expectedKeys)) {
    throw new Error("Mission Capsule: champs exacts de résolution requis");
  }
  const normalized: FailureResolution = {
    failure_id: requireId(value.failure_id, "resolved_failures.failure_id"),
    source_event_id: requireId(value.source_event_id, "resolved_failures.source_event_id"),
    recovery_id: requireId(value.recovery_id, "resolved_failures.recovery_id"),
    gate_result_id: requireId(value.gate_result_id, "resolved_failures.gate_result_id"),
    lease_event_id: requireId(value.lease_event_id, "resolved_failures.lease_event_id"),
    resolved_by_run_id: requireId(value.resolved_by_run_id, "resolved_failures.resolved_by_run_id"),
    resolution_sha256: requireId(value.resolution_sha256, "resolved_failures.resolution_sha256"),
  };
  const { resolution_sha256: storedSha256, ...body } = normalized;
  if (!/^[a-f0-9]{64}$/.test(storedSha256)
      || computeFailureResolutionSha256(body) !== storedSha256) {
    throw new Error("Mission Capsule: hash de résolution invalide");
  }
  return normalized;
}

function stopFailureRecord(proof: StopProof): ReferencedRecord {
  return {
    id: `writer-interruption-${proof.event_id}`,
    data: {
      method: proof.method,
      mission_id: proof.mission_id,
      run_id: proof.run_id,
      worker_instance_id: proof.worker_instance_id,
      pid: proof.pid,
      worker_start_token: proof.worker_start_token,
      exit_code: proof.exit_code,
      signal: proof.signal,
      observed_at: proof.observed_at,
      detail: proof.detail,
      proof_sha256: proof.proof_sha256,
    },
    source_references: [{ event_id: proof.event_id }],
  };
}

function validateFailureResolution(resolution: FailureResolution): {
  failure_capsule_id: string;
  failure: ReferencedRecord;
} {
  const recovery = db.prepare(
    `SELECT mission_id, recovery_run_id, rebuilt_capsule_id,
            previous_stop_proof_json, status
     FROM continuity_recoveries WHERE recovery_id=?`,
  ).get(resolution.recovery_id) as {
    mission_id: string;
    recovery_run_id: string;
    rebuilt_capsule_id: string;
    previous_stop_proof_json: string;
    status: string;
  } | undefined;
  if (!recovery || recovery.status !== "GRANTED"
      || recovery.recovery_run_id !== resolution.resolved_by_run_id) {
    throw new Error("Mission Capsule: recovery GRANTED exacte requise pour résoudre la failure");
  }
  const proof = resolveProcessExitStopProof(
    JSON.parse(recovery.previous_stop_proof_json) as StopProof,
  );
  const failure = stopFailureRecord(proof);
  if (resolution.failure_id !== failure.id || resolution.source_event_id !== proof.event_id) {
    throw new Error("Mission Capsule: failure résolue différente du stop proof");
  }
  const failureCapsule = getMissionCapsule(recovery.rebuilt_capsule_id);
  if (!failureCapsule || failureCapsule.mission_id !== recovery.mission_id
      || !failureCapsule.open_failures.some((item) =>
        canonicalJson(item as unknown as JsonValue) === canonicalJson(failure as unknown as JsonValue))) {
    throw new Error("Mission Capsule: failure du snapshot Recovery introuvable");
  }
  const gate = db.prepare(
    `SELECT gate_result_id, recovery_id, mission_id, run_id, contract_sha256,
            capsule_id, capsule_sha256, response_json, checks_json, passed,
            result_sha256
     FROM continuity_gate_results WHERE gate_result_id=?`,
  ).get(resolution.gate_result_id) as {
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
  } | undefined;
  if (!gate || gate.recovery_id !== resolution.recovery_id || gate.passed !== 1
      || gate.mission_id !== recovery.mission_id || gate.run_id !== recovery.recovery_run_id
      || gate.capsule_id !== recovery.rebuilt_capsule_id
      || gate.capsule_sha256 !== failureCapsule.capsule_sha256) {
    throw new Error("Mission Capsule: Gate PASS exact requis pour résoudre la failure");
  }
  assertRecordedComprehensionGate({
    mission_id: gate.mission_id,
    contract_sha256: gate.contract_sha256,
    capsule_id: gate.capsule_id,
    capsule_sha256: gate.capsule_sha256,
    response: JSON.parse(gate.response_json) as JsonValue,
    checks: JSON.parse(gate.checks_json) as JsonValue,
    passed: gate.passed === 1,
    result_sha256: gate.result_sha256,
  }, failureCapsule.mission_contract, failureCapsule);
  if (gate.gate_result_id !== `gate-${sha256Canonical({
        recovery_id: gate.recovery_id,
        run_id: gate.run_id,
        result_sha256: gate.result_sha256,
      })}`) {
    throw new Error("Mission Capsule: intégrité du Gate de résolution invalide");
  }
  const leaseEvent = db.prepare(
    `SELECT lease_event_id, mission_id, run_id, lease_id, fencing_token,
            kind, payload_json, event_sha256
     FROM continuity_lease_events WHERE lease_event_id=?`,
  ).get(resolution.lease_event_id) as {
    lease_event_id: string;
    mission_id: string;
    run_id: string;
    lease_id: string;
    fencing_token: number;
    kind: string;
    payload_json: string;
    event_sha256: string;
  } | undefined;
  const leasePayload = leaseEvent ? JSON.parse(leaseEvent.payload_json) as JsonValue : null;
  const leasePayloadRecord = leasePayload !== null && typeof leasePayload === "object"
      && !Array.isArray(leasePayload)
    ? leasePayload as Record<string, JsonValue>
    : null;
  if (!leaseEvent || leaseEvent.kind !== "ACQUIRED" || leaseEvent.mission_id !== recovery.mission_id
      || leaseEvent.run_id !== recovery.recovery_run_id
      || !Number.isSafeInteger(leaseEvent.fencing_token) || leaseEvent.fencing_token < 1
      || leasePayloadRecord === null
      || sha256Canonical(leasePayload) !== leaseEvent.event_sha256
      || canonicalJson(leasePayload) !== canonicalJson({
        mission_id: leaseEvent.mission_id,
        run_id: leaseEvent.run_id,
        lease_id: leaseEvent.lease_id,
        fencing_token: leaseEvent.fencing_token,
        expires_at_ms: leasePayloadRecord.expires_at_ms,
        kind: "ACQUIRED",
      })) {
    throw new Error("Mission Capsule: lease ACQUIRED intègre requis pour résoudre la failure");
  }
  return { failure_capsule_id: recovery.rebuilt_capsule_id, failure };
}

export function isCapsuleAncestor(
  ancestorCapsuleId: string,
  descendantCapsuleId: string,
  missionId: string,
): boolean {
  const visited = new Set<string>();
  let currentId: string | null = descendantCapsuleId;
  while (currentId !== null) {
    if (visited.has(currentId)) return false;
    visited.add(currentId);
    const row = db.prepare(
      `SELECT parent_capsule_id FROM continuity_capsules
       WHERE capsule_id=? AND mission_id=?`,
    ).get(currentId, missionId) as { parent_capsule_id: string | null } | undefined;
    if (!row) return false;
    if (currentId === ancestorCapsuleId) return true;
    currentId = row.parent_capsule_id;
  }
  return false;
}

function assertCapsuleLineage(input: {
  mission_id: string;
  project_id: string;
  contract: MissionContract;
  parent_capsule_id: string | null;
  source_event_cursor: number;
  open_failures: ReferencedRecord[];
  resolved_failures: FailureResolution[];
}): FailureResolution[] {
  const resolutions = input.resolved_failures
    .map(normalizeFailureResolution)
    .sort((a, b) => compareCodeUnits(a.failure_id, b.failure_id));
  if (new Set(resolutions.map((item) => item.failure_id)).size !== resolutions.length) {
    throw new Error("Mission Capsule: failure résolue dupliquée");
  }
  if (input.parent_capsule_id === null) {
    if (resolutions.length > 0) throw new Error("Mission Capsule racine: résolution interdite");
    return resolutions;
  }
  const parentId = requireId(input.parent_capsule_id, "parent_capsule_id");
  const parent = getMissionCapsule(parentId);
  if (!parent || parent.mission_id !== input.mission_id || parent.project_id !== input.project_id
      || !contractExtendsCapsuleContract(input.contract, parent)
      || input.source_event_cursor < parent.source_event_cursor) {
    throw new Error("Mission Capsule: parent canonique incohérent");
  }
  const currentOpen = new Map(input.open_failures.map((item) => [item.id, item]));
  const currentResolution = new Map(resolutions.map((item) => [item.failure_id, item]));
  const parentResolution = new Map(parent.resolved_failures.map((item) => [item.failure_id, item]));
  for (const inherited of parent.resolved_failures) {
    const current = currentResolution.get(inherited.failure_id);
    if (!current || canonicalJson(current as unknown as JsonValue)
        !== canonicalJson(inherited as unknown as JsonValue)) {
      throw new Error("Mission Capsule: résolution parente absente ou modifiée");
    }
  }
  for (const failure of parent.open_failures) {
    const retained = currentOpen.get(failure.id);
    if (retained) {
      if (canonicalJson(retained as unknown as JsonValue)
          !== canonicalJson(failure as unknown as JsonValue)) {
        throw new Error("Mission Capsule: failure parente modifiée");
      }
      if (currentResolution.has(failure.id)) {
        throw new Error("Mission Capsule: failure simultanément ouverte et résolue");
      }
      continue;
    }
    const resolution = currentResolution.get(failure.id);
    if (!resolution || parentResolution.has(failure.id)) {
      throw new Error("Mission Capsule: omission de failure sans résolution nouvelle");
    }
    const canonical = validateFailureResolution(resolution);
    if (!isCapsuleAncestor(canonical.failure_capsule_id, parent.capsule_id, input.mission_id)
        || canonicalJson(canonical.failure as unknown as JsonValue)
          !== canonicalJson(failure as unknown as JsonValue)) {
      throw new Error("Mission Capsule: résolution liée à une autre Capsule/failure");
    }
  }
  for (const resolution of resolutions) {
    if (currentOpen.has(resolution.failure_id)) {
      throw new Error("Mission Capsule: failure résolue rouverte");
    }
    if (!parentResolution.has(resolution.failure_id)
        && !parent.open_failures.some((failure) => failure.id === resolution.failure_id)) {
      throw new Error("Mission Capsule: résolution d'une failure parente inconnue");
    }
    validateFailureResolution(resolution);
  }
  return resolutions;
}

function contractExtendsCapsuleContract(contract: MissionContract, parent: MissionCapsule): boolean {
  if (contract.contract_id === parent.contract_id) {
    return contract.contract_sha256 === parent.contract_sha256;
  }
  const visited = new Set<string>();
  let current: MissionContract | null = contract;
  while (current?.supersedes_contract_id) {
    if (visited.has(current.contract_id)) return false;
    visited.add(current.contract_id);
    const previous = getMissionContract(current.supersedes_contract_id);
    if (!previous || previous.mission_id !== contract.mission_id
        || previous.project_id !== contract.project_id
        || previous.status === "DRAFT"
        || computeContractSha256(previous) !== previous.contract_sha256) {
      return false;
    }
    if (previous.contract_id === parent.contract_id) {
      return previous.contract_sha256 === parent.contract_sha256;
    }
    current = previous;
  }
  return false;
}

function collectReferences(logical: Omit<CapsuleLogical, "source_references">): SourceReference[] {
  const records: ReferencedRecord[] = [
    ...logical.verified_state,
    ...logical.active_decisions,
    ...logical.required_files,
    ...logical.artifact_manifest,
    ...logical.current_diff_manifest,
    ...logical.tests_executed,
    ...logical.tests_remaining,
    ...logical.open_failures,
    ...logical.permissions,
    logical.budget_state,
    logical.next_safe_action,
  ];
  const byKey = new Map<string, SourceReference>();
  for (const record of records) {
    for (const reference of record.source_references) byKey.set(sourceReferenceKey(reference), reference);
  }
  for (const resolution of logical.resolved_failures) {
    const reference = { event_id: resolution.source_event_id };
    byKey.set(sourceReferenceKey(reference), reference);
  }
  return [...byKey.entries()].sort(([a], [b]) => compareCodeUnits(a, b)).map(([, value]) => value);
}

function materialize(base: Omit<CapsuleLogical, "source_references">): MissionCapsule {
  const logical: CapsuleLogical = { ...base, source_references: collectReferences(base) };
  const capsule_sha256 = sha256Canonical(logical as unknown as JsonValue);
  return {
    capsule_id: `capsule-${capsule_sha256}`,
    ...logical,
    capsule_sha256,
  };
}

export function compileMissionCapsule(
  input: CapsuleCompileInput,
  options: { max_bytes?: number } = {},
): MissionCapsule {
  requireId(input.project_id, "project_id");
  requireId(input.mission_id, "mission_id");
  if (!Number.isInteger(input.source_event_cursor) || input.source_event_cursor < 0) {
    throw new Error("Mission Capsule source_event_cursor invalide");
  }
  if (!Array.isArray(input.current_diff_manifest)) {
    throw new Error("Mission Capsule: current_diff_manifest obligatoire");
  }
  const auditSnapshot = assertAuditSnapshot(input.source_event_cursor, { require_head: true });
  if (input.contract.status !== "ACTIVE") throw new Error("Mission Capsule: contrat actif requis");
  if (input.contract.mission_id !== input.mission_id || input.contract.project_id !== input.project_id) {
    throw new Error("Mission Capsule: contrat hors mission/projet");
  }
  if (computeContractSha256(input.contract) !== input.contract.contract_sha256) {
    throw new Error("Mission Capsule: hash du contrat incorrect");
  }
  const active = getActiveMissionContract(input.mission_id);
  if (!active || active.contract_id !== input.contract.contract_id || active.contract_sha256 !== input.contract.contract_sha256) {
    throw new Error("Mission Capsule: contrat actif canonique différent");
  }

  const rejectedMemory = input.memory_facts.find((fact) => fact.tier === "CANDIDATE" || fact.tier === "ARCHIVE");
  if (rejectedMemory) {
    throw new Error(`Mission Capsule: mémoire ${rejectedMemory.tier} interdite (${rejectedMemory.memory_id})`);
  }
  const context: SourceResolutionContext = {
    mission_id: input.mission_id,
    project_id: input.project_id,
    source_event_cursor: input.source_event_cursor,
  };
  const memoryFacts: ReferencedRecord[] = input.memory_facts
    .filter((fact): fact is MemoryContextFact & { tier: "CORE" | "VERIFIED" } =>
      fact.tier === "CORE" || fact.tier === "VERIFIED")
    .map((fact) => assertQualifiedMemoryFact({
      memory_id: fact.memory_id,
      tier: fact.tier,
      content: requireId(fact.content, "memory.content"),
      source_references: fact.source_references,
    }))
    .map((fact) => normalizeRecord(
      {
        id: fact.memory_id,
        data: { tier: fact.tier, content: fact.content },
        source_references: fact.source_references,
      },
      fact.tier === "CORE" ? "memory_core" : "memory_verified",
      context,
    ));
  const verified_state = [
    ...normalizeRecords(input.verified_state, "verified_state", context),
    ...memoryFacts,
  ].sort((a, b) => compareCodeUnits(a.id, b.id));
  if (new Set(verified_state.map((record) => record.id)).size !== verified_state.length) {
    throw new Error("Mission Capsule: id de fait dupliqué");
  }
  const missionContract = JSON.parse(canonicalJson(input.contract as unknown as JsonValue)) as unknown as MissionContract;
  if (!input.contract.activation_confirm_id) throw new Error("Mission Capsule: confirmation du contrat absente");
  const testsExecuted = normalizeRecords(input.tests_executed, "test_executed", context);
  const executedTestIds = new Set(testsExecuted.flatMap((record) => {
    if (record.data === null || typeof record.data !== "object" || Array.isArray(record.data)) return [];
    const testId = record.data.test_id;
    return typeof testId === "string" ? [testId] : [];
  }));
  const testsRemaining = input.contract.acceptance_tests
    .filter((item) => item.required && !executedTestIds.has(item.test_id))
    .map((item) => normalizeRecord(
      {
        id: item.test_id,
        data: { test_id: item.test_id, command: item.command, required: true },
        source_references: [{ decision_id: input.contract.activation_confirm_id! }],
      },
      "test_remaining",
      context,
    ));
  const openFailures = normalizeRecords(input.open_failures, "open_failure", context);
  const currentDiffManifest = normalizeRecords(
    input.current_diff_manifest,
    "current_diff_manifest",
    context,
  );
  const resolvedFailures = assertCapsuleLineage({
    mission_id: input.mission_id,
    project_id: input.project_id,
    contract: input.contract,
    parent_capsule_id: input.parent_capsule_id,
    source_event_cursor: input.source_event_cursor,
    open_failures: openFailures,
    resolved_failures: input.resolved_failures,
  });
  const mandatory: Omit<CapsuleLogical, "source_references"> = {
    capsule_schema_version: 2,
    project_id: input.project_id,
    mission_id: input.mission_id,
    parent_capsule_id: input.parent_capsule_id,
    contract_id: input.contract.contract_id,
    contract_sha256: input.contract.contract_sha256,
    mission_contract: missionContract,
    source_event_cursor: input.source_event_cursor,
    verified_state,
    active_decisions: normalizeRecords(input.active_decisions, "active_decision", context),
    required_files: [],
    artifact_manifest: [],
    current_diff_manifest: currentDiffManifest,
    tests_executed: testsExecuted,
    tests_remaining: testsRemaining,
    open_failures: openFailures,
    resolved_failures: resolvedFailures,
    permissions: normalizeRecords(input.permissions, "permission", context),
    forbidden_actions: [...input.contract.forbidden_actions].sort(compareCodeUnits),
    budget_state: normalizeRecord(input.budget_state, "budget_state", context),
    next_safe_action: normalizeRecord(input.next_safe_action, "next_safe_action", context),
    created_at: auditSnapshot.cursor_created_at ?? input.contract.activated_at ?? input.contract.created_at,
  };

  const policyMaxBytes = input.contract.budget_policy.max_context_bytes;
  if (!Number.isInteger(policyMaxBytes) || (policyMaxBytes as number) < 1) {
    throw new Error("Mission Capsule: budget_policy.max_context_bytes invalide");
  }
  if (options.max_bytes !== undefined
      && (!Number.isInteger(options.max_bytes) || options.max_bytes < 1)) {
    throw new Error("Mission Capsule: budget bytes invalide");
  }
  const maxBytes = options.max_bytes === undefined
    ? policyMaxBytes as number
    : Math.min(options.max_bytes, policyMaxBytes as number);
  let capsule = materialize(mandatory);
  if (Buffer.byteLength(serializeMissionCapsule(capsule), "utf8") > maxBytes) {
    throw new Error("Mission Capsule: budget insuffisant pour le contexte obligatoire");
  }

  const candidates = [
    ...normalizeRecords(input.required_files, "required_file", context)
      .map((record) => ({ rank: 3, field: "required_files" as const, record })),
    ...normalizeRecords(input.artifact_manifest, "artifact_manifest", context)
      .map((record) => ({ rank: 2, field: "artifact_manifest" as const, record })),
  ].sort((a, b) => b.rank - a.rank || compareCodeUnits(a.record.id, b.record.id));

  let selected = mandatory;
  for (const candidate of candidates) {
    const proposed: Omit<CapsuleLogical, "source_references"> = {
      ...selected,
      [candidate.field]: [...selected[candidate.field], candidate.record]
        .sort((a, b) => compareCodeUnits(a.id, b.id)),
    };
    const next = materialize(proposed);
    if (Buffer.byteLength(serializeMissionCapsule(next), "utf8") <= maxBytes) {
      selected = proposed;
      capsule = next;
    }
  }
  return capsule;
}

export function serializeMissionCapsule(capsule: MissionCapsule): string {
  return canonicalJson(capsule as unknown as JsonValue);
}

function logicalFromCapsule(capsule: MissionCapsule): CapsuleLogical {
  const { capsule_id: _id, capsule_sha256: _hash, ...logical } = capsule;
  return logical;
}

export function verifyMissionCapsule(capsule: MissionCapsule): { ok: true } | { ok: false; reason: string } {
  try {
    const hash = sha256Canonical(logicalFromCapsule(capsule) as unknown as JsonValue);
    if (hash !== capsule.capsule_sha256) return { ok: false, reason: "hash Capsule incorrect" };
    if (capsule.capsule_id !== `capsule-${hash}`) return { ok: false, reason: "capsule_id incorrect" };
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

function assertStoredCapsuleSources(capsule: MissionCapsule, contract: MissionContract): void {
  if (capsule.capsule_schema_version !== 2
      || contract.status === "DRAFT"
      || capsule.mission_id !== contract.mission_id
      || capsule.project_id !== contract.project_id
      || capsule.contract_id !== contract.contract_id
      || capsule.contract_sha256 !== contract.contract_sha256
      || computeContractSha256(contract) !== contract.contract_sha256) {
    throw new Error("Mission Capsule: identité ou schéma canonique incohérent");
  }
  const activeSnapshot = { ...contract, status: "ACTIVE" as const };
  if (canonicalJson(capsule.mission_contract as unknown as JsonValue)
      !== canonicalJson(activeSnapshot as unknown as JsonValue)) {
    throw new Error("Mission Capsule: contenu du contrat canonique différent");
  }
  const auditSnapshot = assertAuditSnapshot(capsule.source_event_cursor);
  const expectedCreatedAt = auditSnapshot.cursor_created_at ?? contract.activated_at ?? contract.created_at;
  if (capsule.created_at !== expectedCreatedAt) {
    throw new Error("Mission Capsule: created_at différent du snapshot canonique");
  }
  if (canonicalJson(capsule.forbidden_actions)
      !== canonicalJson([...contract.forbidden_actions].sort(compareCodeUnits))) {
    throw new Error("Mission Capsule: actions interdites différentes du contrat");
  }
  const context: SourceResolutionContext = {
    mission_id: capsule.mission_id,
    project_id: capsule.project_id,
    source_event_cursor: capsule.source_event_cursor,
  };
  const check = (category: CapsuleCategory, records: ReferencedRecord[]): void => {
    const normalized = normalizeRecords(records, category, context);
    if (canonicalJson(normalized as unknown as JsonValue)
        !== canonicalJson(records as unknown as JsonValue)) {
      throw new Error(`Mission Capsule: ordre ou contenu ${category} non canonique`);
    }
  };
  const normalizedVerified: ReferencedRecord[] = [];
  for (const record of capsule.verified_state) {
    const memoryReference = record.source_references.find((reference) => "memory_id" in reference);
    if (memoryReference && record.data !== null && typeof record.data === "object" && !Array.isArray(record.data)) {
      const tier = record.data.tier;
      if (tier !== "VERIFIED" && tier !== "CORE") throw new Error("Mission Capsule: tier mémoire interdit");
      normalizedVerified.push(normalizeRecord(
        record,
        tier === "VERIFIED" ? "memory_verified" : "memory_core",
        context,
      ));
    } else {
      normalizedVerified.push(normalizeRecord(record, "verified_state", context));
    }
  }
  normalizedVerified.sort((a, b) => compareCodeUnits(a.id, b.id));
  if (new Set(normalizedVerified.map((record) => record.id)).size !== normalizedVerified.length
      || canonicalJson(normalizedVerified as unknown as JsonValue)
        !== canonicalJson(capsule.verified_state as unknown as JsonValue)) {
    throw new Error("Mission Capsule: verified_state non canonique");
  }
  check("active_decision", capsule.active_decisions);
  check("required_file", capsule.required_files);
  check("artifact_manifest", capsule.artifact_manifest);
  check("current_diff_manifest", capsule.current_diff_manifest);
  check("test_executed", capsule.tests_executed);
  const executedTestIds = new Set(capsule.tests_executed.flatMap((record) => {
    if (record.data === null || typeof record.data !== "object" || Array.isArray(record.data)) return [];
    return typeof record.data.test_id === "string" ? [record.data.test_id] : [];
  }));
  if (!contract.activation_confirm_id) throw new Error("Mission Capsule: confirmation du contrat absente");
  const expectedTestsRemaining = contract.acceptance_tests
    .filter((item) => item.required && !executedTestIds.has(item.test_id))
    .map((item) => normalizeRecord(
      {
        id: item.test_id,
        data: { test_id: item.test_id, command: item.command, required: true },
        source_references: [{ decision_id: contract.activation_confirm_id! }],
      },
      "test_remaining",
      context,
    ));
  if (canonicalJson(expectedTestsRemaining as unknown as JsonValue)
      !== canonicalJson(capsule.tests_remaining as unknown as JsonValue)) {
    throw new Error("Mission Capsule: tests_remaining non dérivé du contrat");
  }
  check("open_failure", capsule.open_failures);
  const resolvedFailures = assertCapsuleLineage({
    mission_id: capsule.mission_id,
    project_id: capsule.project_id,
    contract: capsule.mission_contract,
    parent_capsule_id: capsule.parent_capsule_id,
    source_event_cursor: capsule.source_event_cursor,
    open_failures: capsule.open_failures,
    resolved_failures: capsule.resolved_failures,
  });
  if (canonicalJson(resolvedFailures as unknown as JsonValue)
      !== canonicalJson(capsule.resolved_failures as unknown as JsonValue)) {
    throw new Error("Mission Capsule: résolutions non canoniques");
  }
  check("permission", capsule.permissions);
  assertRecordSources("budget_state", capsule.budget_state.data, capsule.budget_state.source_references, context);
  assertRecordSources("next_safe_action", capsule.next_safe_action.data, capsule.next_safe_action.source_references, context);
  const { source_references: _storedReferences, ...base } = logicalFromCapsule(capsule);
  const expectedReferences = collectReferences(base);
  if (canonicalJson(expectedReferences) !== canonicalJson(capsule.source_references)) {
    throw new Error("Mission Capsule: manifeste de sources incohérent");
  }
}

export function saveMissionCapsule(capsule: MissionCapsule): { inserted: boolean } {
  const verified = verifyMissionCapsule(capsule);
  if (!verified.ok) throw new Error(`Mission Capsule: ${verified.reason}`);
  const active = getActiveMissionContract(capsule.mission_id);
  if (!active || active.contract_id !== capsule.contract_id || active.contract_sha256 !== capsule.contract_sha256) {
    throw new Error("Mission Capsule: contrat actif canonique différent");
  }
  assertStoredCapsuleSources(capsule, active);
  const payload = serializeMissionCapsule(capsule);
  const inserted = db.prepare(
    `INSERT OR IGNORE INTO continuity_capsules
       (capsule_id, mission_id, parent_capsule_id, contract_id, contract_sha256,
        source_event_cursor, payload_json, capsule_sha256, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    capsule.capsule_id,
    capsule.mission_id,
    capsule.parent_capsule_id,
    capsule.contract_id,
    capsule.contract_sha256,
    capsule.source_event_cursor,
    payload,
    capsule.capsule_sha256,
    capsule.created_at,
  );
  const existing = db.prepare(
    `SELECT mission_id, parent_capsule_id, contract_id, contract_sha256, source_event_cursor,
            capsule_sha256, payload_json, created_at
     FROM continuity_capsules WHERE capsule_id=?`,
  ).get(capsule.capsule_id) as {
    mission_id: string;
    parent_capsule_id: string | null;
    contract_id: string;
    contract_sha256: string;
    source_event_cursor: number;
    capsule_sha256: string;
    payload_json: string;
    created_at: string;
  } | undefined;
  if (!existing
      || existing.mission_id !== capsule.mission_id
      || existing.parent_capsule_id !== capsule.parent_capsule_id
      || existing.contract_id !== capsule.contract_id
      || existing.contract_sha256 !== capsule.contract_sha256
      || existing.source_event_cursor !== capsule.source_event_cursor
      || existing.capsule_sha256 !== capsule.capsule_sha256
      || existing.payload_json !== payload
      || existing.created_at !== capsule.created_at) {
    throw new Error("Mission Capsule: collision d'identifiant");
  }
  return { inserted: inserted.changes === 1 };
}

export function getMissionCapsule(capsuleId: string): MissionCapsule | null {
  const row = db.prepare(
    "SELECT parent_capsule_id, payload_json FROM continuity_capsules WHERE capsule_id=?",
  ).get(capsuleId) as { parent_capsule_id: string | null; payload_json: string } | undefined;
  if (!row) return null;
  const capsule = JSON.parse(row.payload_json) as MissionCapsule;
  if (capsule.parent_capsule_id !== row.parent_capsule_id) {
    throw new Error("Mission Capsule stockée: parent différent du payload");
  }
  const verified = verifyMissionCapsule(capsule);
  if (!verified.ok) throw new Error(`Mission Capsule stockée invalide: ${verified.reason}`);
  const contract = getMissionContract(capsule.contract_id);
  if (!contract || contract.mission_id !== capsule.mission_id
      || contract.contract_sha256 !== capsule.contract_sha256) {
    throw new Error("Mission Capsule stockée: contrat canonique différent");
  }
  assertStoredCapsuleSources(capsule, contract);
  return capsule;
}
