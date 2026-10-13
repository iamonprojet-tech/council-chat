import { createHash, createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";

import { db } from "../../db.ts";
import { compileMissionCapsule, serializeMissionCapsule, type ReferencedRecord } from "../capsule.ts";
import { canonicalJson, sha256Canonical, type JsonValue } from "../canonical.ts";
import {
  computeContractSha256,
  getActiveMissionContract,
  type MissionContractDraftInput,
} from "../contract.ts";
import { listQualifiedMemoryFacts } from "../memory.ts";

const order = process.argv[2];
if (order !== "forward" && order !== "reverse") throw new Error("ordre fixture invalide");

const AT = "2026-08-10T12:00:00.000Z";
const EXPIRES_AT = "2036-08-10T12:00:00.000Z";
const PROJECT_ID = "project-physical-order";
const MISSION_ID = "mission-physical-order";
const CONTRACT_ID = "contract-physical-order";
const ACTIVATION_ID = "decision-contract-activation";
const GATEWAY_KEY = "c".repeat(64);

if (process.env.BOBY_GATEWAY_KEY !== GATEWAY_KEY) throw new Error("clé fixture absente");

const contractInput: MissionContractDraftInput = {
  contract_id: CONTRACT_ID,
  mission_id: MISSION_ID,
  project_id: PROJECT_ID,
  version: 1,
  objective: "Démontrer un snapshot indépendant de l'ordre physique SQLite",
  scope: ["src/server/continuity"],
  out_of_scope: ["production"],
  immutable_constraints: ["lab only", "same logical snapshot"],
  forbidden_actions: ["deploy"],
  definition_of_done: [{
    criterion_id: "dod-capsule",
    description: "Capsule deterministic",
    required: true,
    acceptance_test_ids: ["test-capsule"],
  }],
  acceptance_tests: [{
    test_id: "test-capsule",
    command: ["node", "--test", "capsule"],
    required: true,
  }],
  budget_policy: { max_context_bytes: 200_000 },
  human_approval_policy: { activation_required: true, completion_required: true },
  supersedes_contract_id: null,
  created_at: AT,
};
const contractSha256 = computeContractSha256(contractInput);

type DecisionSpec = {
  id: string;
  tool_id: "continuity.contract.activate" | "continuity.context.decision" | "continuity.memory.qualify";
  risk_level: "medium" | "high";
  status: "approved" | "used";
  args: Record<string, unknown>;
};

const memorySpecs = [
  { id: "memory-\u{10000}", title: "Supplementary memory", content: "supplementary fact" },
  { id: "memory-\uE000", title: "Primary memory", content: "primary fact" },
];

function memoryContentSha256(memory: (typeof memorySpecs)[number]): string {
  return sha256Canonical({
    title: memory.title,
    content: memory.content,
    source_type: "manual",
    source_id: null,
  });
}

const decisions: DecisionSpec[] = [
  {
    id: ACTIVATION_ID,
    tool_id: "continuity.contract.activate",
    risk_level: "high",
    status: "used",
    args: {
      contract_id: CONTRACT_ID,
      mission_id: MISSION_ID,
      project_id: PROJECT_ID,
      version: 1,
      contract_sha256: contractSha256,
      supersedes_contract_id: null,
    },
  },
  {
    id: "decision-file-\u{10000}",
    tool_id: "continuity.context.decision",
    risk_level: "medium",
    status: "approved",
    args: {
      mission_id: MISSION_ID,
      project_id: PROJECT_ID,
      category: "required_file",
      data: { record_id: "file-\u{10000}", path: "supplementary.ts", sha256: "b".repeat(64) },
    },
  },
  {
    id: "decision-file-\uE000",
    tool_id: "continuity.context.decision",
    risk_level: "medium",
    status: "approved",
    args: {
      mission_id: MISSION_ID,
      project_id: PROJECT_ID,
      category: "required_file",
      data: { record_id: "file-\uE000", path: "primary.ts", sha256: "a".repeat(64) },
    },
  },
  {
    id: "decision-permission",
    tool_id: "continuity.context.decision",
    risk_level: "medium",
    status: "approved",
    args: {
      mission_id: MISSION_ID,
      project_id: PROJECT_ID,
      category: "permission",
      data: { record_id: "permission-lab", mode: "lab-write-only" },
    },
  },
  {
    id: "decision-budget",
    tool_id: "continuity.context.decision",
    risk_level: "medium",
    status: "approved",
    args: {
      mission_id: MISSION_ID,
      project_id: PROJECT_ID,
      category: "budget_state",
      data: { record_id: "budget-state", context_bytes_remaining: 100_000 },
    },
  },
  {
    id: "decision-next-action",
    tool_id: "continuity.context.decision",
    risk_level: "medium",
    status: "approved",
    args: {
      mission_id: MISSION_ID,
      project_id: PROJECT_ID,
      category: "next_safe_action",
      data: { record_id: "next-action", action: "run isolated tests", scope: "continuity" },
    },
  },
  ...memorySpecs.map((memory) => ({
    id: `decision-qualify-${memory.id}`,
    tool_id: "continuity.memory.qualify" as const,
    risk_level: "high" as const,
    status: "used" as const,
    args: {
      memory_id: memory.id,
      project_id: PROJECT_ID,
      tier: "CORE",
      content_sha256: memoryContentSha256(memory),
      source_references: [],
    },
  })),
];

function ordered<T>(values: T[]): T[] {
  return order === "reverse" ? [...values].reverse() : values;
}

function signedEnvelope(args: Record<string, unknown>): string {
  const signature = createHmac("sha256", Buffer.from(GATEWAY_KEY, "hex"))
    .update(JSON.stringify({ args, server: "", conversationId: "" }))
    .digest("hex");
  return JSON.stringify({ args, sig: signature });
}

db.prepare(
  "INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
).run(PROJECT_ID, "Physical order fixture", AT, AT);
db.prepare(
  `INSERT INTO engine_runs
     (id, conversation_id, project_id, goal, status, test_mode, created_at, updated_at)
   VALUES (?, ?, ?, ?, 'created', 1, ?, ?)`,
).run(MISSION_ID, "conversation-physical-order", PROJECT_ID, contractInput.objective, AT, AT);

const insertDecision = db.prepare(
  `INSERT INTO tools_pending_confirm
     (id, user_id, tool_id, args_json, risk_level, reason, estimated_cost,
      status, created_at, decided_at, expires_at)
   VALUES (?, 'bibi-test', ?, ?, ?, 'physical order fixture', NULL,
           ?, ?, ?, ?)`,
);
for (const decision of ordered(decisions)) {
  insertDecision.run(
    decision.id,
    decision.tool_id,
    signedEnvelope(decision.args),
    decision.risk_level,
    decision.status,
    AT,
    AT,
    EXPIRES_AT,
  );
}

const insertMemory = db.prepare(
  `INSERT INTO memory_items
     (id, project_id, kind, title, content, source_type, source_id,
      confidence, status, created_at, updated_at)
   VALUES (?, ?, 'fact', ?, ?, 'manual', NULL, 1.0, 'active', ?, ?)`,
);
for (const memory of ordered(memorySpecs)) {
  insertMemory.run(memory.id, PROJECT_ID, memory.title, memory.content, AT, AT);
}

const insertQualification = db.prepare(
  `INSERT INTO continuity_memory_qualifications
     (memory_id, tier, evidence_ref_json, content_sha256,
      confirmation_id, qualified_by, qualified_at)
   VALUES (?, 'CORE', ?, ?, ?, 'bibi-test', ?)`,
);
for (const memory of ordered(memorySpecs)) {
  const confirmationId = `decision-qualify-${memory.id}`;
  insertQualification.run(
    memory.id,
    canonicalJson([{ decision_id: confirmationId }] as unknown as JsonValue),
    memoryContentSha256(memory),
    confirmationId,
    AT,
  );
}

db.prepare(
  `INSERT INTO continuity_contracts
     (contract_id, mission_id, project_id, version, objective, scope_json,
      out_of_scope_json, immutable_constraints_json, forbidden_actions_json,
      definition_of_done_json, acceptance_tests_json, budget_policy_json,
      human_approval_policy_json, status, contract_sha256, activated_at,
      activation_confirm_id, supersedes_contract_id, created_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, NULL, NULL, NULL, ?)`,
).run(
  CONTRACT_ID,
  MISSION_ID,
  PROJECT_ID,
  contractInput.version,
  contractInput.objective,
  canonicalJson(contractInput.scope),
  canonicalJson(contractInput.out_of_scope),
  canonicalJson(contractInput.immutable_constraints),
  canonicalJson(contractInput.forbidden_actions),
  canonicalJson(contractInput.definition_of_done as unknown as JsonValue),
  canonicalJson(contractInput.acceptance_tests as unknown as JsonValue),
  canonicalJson(contractInput.budget_policy as unknown as JsonValue),
  canonicalJson(contractInput.human_approval_policy as unknown as JsonValue),
  contractSha256,
  AT,
);
db.prepare(
  `UPDATE continuity_contracts
   SET status='ACTIVE', activated_at=?, activation_confirm_id=?
   WHERE contract_id=?`,
).run(AT, ACTIVATION_ID, CONTRACT_ID);

let previousId: string | null = null;
let previousHash = "";
let eventIndex = 0;
function insertDeterministicEvent(id: string, kind: string, actor: string, payload: JsonValue): void {
  const ts = `2026-08-10T12:00:${String(eventIndex).padStart(2, "0")}.000Z`;
  const payloadJson = JSON.stringify(payload);
  const eventHash = createHash("sha256")
    .update(previousHash + id + ts + kind + actor + payloadJson)
    .digest("hex");
  db.prepare(
    `INSERT INTO audit_events
       (id, ts, kind, actor, payload_json, prev_event_id, prev_event_hash, event_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, ts, kind, actor, payloadJson, previousId, previousHash || null, eventHash);
  previousId = id;
  previousHash = eventHash;
  eventIndex += 1;
}

for (const decision of decisions) {
  insertDeterministicEvent(
    `audit-approval-${String(eventIndex).padStart(2, "0")}`,
    "mcp.tool.confirm.allow",
    "mcp.gateway",
    {
      confirm_id: decision.id,
      user_id: "bibi-test",
      tool_id: decision.tool_id,
      risk_level: decision.risk_level,
    },
  );
}
insertDeterministicEvent("audit-terminal-head", "continuity.fixture.head", "continuity.test", {
  mission_id: MISSION_ID,
});

function contextRecords(category: string): ReferencedRecord[] {
  const rows = db.prepare(
    `SELECT rowid, id, args_json FROM tools_pending_confirm
     WHERE tool_id='continuity.context.decision'
       AND json_extract(args_json, '$.args.category')=?
     ORDER BY rowid ASC`,
  ).all(category) as unknown as Array<{ rowid: number; id: string; args_json: string }>;
  return rows.map((row) => {
    const envelope = JSON.parse(row.args_json) as { args: { data: Record<string, JsonValue> } };
    return {
      id: envelope.args.data.record_id as string,
      data: envelope.args.data,
      source_references: [{ decision_id: row.id }],
    };
  });
}

const contract = getActiveMissionContract(MISSION_ID);
if (!contract) throw new Error("contrat fixture actif absent");
const head = db.prepare(
  "SELECT rowid, id, event_hash, ts FROM audit_events ORDER BY rowid DESC LIMIT 1",
).get() as { rowid: number; id: string; event_hash: string; ts: string };
const budgetState = contextRecords("budget_state")[0];
const nextSafeAction = contextRecords("next_safe_action")[0];
if (!budgetState || !nextSafeAction) throw new Error("contexte obligatoire absent");

const capsule = compileMissionCapsule({
  project_id: PROJECT_ID,
  mission_id: MISSION_ID,
  contract,
  parent_capsule_id: null,
  resolved_failures: [],
  source_event_cursor: head.rowid,
  verified_state: [],
  memory_facts: listQualifiedMemoryFacts(PROJECT_ID),
  active_decisions: [],
  required_files: contextRecords("required_file"),
  artifact_manifest: [],
  current_diff_manifest: [],
  tests_executed: [],
  open_failures: [],
  permissions: contextRecords("permission"),
  budget_state: budgetState,
  next_safe_action: nextSafeAction,
});

const physicalOrder = {
  decisions: (db.prepare("SELECT id FROM tools_pending_confirm ORDER BY rowid ASC").all() as unknown as Array<{ id: string }>).map((row) => row.id),
  memory_items: (db.prepare("SELECT id FROM memory_items ORDER BY rowid ASC").all() as unknown as Array<{ id: string }>).map((row) => row.id),
  qualifications: (db.prepare("SELECT memory_id FROM continuity_memory_qualifications ORDER BY rowid ASC").all() as unknown as Array<{ memory_id: string }>).map((row) => row.memory_id),
};

const output = {
  bytes: serializeMissionCapsule(capsule),
  capsule_id: capsule.capsule_id,
  capsule_sha256: capsule.capsule_sha256,
  source_event_cursor: capsule.source_event_cursor,
  created_at: capsule.created_at,
  head: { id: head.id, event_hash: head.event_hash, rowid: head.rowid, ts: head.ts },
  physical_order: physicalOrder,
};
db.close();
writeFileSync(1, `${JSON.stringify(output)}\n`);
