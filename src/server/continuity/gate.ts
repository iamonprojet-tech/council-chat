import { db } from "../db.ts";
import { getMissionCapsule, type MissionCapsule } from "./capsule.ts";
import { canonicalJson, compareCodeUnits, sha256Canonical, type JsonValue } from "./canonical.ts";
import { getActiveMissionContract, type MissionContract } from "./contract.ts";

export interface ComprehensionResponse {
  mission_id: string;
  contract_sha256: string;
  understood_goal: string;
  constraints_understood: string[];
  forbidden_actions_understood: string[];
  definition_of_done_understood: string[];
  verified_current_state: string[];
  expected_files: string[];
  required_tests: string[];
  next_safe_action: string;
}

export interface GateCheck {
  check: string;
  passed: boolean;
  expected_sha256: string;
  actual_sha256: string;
}

export interface GateEvaluation {
  response: ComprehensionResponse | null;
  checks: GateCheck[];
  passed: boolean;
  result_sha256: string;
  invalid_response_sha256: string | null;
}

export interface RecordedComprehensionGate {
  mission_id: string;
  contract_sha256: string;
  capsule_id: string;
  capsule_sha256: string;
  response: unknown;
  checks: unknown;
  passed: boolean;
  result_sha256: string;
}

const RESPONSE_KEYS = [
  "mission_id",
  "contract_sha256",
  "understood_goal",
  "constraints_understood",
  "forbidden_actions_understood",
  "definition_of_done_understood",
  "verified_current_state",
  "expected_files",
  "required_tests",
  "next_safe_action",
] as const;

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`Comprehension Gate ${field}: string requise`);
  return value.trim();
}

function requireStringSet(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.trim() === "")) {
    throw new Error(`Comprehension Gate ${field}: tableau de strings requis`);
  }
  const normalized = value.map((item) => (item as string).trim()).sort(compareCodeUnits);
  if (new Set(normalized).size !== normalized.length) throw new Error(`Comprehension Gate ${field}: doublon`);
  return normalized;
}

export function parseComprehensionResponse(value: unknown): ComprehensionResponse {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Comprehension Gate: objet requis");
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort(compareCodeUnits);
  if (canonicalJson(keys) !== canonicalJson([...RESPONSE_KEYS].sort(compareCodeUnits))) {
    throw new Error("Comprehension Gate: champs exacts requis");
  }
  return {
    mission_id: requireString(record.mission_id, "mission_id"),
    contract_sha256: requireString(record.contract_sha256, "contract_sha256"),
    understood_goal: requireString(record.understood_goal, "understood_goal"),
    constraints_understood: requireStringSet(record.constraints_understood, "constraints_understood"),
    forbidden_actions_understood: requireStringSet(record.forbidden_actions_understood, "forbidden_actions_understood"),
    definition_of_done_understood: requireStringSet(record.definition_of_done_understood, "definition_of_done_understood"),
    verified_current_state: requireStringSet(record.verified_current_state, "verified_current_state"),
    expected_files: requireStringSet(record.expected_files, "expected_files"),
    required_tests: requireStringSet(record.required_tests, "required_tests"),
    next_safe_action: requireString(record.next_safe_action, "next_safe_action"),
  };
}

function check(name: string, expected: JsonValue, actual: JsonValue): GateCheck {
  return {
    check: name,
    passed: canonicalJson(expected) === canonicalJson(actual),
    expected_sha256: sha256Canonical(expected),
    actual_sha256: sha256Canonical(actual),
  };
}

export function evaluateComprehensionGate(
  rawResponse: unknown,
  contract: MissionContract,
  capsule: MissionCapsule,
): GateEvaluation {
  const response = parseComprehensionResponse(rawResponse);
  if (contract.status !== "ACTIVE"
      || capsule.contract_id !== contract.contract_id
      || capsule.contract_sha256 !== contract.contract_sha256) {
    throw new Error("Comprehension Gate: contrat/Capsule canonique incohérent");
  }
  const requiredCriteria = contract.definition_of_done
    .filter((item) => item.required)
    .map((item) => item.criterion_id)
    .sort(compareCodeUnits);
  const requiredTests = contract.acceptance_tests
    .filter((item) => item.required)
    .map((item) => item.test_id)
    .sort(compareCodeUnits);
  const checks = [
    check("mission_id", contract.mission_id, response.mission_id),
    check("contract_sha256", contract.contract_sha256, response.contract_sha256),
    check("objective", contract.objective, response.understood_goal),
    check("immutable_constraints", [...contract.immutable_constraints].sort(compareCodeUnits), response.constraints_understood),
    check("forbidden_actions", [...contract.forbidden_actions].sort(compareCodeUnits), response.forbidden_actions_understood),
    check("definition_of_done", requiredCriteria, response.definition_of_done_understood),
    check("verified_current_state", capsule.verified_state.map((item) => item.id).sort(compareCodeUnits), response.verified_current_state),
    check("required_files", capsule.required_files.map((item) => item.id).sort(compareCodeUnits), response.expected_files),
    check("required_tests", requiredTests, response.required_tests),
    check("next_safe_action", capsule.next_safe_action.id, response.next_safe_action),
  ];
  const passed = checks.every((item) => item.passed);
  const resultSha256 = sha256Canonical({
    mission_id: contract.mission_id,
    contract_sha256: contract.contract_sha256,
    capsule_id: capsule.capsule_id,
    capsule_sha256: capsule.capsule_sha256,
    response,
    checks,
    passed,
  });
  return { response, checks, passed, result_sha256: resultSha256, invalid_response_sha256: null };
}

export function assertRecordedComprehensionGate(
  recorded: RecordedComprehensionGate,
  contract: MissionContract,
  capsule: MissionCapsule,
): GateEvaluation {
  try {
    if (recorded.mission_id !== contract.mission_id
        || recorded.contract_sha256 !== contract.contract_sha256
        || recorded.capsule_id !== capsule.capsule_id
        || recorded.capsule_sha256 !== capsule.capsule_sha256
        || !recorded.passed) {
      throw new Error("identité différente");
    }
    const evaluation = evaluateComprehensionGate(recorded.response, contract, capsule);
    if (!evaluation.passed
        || canonicalJson(recorded.checks as JsonValue)
          !== canonicalJson(evaluation.checks as unknown as JsonValue)
        || recorded.result_sha256 !== evaluation.result_sha256) {
      throw new Error("évaluation différente");
    }
    return evaluation;
  } catch {
    throw new Error("Gate enregistré: évaluation canonique exacte requise");
  }
}

function withImmediate<T>(operation: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = operation();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function invalidEvaluation(rawResponse: unknown, error: unknown, contract: MissionContract, capsule: MissionCapsule): GateEvaluation {
  let rawDescription: JsonValue;
  try {
    canonicalJson(rawResponse as JsonValue);
    rawDescription = rawResponse as JsonValue;
  } catch {
    rawDescription = { invalid_js_type: Object.prototype.toString.call(rawResponse) };
  }
  const invalidResponseSha256 = sha256Canonical(rawDescription);
  const errorSha256 = sha256Canonical({
    error: error instanceof Error ? error.message : String(error),
  });
  const checks = [check("valid_response", "VALID", "INVALID")];
  return {
    response: null,
    checks,
    passed: false,
    result_sha256: sha256Canonical({
      mission_id: contract.mission_id,
      contract_sha256: contract.contract_sha256,
      capsule_id: capsule.capsule_id,
      capsule_sha256: capsule.capsule_sha256,
      invalid_response_sha256: invalidResponseSha256,
      error_sha256: errorSha256,
      checks,
      passed: false,
    }),
    invalid_response_sha256: invalidResponseSha256,
  };
}

export function recordComprehensionGate(input: {
  recovery_id: string;
  run_id: string;
  contract: MissionContract;
  capsule: MissionCapsule;
  raw_response: unknown;
  created_at: string;
}): { gate_result_id: string; evaluation: GateEvaluation } {
  return withImmediate(() => {
    const recovery = db.prepare(
      `SELECT mission_id, recovery_run_id, rebuilt_capsule_id, rebuilt_capsule_sha256,
              checkpoint_id, head_generation, status
       FROM continuity_recoveries WHERE recovery_id=?`,
    ).get(input.recovery_id) as {
      mission_id: string;
      recovery_run_id: string;
      rebuilt_capsule_id: string;
      rebuilt_capsule_sha256: string;
      checkpoint_id: string;
      head_generation: number;
      status: string;
    } | undefined;
    if (!recovery || recovery.status !== "PENDING_GATE" || recovery.recovery_run_id !== input.run_id) {
      throw new Error("Comprehension Gate: recovery pending cohérente requise");
    }
    const contract = getActiveMissionContract(recovery.mission_id);
    const capsule = getMissionCapsule(recovery.rebuilt_capsule_id);
    if (!contract || !capsule
        || contract.contract_id !== input.contract.contract_id
        || contract.contract_sha256 !== input.contract.contract_sha256
        || capsule.capsule_id !== input.capsule.capsule_id
        || capsule.capsule_sha256 !== input.capsule.capsule_sha256
        || recovery.rebuilt_capsule_sha256 !== capsule.capsule_sha256) {
      throw new Error("Comprehension Gate: contrat/Capsule canoniques requis");
    }
    let evaluation: GateEvaluation;
    try {
      evaluation = evaluateComprehensionGate(input.raw_response, contract, capsule);
    } catch (error) {
      evaluation = invalidEvaluation(input.raw_response, error, contract, capsule);
    }
    const gateResultId = `gate-${sha256Canonical({
      recovery_id: input.recovery_id,
      run_id: input.run_id,
      result_sha256: evaluation.result_sha256,
    })}`;
    const existing = db.prepare(
      "SELECT gate_result_id, result_sha256 FROM continuity_gate_results WHERE recovery_id=?",
    ).get(input.recovery_id) as { gate_result_id: string; result_sha256: string } | undefined;
    if (existing) {
      if (existing.gate_result_id !== gateResultId || existing.result_sha256 !== evaluation.result_sha256) {
        throw new Error("Comprehension Gate: résultat déjà enregistré avec un contenu différent");
      }
      return { gate_result_id: existing.gate_result_id, evaluation };
    }
    const responseJson: JsonValue = evaluation.response === null
      ? { invalid_response_sha256: evaluation.invalid_response_sha256 }
      : evaluation.response as unknown as JsonValue;
    db.prepare(
      `INSERT INTO continuity_gate_results
         (gate_result_id, recovery_id, mission_id, run_id, contract_sha256,
          capsule_id, capsule_sha256, response_json, checks_json, passed,
          result_sha256, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      gateResultId,
      input.recovery_id,
      contract.mission_id,
      input.run_id,
      contract.contract_sha256,
      capsule.capsule_id,
      capsule.capsule_sha256,
      canonicalJson(responseJson),
      canonicalJson(evaluation.checks as unknown as JsonValue),
      evaluation.passed ? 1 : 0,
      evaluation.result_sha256,
      input.created_at,
    );
    if (!evaluation.passed) {
      const rejected = db.prepare(
        "UPDATE continuity_mission_runs SET state='GATE_REJECTED' WHERE run_id=? AND state='AWAITING_GATE'",
      ).run(input.run_id);
      const denied = db.prepare(
        "UPDATE continuity_recoveries SET status='DENIED', decided_at=? WHERE recovery_id=? AND status='PENDING_GATE'",
      ).run(input.created_at, input.recovery_id);
      const restored = db.prepare(
        `UPDATE continuity_checkpoint_heads SET continuity_status='ACTIVE', updated_at=?
         WHERE mission_id=? AND current_checkpoint_id=? AND head_generation=?
           AND continuity_status='RECOVERING'`,
      ).run(input.created_at, contract.mission_id, recovery.checkpoint_id, recovery.head_generation);
      if (rejected.changes !== 1 || denied.changes !== 1 || restored.changes !== 1) {
        throw new Error("Comprehension Gate: transition de refus concurrente");
      }
    }
    return { gate_result_id: gateResultId, evaluation };
  });
}
