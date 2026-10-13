import "../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { db, insertAuditEvent } from "../db.ts";
import { createEngineRun } from "../engine/store.ts";
import { createMemoryItem } from "../memory/items.ts";
import { decideConfirm } from "../mcp/gateway/human_confirm.ts";
import {
  compileMissionCapsule,
  getMissionCapsule,
  isCapsuleAncestor,
  saveMissionCapsule,
  serializeMissionCapsule,
  verifyMissionCapsule,
  type CapsuleCompileInput,
} from "./capsule.ts";
import { canonicalJson, sha256Canonical } from "./canonical.ts";
import {
  activateMissionContract,
  assertMissionContractComplete,
  computeContractSha256,
  createMissionContractDraft,
  detectRemovedConstraints,
  diffProtectedContractTerms,
  getActiveMissionContract,
  requestMissionContractActivation,
  type MissionContractDraftInput,
} from "./contract.ts";
import { requestContextDecision } from "./decision.ts";
import {
  applyContinuityMigrations,
  FOUNDATION_MIGRATION_ID,
  MODE_GATE_MIGRATION_ID,
  RECOVERY_CLOSURE_MIGRATION_ID,
  RUNTIME_MIGRATION_ID,
  rollbackContinuityMigration,
} from "./migration.ts";
import {
  listQualifiedMemoryFacts,
  qualifyMemoryForContinuity,
  requestMemoryQualification,
} from "./memory.ts";

process.env.BOBY_CONTINUITY_MODE = "enforce";

const FIXED_AT = "2026-08-10T12:00:00.000Z";

function createIsolatedMigrationDatabase(path = ":memory:"): DatabaseSync {
  const database = new DatabaseSync(path);
  database.exec("PRAGMA foreign_keys=ON");
  database.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    CREATE TABLE engine_runs (id TEXT PRIMARY KEY, project_id TEXT, status TEXT);
    CREATE TABLE tools_pending_confirm (
      id TEXT PRIMARY KEY, tool_id TEXT NOT NULL, status TEXT NOT NULL, args_json TEXT NOT NULL
    );
    CREATE TABLE memory_items (id TEXT PRIMARY KEY);
    CREATE TABLE audit_events (id TEXT PRIMARY KEY);
  `);
  applyContinuityMigrations(database);
  return database;
}

function seedIsolatedContractDraft(
  database: DatabaseSync,
  input: {
    contract_id: string;
    mission_id: string;
    project_id: string;
    contract_sha256: string;
    definition_of_done_json?: string;
  },
): string {
  database.prepare(
    `INSERT INTO continuity_contracts
       (contract_id, mission_id, project_id, version, objective, scope_json,
        out_of_scope_json, immutable_constraints_json, forbidden_actions_json,
        definition_of_done_json, acceptance_tests_json, budget_policy_json,
        human_approval_policy_json, status, contract_sha256, activated_at,
        activation_confirm_id, supersedes_contract_id, created_at)
     VALUES (?, ?, ?, 1, 'legacy upgrade', '[]', '[]', '[]', '[]', ?, '[]',
             '{}', '{}', 'DRAFT', ?, NULL, NULL, NULL, ?)`,
  ).run(
    input.contract_id,
    input.mission_id,
    input.project_id,
    input.definition_of_done_json ?? "[]",
    input.contract_sha256,
    FIXED_AT,
  );
  const confirmId = `confirm-${input.contract_id}`;
  database.prepare(
    "INSERT INTO tools_pending_confirm (id, tool_id, status, args_json) VALUES (?, ?, 'used', ?)",
  ).run(
    confirmId,
    "continuity.contract.activate",
    canonicalJson({ args: { contract_id: input.contract_id, contract_sha256: input.contract_sha256 } }),
  );
  return confirmId;
}

function seedIsolatedActiveContract(
  database: DatabaseSync,
  input: {
    contract_id: string;
    mission_id: string;
    project_id: string;
    contract_sha256: string;
    definition_of_done_json?: string;
  },
): void {
  const confirmId = seedIsolatedContractDraft(database, input);
  database.prepare(
    `UPDATE continuity_contracts
     SET status='ACTIVE', activated_at=?, activation_confirm_id=?
     WHERE contract_id=?`,
  ).run(FIXED_AT, confirmId, input.contract_id);
}

interface ModeGateFixture {
  project_id: string;
  other_project_id: string;
  missions: {
    project: string;
    completion: string;
    recovery: string;
    operation: string;
    receipt: string;
  };
}

function seedModeGateFixture(database: DatabaseSync, prefix: string): ModeGateFixture {
  const projectId = `${prefix}-project`;
  const otherProjectId = `${prefix}-other-project`;
  const missions = {
    project: `${prefix}-mission-project`,
    completion: `${prefix}-mission-completion`,
    recovery: `${prefix}-mission-recovery`,
    operation: `${prefix}-mission-operation`,
    receipt: `${prefix}-mission-receipt`,
  };
  database.prepare("INSERT INTO projects (id) VALUES (?), (?)")
    .run(projectId, otherProjectId);
  for (const [kind, missionId] of Object.entries(missions)) {
    database.prepare("INSERT INTO engine_runs (id, project_id, status) VALUES (?, ?, 'running')")
      .run(missionId, projectId);
    seedIsolatedActiveContract(database, {
      contract_id: `${prefix}-contract-${kind}`,
      mission_id: missionId,
      project_id: projectId,
      contract_sha256: "a".repeat(64),
      definition_of_done_json: kind === "completion"
        ? canonicalJson([{
            criterion_id: "required",
            required: true,
            acceptance_test_ids: ["required-test"],
          }])
        : "[]",
    });
  }
  database.prepare(
    `INSERT INTO continuity_checkpoint_heads
       (mission_id, current_checkpoint_id, head_generation, continuity_status, updated_at)
     VALUES (?, NULL, 0, 'RECOVERING', ?)`,
  ).run(missions.recovery, FIXED_AT);

  for (const [kind, missionId] of [
    ["operation", missions.operation],
    ["receipt", missions.receipt],
  ] as const) {
    const runId = `${prefix}-run-${kind}`;
    const leaseId = `${prefix}-lease-${kind}`;
    database.prepare(
      `INSERT INTO continuity_mission_runs
         (run_id, mission_id, provider, cli, provider_session_id, state, access_mode,
          fencing_token, worker_instance_id, worker_pid, worker_start_token,
          recovered_from_run_id, started_at, last_heartbeat_at, finished_at, interruption_reason)
       VALUES (?, ?, 'provider', 'cli', NULL, 'CREATED', 'READ_ONLY', NULL,
               ?, 123, ?, NULL, ?, ?, NULL, NULL)`,
    ).run(runId, missionId, `${prefix}-worker-${kind}`, `${prefix}-start-${kind}`, FIXED_AT, FIXED_AT);
    database.prepare(
      `INSERT INTO continuity_mission_leases
         (mission_id, fencing_token, lease_id, holder_run_id, expires_at_ms, acquired_at, renewed_at)
       VALUES (?, 1, ?, ?, 9999999999999, ?, ?)`,
    ).run(missionId, leaseId, runId, FIXED_AT, FIXED_AT);
    database.prepare(
      "UPDATE continuity_mission_runs SET state='ACTIVE', access_mode='WRITE', fencing_token=1 WHERE run_id=?",
    ).run(runId);
  }
  database.prepare(
    `INSERT INTO continuity_operations
       (operation_id, idempotency_key, project_id, mission_id, run_id, origin_run_id,
        action_class, action_type, target_json, precondition_hashes_json, lease_id,
        state, prepared_at, started_at, effect_evidence_json,
        reconciliation_result_json, committed_at, failure_reason)
     VALUES (?, ?, ?, ?, ?, ?, 'NON_REPLAYABLE', 'mode-gate.test', '{}', '{}', ?,
             'PREPARED', ?, NULL, NULL, NULL, NULL, NULL)`,
  ).run(
    `${prefix}-operation`,
    `${prefix}-operation-key`,
    projectId,
    missions.operation,
    `${prefix}-run-operation`,
    `${prefix}-run-operation`,
    `${prefix}-lease-operation`,
    FIXED_AT,
  );
  database.prepare(
    `INSERT INTO continuity_action_receipts
       (mission_id, action_id, action_key, request_json, request_sha256,
        prepared_by_run_id, prepared_fencing_token, status, result_json,
        result_sha256, resolution_proof_json, prepared_at, finished_at)
     VALUES (?, ?, ?, '{}', ?, ?, 1, 'PREPARED', NULL, NULL, NULL, ?, NULL)`,
  ).run(
    missions.receipt,
    `${prefix}-action`,
    "b".repeat(64),
    sha256Canonical({}),
    `${prefix}-run-receipt`,
    FIXED_AT,
  );
  return { project_id: projectId, other_project_id: otherProjectId, missions };
}

function assertModeGateFixture(
  database: DatabaseSync,
  fixture: ModeGateFixture,
  blocked: boolean,
): void {
  const mutations: Array<{ run: () => void; error: RegExp }> = [
    {
      run: () => { database.prepare("UPDATE engine_runs SET project_id=? WHERE id=?")
        .run(fixture.other_project_id, fixture.missions.project); },
      error: /Mission Contract locks engine_run project/,
    },
    {
      run: () => { database.prepare("UPDATE engine_runs SET status='done' WHERE id=?")
        .run(fixture.missions.completion); },
      error: /Mission Contract completion evidence missing/,
    },
    {
      run: () => { database.prepare("UPDATE engine_runs SET status='done' WHERE id=?")
        .run(fixture.missions.recovery); },
      error: /engine completion blocked by recovery/,
    },
    {
      run: () => { database.prepare("UPDATE engine_runs SET status='done' WHERE id=?")
        .run(fixture.missions.operation); },
      error: /operation journal blocks engine completion/,
    },
    {
      run: () => { database.prepare("UPDATE engine_runs SET status='done' WHERE id=?")
        .run(fixture.missions.receipt); },
      error: /action receipt blocks engine completion/,
    },
  ];
  for (const mutation of mutations) {
    if (blocked) assert.throws(mutation.run, mutation.error);
    else assert.doesNotThrow(mutation.run);
  }
}
process.env.BOBY_GATEWAY_KEY ??= "c".repeat(64);
let seq = 0;

function nextId(prefix: string): string {
  seq += 1;
  return `${prefix}-${process.pid}-${seq}`;
}

function makeMission(): { missionId: string; projectId: string } {
  const projectId = nextId("project");
  const missionId = nextId("mission");
  db.prepare(
    `INSERT INTO projects (id, name, created_at, updated_at)
     VALUES (?, ?, ?, ?)`,
  ).run(projectId, "Continuity test", FIXED_AT, FIXED_AT);
  createEngineRun({
    id: missionId,
    conversation_id: nextId("conversation"),
    project_id: projectId,
    goal: "Reprendre sans perdre les contraintes",
    test_mode: true,
  });
  return { missionId, projectId };
}

function contractInput(
  missionId: string,
  projectId: string,
  overrides: Partial<MissionContractDraftInput> = {},
): MissionContractDraftInput {
  return {
    contract_id: nextId("contract"),
    mission_id: missionId,
    project_id: projectId,
    version: 1,
    objective: "Démontrer une reprise déterministe",
    scope: ["src/server/continuity", "tests/continuity"],
    out_of_scope: ["multi-provider", "production deploy"],
    immutable_constraints: ["no production write", "same provider and CLI"],
    forbidden_actions: ["deploy", "use production database"],
    definition_of_done: [
      { criterion_id: "dod-recovery", description: "Recovery demonstrated", required: true, acceptance_test_ids: ["test-unit"] },
      { criterion_id: "dod-proof", description: "Proof Pack generated", required: true, acceptance_test_ids: ["test-build"] },
    ],
    acceptance_tests: [
      { test_id: "test-unit", command: ["node", "--test", "continuity"], required: true },
      { test_id: "test-build", command: ["npm", "run", "build"], required: true },
    ],
    budget_policy: { max_context_bytes: 200_000, max_cost_usd: 2 },
    human_approval_policy: { activation_required: true, completion_required: true },
    supersedes_contract_id: null,
    created_at: FIXED_AT,
    ...overrides,
  };
}

function activate(input: MissionContractDraftInput) {
  const draft = createMissionContractDraft(input);
  const approval = requestMissionContractActivation({ contract_id: draft.contract_id, user_id: "bibi-test" });
  assert.equal(decideConfirm(approval.id, "bibi-test", "approved").ok, true);
  return activateMissionContract({
    contract_id: draft.contract_id,
    confirm_id: approval.id,
    user_id: "bibi-test",
  });
}

test("canonical JSON: ordre des clés stable et valeurs non JSON rejetées", () => {
  const a = { z: [3, { b: true, a: null }], a: "x" };
  const b = { a: "x", z: [3, { a: null, b: true }] };
  assert.equal(canonicalJson(a), canonicalJson(b));
  assert.equal(sha256Canonical(a), sha256Canonical(b));
  assert.throws(() => canonicalJson({ invalid: Number.NaN }), /JSON canonique/);
  assert.throws(() => canonicalJson({ invalid: undefined }), /JSON canonique/);
});

test("migration foundation: up idempotent, checksum journalisé et down réversible", () => {
  const isolated = new DatabaseSync(":memory:");
  isolated.exec("PRAGMA foreign_keys=ON");
  isolated.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    CREATE TABLE engine_runs (id TEXT PRIMARY KEY, project_id TEXT, status TEXT);
    CREATE TABLE tools_pending_confirm (
      id TEXT PRIMARY KEY, tool_id TEXT NOT NULL, status TEXT NOT NULL, args_json TEXT NOT NULL
    );
    CREATE TABLE memory_items (id TEXT PRIMARY KEY);
    CREATE TABLE audit_events (id TEXT PRIMARY KEY);
  `);
  applyContinuityMigrations(isolated);
  applyContinuityMigrations(isolated);
  const checksums = isolated
    .prepare("SELECT migration_id, checksum FROM continuity_schema_migrations ORDER BY migration_id")
    .all() as unknown as Array<{ migration_id: string; checksum: string }>;
  assert.deepEqual(checksums.map(({ migration_id, checksum }) => ({ migration_id, checksum })), [
    { migration_id: FOUNDATION_MIGRATION_ID, checksum: "0f8aac8737accbf595173ab69180ef3f963d0915dd7f87de00c757711987b0f3" },
    { migration_id: RUNTIME_MIGRATION_ID, checksum: "85eeb9fa28bcb304b77b44c75335b0b14ed97b75b554b85e28e6e7faef02625d" },
    { migration_id: RECOVERY_CLOSURE_MIGRATION_ID, checksum: "5b158f42948b2b285ccfb4278b4f69507b808286f811c28d1fcec2248a29fdf8" },
    { migration_id: MODE_GATE_MIGRATION_ID, checksum: "68669e1afc5e3fb7bb683251eeb6507cd2f30e356baeeeb52d02d87d8eab7d6a" },
  ]);
  assert.ok(isolated.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='continuity_operations'",
  ).get());
  assert.ok(isolated.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='continuity_run_lifecycle_events'",
  ).get());
  for (const name of [
    "continuity_one_live_run",
    "continuity_recovery_initial_status_guard",
    "continuity_recovery_capsule_lineage_insert_guard",
    "continuity_recovery_checkpoint_lineage_insert_guard",
    "continuity_recovery_checkpoint_lineage_grant_guard",
    "continuity_completed_head_immutable",
    "continuity_checkpoint_head_no_delete",
    "continuity_engine_done_recovery_guard",
    "continuity_checkpoint_head_engine_consistency_insert",
    "continuity_checkpoint_head_engine_consistency_update",
    "continuity_completed_run_immutable",
    "continuity_terminal_run_artifact_insert_guard",
    "continuity_terminal_run_checkpoint_insert_guard",
    "continuity_terminal_run_test_insert_guard",
    "continuity_terminal_mission_operation_insert_guard",
    "continuity_terminal_mission_operation_update_guard",
    "continuity_terminal_mission_action_receipt_insert_guard",
    "continuity_terminal_mission_capsule_insert_guard",
  ]) {
    assert.ok(isolated.prepare(
      "SELECT 1 AS present FROM sqlite_master WHERE name=?",
    ).get(name), `invariant SQL absent: ${name}`);
  }
  const gatedTriggers = [
    "continuity_engine_run_project_lock",
    "continuity_engine_done_guard",
    "continuity_engine_done_recovery_guard",
    "continuity_operation_engine_done_guard",
    "continuity_action_receipt_engine_done_guard",
  ];
  for (const name of gatedTriggers) {
    const row = isolated.prepare(
      "SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?",
    ).get(name) as { sql: string };
    assert.match(row.sql, /boby_continuity_authoritative/);
    assert.match(row.sql, /boby_continuity_mission_enforced/);
  }
  assert.ok(isolated.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type='trigger' AND name='continuity_contract_activation_project_guard'",
  ).get());
  rollbackContinuityMigration(isolated, MODE_GATE_MIGRATION_ID, { allow_data_loss: false });
  const restoredTriggers: string[] = [];
  for (const name of gatedTriggers) {
    const row = isolated.prepare(
      "SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?",
    ).get(name) as { sql: string };
    assert.doesNotMatch(row.sql, /boby_continuity_/);
    restoredTriggers.push(row.sql);
  }
  assert.equal(isolated.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type='trigger' AND name='continuity_contract_activation_project_guard'",
  ).get(), undefined);
  applyContinuityMigrations(isolated);
  assert.ok(isolated.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type='trigger' AND name='continuity_contract_activation_project_guard'",
  ).get());
  rollbackContinuityMigration(isolated, MODE_GATE_MIGRATION_ID, { allow_data_loss: false });
  assert.deepEqual(gatedTriggers.map((name) => (
    isolated.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?")
      .get(name) as { sql: string }
  ).sql), restoredTriggers);
  rollbackContinuityMigration(isolated, RECOVERY_CLOSURE_MIGRATION_ID, { allow_data_loss: true });
  rollbackContinuityMigration(isolated, RUNTIME_MIGRATION_ID, { allow_data_loss: true });
  rollbackContinuityMigration(isolated, FOUNDATION_MIGRATION_ID, { allow_data_loss: true });
  const table = isolated
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='continuity_contracts'")
    .get();
  assert.equal(table, undefined);
});

test("migration mode gate: les cinq triggers suivent off, shadow, canary et enforce", () => {
  const isolated = createIsolatedMigrationDatabase();
  const previous = {
    mode: process.env.BOBY_CONTINUITY_MODE,
    projects: process.env.BOBY_CONTINUITY_CANARY_PROJECTS,
    missions: process.env.BOBY_CONTINUITY_CANARY_MISSIONS,
  };
  const cases: Array<{
    label: string;
    mode: string | undefined;
    allow_projects: boolean;
    allow_missions: boolean;
    blocked: boolean;
  }> = [
    { label: "absent", mode: undefined, allow_projects: false, allow_missions: false, blocked: false },
    { label: "unknown", mode: "observe", allow_projects: false, allow_missions: false, blocked: false },
    { label: "off", mode: "off", allow_projects: false, allow_missions: false, blocked: false },
    { label: "shadow", mode: "shadow", allow_projects: false, allow_missions: false, blocked: false },
    { label: "canary-none", mode: "canary", allow_projects: false, allow_missions: false, blocked: false },
    { label: "canary-project", mode: "canary", allow_projects: true, allow_missions: false, blocked: false },
    { label: "canary-mission", mode: "canary", allow_projects: false, allow_missions: true, blocked: false },
    { label: "canary-exact", mode: "canary", allow_projects: true, allow_missions: true, blocked: true },
    { label: "enforce", mode: "enforce", allow_projects: false, allow_missions: false, blocked: true },
  ];
  try {
    for (const testCase of cases) {
      const fixture = seedModeGateFixture(isolated, `mode-${testCase.label}`);
      if (testCase.mode === undefined) delete process.env.BOBY_CONTINUITY_MODE;
      else process.env.BOBY_CONTINUITY_MODE = testCase.mode;
      process.env.BOBY_CONTINUITY_CANARY_PROJECTS = testCase.allow_projects
        ? fixture.project_id
        : "";
      process.env.BOBY_CONTINUITY_CANARY_MISSIONS = testCase.allow_missions
        ? Object.values(fixture.missions).join(",")
        : "";
      assertModeGateFixture(isolated, fixture, testCase.blocked);
    }
  } finally {
    if (previous.mode === undefined) delete process.env.BOBY_CONTINUITY_MODE;
    else process.env.BOBY_CONTINUITY_MODE = previous.mode;
    if (previous.projects === undefined) delete process.env.BOBY_CONTINUITY_CANARY_PROJECTS;
    else process.env.BOBY_CONTINUITY_CANARY_PROJECTS = previous.projects;
    if (previous.missions === undefined) delete process.env.BOBY_CONTINUITY_CANARY_MISSIONS;
    else process.env.BOBY_CONTINUITY_CANARY_MISSIONS = previous.missions;
    isolated.close();
  }
});

test("migration mode gate: l'activation refuse une dérive de projet DRAFT", () => {
  const isolated = createIsolatedMigrationDatabase();
  const previousMode = process.env.BOBY_CONTINUITY_MODE;
  process.env.BOBY_CONTINUITY_MODE = "enforce";
  try {
    isolated.prepare("INSERT INTO projects (id) VALUES ('project-draft-a'), ('project-draft-b')").run();
    for (const missionId of ["mission-draft-drift", "mission-draft-match"]) {
      isolated.prepare("INSERT INTO engine_runs (id, project_id, status) VALUES (?, 'project-draft-a', 'running')")
        .run(missionId);
    }
    const driftConfirmId = seedIsolatedContractDraft(isolated, {
      contract_id: "contract-draft-drift",
      mission_id: "mission-draft-drift",
      project_id: "project-draft-a",
      contract_sha256: "c".repeat(64),
    });
    isolated.prepare("UPDATE engine_runs SET project_id='project-draft-b' WHERE id='mission-draft-drift'").run();
    assert.throws(() => isolated.prepare(
      `UPDATE continuity_contracts
       SET status='ACTIVE', activated_at=?, activation_confirm_id=?
       WHERE contract_id='contract-draft-drift'`,
    ).run(FIXED_AT, driftConfirmId), /Mission Contract project mismatch at activation/);
    assert.equal((isolated.prepare(
      "SELECT status FROM continuity_contracts WHERE contract_id='contract-draft-drift'",
    ).get() as { status: string }).status, "DRAFT");

    const matchConfirmId = seedIsolatedContractDraft(isolated, {
      contract_id: "contract-draft-match",
      mission_id: "mission-draft-match",
      project_id: "project-draft-a",
      contract_sha256: "d".repeat(64),
    });
    assert.doesNotThrow(() => isolated.prepare(
      `UPDATE continuity_contracts
       SET status='ACTIVE', activated_at=?, activation_confirm_id=?
       WHERE contract_id='contract-draft-match'`,
    ).run(FIXED_AT, matchConfirmId));
  } finally {
    if (previousMode === undefined) delete process.env.BOBY_CONTINUITY_MODE;
    else process.env.BOBY_CONTINUITY_MODE = previousMode;
    isolated.close();
  }
});

test("migration mode gate: une connexion rouverte doit réenregistrer les UDF", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-mode-gate-reopen-"));
  const databasePath = join(root, "state.sqlite");
  const previousMode = process.env.BOBY_CONTINUITY_MODE;
  let isolated: DatabaseSync | null = createIsolatedMigrationDatabase(databasePath);
  try {
    isolated.prepare("INSERT INTO projects (id) VALUES ('project-reopen-a'), ('project-reopen-b')").run();
    isolated.prepare(
      "INSERT INTO engine_runs (id, project_id, status) VALUES ('mission-reopen', 'project-reopen-a', 'running')",
    ).run();
    seedIsolatedActiveContract(isolated, {
      contract_id: "contract-reopen",
      mission_id: "mission-reopen",
      project_id: "project-reopen-a",
      contract_sha256: "e".repeat(64),
    });
    isolated.close();
    isolated = new DatabaseSync(databasePath);
    process.env.BOBY_CONTINUITY_MODE = "off";
    assert.throws(() => isolated!.prepare(
      "UPDATE engine_runs SET project_id='project-reopen-b' WHERE id='mission-reopen'",
    ).run(), /no such function: boby_continuity_authoritative/);
    applyContinuityMigrations(isolated);
    assert.doesNotThrow(() => isolated!.prepare(
      "UPDATE engine_runs SET project_id='project-reopen-b' WHERE id='mission-reopen'",
    ).run());
    process.env.BOBY_CONTINUITY_MODE = "enforce";
    assert.throws(() => isolated!.prepare(
      "UPDATE engine_runs SET project_id='project-reopen-a' WHERE id='mission-reopen'",
    ).run(), /Mission Contract locks engine_run project/);
  } finally {
    isolated?.close();
    if (previousMode === undefined) delete process.env.BOBY_CONTINUITY_MODE;
    else process.env.BOBY_CONTINUITY_MODE = previousMode;
    rmSync(root, { recursive: true, force: true });
  }
});

test("migration rollback: un checksum 004 incohérent bloque le down atomiquement", () => {
  const isolated = createIsolatedMigrationDatabase();
  isolated.prepare(
    "UPDATE continuity_schema_migrations SET checksum=? WHERE migration_id=?",
  ).run("0".repeat(64), MODE_GATE_MIGRATION_ID);
  assert.throws(
    () => rollbackContinuityMigration(isolated, MODE_GATE_MIGRATION_ID, { allow_data_loss: false }),
    /checksum incohérent/,
  );
  assert.ok(isolated.prepare(
    "SELECT 1 AS present FROM continuity_schema_migrations WHERE migration_id=?",
  ).get(MODE_GATE_MIGRATION_ID));
  assert.ok(isolated.prepare(
    "SELECT 1 AS present FROM sqlite_master WHERE type='trigger' AND name='continuity_engine_run_project_lock'",
  ).get());
  assert.equal(isolated.isTransaction, false);
  isolated.close();
});

test("migration foundation: une violation FK legacy préexistante ne bloque pas le boot", () => {
  const isolated = new DatabaseSync(":memory:");
  isolated.exec(`
    PRAGMA foreign_keys=OFF;
    CREATE TABLE legacy_parent (id TEXT PRIMARY KEY);
    CREATE TABLE legacy_child (
      id TEXT PRIMARY KEY,
      parent_id TEXT NOT NULL REFERENCES legacy_parent(id)
    );
    INSERT INTO legacy_child (id, parent_id) VALUES ('orphan', 'missing');
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    CREATE TABLE engine_runs (id TEXT PRIMARY KEY, project_id TEXT, status TEXT);
    CREATE TABLE tools_pending_confirm (
      id TEXT PRIMARY KEY, tool_id TEXT NOT NULL, status TEXT NOT NULL, args_json TEXT NOT NULL
    );
    CREATE TABLE memory_items (id TEXT PRIMARY KEY);
    CREATE TABLE audit_events (id TEXT PRIMARY KEY);
    PRAGMA foreign_keys=ON;
  `);
  assert.equal(isolated.prepare("PRAGMA foreign_key_check").all().length, 1);
  assert.doesNotThrow(() => applyContinuityMigrations(isolated));
  assert.equal(isolated.prepare("PRAGMA foreign_key_check").all().length, 1);
});

test("migration recovery closure: upgrade V3.29B backfill les IDs canoniques et le lifecycle", () => {
  const isolated = new DatabaseSync(":memory:");
  isolated.exec("PRAGMA foreign_keys=ON");
  isolated.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    CREATE TABLE engine_runs (id TEXT PRIMARY KEY, project_id TEXT, status TEXT);
    CREATE TABLE tools_pending_confirm (
      id TEXT PRIMARY KEY, tool_id TEXT NOT NULL, status TEXT NOT NULL, args_json TEXT NOT NULL
    );
    CREATE TABLE memory_items (id TEXT PRIMARY KEY);
    CREATE TABLE audit_events (id TEXT PRIMARY KEY);
  `);
  applyContinuityMigrations(isolated);
  rollbackContinuityMigration(isolated, MODE_GATE_MIGRATION_ID, { allow_data_loss: false });
  rollbackContinuityMigration(isolated, RECOVERY_CLOSURE_MIGRATION_ID, { allow_data_loss: false });

  isolated.prepare("INSERT INTO projects (id) VALUES (?)").run("project-upgrade");
  isolated.prepare("INSERT INTO engine_runs (id, project_id, status) VALUES (?, ?, ?)")
    .run("mission-upgrade", "project-upgrade", "running");
  const contractSha256 = "c".repeat(64);
  seedIsolatedActiveContract(isolated, {
    contract_id: "contract-upgrade",
    mission_id: "mission-upgrade",
    project_id: "project-upgrade",
    contract_sha256: contractSha256,
  });
  isolated.prepare(
    `INSERT INTO continuity_mission_runs
       (run_id, mission_id, provider, cli, provider_session_id, state, access_mode,
        fencing_token, worker_instance_id, worker_pid, worker_start_token,
        recovered_from_run_id, started_at, last_heartbeat_at, finished_at, interruption_reason)
     VALUES (?, ?, 'provider', 'cli', 'session-upgrade', 'AWAITING_GATE', 'READ_ONLY', NULL,
             'worker-upgrade', 123, 'start-upgrade', NULL, ?, ?, NULL, NULL)`,
  ).run("run-upgrade", "mission-upgrade", FIXED_AT, FIXED_AT);
  isolated.prepare(
    `INSERT INTO continuity_mission_leases
       (mission_id, fencing_token, lease_id, holder_run_id, expires_at_ms, acquired_at, renewed_at)
     VALUES (?, 7, 'lease-upgrade', ?, 9999999999999, ?, ?)`,
  ).run("mission-upgrade", "run-upgrade", FIXED_AT, FIXED_AT);
  isolated.prepare(
    `UPDATE continuity_mission_runs
     SET state='ACTIVE', access_mode='WRITE', fencing_token=7
     WHERE run_id=?`,
  ).run("run-upgrade");
  const request = {
    tool_id: "fs.write",
    args: { path: "state.txt" },
    context: { user_id: "bibi-test", conversation_id: "mission-upgrade" },
  };
  const result = { ok: true, data: { effect_count: 1 } };
  const actionKey = sha256Canonical({
    mission_id: "mission-upgrade",
    contract_sha256: contractSha256,
    action_id: "action-upgrade",
    request_sha256: sha256Canonical(request),
  });
  isolated.prepare(
    `INSERT INTO continuity_action_receipts
       (mission_id, action_id, action_key, request_json, request_sha256,
        prepared_by_run_id, prepared_fencing_token, status, result_json,
        result_sha256, resolution_proof_json, prepared_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, 7, 'COMPLETED', ?, ?, '{}', ?, ?)`,
  ).run(
    "mission-upgrade",
    "action-upgrade",
    actionKey,
    canonicalJson(request),
    sha256Canonical(request),
    "run-upgrade",
    canonicalJson(result),
    sha256Canonical(result),
    FIXED_AT,
    FIXED_AT,
  );
  const artifactRequest = {
    tool_id: "continuity.artifact.register",
    args: {
      artifact_id: `artifact-${"a".repeat(64)}`,
      artifact_sha256: "a".repeat(64),
      logical_key: "legacy-proof",
      storage_ref: "artifacts/aa/legacy.bin",
      content_sha256: "b".repeat(64),
      byte_size: 1,
    },
    context: { user_id: "bibi-test", conversation_id: "mission-upgrade" },
  };
  const artifactResult = { ok: true, data: { registered: true } };
  const artifactActionKey = sha256Canonical({
    mission_id: "mission-upgrade",
    contract_sha256: contractSha256,
    action_id: "action-artifact-upgrade",
    request_sha256: sha256Canonical(artifactRequest),
  });
  isolated.prepare(
    `INSERT INTO continuity_action_receipts
       (mission_id, action_id, action_key, request_json, request_sha256,
        prepared_by_run_id, prepared_fencing_token, status, result_json,
        result_sha256, resolution_proof_json, prepared_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, 7, 'COMPLETED', ?, ?, '{}', ?, ?)`,
  ).run(
    "mission-upgrade",
    "action-artifact-upgrade",
    artifactActionKey,
    canonicalJson(artifactRequest),
    sha256Canonical(artifactRequest),
    "run-upgrade",
    canonicalJson(artifactResult),
    sha256Canonical(artifactResult),
    FIXED_AT,
    FIXED_AT,
  );
  const invalidArtifactRequest = {
    tool_id: "continuity.artifact.register",
    args: { logical_key: "legacy-invalid-proof" },
  };
  const invalidArtifactActionKey = sha256Canonical({
    mission_id: "mission-upgrade",
    contract_sha256: contractSha256,
    action_id: "action-invalid-artifact-upgrade",
    request_sha256: sha256Canonical(invalidArtifactRequest),
  });
  isolated.prepare(
    `INSERT INTO continuity_action_receipts
       (mission_id, action_id, action_key, request_json, request_sha256,
        prepared_by_run_id, prepared_fencing_token, status, result_json,
        result_sha256, resolution_proof_json, prepared_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, 7, 'COMPLETED', ?, ?, '{}', ?, ?)`,
  ).run(
    "mission-upgrade",
    "action-invalid-artifact-upgrade",
    invalidArtifactActionKey,
    canonicalJson(invalidArtifactRequest),
    sha256Canonical(invalidArtifactRequest),
    "run-upgrade",
    canonicalJson(artifactResult),
    sha256Canonical(artifactResult),
    FIXED_AT,
    FIXED_AT,
  );

  applyContinuityMigrations(isolated);
  const operation = isolated.prepare(
    `SELECT operation_id, action_type, target_json, state, effect_evidence_json
     FROM continuity_operations WHERE mission_id=? AND action_type='fs.write'`,
  ).get("mission-upgrade") as {
    operation_id: string;
    action_type: string;
    target_json: string;
    state: string;
    effect_evidence_json: string | null;
  };
  assert.equal(operation.operation_id, `operation-${sha256Canonical({
    mission_id: "mission-upgrade",
    idempotency_key: actionKey,
  })}`);
  assert.equal(operation.action_type, "fs.write");
  assert.deepEqual(JSON.parse(operation.target_json), { action_id: "action-upgrade", ...request });
  assert.equal(operation.state, "COMMITTED");
  assert.equal(
    (JSON.parse(operation.effect_evidence_json!) as { result_sha256: string }).result_sha256,
    sha256Canonical(result),
  );
  const artifactOperation = isolated.prepare(
    `SELECT action_type, target_json, state FROM continuity_operations
     WHERE mission_id=? AND idempotency_key=?`,
  ).get("mission-upgrade", artifactActionKey) as {
    action_type: string;
    target_json: string;
    state: string;
  };
  assert.equal(artifactOperation.action_type, "legacy.continuity.artifact.register");
  assert.deepEqual(JSON.parse(artifactOperation.target_json), {
    ...artifactRequest,
    action_id: "action-artifact-upgrade",
  });
  assert.equal(artifactOperation.state, "COMMITTED");
  const invalidArtifactOperation = isolated.prepare(
    `SELECT action_type, state, effect_evidence_json, reconciliation_result_json
     FROM continuity_operations WHERE mission_id=? AND idempotency_key=?`,
  ).get("mission-upgrade", invalidArtifactActionKey) as {
    action_type: string;
    state: string;
    effect_evidence_json: string | null;
    reconciliation_result_json: string;
  };
  assert.equal(invalidArtifactOperation.action_type, "legacy.continuity.artifact.register");
  assert.equal(invalidArtifactOperation.state, "COMMITTED");
  assert.notEqual(invalidArtifactOperation.effect_evidence_json, null);
  assert.equal(
    (JSON.parse(invalidArtifactOperation.reconciliation_result_json) as { decision: string }).decision,
    "LEGACY_TERMINAL_RECEIPT_PROVED",
  );
  assert.deepEqual(
    (isolated.prepare(
      `SELECT to_state FROM continuity_run_lifecycle_events
       WHERE run_id=? ORDER BY seq`,
    ).all("run-upgrade") as Array<{ to_state: string }>).map((row) => row.to_state),
    ["ACTIVE_READ_ONLY", "ACTIVE_WRITE"],
  );
});

test("migration recovery closure: identité legacy ambiguë reste quarantinée sans rétrograder terminal", () => {
  const isolated = new DatabaseSync(":memory:");
  isolated.exec("PRAGMA foreign_keys=ON");
  isolated.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    CREATE TABLE engine_runs (id TEXT PRIMARY KEY, project_id TEXT, status TEXT);
    CREATE TABLE tools_pending_confirm (
      id TEXT PRIMARY KEY, tool_id TEXT NOT NULL, status TEXT NOT NULL, args_json TEXT NOT NULL
    );
    CREATE TABLE memory_items (id TEXT PRIMARY KEY);
    CREATE TABLE audit_events (id TEXT PRIMARY KEY);
  `);
  applyContinuityMigrations(isolated);
  rollbackContinuityMigration(isolated, MODE_GATE_MIGRATION_ID, { allow_data_loss: false });
  rollbackContinuityMigration(isolated, RECOVERY_CLOSURE_MIGRATION_ID, { allow_data_loss: false });

  const projectId = "project-terminal-upgrade";
  const missionId = "mission-terminal-upgrade";
  const runId = "run-terminal-upgrade";
  const contractSha256 = "d".repeat(64);
  isolated.prepare("INSERT INTO projects (id) VALUES (?)").run(projectId);
  isolated.prepare("INSERT INTO engine_runs (id, project_id, status) VALUES (?, ?, ?)")
    .run(missionId, projectId, "running");
  seedIsolatedActiveContract(isolated, {
    contract_id: "contract-terminal-upgrade",
    mission_id: missionId,
    project_id: projectId,
    contract_sha256: contractSha256,
  });
  isolated.prepare(
    `INSERT INTO continuity_mission_runs
       (run_id, mission_id, provider, cli, provider_session_id, state, access_mode,
        fencing_token, worker_instance_id, worker_pid, worker_start_token,
        recovered_from_run_id, started_at, last_heartbeat_at, finished_at, interruption_reason)
     VALUES (?, ?, 'provider', 'cli', 'session-terminal-upgrade', 'COMPLETED', 'READ_ONLY', NULL,
             'worker-terminal-upgrade', 123, 'start-terminal-upgrade', NULL, ?, ?, ?, NULL)`,
  ).run(runId, missionId, FIXED_AT, FIXED_AT, FIXED_AT);
  isolated.prepare(
    `INSERT INTO continuity_checkpoint_heads
       (mission_id, current_checkpoint_id, head_generation, continuity_status, updated_at)
     VALUES (?, NULL, 0, 'COMPLETED', ?)`,
  ).run(missionId, FIXED_AT);
  const request = {
    tool_id: "fs.write",
    args: { path: "state.txt" },
    context: { user_id: "bibi-test", conversation_id: missionId },
  };
  const requestSha256 = sha256Canonical(request);
  const result = { ok: true, data: { effect_count: 1 } };
  const insertReceipt = isolated.prepare(
    `INSERT INTO continuity_action_receipts
       (mission_id, action_id, action_key, request_json, request_sha256,
        prepared_by_run_id, prepared_fencing_token, status, result_json,
        result_sha256, resolution_proof_json, prepared_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, 7, 'COMPLETED', ?, ?, '{}', ?, ?)`,
  );
  const actionKey = (actionId: string) => sha256Canonical({
    mission_id: missionId,
    contract_sha256: contractSha256,
    action_id: actionId,
    request_sha256: requestSha256,
  });
  for (const receipt of [
    { action_id: "action-valid", action_key: actionKey("action-valid"), request_sha256: requestSha256 },
    { action_id: "action-bad-request", action_key: actionKey("action-bad-request"), request_sha256: "0".repeat(64) },
    { action_id: "action-bad-key", action_key: "f".repeat(64), request_sha256: requestSha256 },
  ]) {
    insertReceipt.run(
      missionId,
      receipt.action_id,
      receipt.action_key,
      canonicalJson(request),
      receipt.request_sha256,
      runId,
      canonicalJson(result),
      sha256Canonical(result),
      FIXED_AT,
      FIXED_AT,
    );
  }
  isolated.prepare("UPDATE engine_runs SET status='done' WHERE id=?").run(missionId);

  applyContinuityMigrations(isolated);
  const operations = isolated.prepare(
    `SELECT json_extract(target_json, '$.action_id') AS action_id, state,
            committed_at, effect_evidence_json
     FROM continuity_operations WHERE mission_id=? ORDER BY action_id`,
  ).all(missionId) as unknown as Array<{
    action_id: string;
    state: string;
    committed_at: string | null;
    effect_evidence_json: string | null;
  }>;
  assert.deepEqual(operations.map((operation) => ({
    action_id: operation.action_id,
    state: operation.state,
  })), [
    { action_id: "action-bad-key", state: "QUARANTINED" },
    { action_id: "action-bad-request", state: "QUARANTINED" },
    { action_id: "action-valid", state: "COMMITTED" },
  ]);
  for (const operation of operations.filter((candidate) => candidate.state === "QUARANTINED")) {
    assert.equal(operation.committed_at, null);
    assert.equal(operation.effect_evidence_json, null);
  }
  assert.equal((isolated.prepare(
    "SELECT continuity_status FROM continuity_checkpoint_heads WHERE mission_id=?",
  ).get(missionId) as { continuity_status: string }).continuity_status, "COMPLETED");
  assert.equal((isolated.prepare(
    "SELECT status FROM engine_runs WHERE id=?",
  ).get(missionId) as { status: string }).status, "done");
});

test("migration recovery closure: l'attachement FI-07 exige la cible exacte d'un run interrompu", () => {
  const isolated = new DatabaseSync(":memory:");
  isolated.exec("PRAGMA foreign_keys=ON");
  isolated.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    CREATE TABLE engine_runs (id TEXT PRIMARY KEY, project_id TEXT, status TEXT);
    CREATE TABLE tools_pending_confirm (
      id TEXT PRIMARY KEY, tool_id TEXT NOT NULL, status TEXT NOT NULL, args_json TEXT NOT NULL
    );
    CREATE TABLE memory_items (id TEXT PRIMARY KEY);
    CREATE TABLE audit_events (id TEXT PRIMARY KEY);
  `);
  applyContinuityMigrations(isolated);
  isolated.prepare("INSERT INTO projects (id) VALUES ('project-fi07-sql')").run();
  isolated.prepare(
    "INSERT INTO engine_runs (id, project_id, status) VALUES ('mission-fi07-sql', 'project-fi07-sql', 'running')",
  ).run();

  const seedObservedArtifactOperation = (
    runId: string,
    suffix: string,
    options: {
      artifact_run_id?: string;
      origin_run_id?: string;
      top_level_logical_key?: string;
    } = {},
  ) => {
    const contentSha256 = suffix.repeat(64);
    const artifactSha256 = sha256Canonical({ fixture: "fi07-artifact", suffix });
    const record = {
      mission_id: "mission-fi07-sql",
      run_id: options.artifact_run_id ?? runId,
      idempotency_key: `artifact-key-${suffix}`,
      logical_key: `logical-${suffix}`,
      kind: "PROOF_INPUT",
      storage_kind: "CONTENT_ADDRESS",
      storage_ref: `artifacts/${suffix}${suffix}/${contentSha256}.bin`,
      media_type: "application/octet-stream",
      byte_size: 1,
      content_sha256: contentSha256,
      state: "VERIFIED",
      source_references: [],
      verification_references: [{ event_id: `event-fi07-${suffix}` }],
      created_at: FIXED_AT,
    };
    const artifactId = `artifact-${artifactSha256}`;
    isolated.prepare(
      `INSERT INTO continuity_mission_runs
         (run_id, mission_id, provider, cli, provider_session_id, state, access_mode,
          fencing_token, worker_instance_id, worker_pid, worker_start_token,
          recovered_from_run_id, started_at, last_heartbeat_at, finished_at, interruption_reason)
       VALUES (?, 'mission-fi07-sql', 'provider', 'cli', NULL, 'CREATED', 'READ_ONLY', NULL,
               ?, 123, ?, NULL, ?, ?, NULL, NULL)`,
    ).run(runId, `worker-${suffix}`, `start-${suffix}`, FIXED_AT, FIXED_AT);
    isolated.prepare(
      `INSERT INTO continuity_mission_leases
         (mission_id, fencing_token, lease_id, holder_run_id, expires_at_ms, acquired_at, renewed_at)
       VALUES ('mission-fi07-sql', 1, ?, ?, 9999999999999, ?, ?)
       ON CONFLICT(mission_id) DO UPDATE SET
         fencing_token=excluded.fencing_token, lease_id=excluded.lease_id,
         holder_run_id=excluded.holder_run_id, expires_at_ms=excluded.expires_at_ms,
         acquired_at=excluded.acquired_at, renewed_at=excluded.renewed_at`,
    ).run(`lease-${suffix}`, runId, FIXED_AT, FIXED_AT);
    isolated.prepare(
      "UPDATE continuity_mission_runs SET state='ACTIVE', access_mode='WRITE', fencing_token=1 WHERE run_id=?",
    ).run(runId);
    isolated.prepare(
      `INSERT INTO continuity_operations
         (operation_id, idempotency_key, project_id, mission_id, run_id, origin_run_id, action_class,
          action_type, target_json, precondition_hashes_json, lease_id, state,
          prepared_at, started_at, effect_evidence_json, reconciliation_result_json,
          committed_at, failure_reason)
       VALUES (?, ?, 'project-fi07-sql', 'mission-fi07-sql', ?, ?, 'RECONCILABLE',
               'continuity.artifact.register', ?, '{}', ?, 'EFFECT_OBSERVED',
               ?, ?, ?, NULL, NULL, NULL)`,
    ).run(
      `operation-fi07-${suffix}`,
      `operation-key-${suffix}`,
      runId,
      options.origin_run_id ?? runId,
      canonicalJson({
        artifact_id: artifactId,
        artifact_sha256: artifactSha256,
        logical_key: options.top_level_logical_key ?? record.logical_key,
        storage_ref: record.storage_ref,
        content_sha256: record.content_sha256,
        byte_size: record.byte_size,
        artifact: record,
      }),
      `lease-${suffix}`,
      FIXED_AT,
      FIXED_AT,
      canonicalJson({
        storage_ref: record.storage_ref,
        content_sha256: record.content_sha256,
        byte_size: record.byte_size,
      }),
    );
    return { artifactId, artifactSha256, record };
  };
  const insertArtifact = (input: ReturnType<typeof seedObservedArtifactOperation>["record"] & {
    artifact_id: string;
    artifact_sha256: string;
  }) => isolated.prepare(
    `INSERT INTO continuity_artifacts
       (artifact_id, mission_id, run_id, idempotency_key, logical_key, kind,
        storage_kind, storage_ref, media_type, byte_size, content_sha256, state,
        source_refs_json, verification_refs_json, artifact_sha256, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.artifact_id,
    input.mission_id,
    input.run_id,
    input.idempotency_key,
    input.logical_key,
    input.kind,
    input.storage_kind,
    input.storage_ref,
    input.media_type,
    input.byte_size,
    input.content_sha256,
    input.state,
    canonicalJson(input.source_references),
    canonicalJson(input.verification_references),
    input.artifact_sha256,
    input.created_at,
  );

  const interrupted = seedObservedArtifactOperation("run-fi07-interrupted", "a");
  isolated.prepare(
    `UPDATE continuity_mission_runs
     SET state='INTERRUPTED', access_mode='READ_ONLY', fencing_token=NULL,
         finished_at=?, interruption_reason='SIGKILL'
     WHERE run_id='run-fi07-interrupted'`,
  ).run(FIXED_AT);
  assert.throws(() => insertArtifact({
    ...interrupted.record,
    artifact_id: interrupted.artifactId,
    artifact_sha256: interrupted.artifactSha256,
    logical_key: "divergent-logical-key",
  }), /run non inscriptible rejects artifact/i);
  assert.doesNotThrow(() => insertArtifact({
    ...interrupted.record,
    artifact_id: interrupted.artifactId,
    artifact_sha256: interrupted.artifactSha256,
  }));

  isolated.exec("SAVEPOINT forged_origin");
  assert.throws(() => seedObservedArtifactOperation("run-fi07-forged-origin", "f", {
    origin_run_id: "run-fi07-interrupted",
  }), /operation origin must match initial run/i);
  isolated.exec("ROLLBACK TO forged_origin");
  isolated.exec("RELEASE forged_origin");

  const divergentTarget = seedObservedArtifactOperation("run-fi07-divergent-target", "e", {
    top_level_logical_key: "logical-top-level-divergent",
  });
  isolated.prepare(
    `UPDATE continuity_mission_runs
     SET state='INTERRUPTED', access_mode='READ_ONLY', fencing_token=NULL,
         finished_at=?, interruption_reason='SIGKILL'
     WHERE run_id='run-fi07-divergent-target'`,
  ).run(FIXED_AT);
  assert.throws(() => insertArtifact({
    ...divergentTarget.record,
    artifact_id: divergentTarget.artifactId,
    artifact_sha256: divergentTarget.artifactSha256,
  }), /run non inscriptible rejects artifact/i);

  const completed = seedObservedArtifactOperation("run-fi07-completed", "c");
  isolated.prepare(
    `UPDATE continuity_mission_runs
     SET state='COMPLETED', access_mode='READ_ONLY', fencing_token=NULL, finished_at=?
     WHERE run_id='run-fi07-completed'`,
  ).run(FIXED_AT);
  assert.throws(() => insertArtifact({
    ...completed.record,
    artifact_id: completed.artifactId,
    artifact_sha256: completed.artifactSha256,
  }), /run non inscriptible rejects artifact/i);

  isolated.prepare(
    `INSERT INTO continuity_mission_runs
       (run_id, mission_id, provider, cli, provider_session_id, state, access_mode,
        fencing_token, worker_instance_id, worker_pid, worker_start_token,
        recovered_from_run_id, started_at, last_heartbeat_at, finished_at, interruption_reason)
     VALUES ('run-fi07-sponsored-completed', 'mission-fi07-sql', 'provider', 'cli', NULL,
             'COMPLETED', 'READ_ONLY', NULL, 'worker-sponsored-completed', 123,
             'start-sponsored-completed', NULL, ?, ?, ?, NULL)`,
  ).run(FIXED_AT, FIXED_AT, FIXED_AT);
  const sponsored = seedObservedArtifactOperation("run-fi07-sponsor-writer", "1", {
    artifact_run_id: "run-fi07-sponsored-completed",
  });
  assert.throws(() => insertArtifact({
    ...sponsored.record,
    artifact_id: sponsored.artifactId,
    artifact_sha256: sponsored.artifactSha256,
  }), /run non inscriptible rejects artifact/i);
});

test("migration recovery closure: un run non inscriptible refuse toute nouvelle preuve SQL", () => {
  const isolated = new DatabaseSync(":memory:");
  isolated.exec("PRAGMA foreign_keys=ON");
  isolated.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    CREATE TABLE engine_runs (id TEXT PRIMARY KEY, project_id TEXT, status TEXT);
    CREATE TABLE tools_pending_confirm (
      id TEXT PRIMARY KEY, tool_id TEXT NOT NULL, status TEXT NOT NULL, args_json TEXT NOT NULL
    );
    CREATE TABLE memory_items (id TEXT PRIMARY KEY);
    CREATE TABLE audit_events (id TEXT PRIMARY KEY);
  `);
  applyContinuityMigrations(isolated);
  isolated.prepare("INSERT INTO projects (id) VALUES (?)").run("project-terminal-run");
  isolated.prepare("INSERT INTO engine_runs (id, project_id, status) VALUES (?, ?, 'running')")
    .run("mission-terminal-run", "project-terminal-run");
  seedIsolatedActiveContract(isolated, {
    contract_id: "contract-terminal-run",
    mission_id: "mission-terminal-run",
    project_id: "project-terminal-run",
    contract_sha256: "9".repeat(64),
  });
  isolated.prepare(
    `INSERT INTO continuity_mission_runs
       (run_id, mission_id, provider, cli, provider_session_id, state, access_mode,
        fencing_token, worker_instance_id, worker_pid, worker_start_token,
        recovered_from_run_id, started_at, last_heartbeat_at, finished_at, interruption_reason)
     VALUES ('run-interrupted', 'mission-terminal-run', 'provider', 'cli', 'session',
             'INTERRUPTED', 'READ_ONLY', NULL, 'worker', 123, 'start', NULL, ?, ?, ?, 'stopped')`,
  ).run(FIXED_AT, FIXED_AT, FIXED_AT);

  assert.throws(() => isolated.prepare(
    `INSERT INTO continuity_artifacts
       (artifact_id, mission_id, run_id, idempotency_key, logical_key, kind,
        storage_kind, storage_ref, media_type, byte_size, content_sha256, state,
        source_refs_json, verification_refs_json, artifact_sha256, created_at)
     VALUES ('artifact-terminal', 'mission-terminal-run', 'run-interrupted',
             'artifact-terminal-key', 'artifact-terminal-logical', 'PROOF_INPUT',
             'FILE', 'artifact.bin', 'application/octet-stream', 1, ?, 'CANDIDATE',
             '[]', '[]', ?, ?)`,
  ).run("a".repeat(64), "b".repeat(64), FIXED_AT), /run non inscriptible rejects artifact/i);
  assert.throws(() => isolated.prepare(
    `INSERT INTO continuity_checkpoints
       (checkpoint_id, mission_id, run_id, seq, previous_checkpoint_id,
        lease_id, fencing_token, capsule_id, capsule_sha256, source_event_cursor,
        status, storage_state, payload_json, checkpoint_sha256, blob_sha256,
        storage_relpath, idempotency_key, created_at, finalized_at, abandoned_reason)
     VALUES ('checkpoint-terminal', 'mission-terminal-run', 'run-interrupted', 1, NULL,
             'lease-terminal', 1, 'capsule-missing', ?, 0, 'DIRTY_RECOVERABLE',
             'PREPARING', '{}', ?, ?, 'checkpoint.json', ?, ?, NULL, NULL)`,
  ).run("c".repeat(64), "d".repeat(64), "e".repeat(64), "f".repeat(64), FIXED_AT),
  /run non inscriptible rejects checkpoint/i);
  assert.throws(() => isolated.prepare(
    `INSERT INTO continuity_test_runs
       (test_run_id, mission_id, run_id, contract_id, contract_sha256,
        acceptance_test_id, idempotency_key, command_argv_json, cwd_ref,
        input_manifest_sha256, ran, outcome, exit_code, signal, timed_out, isolated,
        duration_ms, stdout_truncated, stderr_truncated, output_artifact_id,
        source_event_id, test_run_sha256, started_at, finished_at)
     VALUES ('test-terminal', 'mission-terminal-run', 'run-interrupted',
             'contract-missing', ?, NULL, 'test-terminal-key', '["node"]', 'workspace_root',
             NULL, 0, 'NOT_RUN', NULL, NULL, 0, 1, NULL, 0, 0, NULL,
             'event-missing', ?, ?, NULL)`,
  ).run("1".repeat(64), "2".repeat(64), FIXED_AT), /run non inscriptible rejects test/i);
  assert.throws(() => isolated.prepare(
    `INSERT INTO continuity_action_receipts
       (mission_id, action_id, action_key, request_json, request_sha256,
        prepared_by_run_id, prepared_fencing_token, status, result_json,
        result_sha256, resolution_proof_json, prepared_at, finished_at)
     VALUES ('mission-terminal-run', 'action-terminal', ?, '{}', ?,
             'run-interrupted', 1, 'PREPARED', NULL, NULL, NULL, ?, NULL)`,
  ).run("3".repeat(64), sha256Canonical({}), FIXED_AT),
  /run non inscriptible rejects action receipt/i);
  assert.throws(() => isolated.prepare(
    `INSERT INTO continuity_operations
       (operation_id, idempotency_key, project_id, mission_id, run_id, origin_run_id, action_class,
        action_type, target_json, precondition_hashes_json, lease_id, state,
        prepared_at, started_at, effect_evidence_json, reconciliation_result_json,
        committed_at, failure_reason)
     VALUES ('operation-terminal', 'operation-terminal-key', 'project-terminal-run',
             'mission-terminal-run', 'run-interrupted', 'run-interrupted', 'NON_REPLAYABLE', 'fs.write',
             '{}', '{}', 'lease-terminal', 'PREPARED', ?, NULL, NULL, NULL, NULL, NULL)`,
  ).run(FIXED_AT), /run non inscriptible rejects operation/i);

  isolated.exec("SAVEPOINT terminal_run_reopen");
  try {
    assert.throws(() => isolated.prepare(
      "UPDATE continuity_mission_runs SET state='ACTIVE' WHERE run_id='run-interrupted'",
    ).run(), /terminal run is immutable/i);
  } finally {
    isolated.exec("ROLLBACK TO terminal_run_reopen");
    isolated.exec("RELEASE terminal_run_reopen");
  }
  isolated.prepare(
    `INSERT INTO continuity_checkpoint_heads
       (mission_id, current_checkpoint_id, head_generation, continuity_status, updated_at)
     VALUES ('mission-terminal-run', NULL, 0, 'RECOVERING', ?)`,
  ).run(FIXED_AT);
  assert.throws(
    () => isolated.prepare(
      "UPDATE engine_runs SET status='done' WHERE id='mission-terminal-run'",
    ).run(),
    /engine completion blocked by recovery/i,
  );
  assert.equal((isolated.prepare(
    "SELECT status FROM engine_runs WHERE id='mission-terminal-run'",
  ).get() as { status: string }).status, "running");
  isolated.prepare(
    `UPDATE continuity_checkpoint_heads SET continuity_status='ACTIVE', updated_at=?
     WHERE mission_id='mission-terminal-run'`,
  ).run(FIXED_AT);
  isolated.prepare("UPDATE engine_runs SET status='done' WHERE id='mission-terminal-run'").run();
  assert.throws(() => isolated.prepare(
    `UPDATE continuity_checkpoint_heads SET updated_at=?
     WHERE mission_id='mission-terminal-run'`,
  ).run(FIXED_AT), /checkpoint head conflicts with terminal engine/i);
});

test("migration rollback: dépendance runtime et données foundation refusent le down sans perte", () => {
  const isolated = new DatabaseSync(":memory:");
  isolated.exec("PRAGMA foreign_keys=ON");
  isolated.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    CREATE TABLE engine_runs (id TEXT PRIMARY KEY, project_id TEXT, status TEXT);
    CREATE TABLE tools_pending_confirm (
      id TEXT PRIMARY KEY, tool_id TEXT NOT NULL, status TEXT NOT NULL, args_json TEXT NOT NULL
    );
    CREATE TABLE memory_items (id TEXT PRIMARY KEY);
    CREATE TABLE audit_events (id TEXT PRIMARY KEY);
  `);
  applyContinuityMigrations(isolated);

  assert.throws(
    () => rollbackContinuityMigration(isolated, FOUNDATION_MIGRATION_ID, { allow_data_loss: false }),
    /migration dépendante.*runtime/,
  );
  assert.equal(
    (isolated.prepare("SELECT COUNT(*) AS count FROM continuity_schema_migrations").get() as { count: number }).count,
    4,
  );

  assert.throws(
    () => rollbackContinuityMigration(isolated, RECOVERY_CLOSURE_MIGRATION_ID, { allow_data_loss: false }),
    /migration dépendante.*continuity-mode-gate/,
  );
  rollbackContinuityMigration(isolated, MODE_GATE_MIGRATION_ID, { allow_data_loss: false });
  assert.throws(
    () => rollbackContinuityMigration(isolated, RUNTIME_MIGRATION_ID, { allow_data_loss: false }),
    /migration dépendante.*recovery-semantics-closure/,
  );
  rollbackContinuityMigration(isolated, RECOVERY_CLOSURE_MIGRATION_ID, { allow_data_loss: false });
  rollbackContinuityMigration(isolated, RUNTIME_MIGRATION_ID, { allow_data_loss: false });
  isolated.prepare("INSERT INTO projects (id) VALUES (?)").run("project-rollback");
  isolated.prepare("INSERT INTO engine_runs (id, project_id, status) VALUES (?, ?, ?)")
    .run("mission-rollback", "project-rollback", "created");
  isolated.prepare(
    `INSERT INTO continuity_contracts
       (contract_id, mission_id, project_id, version, objective, scope_json,
        out_of_scope_json, immutable_constraints_json, forbidden_actions_json,
        definition_of_done_json, acceptance_tests_json, budget_policy_json,
        human_approval_policy_json, status, contract_sha256, activated_at,
        activation_confirm_id, supersedes_contract_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "contract-rollback",
    "mission-rollback",
    "project-rollback",
    1,
    "rollback guard",
    "[]",
    "[]",
    "[]",
    "[]",
    "[]",
    "[]",
    "{}",
    "{}",
    "DRAFT",
    "0".repeat(64),
    null,
    null,
    null,
    FIXED_AT,
  );
  assert.throws(
    () => rollbackContinuityMigration(isolated, FOUNDATION_MIGRATION_ID, { allow_data_loss: false }),
    /données présentes dans continuity_contracts/,
  );
  assert.ok(isolated.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='continuity_contracts'",
  ).get());
  assert.equal(
    (isolated.prepare("SELECT COUNT(*) AS count FROM continuity_contracts").get() as { count: number }).count,
    1,
  );
  assert.ok(isolated.prepare(
    "SELECT 1 AS present FROM continuity_schema_migrations WHERE migration_id=?",
  ).get(FOUNDATION_MIGRATION_ID));
  assert.equal(isolated.isTransaction, false);
});

test("migration rollback: le down runtime restaure un trigger Contract autonome", () => {
  const isolated = new DatabaseSync(":memory:");
  isolated.exec("PRAGMA foreign_keys=ON");
  isolated.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    CREATE TABLE engine_runs (id TEXT PRIMARY KEY, project_id TEXT, status TEXT);
    CREATE TABLE tools_pending_confirm (
      id TEXT PRIMARY KEY, tool_id TEXT NOT NULL, status TEXT NOT NULL, args_json TEXT NOT NULL
    );
    CREATE TABLE memory_items (id TEXT PRIMARY KEY);
    CREATE TABLE audit_events (id TEXT PRIMARY KEY);
  `);
  applyContinuityMigrations(isolated);
  rollbackContinuityMigration(isolated, MODE_GATE_MIGRATION_ID, { allow_data_loss: false });
  rollbackContinuityMigration(isolated, RECOVERY_CLOSURE_MIGRATION_ID, { allow_data_loss: false });
  rollbackContinuityMigration(isolated, RUNTIME_MIGRATION_ID, { allow_data_loss: false });

  isolated.prepare("INSERT INTO projects (id) VALUES (?)").run("project-foundation-only");
  isolated.prepare("INSERT INTO engine_runs (id, project_id, status) VALUES (?, ?, ?)")
    .run("mission-foundation-only", "project-foundation-only", "created");
  const contractSha256 = "1".repeat(64);
  isolated.prepare(
    `INSERT INTO continuity_contracts
       (contract_id, mission_id, project_id, version, objective, scope_json,
        out_of_scope_json, immutable_constraints_json, forbidden_actions_json,
        definition_of_done_json, acceptance_tests_json, budget_policy_json,
        human_approval_policy_json, status, contract_sha256, activated_at,
        activation_confirm_id, supersedes_contract_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, NULL, NULL, NULL, ?)`,
  ).run(
    "contract-foundation-only",
    "mission-foundation-only",
    "project-foundation-only",
    1,
    "foundation remains usable after runtime rollback",
    "[]",
    "[]",
    "[]",
    "[]",
    "[]",
    "[]",
    "{}",
    "{}",
    contractSha256,
    FIXED_AT,
  );
  isolated.prepare(
    "INSERT INTO tools_pending_confirm (id, tool_id, status, args_json) VALUES (?, ?, 'used', ?)",
  ).run(
    "confirm-foundation-only",
    "continuity.contract.activate",
    canonicalJson({ args: { contract_id: "contract-foundation-only", contract_sha256: contractSha256 } }),
  );

  assert.doesNotThrow(() => isolated.prepare(
    `UPDATE continuity_contracts
     SET status='ACTIVE', activated_at=?, activation_confirm_id=?
     WHERE contract_id=?`,
  ).run(FIXED_AT, "confirm-foundation-only", "contract-foundation-only"));
  assert.equal(
    (isolated.prepare("SELECT status FROM continuity_contracts WHERE contract_id=?")
      .get("contract-foundation-only") as { status: string }).status,
    "ACTIVE",
  );
});

test("migration rollback: allow_data_loss supprime une chaîne de Capsules parent-enfant", () => {
  const isolated = new DatabaseSync(":memory:");
  isolated.exec("PRAGMA foreign_keys=ON");
  isolated.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    CREATE TABLE engine_runs (id TEXT PRIMARY KEY, project_id TEXT, status TEXT);
    CREATE TABLE tools_pending_confirm (
      id TEXT PRIMARY KEY, tool_id TEXT NOT NULL, status TEXT NOT NULL, args_json TEXT NOT NULL
    );
    CREATE TABLE memory_items (id TEXT PRIMARY KEY);
    CREATE TABLE audit_events (id TEXT PRIMARY KEY);
  `);
  applyContinuityMigrations(isolated);
  isolated.prepare("INSERT INTO projects (id) VALUES (?)").run("project-capsule-down");
  isolated.prepare("INSERT INTO engine_runs (id, project_id, status) VALUES (?, ?, ?)")
    .run("mission-capsule-down", "project-capsule-down", "created");
  isolated.prepare(
    `INSERT INTO continuity_contracts
       (contract_id, mission_id, project_id, version, objective, scope_json,
        out_of_scope_json, immutable_constraints_json, forbidden_actions_json,
        definition_of_done_json, acceptance_tests_json, budget_policy_json,
        human_approval_policy_json, status, contract_sha256, activated_at,
        activation_confirm_id, supersedes_contract_id, created_at)
     VALUES (?, ?, ?, 1, ?, '[]', '[]', '[]', '[]', '[]', '[]', '{}', '{}',
             'DRAFT', ?, NULL, NULL, NULL, ?)`,
  ).run(
    "contract-capsule-down",
    "mission-capsule-down",
    "project-capsule-down",
    "rollback capsule chain",
    "1".repeat(64),
    FIXED_AT,
  );
  const insertCapsule = isolated.prepare(
    `INSERT INTO continuity_capsules
       (capsule_id, mission_id, parent_capsule_id, contract_id, contract_sha256,
        source_event_cursor, payload_json, capsule_sha256, created_at)
     VALUES (?, ?, ?, ?, ?, 0, '{}', ?, ?)`,
  );
  insertCapsule.run(
    "capsule-root-down",
    "mission-capsule-down",
    null,
    "contract-capsule-down",
    "1".repeat(64),
    "2".repeat(64),
    FIXED_AT,
  );
  insertCapsule.run(
    "capsule-child-down",
    "mission-capsule-down",
    "capsule-root-down",
    "contract-capsule-down",
    "1".repeat(64),
    "3".repeat(64),
    FIXED_AT,
  );

  rollbackContinuityMigration(isolated, MODE_GATE_MIGRATION_ID, { allow_data_loss: false });
  rollbackContinuityMigration(isolated, RECOVERY_CLOSURE_MIGRATION_ID, { allow_data_loss: true });
  rollbackContinuityMigration(isolated, RUNTIME_MIGRATION_ID, { allow_data_loss: true });
  assert.doesNotThrow(() => {
    rollbackContinuityMigration(isolated, FOUNDATION_MIGRATION_ID, { allow_data_loss: true });
  });
  assert.equal(
    isolated.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='continuity_capsules'",
    ).get(),
    undefined,
  );
  assert.equal(isolated.prepare("PRAGMA foreign_key_check").all().length, 0);
  assert.equal(isolated.isTransaction, false);
});

test("migration rollback: allow_data_loss supprime une chaîne runtime auto-référente", () => {
  const isolated = new DatabaseSync(":memory:");
  isolated.exec("PRAGMA foreign_keys=ON");
  isolated.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY);
    CREATE TABLE engine_runs (id TEXT PRIMARY KEY, project_id TEXT, status TEXT);
    CREATE TABLE tools_pending_confirm (
      id TEXT PRIMARY KEY, tool_id TEXT NOT NULL, status TEXT NOT NULL, args_json TEXT NOT NULL
    );
    CREATE TABLE memory_items (id TEXT PRIMARY KEY);
    CREATE TABLE audit_events (id TEXT PRIMARY KEY);
  `);
  applyContinuityMigrations(isolated);
  isolated.prepare("INSERT INTO projects (id) VALUES (?)").run("project-runtime-down");
  isolated.prepare("INSERT INTO engine_runs (id, project_id, status) VALUES (?, ?, ?)")
    .run("mission-runtime-down", "project-runtime-down", "running");
  const insertRun = isolated.prepare(
    `INSERT INTO continuity_mission_runs
       (run_id, mission_id, provider, cli, provider_session_id, state, access_mode,
        fencing_token, worker_instance_id, worker_pid, worker_start_token,
        recovered_from_run_id, started_at, last_heartbeat_at, finished_at, interruption_reason)
     VALUES (?, ?, 'provider', 'cli', ?, ?, 'READ_ONLY', NULL, ?, 1, 'start', ?, ?, ?, ?, ?)`,
  );
  insertRun.run(
    "run-runtime-down-a",
    "mission-runtime-down",
    "session-runtime-down-a",
    "INTERRUPTED",
    "worker-runtime-down-a",
    null,
    FIXED_AT,
    FIXED_AT,
    FIXED_AT,
    "stopped",
  );
  insertRun.run(
    "run-runtime-down-b",
    "mission-runtime-down",
    "session-runtime-down-b",
    "AWAITING_GATE",
    "worker-runtime-down-b",
    "run-runtime-down-a",
    FIXED_AT,
    FIXED_AT,
    null,
    null,
  );

  rollbackContinuityMigration(isolated, MODE_GATE_MIGRATION_ID, { allow_data_loss: false });
  rollbackContinuityMigration(isolated, RECOVERY_CLOSURE_MIGRATION_ID, { allow_data_loss: true });
  assert.doesNotThrow(() => {
    rollbackContinuityMigration(isolated, RUNTIME_MIGRATION_ID, { allow_data_loss: true });
  });
  assert.equal(
    isolated.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='continuity_mission_runs'",
    ).get(),
    undefined,
  );
  assert.equal(isolated.prepare("PRAGMA foreign_key_check").all().length, 0);
  assert.equal(isolated.isTransaction, false);
});

test("Mission Contract: hash logique indépendant des IDs, timestamps, ordre objet et ordre des ensembles", () => {
  const { missionId, projectId } = makeMission();
  const a = contractInput(missionId, projectId);
  const b = contractInput(missionId, projectId, {
    contract_id: nextId("other-contract"),
    created_at: "2030-01-01T00:00:00.000Z",
    scope: [...a.scope].reverse(),
    out_of_scope: [...a.out_of_scope].reverse(),
    immutable_constraints: [...a.immutable_constraints].reverse(),
    forbidden_actions: [...a.forbidden_actions].reverse(),
    budget_policy: { max_cost_usd: 2, max_context_bytes: 200_000 },
  });
  assert.equal(computeContractSha256(a), computeContractSha256(b));
});

test("Mission Contract: activation exige une confirmation humaine HMAC liée et reste idempotente", () => {
  const { missionId, projectId } = makeMission();
  const draft = createMissionContractDraft(contractInput(missionId, projectId));
  assert.throws(
    () => activateMissionContract({ contract_id: draft.contract_id, confirm_id: "absent", user_id: "bibi-test" }),
    /confirmation humaine/,
  );
  const pending = requestMissionContractActivation({ contract_id: draft.contract_id, user_id: "bibi-test" });
  assert.throws(
    () => activateMissionContract({ contract_id: draft.contract_id, confirm_id: pending.id, user_id: "bibi-test" }),
    /non approuvée/,
  );
  assert.equal(decideConfirm(pending.id, "bibi-test", "approved").ok, true);
  assert.throws(
    () => activateMissionContract({ contract_id: draft.contract_id, confirm_id: pending.id, user_id: "other-user" }),
    /autre utilisateur/,
  );
  const active = activateMissionContract({
    contract_id: draft.contract_id,
    confirm_id: pending.id,
    user_id: "bibi-test",
  });
  assert.equal(active.status, "ACTIVE");
  assert.equal(getActiveMissionContract(missionId)?.contract_id, active.contract_id);
  assert.equal(
    activateMissionContract({ contract_id: draft.contract_id, confirm_id: pending.id, user_id: "bibi-test" }).contract_id,
    active.contract_id,
  );
});

test("Mission Contract: actif immuable et version suivante supersède sans perte de contrainte", () => {
  const { missionId, projectId } = makeMission();
  const first = activate(contractInput(missionId, projectId));

  assert.throws(
    () => db.prepare("UPDATE continuity_contracts SET objective=? WHERE contract_id=?").run("relâché", first.contract_id),
    /immutable/,
  );
  assert.throws(
    () => db.prepare("DELETE FROM continuity_contracts WHERE contract_id=?").run(first.contract_id),
    /immutable/,
  );

  const removed = contractInput(missionId, projectId, {
    version: 2,
    supersedes_contract_id: first.contract_id,
    immutable_constraints: ["no production write"],
  });
  assert.deepEqual(detectRemovedConstraints(first, removed), ["same provider and CLI"]);
  assert.throws(() => createMissionContractDraft(removed), /terme protégé.*supprimé/i);

  const next = contractInput(missionId, projectId, {
    version: 2,
    supersedes_contract_id: first.contract_id,
    immutable_constraints: [...first.immutable_constraints, "fresh comprehension gate"],
  });
  const second = activate(next);
  assert.equal(second.status, "ACTIVE");
  assert.equal(getActiveMissionContract(missionId)?.contract_id, second.contract_id);
  const oldStatus = db.prepare("SELECT status FROM continuity_contracts WHERE contract_id=?")
    .get(first.contract_id) as { status: string };
  assert.equal(oldStatus.status, "SUPERSEDED");
});

test("Mission Contract: DoD/test protégés et activation obligatoire ne peuvent être affaiblis", () => {
  const { missionId, projectId } = makeMission();
  const first = activate(contractInput(missionId, projectId));
  const weakened = contractInput(missionId, projectId, {
    version: 2,
    supersedes_contract_id: first.contract_id,
    definition_of_done: first.definition_of_done.map((item) =>
      item.criterion_id === "dod-proof" ? { ...item, required: false } : item),
    acceptance_tests: first.acceptance_tests.map((item) =>
      item.test_id === "test-build" ? { ...item, command: ["true"] } : item),
  });
  const protectedDiff = diffProtectedContractTerms(first, weakened);
  assert.deepEqual(protectedDiff.removed_or_weakened_criteria, ["dod-proof"]);
  assert.deepEqual(protectedDiff.removed_or_weakened_tests, ["test-build"]);
  assert.throws(() => createMissionContractDraft(weakened), /terme protégé/);
  const weakenedPolicy = contractInput(missionId, projectId, {
    version: 2,
    supersedes_contract_id: first.contract_id,
    human_approval_policy: { activation_required: true, completion_required: false },
  });
  assert.equal(diffProtectedContractTerms(first, weakenedPolicy).changed_human_approval_policy, true);
  assert.throws(() => createMissionContractDraft(weakenedPolicy), /human_approval_policy/);
  assert.throws(
    () => createMissionContractDraft(contractInput(missionId, projectId, {
      contract_id: nextId("contract"),
      human_approval_policy: { activation_required: false },
    })),
    /activation_required/,
  );
});

test("Mission Contract: completion refusée si DoD ou test obligatoire manque", () => {
  const { missionId, projectId } = makeMission();
  const contract = activate(contractInput(missionId, projectId));
  assert.throws(
    () => assertMissionContractComplete(contract.contract_id),
    /Mission Contract incomplet/,
  );
});

function capsuleInput(contract: ReturnType<typeof activate>): CapsuleCompileInput {
  const core = createMemoryItem({
    projectId: contract.project_id,
    kind: "fact",
    title: "Core approval",
    content: "Bibi approval required",
    sourceType: "manual",
    sourceId: "decision-core",
  });
  const memoryConfirmation = requestMemoryQualification({
    memory_id: core.id,
    tier: "CORE",
    source_references: [],
    user_id: "bibi-test",
  });
  assert.equal(decideConfirm(memoryConfirmation.id, "bibi-test", "approved").ok, true);
  qualifyMemoryForContinuity({
    memory_id: core.id,
    tier: "CORE",
    source_references: [],
    confirm_id: memoryConfirmation.id,
    user_id: "bibi-test",
  });
  const qualified = listQualifiedMemoryFacts(contract.project_id);

  const failureData = { mission_id: contract.mission_id, error: "Claude A unavailable" };
  const budgetData = { mission_id: contract.mission_id, context_bytes_remaining: 100_000 };
  const failureEvent = insertAuditEvent("continuity.failure.observed", "continuity", failureData);
  const budgetEvent = insertAuditEvent("continuity.budget.observed", "continuity", budgetData);

  const decideContext = (
    category: "active_decision" | "required_file" | "permission" | "next_safe_action",
    id: string,
    data: Record<string, string>,
  ) => {
    const confirmation = requestContextDecision({
      mission_id: contract.mission_id,
      project_id: contract.project_id,
      category,
      data,
      user_id: "bibi-test",
    });
    assert.equal(decideConfirm(confirmation.id, "bibi-test", "approved").ok, true);
    return { id, data, source_references: [{ decision_id: confirmation.id }] };
  };
  const activeDecision = decideContext("active_decision", "decision-1", { decision: "same CLI" });
  const requiredFileB = decideContext("required_file", "file-b", { path: "b.ts", sha256: "b".repeat(64) });
  const requiredFileA = decideContext("required_file", "file-a", { path: "a.ts", sha256: "a".repeat(64) });
  const permission = decideContext("permission", "permission-1", { mode: "lab-write-only" });
  const nextAction = decideContext("next_safe_action", "next-1", { action: "run isolated tests", scope: "continuity" });
  const cursor = (db.prepare("SELECT COALESCE(MAX(rowid), 0) AS cursor FROM audit_events").get() as { cursor: number }).cursor;
  return {
    project_id: contract.project_id,
    mission_id: contract.mission_id,
    contract,
    parent_capsule_id: null,
    resolved_failures: [],
    source_event_cursor: cursor,
    verified_state: [],
    memory_facts: qualified,
    active_decisions: [activeDecision],
    required_files: [requiredFileB, requiredFileA],
    artifact_manifest: [],
    current_diff_manifest: [],
    tests_executed: [],
    open_failures: [
      { id: "failure-1", data: failureData, source_references: [{ event_id: failureEvent.id }] },
    ],
    permissions: [permission],
    budget_state: {
      id: "budget-1",
      data: budgetData,
      source_references: [{ event_id: budgetEvent.id }],
    },
    next_safe_action: nextAction,
  };
}

test("Mission Capsule: même snapshot logique → octets et hash identiques malgré ordre d'insertion", () => {
  const { missionId, projectId } = makeMission();
  const contract = activate(contractInput(missionId, projectId));
  const a = capsuleInput(contract);
  const b: CapsuleCompileInput = {
    ...a,
    verified_state: [...a.verified_state].reverse(),
    memory_facts: [...a.memory_facts].reverse(),
    active_decisions: [...a.active_decisions].reverse(),
    required_files: [...a.required_files].reverse(),
    artifact_manifest: [...a.artifact_manifest].reverse(),
  };
  const first = compileMissionCapsule(a);
  const second = compileMissionCapsule(b);
  assert.equal(serializeMissionCapsule(first), serializeMissionCapsule(second));
  assert.equal(first.capsule_sha256, second.capsule_sha256);
  assert.equal(first.capsule_id, second.capsule_id);
  assert.equal(first.capsule_schema_version, 2);
  assert.equal(verifyMissionCapsule(first).ok, true);
  const cursor = db.prepare("SELECT ts FROM audit_events WHERE rowid=?").get(first.source_event_cursor) as { ts: string };
  assert.equal(first.created_at, cursor.ts);
  assert.equal(verifyMissionCapsule({ ...first, created_at: "2030-01-01T00:00:00.000Z" }).ok, false);
});

test("Mission Capsule: deux ordres physiques SQLite produisent les mêmes octets", () => {
  type WorkerOutput = {
    bytes: string;
    capsule_id: string;
    capsule_sha256: string;
    source_event_cursor: number;
    created_at: string;
    head: { id: string; event_hash: string; rowid: number; ts: string };
    physical_order: { decisions: string[]; memory_items: string[]; qualifications: string[] };
  };
  const root = mkdtempSync(join(tmpdir(), "boby-capsule-orders-"));
  const workerPath = fileURLToPath(new URL("./test_helpers/capsule-order-worker.ts", import.meta.url));
  const runWorker = (order: "forward" | "reverse"): WorkerOutput => {
    const child = spawnSync(
      process.execPath,
      ["--experimental-strip-types", workerPath, order],
      {
        encoding: "utf8",
        timeout: 30_000,
        env: {
          PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
          HOME: root,
          TMPDIR: root,
          NODE_ENV: "test",
          BOBY_DB_PATH: join(root, `${order}.sqlite`),
          BOBY_AUDIT_JSONL_PATH: join(root, `${order}.audit.jsonl`),
          BOBY_GATEWAY_KEY: "c".repeat(64),
        },
      },
    );
    assert.equal(child.signal, null, child.stderr);
    assert.equal(child.status, 0, child.stderr);
    let parsed: unknown;
    assert.doesNotThrow(() => { parsed = JSON.parse(child.stdout); }, child.stdout);
    assert.ok(parsed !== null && typeof parsed === "object" && !Array.isArray(parsed));
    const output = parsed as WorkerOutput;
    assert.equal(typeof output.bytes, "string");
    assert.match(output.capsule_id, /^capsule-[a-f0-9]{64}$/);
    assert.match(output.capsule_sha256, /^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(output.source_event_cursor));
    assert.equal(typeof output.created_at, "string");
    assert.ok(output.head !== null && typeof output.head === "object");
    assert.match(output.head.event_hash, /^[a-f0-9]{64}$/);
    for (const key of ["decisions", "memory_items", "qualifications"] as const) {
      assert.ok(Array.isArray(output.physical_order[key]));
      assert.ok(output.physical_order[key].every((id) => typeof id === "string"));
    }
    return output;
  };

  const first = runWorker("forward");
  const second = runWorker("reverse");
  for (const key of ["decisions", "memory_items", "qualifications"] as const) {
    assert.ok(first.physical_order[key].length > 0);
    assert.notDeepEqual(first.physical_order[key], second.physical_order[key]);
  }
  assert.deepEqual(first.physical_order.decisions, [...second.physical_order.decisions].reverse());
  assert.deepEqual(first.physical_order.memory_items, [...second.physical_order.memory_items].reverse());
  assert.deepEqual(first.physical_order.qualifications, [...second.physical_order.qualifications].reverse());
  assert.deepEqual(first.head, second.head);
  assert.equal(first.source_event_cursor, first.head.rowid);
  assert.equal(second.source_event_cursor, second.head.rowid);
  assert.equal(first.created_at, first.head.ts);
  assert.equal(second.created_at, second.head.ts);
  assert.equal(first.source_event_cursor, second.source_event_cursor);
  assert.equal(first.created_at, second.created_at);
  assert.equal(first.bytes, second.bytes);
  assert.equal(first.capsule_id, second.capsule_id);
  assert.equal(first.capsule_sha256, second.capsule_sha256);
  assert.equal(verifyMissionCapsule(JSON.parse(first.bytes)).ok, true);
  assert.equal(verifyMissionCapsule(JSON.parse(second.bytes)).ok, true);
  const capsule = JSON.parse(first.bytes) as {
    required_files: Array<{ id: string }>;
    verified_state: Array<{ id: string }>;
  };
  assert.deepEqual(capsule.required_files.map((record) => record.id), ["file-\u{10000}", "file-\uE000"]);
  assert.deepEqual(capsule.verified_state.map((record) => record.id), ["memory-\u{10000}", "memory-\uE000"]);
});

test("Mission Capsule: candidate/archive refusées, sources résolues, contrat actif/hash exact requis", () => {
  const { missionId, projectId } = makeMission();
  const contract = activate(contractInput(missionId, projectId));
  const input = capsuleInput(contract);
  const capsule = compileMissionCapsule(input);
  const serialized = serializeMissionCapsule(capsule);
  assert.match(serialized, /Bibi approval required/);
  assert.equal(capsule.tests_remaining.length, 2);

  assert.throws(
    () => compileMissionCapsule({
      ...input,
      memory_facts: [
        ...input.memory_facts,
        { memory_id: "mem-candidate", tier: "CANDIDATE", content: "Maybe true", source_references: [{ memory_id: "mem-candidate" }] },
      ],
    }),
    /CANDIDATE interdite/,
  );

  assert.throws(
    () => compileMissionCapsule({
      ...input,
      verified_state: [{ id: "unsourced", data: { claim: true }, source_references: [] }],
    }),
    /source canonique/,
  );
  assert.throws(
    () => compileMissionCapsule({
      ...input,
      verified_state: [{
        id: "fake-source",
        data: { mission_id: missionId, state: "fake" },
        source_references: [{ event_id: "event-inexistant" }],
      }],
    }),
    /interdite.*verified_state/,
  );
  assert.throws(
    () => compileMissionCapsule({ ...input, source_event_cursor: input.source_event_cursor + 1 }),
    /au-delà de la tête canonique/,
  );
  assert.throws(
    () => compileMissionCapsule({
      ...input,
      memory_facts: [{
        memory_id: "unqualified",
        tier: "VERIFIED",
        content: "claim",
        source_references: [{ memory_id: "unqualified" }],
      }],
    }),
    /non qualifiée/,
  );
  assert.throws(
    () => compileMissionCapsule({ ...input, contract: { ...contract, contract_sha256: "f".repeat(64) } }),
    /hash.*contrat/i,
  );
  assert.throws(
    () => compileMissionCapsule({ ...input, contract: { ...contract, status: "DRAFT" } }),
    /contrat actif/i,
  );
  const failedTestData = {
    run_id: missionId,
    command: "node --test",
    ok: false,
    isolated: true,
    attempt: 0,
  };
  const failedTest = insertAuditEvent("engine.verify", "engine", failedTestData);
  const cursorAfterFailure = (db.prepare("SELECT MAX(rowid) AS cursor FROM audit_events").get() as { cursor: number }).cursor;
  assert.doesNotThrow(() => compileMissionCapsule({
    ...input,
    source_event_cursor: cursorAfterFailure,
    open_failures: [
      ...input.open_failures,
      { id: "failed-test", data: failedTestData, source_references: [{ test_run_id: failedTest.id }] },
    ],
  }));
});

test("Context Compiler: budget ne retire jamais le mandatory et tie-break optionnel par id", () => {
  const { missionId, projectId } = makeMission();
  const contract = activate(contractInput(missionId, projectId));
  const input = capsuleInput(contract);
  const noOptional = compileMissionCapsule({
    ...input,
    required_files: [],
    artifact_manifest: [],
    current_diff_manifest: [],
  });
  const onlyA = compileMissionCapsule({
    ...input,
    required_files: [input.required_files.find((f) => f.id === "file-a")!],
    artifact_manifest: [],
    current_diff_manifest: [],
  });
  const oneFileBudget = Buffer.byteLength(serializeMissionCapsule(onlyA), "utf8");
  const selected = compileMissionCapsule(input, { max_bytes: oneFileBudget });
  assert.deepEqual(selected.required_files.map((f) => f.id), ["file-a"]);
  assert.equal(selected.mission_contract.contract_sha256, contract.contract_sha256);
  assert.deepEqual(selected.forbidden_actions, contract.forbidden_actions);
  assert.throws(
    () => compileMissionCapsule(input, {
      max_bytes: Buffer.byteLength(serializeMissionCapsule(noOptional), "utf8") - 1,
    }),
    /budget.*obligatoire/i,
  );
});

test("Mission Capsule: persistance immuable, hash vérifié et idempotente", () => {
  const { missionId, projectId } = makeMission();
  const contract = activate(contractInput(missionId, projectId));
  const input = capsuleInput(contract);
  const capsule = compileMissionCapsule(input);
  assert.deepEqual(saveMissionCapsule(capsule), { inserted: true });
  assert.deepEqual(saveMissionCapsule(capsule), { inserted: false });
  assert.equal(getMissionCapsule(capsule.capsule_id)?.capsule_sha256, capsule.capsule_sha256);
  assert.throws(
    () => compileMissionCapsule({
      ...input,
      parent_capsule_id: capsule.capsule_id,
      open_failures: [],
    }),
    /omission de failure sans résolution/,
  );
  assert.throws(
    () => saveMissionCapsule({ ...capsule, next_safe_action: { ...capsule.next_safe_action, data: { action: "deploy" } } }),
    /hash.*Capsule/i,
  );
  const {
    capsule_id: _capsuleId,
    capsule_sha256: _capsuleSha256,
    ...forgedLogical
  } = { ...capsule, forbidden_actions: [] };
  const forgedHash = sha256Canonical(forgedLogical as unknown as import("./canonical.ts").JsonValue);
  const forged = {
    capsule_id: `capsule-${forgedHash}`,
    ...forgedLogical,
    capsule_sha256: forgedHash,
  } as typeof capsule;
  assert.equal(verifyMissionCapsule(forged).ok, true, "auto-hash forgé valide isolément");
  assert.throws(() => saveMissionCapsule(forged), /actions interdites/);
  assert.throws(
    () => db.prepare("UPDATE continuity_capsules SET payload_json='{}' WHERE capsule_id=?").run(capsule.capsule_id),
    /immutable/,
  );
});

test("Mission Capsule: une mission garde une chaîne unique sans second root ni branche", () => {
  const { missionId, projectId } = makeMission();
  const contract = activate(contractInput(missionId, projectId));
  const input = capsuleInput(contract);
  const root = compileMissionCapsule(input);
  saveMissionCapsule(root);

  const nextInput = (remaining: number): CapsuleCompileInput => {
    const data = { mission_id: missionId, context_bytes_remaining: remaining };
    const event = insertAuditEvent("continuity.budget.observed", "continuity", data);
    const cursor = (db.prepare("SELECT MAX(rowid) AS cursor FROM audit_events").get() as { cursor: number }).cursor;
    return {
      ...input,
      source_event_cursor: cursor,
      budget_state: {
        id: "budget-1",
        data,
        source_references: [{ event_id: event.id }],
      },
    };
  };

  const secondRoot = compileMissionCapsule(nextInput(99_000));
  assert.throws(() => saveMissionCapsule(secondRoot), /collision d'identifiant/);

  const firstChild = compileMissionCapsule({
    ...nextInput(98_000),
    parent_capsule_id: root.capsule_id,
  });
  saveMissionCapsule(firstChild);
  assert.equal(isCapsuleAncestor(root.capsule_id, firstChild.capsule_id, missionId), true);
  assert.equal(isCapsuleAncestor(firstChild.capsule_id, root.capsule_id, missionId), false);
  assert.equal(isCapsuleAncestor(root.capsule_id, root.capsule_id, nextId("other-mission")), false);
  const secondChild = compileMissionCapsule({
    ...nextInput(97_000),
    parent_capsule_id: root.capsule_id,
  });
  assert.throws(() => saveMissionCapsule(secondChild), /collision d'identifiant/);
});

test("Mission Capsule: un contrat supersesseur actif prolonge la lineage et conserve les failures", () => {
  const { missionId, projectId } = makeMission();
  const firstContract = activate(contractInput(missionId, projectId));
  const firstInput = capsuleInput(firstContract);
  const firstCapsule = compileMissionCapsule(firstInput);
  saveMissionCapsule(firstCapsule);

  const secondContract = activate(contractInput(missionId, projectId, {
    version: 2,
    supersedes_contract_id: firstContract.contract_id,
    immutable_constraints: [...firstContract.immutable_constraints, "fresh comprehension gate"],
  }));
  const cursor = (db.prepare("SELECT MAX(rowid) AS cursor FROM audit_events").get() as { cursor: number }).cursor;
  const secondCapsule = compileMissionCapsule({
    ...firstInput,
    contract: secondContract,
    parent_capsule_id: firstCapsule.capsule_id,
    source_event_cursor: cursor,
    open_failures: firstCapsule.open_failures,
  });
  saveMissionCapsule(secondCapsule);

  assert.equal(getMissionCapsule(firstCapsule.capsule_id)?.contract_id, firstContract.contract_id);
  assert.equal(getMissionCapsule(secondCapsule.capsule_id)?.contract_id, secondContract.contract_id);
  assert.equal(secondCapsule.parent_capsule_id, firstCapsule.capsule_id);
  assert.deepEqual(secondCapsule.open_failures, firstCapsule.open_failures);
});
