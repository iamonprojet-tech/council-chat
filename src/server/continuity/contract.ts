import {
  beginAuditJsonlBuffering,
  db,
  discardAuditJsonlBuffer,
  flushAuditJsonlBuffer,
} from "../db.ts";
import {
  consumeApprovedConfirm,
  createPendingConfirm,
  getPendingConfirm,
  verifyArgsSignature,
  type PendingConfirm,
} from "../mcp/gateway/human_confirm.ts";
import { canonicalJson, compareCodeUnits, sha256Canonical, type JsonValue } from "./canonical.ts";

export const CONTRACT_ACTIVATION_TOOL_ID = "continuity.contract.activate";

export type MissionContractStatus = "DRAFT" | "ACTIVE" | "SUPERSEDED";

export interface DefinitionCriterion {
  criterion_id: string;
  description: string;
  required: boolean;
  acceptance_test_ids: string[];
}

export interface AcceptanceTest {
  test_id: string;
  command: string[];
  required: boolean;
}

export interface MissionContractDraftInput {
  contract_id: string;
  mission_id: string;
  project_id: string;
  version: number;
  objective: string;
  scope: string[];
  out_of_scope: string[];
  immutable_constraints: string[];
  forbidden_actions: string[];
  definition_of_done: DefinitionCriterion[];
  acceptance_tests: AcceptanceTest[];
  budget_policy: Record<string, JsonValue>;
  human_approval_policy: Record<string, JsonValue>;
  supersedes_contract_id: string | null;
  created_at: string;
}

export interface MissionContract extends MissionContractDraftInput {
  status: MissionContractStatus;
  contract_sha256: string;
  activated_at: string | null;
  activation_confirm_id: string | null;
}

interface ContractRow {
  contract_id: string;
  mission_id: string;
  project_id: string;
  version: number;
  objective: string;
  scope_json: string;
  out_of_scope_json: string;
  immutable_constraints_json: string;
  forbidden_actions_json: string;
  definition_of_done_json: string;
  acceptance_tests_json: string;
  budget_policy_json: string;
  human_approval_policy_json: string;
  status: MissionContractStatus;
  contract_sha256: string;
  activated_at: string | null;
  activation_confirm_id: string | null;
  supersedes_contract_id: string | null;
  created_at: string;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`Mission Contract ${field}: requis`);
  return value.trim();
}

function normalizeStringSet(values: unknown, field: string): string[] {
  if (!Array.isArray(values)) throw new Error(`Mission Contract ${field}: tableau requis`);
  return [...new Set(values.map((value) => requireString(value, field)))].sort(compareCodeUnits);
}

function normalizeCriteria(values: unknown): DefinitionCriterion[] {
  if (!Array.isArray(values) || values.length === 0) throw new Error("Mission Contract definition_of_done: non vide");
  const normalized = values.map((value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Mission Contract definition_of_done: objet requis");
    }
    const item = value as Record<string, unknown>;
    if (typeof item.required !== "boolean") throw new Error("Mission Contract definition_of_done.required: booléen requis");
    return {
      criterion_id: requireString(item.criterion_id, "definition_of_done.criterion_id"),
      description: requireString(item.description, "definition_of_done.description"),
      required: item.required,
      acceptance_test_ids: normalizeStringSet(
        item.acceptance_test_ids ?? [],
        "definition_of_done.acceptance_test_ids",
      ),
    };
  }).sort((a, b) => compareCodeUnits(a.criterion_id, b.criterion_id));
  if (new Set(normalized.map((item) => item.criterion_id)).size !== normalized.length) {
    throw new Error("Mission Contract definition_of_done: criterion_id dupliqué");
  }
  return normalized;
}

function normalizeTests(values: unknown): AcceptanceTest[] {
  if (!Array.isArray(values) || values.length === 0) throw new Error("Mission Contract acceptance_tests: non vide");
  const normalized = values.map((value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Mission Contract acceptance_tests: objet requis");
    }
    const item = value as Record<string, unknown>;
    if (!Array.isArray(item.command) || item.command.length === 0 || item.command.some((arg) => typeof arg !== "string" || arg === "")) {
      throw new Error("Mission Contract acceptance_tests.command: argv non vide requis");
    }
    if (typeof item.required !== "boolean") throw new Error("Mission Contract acceptance_tests.required: booléen requis");
    return {
      test_id: requireString(item.test_id, "acceptance_tests.test_id"),
      command: [...item.command] as string[],
      required: item.required,
    };
  }).sort((a, b) => compareCodeUnits(a.test_id, b.test_id));
  if (new Set(normalized.map((item) => item.test_id)).size !== normalized.length) {
    throw new Error("Mission Contract acceptance_tests: test_id dupliqué");
  }
  return normalized;
}

function normalizePolicy(value: unknown, field: string): Record<string, JsonValue> {
  const encoded = canonicalJson(value);
  const parsed = JSON.parse(encoded) as JsonValue;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Mission Contract ${field}: objet requis`);
  }
  return parsed;
}

function normalizeInput(input: MissionContractDraftInput): MissionContractDraftInput {
  if (!Number.isInteger(input.version) || input.version < 1) throw new Error("Mission Contract version: entier positif requis");
  const normalized = {
    contract_id: requireString(input.contract_id, "contract_id"),
    mission_id: requireString(input.mission_id, "mission_id"),
    project_id: requireString(input.project_id, "project_id"),
    version: input.version,
    objective: requireString(input.objective, "objective"),
    scope: normalizeStringSet(input.scope, "scope"),
    out_of_scope: normalizeStringSet(input.out_of_scope, "out_of_scope"),
    immutable_constraints: normalizeStringSet(input.immutable_constraints, "immutable_constraints"),
    forbidden_actions: normalizeStringSet(input.forbidden_actions, "forbidden_actions"),
    definition_of_done: normalizeCriteria(input.definition_of_done),
    acceptance_tests: normalizeTests(input.acceptance_tests),
    budget_policy: normalizePolicy(input.budget_policy, "budget_policy"),
    human_approval_policy: normalizePolicy(input.human_approval_policy, "human_approval_policy"),
    supersedes_contract_id: input.supersedes_contract_id === null
      ? null
      : requireString(input.supersedes_contract_id, "supersedes_contract_id"),
    created_at: requireString(input.created_at, "created_at"),
  };
  if (normalized.human_approval_policy.activation_required !== true) {
    throw new Error("Mission Contract human_approval_policy.activation_required doit être true");
  }
  if (!Number.isInteger(normalized.budget_policy.max_context_bytes)
      || (normalized.budget_policy.max_context_bytes as number) < 1) {
    throw new Error("Mission Contract budget_policy.max_context_bytes: entier positif requis");
  }
  const testIds = new Set(normalized.acceptance_tests.map((test) => test.test_id));
  for (const criterion of normalized.definition_of_done) {
    if (criterion.required && criterion.acceptance_test_ids.length === 0) {
      throw new Error("Mission Contract definition_of_done: test d'acceptation lié requis");
    }
    if (criterion.acceptance_test_ids.some((testId) => !testIds.has(testId))) {
      throw new Error("Mission Contract definition_of_done: test lié introuvable");
    }
  }
  return normalized;
}

function logicalContent(input: MissionContractDraftInput): JsonValue {
  const normalized = normalizeInput(input);
  return {
    mission_id: normalized.mission_id,
    project_id: normalized.project_id,
    version: normalized.version,
    objective: normalized.objective,
    scope: normalized.scope,
    out_of_scope: normalized.out_of_scope,
    immutable_constraints: normalized.immutable_constraints,
    forbidden_actions: normalized.forbidden_actions,
    definition_of_done: normalized.definition_of_done,
    acceptance_tests: normalized.acceptance_tests,
    budget_policy: normalized.budget_policy,
    human_approval_policy: normalized.human_approval_policy,
    supersedes_contract_id: normalized.supersedes_contract_id,
  } as unknown as JsonValue;
}

export function computeContractSha256(input: MissionContractDraftInput): string {
  return sha256Canonical(logicalContent(input));
}

export function detectRemovedConstraints(
  active: Pick<MissionContract, "immutable_constraints">,
  proposed: Pick<MissionContractDraftInput, "immutable_constraints">,
): string[] {
  const proposedSet = new Set(normalizeStringSet(proposed.immutable_constraints, "immutable_constraints"));
  return normalizeStringSet(active.immutable_constraints, "immutable_constraints")
    .filter((constraint) => !proposedSet.has(constraint));
}

export interface ProtectedContractDiff {
  removed_or_changed_constraints: string[];
  removed_or_changed_forbidden_actions: string[];
  removed_or_weakened_criteria: string[];
  removed_or_weakened_tests: string[];
  changed_human_approval_policy: boolean;
}

export function diffProtectedContractTerms(
  active: MissionContract,
  proposedInput: MissionContractDraftInput,
): ProtectedContractDiff {
  const proposed = normalizeInput(proposedInput);
  const proposedConstraints = new Set(proposed.immutable_constraints);
  const proposedForbidden = new Set(proposed.forbidden_actions);
  const proposedCriteria = new Map(proposed.definition_of_done.map((item) => [item.criterion_id, item]));
  const proposedTests = new Map(proposed.acceptance_tests.map((item) => [item.test_id, item]));
  return {
    removed_or_changed_constraints: active.immutable_constraints
      .filter((item) => !proposedConstraints.has(item))
      .sort(compareCodeUnits),
    removed_or_changed_forbidden_actions: active.forbidden_actions
      .filter((item) => !proposedForbidden.has(item))
      .sort(compareCodeUnits),
    removed_or_weakened_criteria: active.definition_of_done
      .filter((item) => {
        const replacement = proposedCriteria.get(item.criterion_id);
        return !replacement
          || replacement.description !== item.description
          || (item.required && !replacement.required);
      })
      .map((item) => item.criterion_id)
      .sort(compareCodeUnits),
    removed_or_weakened_tests: active.acceptance_tests
      .filter((item) => {
        const replacement = proposedTests.get(item.test_id);
        return !replacement
          || canonicalJson(replacement.command) !== canonicalJson(item.command)
          || (item.required && !replacement.required);
      })
      .map((item) => item.test_id)
      .sort(compareCodeUnits),
    changed_human_approval_policy:
      canonicalJson(active.human_approval_policy) !== canonicalJson(proposed.human_approval_policy),
  };
}

export function createMissionContractDraft(input: MissionContractDraftInput): MissionContract {
  const normalized = normalizeInput(input);
  const mission = db.prepare("SELECT project_id FROM engine_runs WHERE id=?").get(normalized.mission_id) as
    | { project_id: string | null }
    | undefined;
  if (!mission) throw new Error(`Mission Contract: mission introuvable ${normalized.mission_id}`);
  if (mission.project_id === null || mission.project_id !== normalized.project_id) {
    throw new Error("Mission Contract: project_id différent de la mission");
  }

  const contracts = db.prepare(
    "SELECT * FROM continuity_contracts WHERE mission_id=? ORDER BY version DESC",
  ).all(normalized.mission_id) as unknown as ContractRow[];
  if (normalized.supersedes_contract_id === null) {
    if (normalized.version !== 1 || contracts.length > 0) {
      throw new Error("Mission Contract: première version attendue sans supersedes");
    }
  } else {
    const previous = contracts.find((row) => row.contract_id === normalized.supersedes_contract_id);
    if (!previous || previous.status !== "ACTIVE") {
      throw new Error("Mission Contract: supersedes doit référencer le contrat actif");
    }
    const previousContract = rowToContract(previous);
    if (normalized.version !== previousContract.version + 1) {
      throw new Error("Mission Contract: version suivante invalide");
    }
    const protectedDiff = diffProtectedContractTerms(previousContract, normalized);
    const weakened = [
      ...protectedDiff.removed_or_changed_constraints,
      ...protectedDiff.removed_or_changed_forbidden_actions,
      ...protectedDiff.removed_or_weakened_criteria,
      ...protectedDiff.removed_or_weakened_tests,
      ...(protectedDiff.changed_human_approval_policy ? ["human_approval_policy"] : []),
    ];
    if (weakened.length > 0) {
      throw new Error(`Mission Contract: terme protégé supprimé ou affaibli (${weakened.join(", ")})`);
    }
  }

  const hash = computeContractSha256(normalized);
  db.prepare(
    `INSERT INTO continuity_contracts
      (contract_id, mission_id, project_id, version, objective, scope_json,
       out_of_scope_json, immutable_constraints_json, forbidden_actions_json,
       definition_of_done_json, acceptance_tests_json, budget_policy_json,
       human_approval_policy_json, status, contract_sha256, activated_at,
       activation_confirm_id, supersedes_contract_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, NULL, NULL, ?, ?)`,
  ).run(
    normalized.contract_id,
    normalized.mission_id,
    normalized.project_id,
    normalized.version,
    normalized.objective,
    canonicalJson(normalized.scope),
    canonicalJson(normalized.out_of_scope),
    canonicalJson(normalized.immutable_constraints),
    canonicalJson(normalized.forbidden_actions),
    canonicalJson(normalized.definition_of_done),
    canonicalJson(normalized.acceptance_tests),
    canonicalJson(normalized.budget_policy),
    canonicalJson(normalized.human_approval_policy),
    hash,
    normalized.supersedes_contract_id,
    normalized.created_at,
  );
  return getMissionContract(normalized.contract_id)!;
}

export function getMissionContract(contractId: string): MissionContract | null {
  const row = db.prepare("SELECT * FROM continuity_contracts WHERE contract_id=?").get(contractId) as
    | ContractRow
    | undefined;
  return row ? rowToContract(row) : null;
}

export function getActiveMissionContract(missionId: string): MissionContract | null {
  const row = db.prepare(
    "SELECT * FROM continuity_contracts WHERE mission_id=? AND status='ACTIVE'",
  ).get(missionId) as ContractRow | undefined;
  return row ? rowToContract(row) : null;
}

function contractApprovalArgs(contract: MissionContract): Record<string, unknown> {
  return {
    contract_id: contract.contract_id,
    mission_id: contract.mission_id,
    project_id: contract.project_id,
    version: contract.version,
    contract_sha256: contract.contract_sha256,
    supersedes_contract_id: contract.supersedes_contract_id,
  };
}

export function requestMissionContractActivation(input: {
  contract_id: string;
  user_id: string;
}): PendingConfirm {
  const contract = getMissionContract(input.contract_id);
  if (!contract || contract.status !== "DRAFT") {
    throw new Error("Mission Contract approval: contrat DRAFT introuvable");
  }
  if (computeContractSha256(contract) !== contract.contract_sha256) {
    throw new Error("Mission Contract approval: hash du contrat incorrect");
  }
  return createPendingConfirm({
    user_id: requireString(input.user_id, "user_id"),
    tool_id: CONTRACT_ACTIVATION_TOOL_ID,
    args: contractApprovalArgs(contract),
    risk_level: "high",
    reason: `Activation Mission Contract ${contract.contract_id}`,
  });
}

function parseAndValidateContractConfirm(
  confirmId: string,
  userId: string,
  contract: MissionContract,
): PendingConfirm {
  const pending = getPendingConfirm(confirmId);
  if (!pending) throw new Error("Mission Contract: confirmation humaine introuvable");
  if (pending.user_id !== userId) throw new Error("Mission Contract: confirmation d'un autre utilisateur");
  if (pending.tool_id !== CONTRACT_ACTIVATION_TOOL_ID) {
    throw new Error("Mission Contract: mauvais type de confirmation");
  }
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(pending.args_json) as Record<string, unknown>;
  } catch {
    throw new Error("Mission Contract: confirmation illisible");
  }
  if (!verifyArgsSignature(args, pending.args_signature)) {
    throw new Error("Mission Contract: signature de confirmation invalide");
  }
  if (canonicalJson(args) !== canonicalJson(contractApprovalArgs(contract))) {
    throw new Error("Mission Contract: confirmation liée à un autre contrat");
  }
  return pending;
}

export function activateMissionContract(input: {
  contract_id: string;
  confirm_id: string;
  user_id: string;
}): MissionContract {
  const initial = getMissionContract(input.contract_id);
  if (!initial) throw new Error("Mission Contract: contrat introuvable");
  const initialConfirm = parseAndValidateContractConfirm(input.confirm_id, input.user_id, initial);
  if (initialConfirm.status === "used"
      && initial.activation_confirm_id === input.confirm_id
      && initial.status !== "DRAFT") {
    return initial;
  }
  if (initial.status !== "DRAFT") throw new Error("Mission Contract: contrat DRAFT requis");
  if (initialConfirm.status !== "approved" || !initialConfirm.decided_at) {
    throw new Error(`Mission Contract: confirmation humaine non approuvée (${initialConfirm.status})`);
  }

  beginAuditJsonlBuffering();
  try {
    db.exec("BEGIN IMMEDIATE");
    const row = db.prepare("SELECT * FROM continuity_contracts WHERE contract_id=?").get(input.contract_id) as
      | ContractRow
      | undefined;
    if (!row || row.status !== "DRAFT") throw new Error("Mission Contract: contrat DRAFT requis");
    const contract = rowToContract(row);
    const recomputed = computeContractSha256(contract);
    if (recomputed !== contract.contract_sha256) throw new Error("Mission Contract: hash du contrat incorrect");
    const confirmation = parseAndValidateContractConfirm(input.confirm_id, input.user_id, contract);
    if (confirmation.status !== "approved" || !confirmation.decided_at) {
      throw new Error("Mission Contract: confirmation humaine exacte non disponible ou déjà consommée");
    }

    const current = db.prepare(
      "SELECT contract_id, version FROM continuity_contracts WHERE mission_id=? AND status='ACTIVE'",
    ).get(contract.mission_id) as { contract_id: string; version: number } | undefined;
    if (current) {
      if (contract.supersedes_contract_id !== current.contract_id || contract.version !== current.version + 1) {
        throw new Error("Mission Contract: supersession du contrat actif incohérente");
      }
    } else if (contract.version !== 1 || contract.supersedes_contract_id !== null) {
      throw new Error("Mission Contract: première activation incohérente");
    }

    const activeOperation = db.prepare(
      `SELECT 1 AS present FROM continuity_mission_runs
       WHERE mission_id=? AND access_mode='WRITE'
       UNION ALL
       SELECT 1 AS present FROM continuity_action_receipts
       WHERE mission_id=? AND status='PREPARED'
       UNION ALL
       SELECT 1 AS present FROM continuity_operations
       WHERE mission_id=? AND state IN (
         'PREPARED','STARTED','EFFECT_OBSERVED','UNCERTAIN','QUARANTINED'
       )
       LIMIT 1`,
    ).get(contract.mission_id, contract.mission_id, contract.mission_id);
    if (activeOperation) {
      throw new Error("Mission Contract: activation interdite pendant une opération d'écriture");
    }

    const consumed = consumeApprovedConfirm(input.confirm_id, input.user_id);
    if (!consumed.ok) throw new Error(`Mission Contract: ${consumed.error ?? "confirmation non consommable"}`);
    if (current) {
      const superseded = db.prepare(
        "UPDATE continuity_contracts SET status='SUPERSEDED' WHERE contract_id=? AND status='ACTIVE'",
      ).run(current.contract_id);
      if (superseded.changes !== 1) throw new Error("Mission Contract: supersession concurrente refusée");
    }
    const updated = db.prepare(
      `UPDATE continuity_contracts
       SET status='ACTIVE', activated_at=?, activation_confirm_id=?
       WHERE contract_id=? AND status='DRAFT'`,
    ).run(confirmation.decided_at, input.confirm_id, input.contract_id);
    if (updated.changes !== 1) throw new Error("Mission Contract: activation concurrente refusée");
    db.exec("COMMIT");
    flushAuditJsonlBuffer();
    return getMissionContract(input.contract_id)!;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    discardAuditJsonlBuffer();
    throw error;
  }
}

export function assertMissionContractComplete(contractId: string): void {
  const contract = getMissionContract(contractId);
  if (!contract || contract.status !== "ACTIVE") throw new Error("Mission Contract actif introuvable");
  const criterionRows = db.prepare(
    `SELECT e.claim_key, t.acceptance_test_id FROM continuity_evidence e
     JOIN continuity_test_runs t
       ON t.test_run_id=e.authority_ref_id AND t.mission_id=e.mission_id
     WHERE e.mission_id=? AND e.classification='VERIFIED'
       AND e.authority_kind='DETERMINISTIC_TEST'
       AND t.outcome='PASS' AND t.ran=1 AND t.exit_code=0 AND t.isolated=1
       AND t.timed_out=0 AND t.stdout_truncated=0 AND t.stderr_truncated=0
       AND t.contract_id=? AND t.contract_sha256=?
       AND NOT EXISTS (
         SELECT 1 FROM continuity_evidence successor WHERE successor.supersedes_evidence_id=e.evidence_id
       )`,
  ).all(contract.mission_id, contract.contract_id, contract.contract_sha256) as unknown as Array<{
    claim_key: string;
    acceptance_test_id: string;
  }>;
  const criteria = new Set(criterionRows.flatMap((row) => {
    const criterion = contract.definition_of_done.find((item) =>
      row.claim_key === `criterion:${item.criterion_id}`);
    return criterion?.acceptance_test_ids.includes(row.acceptance_test_id) ? [row.claim_key] : [];
  }));
  const tests = new Set((db.prepare(
    `SELECT e.claim_key FROM continuity_evidence e
     JOIN continuity_test_runs t ON t.test_run_id=e.authority_ref_id AND t.mission_id=e.mission_id
     WHERE e.mission_id=? AND e.classification='VERIFIED'
       AND e.authority_kind='DETERMINISTIC_TEST'
       AND t.outcome='PASS' AND t.ran=1 AND t.exit_code=0 AND t.isolated=1
       AND t.timed_out=0 AND t.stdout_truncated=0 AND t.stderr_truncated=0
       AND t.contract_id=? AND t.contract_sha256=?
       AND NOT EXISTS (
         SELECT 1 FROM continuity_evidence successor WHERE successor.supersedes_evidence_id=e.evidence_id
       )`,
  ).all(contract.mission_id, contract.contract_id, contract.contract_sha256) as unknown as Array<{ claim_key: string }>).map((row) => row.claim_key));
  const missingCriteria = contract.definition_of_done
    .filter((item) => item.required && !criteria.has(`criterion:${item.criterion_id}`))
    .map((item) => item.criterion_id);
  const missingTests = contract.acceptance_tests
    .filter((item) => item.required && !tests.has(`test:${item.test_id}`))
    .map((item) => item.test_id);
  if (missingCriteria.length > 0 || missingTests.length > 0) {
    throw new Error(`Mission Contract incomplet: ${[...missingCriteria, ...missingTests].join(", ")}`);
  }
}

function rowToContract(row: ContractRow): MissionContract {
  return {
    contract_id: row.contract_id,
    mission_id: row.mission_id,
    project_id: row.project_id,
    version: row.version,
    objective: row.objective,
    scope: JSON.parse(row.scope_json) as string[],
    out_of_scope: JSON.parse(row.out_of_scope_json) as string[],
    immutable_constraints: JSON.parse(row.immutable_constraints_json) as string[],
    forbidden_actions: JSON.parse(row.forbidden_actions_json) as string[],
    definition_of_done: JSON.parse(row.definition_of_done_json) as DefinitionCriterion[],
    acceptance_tests: JSON.parse(row.acceptance_tests_json) as AcceptanceTest[],
    budget_policy: JSON.parse(row.budget_policy_json) as Record<string, JsonValue>,
    human_approval_policy: JSON.parse(row.human_approval_policy_json) as Record<string, JsonValue>,
    status: row.status,
    contract_sha256: row.contract_sha256,
    activated_at: row.activated_at,
    activation_confirm_id: row.activation_confirm_id,
    supersedes_contract_id: row.supersedes_contract_id,
    created_at: row.created_at,
  };
}
