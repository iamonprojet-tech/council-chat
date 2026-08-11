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
  writeFileSync,
} from "node:fs";
import { dirname, resolve, sep } from "node:path";

import { db, verifyAuditChain } from "../db.ts";
import { getMissionCapsule, verifyMissionCapsule, type MissionCapsule } from "./capsule.ts";
import { canonicalJson, sha256Canonical, type JsonValue } from "./canonical.ts";
import { verifyCheckpoint } from "./checkpoint.ts";
import { computeContractSha256, getActiveMissionContract, type MissionContract } from "./contract.ts";
import { assertRecordedComprehensionGate, evaluateComprehensionGate } from "./gate.ts";

export interface MissionProofPackV1 {
  schema_version: "boby.proof-pack.v1";
  mission_id: string;
  snapshot: Record<string, JsonValue>;
  contract: MissionContract;
  final_capsule: MissionCapsule;
  runs: JsonValue[];
  providers_and_sessions: JsonValue[];
  lease_events: JsonValue[];
  run_lifecycle_events: JsonValue[];
  operations: JsonValue[];
  checkpoints: JsonValue[];
  recoveries: JsonValue[];
  gates: JsonValue[];
  shadow_events: JsonValue[];
  action_receipts: JsonValue[];
  artifacts: JsonValue[];
  files_modified: JsonValue[];
  tests_executed: JsonValue[];
  tests_remaining: JsonValue[];
  definition_of_done_remaining: JsonValue[];
  errors: JsonValue[];
  corrections: JsonValue[];
  claims: {
    verified: JsonValue[];
    rejected: JsonValue[];
    unproven: JsonValue[];
    candidate: JsonValue[];
  };
  quarantined: JsonValue[];
  review_findings: JsonValue[];
  uncertainties: JsonValue[];
  reproduction_commands: JsonValue[];
  source_references: JsonValue[];
  proof_pack_id: string;
  proof_pack_sha256: string;
}

export type ProofPackVerification =
  | { ok: true; proof_pack_sha256: string }
  | { ok: false; reason: string };

function parseJson(value: unknown, field: string): JsonValue {
  if (typeof value !== "string") throw new Error(`Proof Pack ${field}: JSON string requise`);
  const parsed = JSON.parse(value) as JsonValue;
  canonicalJson(parsed);
  return parsed;
}

function rows(sql: string, missionId: string): Array<Record<string, unknown>> {
  return db.prepare(sql).all(missionId) as unknown as Array<Record<string, unknown>>;
}

function mapJsonColumns(
  source: Array<Record<string, unknown>>,
  columns: Record<string, string>,
): JsonValue[] {
  return source.map((row) => {
    const result: Record<string, JsonValue> = {};
    for (const [key, value] of Object.entries(row)) {
      if (key in columns) result[columns[key]!] = value === null ? null : parseJson(value, key);
      else if (typeof value === "bigint") result[key] = Number(value);
      else result[key] = value as JsonValue;
    }
    return result;
  });
}

function contentSha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function artifactView(row: Record<string, unknown>, continuityRoot: string): JsonValue {
  const sourceReferences = parseJson(row.source_refs_json, "artifact source_refs_json");
  const verificationReferences = parseJson(row.verification_refs_json, "artifact verification_refs_json");
  const logical: JsonValue = {
    mission_id: row.mission_id as string,
    run_id: row.run_id as string | null,
    idempotency_key: row.idempotency_key as string,
    logical_key: row.logical_key as string,
    kind: row.kind as string,
    storage_kind: row.storage_kind as string,
    storage_ref: row.storage_ref as string,
    media_type: row.media_type as string,
    byte_size: row.byte_size as number | null,
    content_sha256: row.content_sha256 as string | null,
    state: row.state as string,
    source_references: sourceReferences,
    verification_references: verificationReferences,
  };
  let effectiveState = row.state as string;
  let integrity = sha256Canonical(logical) === row.artifact_sha256;
  if (effectiveState === "VERIFIED") {
    try {
      const root = realpathSync.native(continuityRoot);
      const path = resolve(root, row.storage_ref as string);
      integrity = integrity && path.startsWith(root + sep) && realpathSync.native(path) === path
        && lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink()
        && contentSha256(path) === row.content_sha256;
    } catch {
      integrity = false;
    }
    if (!integrity) effectiveState = "QUARANTINED";
  }
  return {
    artifact_id: row.artifact_id as string,
    logical_key: row.logical_key as string,
    kind: row.kind as string,
    storage_kind: row.storage_kind as string,
    storage_ref: row.storage_ref as string,
    byte_size: row.byte_size as number | null,
    content_sha256: row.content_sha256 as string | null,
    stored_state: row.state as string,
    effective_state: effectiveState,
    artifact_sha256: row.artifact_sha256 as string,
    integrity_ok: integrity,
    source_references: sourceReferences,
    verification_references: verificationReferences,
  };
}

function evidenceIntegrity(row: Record<string, unknown>): boolean {
  const claim = parseJson(row.claim_json, "evidence claim_json");
  const sourceReferences = parseJson(row.source_refs_json, "evidence source_refs_json");
  const logical: JsonValue = {
    mission_id: row.mission_id as string,
    idempotency_key: row.idempotency_key as string,
    claim_key: row.claim_key as string,
    claim,
    classification: row.classification as string,
    authority_kind: row.authority_kind as string,
    authority_ref_id: row.authority_ref_id as string | null,
    source_references: sourceReferences,
    supersedes_evidence_id: row.supersedes_evidence_id as string | null,
  };
  const expectedSha256 = sha256Canonical(logical);
  return row.evidence_sha256 === expectedSha256 && row.evidence_id === `evidence-${expectedSha256}`;
}

function evidenceClassification(
  row: Record<string, unknown>,
  testById: Map<string, Record<string, JsonValue>>,
  artifactById: Map<string, Record<string, JsonValue>>,
  finalManifestSha256: string,
): string {
  if (!evidenceIntegrity(row)) return "QUARANTINED";
  const stored = row.classification as string;
  const authority = row.authority_kind as string;
  if (authority === "AI_REVIEW" || authority === "SEMANTIC_SUGGESTION") return "CANDIDATE";
  if (stored !== "VERIFIED") return stored;
  if (authority === "DETERMINISTIC_TEST") {
    const test = testById.get(row.authority_ref_id as string);
    if (!test || test.outcome !== "PASS" || test.input_manifest_sha256 !== finalManifestSha256
        || test.effective_status !== "VERIFIED") return "UNPROVEN";
  }
  if (authority === "ARTIFACT_HASH") {
    const artifact = artifactById.get(row.authority_ref_id as string);
    if (!artifact || artifact.effective_state !== "VERIFIED") return "UNPROVEN";
  }
  return "VERIFIED";
}

function gateCheck(name: string, expected: JsonValue, actual: JsonValue): JsonValue {
  return {
    check: name,
    passed: canonicalJson(expected) === canonicalJson(actual),
    expected_sha256: sha256Canonical(expected),
    actual_sha256: sha256Canonical(actual),
  };
}

function invalidGateIntegrity(
  row: Record<string, JsonValue>,
  capsule: MissionCapsule,
): boolean {
  const recovery = db.prepare(
    `SELECT raw_comprehension_json FROM continuity_recoveries
     WHERE recovery_id=? AND mission_id=?`,
  ).get(row.recovery_id as string, row.mission_id as string) as {
    raw_comprehension_json: string | null;
  } | undefined;
  if (!recovery?.raw_comprehension_json) return false;
  const rawResponse = parseJson(recovery.raw_comprehension_json, "recovery raw_comprehension_json");
  let evaluationError: unknown;
  try {
    evaluateComprehensionGate(rawResponse, capsule.mission_contract, capsule);
    return false;
  } catch (error) {
    evaluationError = error;
  }
  const invalidResponseSha256 = sha256Canonical(rawResponse);
  const checks = [gateCheck("valid_response", "VALID", "INVALID")];
  const expectedResultSha256 = sha256Canonical({
    mission_id: capsule.mission_id,
    contract_sha256: capsule.contract_sha256,
    capsule_id: capsule.capsule_id,
    capsule_sha256: capsule.capsule_sha256,
    invalid_response_sha256: invalidResponseSha256,
    error_sha256: sha256Canonical({
      error: evaluationError instanceof Error ? evaluationError.message : String(evaluationError),
    }),
    checks,
    passed: false,
  });
  return canonicalJson(row.response) === canonicalJson({ invalid_response_sha256: invalidResponseSha256 })
    && canonicalJson(row.checks) === canonicalJson(checks)
    && row.result_sha256 === expectedResultSha256;
}

function gateIntegrity(row: Record<string, JsonValue>): boolean {
  try {
    const capsule = getMissionCapsule(row.capsule_id as string);
    if (!capsule || row.mission_id !== capsule.mission_id
        || row.contract_sha256 !== capsule.contract_sha256
        || row.capsule_sha256 !== capsule.capsule_sha256) {
      return false;
    }
    const recorded = {
      mission_id: row.mission_id as string,
      contract_sha256: row.contract_sha256 as string,
      capsule_id: row.capsule_id as string,
      capsule_sha256: row.capsule_sha256 as string,
      response: row.response,
      checks: row.checks,
      passed: row.passed === 1,
      result_sha256: row.result_sha256 as string,
    };
    let semanticIntegrity = false;
    try {
      assertRecordedComprehensionGate(recorded, capsule.mission_contract, capsule);
      semanticIntegrity = true;
    } catch {
      if (row.passed !== 0) return false;
      const response = row.response;
      const invalidResponse = response !== null && typeof response === "object"
        && !Array.isArray(response) && "invalid_response_sha256" in response;
      if (invalidResponse) {
        semanticIntegrity = invalidGateIntegrity(row, capsule);
      } else {
        const evaluation = evaluateComprehensionGate(
          response,
          capsule.mission_contract,
          capsule,
        );
        semanticIntegrity = !evaluation.passed
          && canonicalJson(row.checks) === canonicalJson(evaluation.checks as unknown as JsonValue)
          && row.result_sha256 === evaluation.result_sha256;
      }
    }
    return semanticIntegrity
      && row.gate_result_id === `gate-${sha256Canonical({
        recovery_id: row.recovery_id,
        run_id: row.run_id,
        result_sha256: row.result_sha256,
      })}`;
  } catch {
    return false;
  }
}

function buildBody(input: {
  mission_id: string;
  final_checkpoint_id: string;
  workspace_root: string;
  continuity_root: string;
}): Omit<MissionProofPackV1, "proof_pack_id" | "proof_pack_sha256"> {
  const auditIntegrity = verifyAuditChain();
  if (!auditIntegrity.ok) {
    throw new Error(`Proof Pack: chaîne d'audit invalide (${auditIntegrity.breaks} rupture(s))`);
  }
  const contract = getActiveMissionContract(input.mission_id);
  if (!contract || computeContractSha256(contract) !== contract.contract_sha256) {
    throw new Error("Proof Pack: Mission Contract actif/hashé requis");
  }
  const checkpointVerification = verifyCheckpoint(
    input.final_checkpoint_id,
    input.workspace_root,
    input.continuity_root,
  );
  if (!checkpointVerification.ok || !checkpointVerification.usable_for_recovery) {
    throw new Error(`Proof Pack: checkpoint final invalide (${checkpointVerification.ok ? "quarantined" : checkpointVerification.reason})`);
  }
  const checkpoint = checkpointVerification.checkpoint;
  if (checkpoint.mission_id !== input.mission_id) throw new Error("Proof Pack: checkpoint hors mission");
  const head = db.prepare(
    "SELECT current_checkpoint_id, head_generation, continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(input.mission_id) as {
    current_checkpoint_id: string | null;
    head_generation: number;
    continuity_status: string;
  } | undefined;
  if (!head || head.current_checkpoint_id !== checkpoint.checkpoint_id || head.continuity_status === "QUARANTINED") {
    throw new Error("Proof Pack: checkpoint final différent de la tête canonique");
  }
  const capsule = getMissionCapsule(checkpoint.capsule_id);
  if (!capsule || capsule.contract_sha256 !== contract.contract_sha256 || !verifyMissionCapsule(capsule).ok) {
    throw new Error("Proof Pack: Capsule finale invalide");
  }

  const runRows = rows(
    `SELECT run_id, mission_id, provider, cli, provider_session_id, state, access_mode,
            fencing_token, worker_instance_id, recovered_from_run_id, started_at,
            last_heartbeat_at, finished_at, interruption_reason
     FROM continuity_mission_runs WHERE mission_id=?
     ORDER BY started_at COLLATE BINARY, run_id COLLATE BINARY`,
    input.mission_id,
  );
  const runs = runRows.map((row) => ({
    ...row,
    provider_session_id: row.provider_session_id === null
      ? null
      : `sha256:${sha256Canonical(row.provider_session_id as string)}`,
  } as JsonValue));
  const providersAndSessions = runRows.map((row) => ({
    run_id: row.run_id as string,
    provider: row.provider as string,
    cli: row.cli as string,
    provider_session_sha256: row.provider_session_id === null
      ? null
      : sha256Canonical(row.provider_session_id as string),
  }));
  const leaseEvents = mapJsonColumns(rows(
    `SELECT lease_event_id, run_id, lease_id, fencing_token, kind, payload_json,
            event_sha256, created_at
     FROM continuity_lease_events WHERE mission_id=?
     ORDER BY fencing_token ASC, lease_event_id COLLATE BINARY`,
    input.mission_id,
  ), { payload_json: "payload" }).map((item) => {
    const row = item as Record<string, JsonValue>;
    const payload = row.payload as Record<string, JsonValue>;
    return {
      ...row,
      integrity_ok: sha256Canonical(payload) === row.event_sha256
        && payload.mission_id === input.mission_id
        && payload.run_id === row.run_id
        && payload.lease_id === row.lease_id
        && payload.fencing_token === row.fencing_token
        && payload.kind === row.kind,
    } as JsonValue;
  });
  const runLifecycleEvents = mapJsonColumns(rows(
    `SELECT lifecycle_event_id, mission_id, run_id, seq, from_state, to_state,
            evidence_json, event_sha256, created_at
     FROM continuity_run_lifecycle_events WHERE mission_id=?
     ORDER BY run_id COLLATE BINARY, seq ASC`,
    input.mission_id,
  ), { evidence_json: "evidence" }).map((item) => {
    const row = item as Record<string, JsonValue>;
    const logical = {
      mission_id: row.mission_id,
      run_id: row.run_id,
      seq: row.seq,
      from_state: row.from_state,
      to_state: row.to_state,
      evidence: row.evidence,
      created_at: row.created_at,
    };
    const expected = sha256Canonical(logical);
    return {
      ...row,
      integrity_ok: row.event_sha256 === expected
        && row.lifecycle_event_id === `lifecycle-${expected}`,
    } as JsonValue;
  });
  const operations = mapJsonColumns(rows(
    `SELECT operation_id, idempotency_key, project_id, mission_id, run_id, origin_run_id,
            action_class, action_type, target_json, precondition_hashes_json,
            lease_id, state, prepared_at, started_at, effect_evidence_json,
            reconciliation_result_json, committed_at, failure_reason
     FROM continuity_operations WHERE mission_id=?
     ORDER BY prepared_at COLLATE BINARY, operation_id COLLATE BINARY`,
    input.mission_id,
  ), {
    target_json: "target",
    precondition_hashes_json: "precondition_hashes",
    effect_evidence_json: "effect_evidence",
    reconciliation_result_json: "reconciliation_result",
  }).map((item) => {
    const row = item as Record<string, JsonValue>;
    const effect = row.effect_evidence;
    const effectIntegrity = effect === null || (typeof effect === "object" && !Array.isArray(effect)
      && (!("result_sha256" in effect)
        || (typeof effect.result_sha256 === "string" && "result" in effect
          && sha256Canonical(effect.result) === effect.result_sha256)));
    const committedIntegrity = row.state !== "COMMITTED"
      || (row.started_at !== null && row.effect_evidence !== null && row.committed_at !== null);
    return {
      ...row,
      integrity_ok: row.operation_id === `operation-${sha256Canonical({
        mission_id: row.mission_id,
        idempotency_key: row.idempotency_key,
      })}` && effectIntegrity && committedIntegrity,
    } as JsonValue;
  });
  const checkpoints = mapJsonColumns(rows(
    `SELECT checkpoint_id, run_id, seq, previous_checkpoint_id, lease_id,
            fencing_token, capsule_id, capsule_sha256, source_event_cursor,
            status, storage_state, payload_json, checkpoint_sha256, blob_sha256,
            storage_relpath, created_at, finalized_at, abandoned_reason
     FROM continuity_checkpoints WHERE mission_id=?
     ORDER BY seq ASC, checkpoint_id COLLATE BINARY`,
    input.mission_id,
  ), { payload_json: "payload" }).map((item) => {
    const row = item as Record<string, JsonValue>;
    const expectedSha256 = sha256Canonical(row.payload);
    let blobIntegrity = false;
    try {
      const root = realpathSync.native(input.continuity_root);
      const path = resolve(root, row.storage_relpath as string);
      blobIntegrity = path.startsWith(root + sep)
        && realpathSync.native(path) === path
        && lstatSync(path).isFile()
        && !lstatSync(path).isSymbolicLink()
        && contentSha256(path) === row.blob_sha256;
    } catch {
      blobIntegrity = false;
    }
    return {
      ...row,
      integrity_ok: expectedSha256 === row.checkpoint_sha256
        && row.checkpoint_id === `checkpoint-${expectedSha256}`
        && blobIntegrity,
    } as JsonValue;
  });
  const recoveries = mapJsonColumns(rows(
    `SELECT recovery_id, previous_run_id, recovery_run_id, checkpoint_id,
            head_generation, rebuilt_capsule_id, rebuilt_capsule_sha256, provider,
            cli, previous_stop_proof_json, status, created_at, decided_at
     FROM continuity_recoveries WHERE mission_id=?
     ORDER BY created_at COLLATE BINARY, recovery_id COLLATE BINARY`,
    input.mission_id,
  ), { previous_stop_proof_json: "previous_stop_proof" });
  const gates = mapJsonColumns(rows(
    `SELECT gate_result_id, recovery_id, mission_id, run_id, contract_sha256, capsule_id,
            capsule_sha256, response_json, checks_json, passed, result_sha256, created_at
     FROM continuity_gate_results WHERE mission_id=?
     ORDER BY created_at COLLATE BINARY, gate_result_id COLLATE BINARY`,
    input.mission_id,
  ), { response_json: "response", checks_json: "checks" }).map((item) => {
    const row = item as Record<string, JsonValue>;
    return {
      ...row,
      integrity_ok: gateIntegrity(row),
    } as JsonValue;
  });
  const shadowEvents = mapJsonColumns(rows(
    `SELECT shadow_event_id, run_id, seq, source_key, kind, payload_json,
            payload_sha256, source_refs_json, event_sha256, observed_at
     FROM continuity_shadow_events WHERE mission_id=?
     ORDER BY run_id COLLATE BINARY, seq ASC, shadow_event_id COLLATE BINARY`,
    input.mission_id,
  ), { payload_json: "payload", source_refs_json: "source_references" }).map((item) => {
    const row = item as Record<string, JsonValue>;
    const payloadSha256 = sha256Canonical(row.payload);
    const eventSha256 = sha256Canonical({
      mission_id: input.mission_id,
      run_id: row.run_id,
      seq: row.seq,
      source_key: row.source_key,
      kind: row.kind,
      payload: row.payload,
      source_references: row.source_references,
      observed_at: row.observed_at,
    });
    return {
      ...row,
      integrity_ok: payloadSha256 === row.payload_sha256
        && eventSha256 === row.event_sha256
        && row.shadow_event_id === `shadow-${sha256Canonical({
          run_id: row.run_id,
          source_key: row.source_key,
        })}`,
    } as JsonValue;
  });
  const actionReceipts = mapJsonColumns(rows(
    `SELECT action_id, action_key, request_json, request_sha256, prepared_by_run_id,
            prepared_fencing_token, status, result_json, result_sha256,
            resolution_proof_json, prepared_at, finished_at
     FROM continuity_action_receipts WHERE mission_id=?
     ORDER BY action_id COLLATE BINARY`,
    input.mission_id,
  ), { request_json: "request", result_json: "result", resolution_proof_json: "resolution_proof" }).map((item) => {
    const row = item as Record<string, JsonValue>;
    const requestIntegrity = sha256Canonical(row.request) === row.request_sha256;
    const resultIntegrity = row.result === null
      ? row.result_sha256 === null
      : sha256Canonical(row.result) === row.result_sha256;
    return { ...row, integrity_ok: requestIntegrity && resultIntegrity } as JsonValue;
  });

  const artifactRows = rows(
    `SELECT * FROM continuity_artifacts WHERE mission_id=?
     ORDER BY logical_key COLLATE BINARY, artifact_id COLLATE BINARY`,
    input.mission_id,
  );
  const artifacts = artifactRows.map((row) => artifactView(row, input.continuity_root));
  const artifactById = new Map(artifacts.map((artifact) => {
    const record = artifact as Record<string, JsonValue>;
    return [record.artifact_id as string, record];
  }));
  const finalManifestSha256 = sha256Canonical(capsule.current_diff_manifest as unknown as JsonValue);
  const testRows = rows(
    `SELECT * FROM continuity_test_runs WHERE mission_id=?
     ORDER BY acceptance_test_id COLLATE BINARY, test_run_id COLLATE BINARY`,
    input.mission_id,
  );
  const testsExecuted = testRows.map((row) => {
    const output = row.output_artifact_id === null ? null : artifactById.get(row.output_artifact_id as string);
    const outputSha256 = output?.content_sha256 ?? sha256Canonical({ stdout: "", stderr: "" });
    const commandArgv = parseJson(row.command_argv_json, "test command_argv_json");
    const expectedEventPayload: JsonValue = {
      mission_id: row.mission_id as string,
      run_id: row.run_id as string,
      acceptance_test_id: row.acceptance_test_id as string,
      contract_id: row.contract_id as string,
      contract_sha256: row.contract_sha256 as string,
      command_argv: commandArgv,
      cwd_ref: row.cwd_ref as string,
      ran: row.ran === 1,
      outcome: row.outcome as string,
      exit_code: row.exit_code as number | null,
      signal: row.signal as string | null,
      timed_out: row.timed_out === 1,
      isolated: row.isolated === 1,
      stdout_truncated: row.stdout_truncated === 1,
      stderr_truncated: row.stderr_truncated === 1,
      input_manifest_sha256: row.input_manifest_sha256 as string | null,
      output_sha256: outputSha256,
    };
    const sourceEvent = db.prepare(
      "SELECT kind, actor, payload_json FROM audit_events WHERE id=?",
    ).get(row.source_event_id as string) as {
      kind: string;
      actor: string;
      payload_json: string;
    } | undefined;
    const eventIntegrity = sourceEvent?.kind === "continuity.test.observed"
      && sourceEvent.actor === "continuity.verifier"
      && canonicalJson(parseJson(sourceEvent.payload_json, "test audit payload_json"))
        === canonicalJson(expectedEventPayload);
    const logical: JsonValue = {
      mission_id: row.mission_id as string,
      run_id: row.run_id as string,
      contract_id: row.contract_id as string,
      contract_sha256: row.contract_sha256 as string,
      acceptance_test_id: row.acceptance_test_id as string,
      idempotency_key: row.idempotency_key as string,
      command_argv: commandArgv,
      cwd_ref: row.cwd_ref as string,
      input_manifest_sha256: row.input_manifest_sha256 as string | null,
      ran: row.ran === 1,
      outcome: row.outcome as string,
      exit_code: row.exit_code as number | null,
      signal: row.signal as string | null,
      timed_out: row.timed_out === 1,
      isolated: row.isolated === 1,
      duration_ms: row.duration_ms as number | null,
      stdout_truncated: row.stdout_truncated === 1,
      stderr_truncated: row.stderr_truncated === 1,
      output_sha256: outputSha256,
      output_artifact_id: row.output_artifact_id as string | null,
      source_event_id: row.source_event_id as string,
      started_at: row.started_at as string,
      finished_at: row.finished_at as string | null,
    };
    const expectedTestSha256 = sha256Canonical(logical);
    const integrity = eventIntegrity
      && row.test_run_sha256 === expectedTestSha256
      && row.test_run_id === `test-${expectedTestSha256}`;
    const fresh = row.input_manifest_sha256 === finalManifestSha256;
    const currentContract = row.contract_id === contract.contract_id
      && row.contract_sha256 === contract.contract_sha256;
    const notTruncated = row.stdout_truncated !== 1 && row.stderr_truncated !== 1;
    const effective = integrity && currentContract && row.outcome === "PASS" && fresh
      && row.ran === 1 && row.exit_code === 0 && row.isolated === 1 && notTruncated
      && output?.effective_state === "VERIFIED"
      ? "VERIFIED"
      : row.outcome === "FAIL" ? "REJECTED" : "UNPROVEN";
    return {
      test_run_id: row.test_run_id as string,
      run_id: row.run_id as string,
      contract_id: row.contract_id as string,
      contract_sha256: row.contract_sha256 as string,
      acceptance_test_id: row.acceptance_test_id as string,
      command_argv: commandArgv,
      cwd_ref: row.cwd_ref as string,
      input_manifest_sha256: row.input_manifest_sha256 as string | null,
      ran: row.ran === 1,
      outcome: row.outcome as string,
      exit_code: row.exit_code as number | null,
      signal: row.signal as string | null,
      timed_out: row.timed_out === 1,
      isolated: row.isolated === 1,
      duration_ms: row.duration_ms as number | null,
      stdout_truncated: row.stdout_truncated === 1,
      stderr_truncated: row.stderr_truncated === 1,
      output_artifact_id: row.output_artifact_id as string | null,
      source_event_id: row.source_event_id as string,
      test_run_sha256: row.test_run_sha256 as string,
      started_at: row.started_at as string,
      finished_at: row.finished_at as string | null,
      integrity_ok: integrity,
      effective_status: effective,
    } as Record<string, JsonValue>;
  });
  const testById = new Map(testsExecuted.map((test) => [test.test_run_id as string, test]));
  const evidenceRows = rows(
    `SELECT e.* FROM continuity_evidence e WHERE e.mission_id=?
     ORDER BY e.claim_key COLLATE BINARY, e.evidence_id COLLATE BINARY`,
    input.mission_id,
  );
  const evidence = evidenceRows.map((row) => {
    const effectiveClassification = evidenceClassification(row, testById, artifactById, finalManifestSha256);
    return {
      evidence_id: row.evidence_id as string,
      claim_key: row.claim_key as string,
      claim: parseJson(row.claim_json, "evidence claim_json"),
      stored_classification: row.classification as string,
      effective_classification: effectiveClassification,
      authority_kind: row.authority_kind as string,
      authority_ref_id: row.authority_ref_id as string | null,
      source_references: parseJson(row.source_refs_json, "evidence source_refs_json"),
      supersedes_evidence_id: row.supersedes_evidence_id as string | null,
      evidence_sha256: row.evidence_sha256 as string,
      integrity_ok: evidenceIntegrity(row),
    } as Record<string, JsonValue>;
  });
  const hasSuccessor = new Set(evidence.map((item) => item.supersedes_evidence_id).filter((id): id is string => typeof id === "string"));
  const effectiveEvidence = evidence.filter((item) => !hasSuccessor.has(item.evidence_id as string));
  const claims = {
    verified: effectiveEvidence.filter((item) => item.effective_classification === "VERIFIED"),
    rejected: effectiveEvidence.filter((item) => item.effective_classification === "REJECTED"),
    unproven: effectiveEvidence.filter((item) => item.effective_classification === "UNPROVEN"),
    candidate: effectiveEvidence.filter((item) => item.effective_classification === "CANDIDATE"),
  };
  const verifiedTestClaims = new Set(claims.verified.map((claim) => claim.claim_key));
  const testsRemaining = contract.acceptance_tests
    .filter((test) => test.required && !verifiedTestClaims.has(`test:${test.test_id}`))
    .map((test) => ({ test_id: test.test_id, command: test.command, status: "UNPROVEN" }));
  const criteriaRemaining = contract.definition_of_done
    .filter((criterion) => criterion.required
      && !verifiedTestClaims.has(`criterion:${criterion.criterion_id}`))
    .map((criterion) => ({
      criterion_id: criterion.criterion_id,
      acceptance_test_ids: criterion.acceptance_test_ids,
      status: "UNPROVEN",
    }));
  const quarantined = [
    ...artifacts.filter((artifact) => (artifact as Record<string, JsonValue>).effective_state === "QUARANTINED"),
    ...checkpoints.filter((item) => {
      const record = item as Record<string, JsonValue>;
      return record.status === "DIRTY_QUARANTINED" || record.integrity_ok !== true;
    }),
    ...actionReceipts.filter((item) => {
      const record = item as Record<string, JsonValue>;
      return record.status === "UNKNOWN" || record.integrity_ok !== true;
    }),
    ...operations.filter((item) => {
      const record = item as Record<string, JsonValue>;
      return record.state === "QUARANTINED" || record.integrity_ok !== true;
    }),
    ...runLifecycleEvents.filter((item) => (item as Record<string, JsonValue>).integrity_ok !== true),
    ...leaseEvents.filter((item) => (item as Record<string, JsonValue>).integrity_ok !== true),
    ...gates.filter((item) => (item as Record<string, JsonValue>).integrity_ok !== true),
    ...shadowEvents.filter((item) => (item as Record<string, JsonValue>).integrity_ok !== true),
    ...effectiveEvidence.filter((item) => item.effective_classification === "QUARANTINED"),
  ];
  const failedTests = testsExecuted.filter((item) => item.outcome !== "PASS" && item.outcome !== "NOT_RUN");
  const errors: JsonValue[] = [
    ...capsule.open_failures as unknown as JsonValue[],
    ...failedTests,
  ];
  const reviewFindings = effectiveEvidence.filter((item) => item.authority_kind === "AI_REVIEW");
  const uncertainties: JsonValue[] = [
    ...claims.unproven,
    ...artifacts.filter((artifact) => (artifact as Record<string, JsonValue>).effective_state === "CANDIDATE"),
    ...testsExecuted.filter((item) => item.effective_status === "UNPROVEN"),
    ...testsRemaining,
    ...criteriaRemaining,
    ...operations.filter((item) => new Set([
      "PREPARED", "STARTED", "EFFECT_OBSERVED", "UNCERTAIN", "QUARANTINED",
    ]).has((item as Record<string, JsonValue>).state as string)),
    ...quarantined,
  ];
  const engineRun = db.prepare("SELECT status FROM engine_runs WHERE id=?")
    .get(input.mission_id) as { status: string } | undefined;
  return {
    schema_version: "boby.proof-pack.v1",
    mission_id: input.mission_id,
    snapshot: {
      final_checkpoint_id: checkpoint.checkpoint_id,
      checkpoint_sha256: checkpoint.checkpoint_sha256,
      source_event_cursor: capsule.source_event_cursor,
      head_generation: head.head_generation,
      final_run_id: checkpoint.run_id,
      engine_run_status: engineRun?.status ?? null,
      continuity_status: head.continuity_status,
    },
    contract,
    final_capsule: capsule,
    runs,
    providers_and_sessions: providersAndSessions,
    lease_events: leaseEvents,
    run_lifecycle_events: runLifecycleEvents,
    operations,
    checkpoints,
    recoveries,
    gates,
    shadow_events: shadowEvents,
    action_receipts: actionReceipts,
    artifacts,
    files_modified: (checkpoint.payload.modified_files as JsonValue[]) ?? [],
    tests_executed: testsExecuted,
    tests_remaining: testsRemaining,
    definition_of_done_remaining: criteriaRemaining,
    errors,
    corrections: effectiveEvidence.filter((item) => String(item.claim_key).startsWith("correction:")),
    claims,
    quarantined,
    review_findings: reviewFindings,
    uncertainties,
    reproduction_commands: testsExecuted.map((test) => ({
      test_id: test.acceptance_test_id,
      test_run_id: test.test_run_id,
      argv: test.command_argv,
      cwd_ref: test.cwd_ref,
      input_manifest_sha256: test.input_manifest_sha256,
    })),
    source_references: capsule.source_references as unknown as JsonValue[],
  };
}

export function buildMissionProofPack(input: {
  mission_id: string;
  final_checkpoint_id: string;
  workspace_root: string;
  continuity_root: string;
}): { pack: MissionProofPackV1; bytes: Buffer; proof_pack_sha256: string } {
  db.exec("BEGIN");
  try {
    const body = buildBody(input);
    const proofPackSha256 = sha256Canonical(body as unknown as JsonValue);
    const pack: MissionProofPackV1 = {
      ...body,
      proof_pack_id: `proof-${proofPackSha256}`,
      proof_pack_sha256: proofPackSha256,
    };
    const bytes = Buffer.from(canonicalJson(pack as unknown as JsonValue), "utf8");
    db.exec("COMMIT");
    return { pack, bytes, proof_pack_sha256: proofPackSha256 };
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function assertFinalProofPack(pack: MissionProofPackV1): void {
  const finalRunId = pack.snapshot.final_run_id;
  if (typeof finalRunId !== "string" || pack.snapshot.engine_run_status !== "done"
      || pack.snapshot.continuity_status !== "COMPLETED") {
    throw new Error("Proof Pack final: états moteur/run/head non terminaux");
  }
  const run = pack.runs.find((item) =>
    (item as Record<string, JsonValue>).run_id === finalRunId) as Record<string, JsonValue> | undefined;
  if (!run || run.state !== "COMPLETED" || run.access_mode !== "READ_ONLY"
      || run.fencing_token !== null || run.finished_at === null) {
    throw new Error("Proof Pack final: run COMPLETED/READ_ONLY requis");
  }
  const checkpoint = pack.checkpoints.find((item) =>
    (item as Record<string, JsonValue>).checkpoint_id === pack.snapshot.final_checkpoint_id) as
      | Record<string, JsonValue>
      | undefined;
  if (!checkpoint || checkpoint.run_id !== finalRunId || checkpoint.status !== "CLEAN"
      || checkpoint.storage_state !== "FINALIZED" || checkpoint.integrity_ok !== true) {
    throw new Error("Proof Pack final: checkpoint CLEAN/FINALIZED intègre requis");
  }
  const lifecycle = pack.run_lifecycle_events.filter((item) =>
    (item as Record<string, JsonValue>).run_id === finalRunId) as Array<Record<string, JsonValue>>;
  if (canonicalJson(lifecycle.map((item) => item.to_state)) !== canonicalJson([
    "ACTIVE_READ_ONLY", "ACTIVE_WRITE", "FINALIZING", "COMPLETED",
  ]) || lifecycle.some((item) => item.integrity_ok !== true)) {
    throw new Error("Proof Pack final: lifecycle Run B incomplet");
  }
  const releases = pack.lease_events.filter((item) => {
    const event = item as Record<string, JsonValue>;
    return event.run_id === finalRunId && event.kind === "RELEASED" && event.integrity_ok === true;
  });
  if (releases.length !== 1) throw new Error("Proof Pack final: release lease unique requis");
  if (pack.operations.some((item) => {
    const operation = item as Record<string, JsonValue>;
    return !new Set(["COMMITTED", "REJECTED"]).has(operation.state as string)
      || operation.integrity_ok !== true;
  })) throw new Error("Proof Pack final: opération non terminale ou invalide");
  if (pack.action_receipts.some((item) =>
    (item as Record<string, JsonValue>).status !== "COMPLETED")) {
    throw new Error("Proof Pack final: action receipt non complété");
  }
  if (pack.tests_remaining.length > 0 || pack.definition_of_done_remaining.length > 0
      || pack.quarantined.length > 0 || pack.uncertainties.length > 0) {
    throw new Error("Proof Pack final: preuves incomplètes ou quarantinées");
  }
}

export function buildFinalMissionProofPack(input: {
  mission_id: string;
  final_checkpoint_id: string;
  workspace_root: string;
  continuity_root: string;
}): { pack: MissionProofPackV1; bytes: Buffer; proof_pack_sha256: string } {
  const built = buildMissionProofPack(input);
  assertFinalProofPack(built.pack);
  const activeLease = db.prepare(
    "SELECT 1 AS present FROM continuity_mission_leases WHERE mission_id=? AND lease_id IS NOT NULL",
  ).get(input.mission_id);
  if (activeLease) throw new Error("Proof Pack final: lease encore actif");
  return built;
}

export function verifyMissionProofPack(
  bytes: Uint8Array,
  input: { workspace_root: string; continuity_root: string },
): ProofPackVerification {
  try {
    const pack = JSON.parse(Buffer.from(bytes).toString("utf8")) as MissionProofPackV1;
    if (pack.schema_version !== "boby.proof-pack.v1" || typeof pack.mission_id !== "string") {
      return { ok: false, reason: "schéma Proof Pack invalide" };
    }
    const { proof_pack_id: _id, proof_pack_sha256: storedSha256, ...body } = pack;
    const computed = sha256Canonical(body as unknown as JsonValue);
    if (storedSha256 !== computed || pack.proof_pack_id !== `proof-${computed}`) {
      return { ok: false, reason: "hash global Proof Pack incorrect" };
    }
    const finalCheckpointId = pack.snapshot.final_checkpoint_id;
    if (typeof finalCheckpointId !== "string") return { ok: false, reason: "checkpoint final absent" };
    const rebuilt = buildMissionProofPack({
      mission_id: pack.mission_id,
      final_checkpoint_id: finalCheckpointId,
      workspace_root: input.workspace_root,
      continuity_root: input.continuity_root,
    });
    if (!rebuilt.bytes.equals(Buffer.from(bytes))) return { ok: false, reason: "sources canoniques divergentes" };
    return { ok: true, proof_pack_sha256: computed };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export function verifyFinalMissionProofPack(
  bytes: Uint8Array,
  input: { workspace_root: string; continuity_root: string },
): ProofPackVerification {
  const generic = verifyMissionProofPack(bytes, input);
  if (!generic.ok) return generic;
  try {
    const pack = JSON.parse(Buffer.from(bytes).toString("utf8")) as MissionProofPackV1;
    assertFinalProofPack(pack);
    return generic;
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export function writeProofPackAtomic(bytes: Uint8Array, auditRoot: string, relativePath: string): string {
  mkdirSync(auditRoot, { recursive: true, mode: 0o700 });
  const root = realpathSync.native(auditRoot);
  if (root !== resolve(auditRoot) || relativePath.startsWith("/") || relativePath.split(/[\\/]/).includes("..")) {
    throw new Error("Proof Pack: chemin d'export invalide");
  }
  const finalPath = resolve(root, relativePath);
  if (!finalPath.startsWith(root + sep)) throw new Error("Proof Pack: chemin hors audit root");
  mkdirSync(dirname(finalPath), { recursive: true, mode: 0o700 });
  if (realpathSync.native(dirname(finalPath)) !== dirname(finalPath)) throw new Error("Proof Pack: parent symlinké");
  if (existsSync(finalPath)) {
    if (!Buffer.from(readFileSync(finalPath)).equals(Buffer.from(bytes))) throw new Error("Proof Pack: export conflictuel");
    return finalPath;
  }
  const tempPath = resolve(dirname(finalPath), `.tmp-${process.pid}-${randomUUID()}`);
  writeFileSync(tempPath, bytes, { flag: "wx", mode: 0o600 });
  const fd = openSync(tempPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tempPath, finalPath);
  const directoryFd = openSync(dirname(finalPath), constants.O_RDONLY | constants.O_DIRECTORY);
  try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
  return finalPath;
}
