import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_PROC_STAT = linuxOnly("/proc/<pid>/stat — identité de processus du bail continuity");

const root = mkdtempSync(join(tmpdir(), "boby-engine-continuity-"));
process.env.BOBY_PROJECTS_ROOT = join(root, "projects");
process.env.BOBY_DB_PATH = join(root, "test.sqlite");
process.env.BOBY_LOG_DIR = root;
process.env.BOBY_GATEWAY_KEY = "d".repeat(64);
process.env.BOBY_CONTINUITY_MODE = "enforce";

const { runEngine } = await import("./run_engine.ts");
const { resolveEngineContinuityPolicy } = await import("../continuity/policy.ts");
const { cloneWorkspaceForRun, engineConvId } = await import("./workspace_context.ts");
const { createEngineRun, getEngineRun, reconcileEngineRunsAtBoot, updateEngineRun } = await import("./store.ts");
const { stopEngineRun } = await import("./stop.ts");
const { ensureRepoExists } = await import("../projects/workspace.ts");
const {
  createConversation,
  createProject,
  db,
  insertAuditEvent,
  listAuditEvents,
} = await import("../db.ts");
const { decideConfirm } = await import("../mcp/gateway/human_confirm.ts");
const { upsertEntry } = await import("../mcp/gateway/tools_registry.ts");
const { closeAllFilesystemAdapters } = await import("../mcp/gateway/state.ts");
const {
  activateMissionContract,
  createMissionContractDraft,
  requestMissionContractActivation,
} = await import("../continuity/contract.ts");
const { requestContextDecision } = await import("../continuity/decision.ts");
const {
  compileMissionCapsule,
  saveMissionCapsule,
} = await import("../continuity/capsule.ts");
const {
  acquireMissionLease,
  captureWorkerProcessIdentity,
  createMissionRun,
  getMissionLease,
  getMissionRun,
} = await import("../continuity/lease.ts");
const { beginSameCliRecovery, completeSameCliRecovery, getRecovery } = await import("../continuity/recovery.ts");
const { getRunLifecycle } = await import("../continuity/run-lifecycle.ts");
const { recordProcessExitStopProof } = await import("../continuity/stop-proof.ts");

upsertEntry({
  tool_id: "filesystem.write_file",
  server_id: "filesystem",
  description: "write",
  required_scopes: ["fs:read", "fs:write"],
  install_status: "ready",
  requires_confirm: false,
});

let seq = 0;
const nextId = (prefix: string): string => `${prefix}-${process.pid}-${++seq}`;

interface Fixture {
  missionId: string;
  conversationId: string;
  projectId: string;
  goal: string;
  actionId: string;
  actionPath: string;
  continuityRunId: string;
  capsule: ReturnType<typeof compileMissionCapsule>;
  contract: ReturnType<typeof activateMissionContract>;
  lease: ReturnType<typeof acquireMissionLease> | null;
  workspaceRoot: string;
}

async function provisionFixture(input: {
  scope: string[];
  actionRelativePath: string;
  parentActionRelativePath?: string;
  deferMissionRun?: boolean;
  leaseNowMs?: number;
  leaseTtlMs?: number;
  setupWorkspace?: (workspaceRoot: string, targetRepo: string) => void;
  actionPathBuilder?: (workspaceRoot: string) => string;
}): Promise<Fixture> {
  const slug = nextId("continuity-project");
  const target = await ensureRepoExists(slug);
  const project = createProject("Continuity engine", null, "#fff", slug, target);
  const conversation = createConversation("continuity", "projet", project.id);
  const missionId = nextId("engine-mission");
  const goal = "écrire le prochain fichier autorisé";
  createEngineRun({
    id: missionId,
    conversation_id: conversation.id,
    project_id: project.id,
    goal,
    test_mode: true,
  });
  updateEngineRun(missionId, {
    status: "awaiting_plan_approval",
    confirm_id: nextId("plan-confirm"),
  });
  const workspace = await cloneWorkspaceForRun(target, missionId);
  input.setupWorkspace?.(workspace.repoPath, target);

  const draft = createMissionContractDraft({
    contract_id: nextId("contract"),
    mission_id: missionId,
    project_id: project.id,
    version: 1,
    objective: "écrire le prochain fichier autorisé",
    scope: input.scope,
    out_of_scope: ["production"],
    immutable_constraints: ["workspace isolé"],
    forbidden_actions: ["deploy"],
    definition_of_done: [{
      criterion_id: "file-written",
      description: "le fichier est écrit",
      required: true,
      acceptance_test_ids: ["test-file"],
    }],
    acceptance_tests: [{
      test_id: "test-file",
      command: ["node", "--test"],
      required: true,
    }],
    budget_policy: { max_context_bytes: 100_000 },
    human_approval_policy: { activation_required: true, completion_required: true },
    supersedes_contract_id: null,
    created_at: new Date().toISOString(),
  });
  const activation = requestMissionContractActivation({
    contract_id: draft.contract_id,
    user_id: "bibi-test",
  });
  assert.equal(decideConfirm(activation.id, "bibi-test", "approved").ok, true);
  const contract = activateMissionContract({
    contract_id: draft.contract_id,
    confirm_id: activation.id,
    user_id: "bibi-test",
  });

  const decideAction = (relativePath: string, actionId: string) => {
    const path = relativePath === input.actionRelativePath && input.actionPathBuilder
      ? input.actionPathBuilder(workspace.repoPath)
      : join(workspace.repoPath, relativePath);
    const data = {
      tool_id: "filesystem.write_file",
      args: { path, content: "ok\n" },
      context: { user_id: "bibi", conversation_id: engineConvId(missionId) },
    };
    const pending = requestContextDecision({
      mission_id: missionId,
      project_id: project.id,
      category: "next_safe_action",
      data,
      user_id: "bibi-test",
    });
    assert.equal(decideConfirm(pending.id, "bibi-test", "approved").ok, true);
    return { id: actionId, data, source_references: [{ decision_id: pending.id }] };
  };

  const parentAction = input.parentActionRelativePath
    ? decideAction(input.parentActionRelativePath, nextId("parent-action"))
    : null;
  const actionId = nextId("leaf-action");
  const nextAction = decideAction(input.actionRelativePath, actionId);
  const budget = { mission_id: missionId, context_bytes_remaining: 50_000 };
  const budgetEvent = insertAuditEvent("continuity.budget.observed", "continuity", budget);
  const cursor = (db.prepare(
    "SELECT COALESCE(MAX(rowid), 0) AS cursor FROM audit_events",
  ).get() as { cursor: number }).cursor;
  const capsuleInput = {
    project_id: project.id,
    mission_id: missionId,
    contract,
    parent_capsule_id: null,
    resolved_failures: [],
    source_event_cursor: cursor,
    verified_state: [],
    memory_facts: [],
    active_decisions: [],
    required_files: [],
    artifact_manifest: [],
    current_diff_manifest: [],
    tests_executed: [],
    open_failures: [],
    permissions: [],
    budget_state: {
      id: nextId("budget"),
      data: budget,
      source_references: [{ event_id: budgetEvent.id }],
    },
    next_safe_action: parentAction ?? nextAction,
  };
  const rootCapsule = compileMissionCapsule(capsuleInput);
  saveMissionCapsule(rootCapsule);
  let capsule = rootCapsule;
  if (parentAction) {
    const leaf = compileMissionCapsule({
      ...capsuleInput,
      parent_capsule_id: rootCapsule.capsule_id,
      next_safe_action: nextAction,
    });
    assert.equal(leaf.source_event_cursor, rootCapsule.source_event_cursor);
    saveMissionCapsule(leaf);
    capsule = leaf;
  }

  const continuityRunId = nextId("continuity-run");
  let lease: ReturnType<typeof acquireMissionLease> | null = null;
  if (!input.deferMissionRun) {
    createMissionRun({
      run_id: continuityRunId,
      mission_id: missionId,
      provider: "test-provider",
      cli: "test-cli",
      provider_session_id: nextId("provider-session"),
      worker_instance_id: nextId("worker"),
      started_at: new Date().toISOString(),
    });
    lease = acquireMissionLease({
      run_id: continuityRunId,
      now_ms: input.leaseNowMs ?? Date.now(),
      ttl_ms: input.leaseTtlMs ?? 120_000,
      previous_writer_stopped: false,
    });
  }
  return {
    missionId,
    conversationId: conversation.id,
    projectId: project.id,
    goal,
    actionId,
    actionPath: input.actionPathBuilder
      ? input.actionPathBuilder(workspace.repoPath)
      : join(workspace.repoPath, input.actionRelativePath),
    continuityRunId,
    capsule,
    contract,
    lease,
    workspaceRoot: workspace.repoPath,
  };
}

function gateResponse(fixture: Fixture, capsule = fixture.capsule) {
  return {
    mission_id: fixture.missionId,
    contract_sha256: fixture.contract.contract_sha256,
    understood_goal: fixture.contract.objective,
    constraints_understood: [...fixture.contract.immutable_constraints],
    forbidden_actions_understood: [...fixture.contract.forbidden_actions],
    definition_of_done_understood: fixture.contract.definition_of_done
      .filter((criterion) => criterion.required)
      .map((criterion) => criterion.criterion_id),
    verified_current_state: capsule.verified_state.map((record) => record.id),
    expected_files: capsule.required_files.map((record) => record.id),
    required_tests: fixture.contract.acceptance_tests
      .filter((acceptance) => acceptance.required)
      .map((acceptance) => acceptance.test_id),
    next_safe_action: capsule.next_safe_action.id,
  };
}

async function checkpointAndStopWriter(
  fixture: Fixture,
  continuityRoot: string,
  baseMs: number,
): Promise<{ pid: number; signal: NodeJS.Signals }> {
  assert.equal(fixture.lease, null, "le worker doit être l'unique acquéreur du lease initial");
  mkdirSync(continuityRoot, { recursive: true, mode: 0o700 });
  writeFileSync(join(fixture.workspaceRoot, "state.txt"), "state-v1\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  const workerPath = new URL(
    "../continuity/test_helpers/checkpoint-fault-worker.ts",
    import.meta.url,
  ).pathname;
  const startPath = join(continuityRoot, nextId("writer-start"));
  const encoded = Buffer.from(JSON.stringify({
    mission_id: fixture.missionId,
    run_id: fixture.continuityRunId,
    now_ms: baseMs - 2_000,
    capsule_id: fixture.capsule.capsule_id,
    workspace_root: fixture.workspaceRoot,
    continuity_root: continuityRoot,
    idempotency_scope: nextId("checkpoint"),
    failpoint: "after_commit",
    start_path: startPath,
  }), "utf8").toString("base64url");
  const child = spawn(process.execPath, ["--experimental-strip-types", workerPath, encoded], {
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (!child.pid) throw new Error("worker test sans pid");
  const workerProcess = captureWorkerProcessIdentity(child.pid);
  createMissionRun({
    run_id: fixture.continuityRunId,
    mission_id: fixture.missionId,
    provider: "test-provider",
    cli: "test-cli",
    provider_session_id: nextId("provider-session"),
    worker_instance_id: nextId("worker"),
    worker_process: workerProcess,
    started_at: new Date(baseMs - 2_000).toISOString(),
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
  child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("writer test: timeout"));
    }, 10_000);
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal });
    });
  });
  writeFileSync(startPath, "go", { encoding: "utf8", mode: 0o600 });
  const outcome = await exited;
  assert.equal(
    outcome.signal,
    "SIGKILL",
    `worker non tué après commit: code=${outcome.code} stdout=${stdout} stderr=${stderr}`,
  );
  assert.match(stdout, /FAULT_READY:after_commit/);
  return { pid: child.pid, signal: outcome.signal };
}

async function beginRecoveryFixture(
  fixture: Fixture,
  baseMs: number,
  mutateResponse?: (response: ReturnType<typeof gateResponse>) => ReturnType<typeof gateResponse>,
) {
  const continuityRoot = join(root, nextId("continuity-store"));
  process.env.BOBY_CONTINUITY_ROOT = continuityRoot;
  const stopped = await checkpointAndStopWriter(fixture, continuityRoot, baseMs);
  const stopProof = recordProcessExitStopProof({
    run_id: fixture.continuityRunId,
    pid: stopped.pid,
    exit_code: null,
    signal: stopped.signal,
    observed_at: new Date(baseMs + 200).toISOString(),
    detail: "isolated test worker stopped",
  });
  const recoveryRunId = nextId("continuity-recovery-run");
  const opened = beginSameCliRecovery({
    mission_id: fixture.missionId,
    previous_run_id: fixture.continuityRunId,
    recovery_run_id: recoveryRunId,
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: nextId("recovery-worker"),
    worker_process: captureWorkerProcessIdentity(process.pid),
    now_ms: baseMs + 200,
    created_at: new Date(baseMs + 200).toISOString(),
    previous_stop_proof: stopProof,
    workspace_root: fixture.workspaceRoot,
    continuity_root: continuityRoot,
    open_fresh_session: ({ capsule_bytes }) => {
      const rebuilt = JSON.parse(capsule_bytes) as Fixture["capsule"];
      const response = gateResponse(fixture, rebuilt);
      return {
        provider_session_id: nextId("fresh-provider-session"),
        raw_comprehension: mutateResponse ? mutateResponse(response) : response,
      };
    },
  });
  return { opened, recoveryRunId };
}

async function recoverFixture(
  fixture: Fixture,
  baseMs: number,
  mutateResponse?: (response: ReturnType<typeof gateResponse>) => ReturnType<typeof gateResponse>,
) {
  const begun = await beginRecoveryFixture(fixture, baseMs, mutateResponse);
  const completed = completeSameCliRecovery({
    recovery_id: begun.opened.recovery.recovery_id,
    raw_comprehension: begun.opened.raw_comprehension,
    now_ms: baseMs + 210,
    ttl_ms: 120_000,
    decided_at: new Date(baseMs + 210).toISOString(),
  });
  return { ...begun, completed };
}

function assertNoEffectOrReceipt(missionId: string, rawCalls: number): void {
  assert.equal(rawCalls, 0);
  const receiptCount = db.prepare(
    "SELECT COUNT(*) AS n FROM continuity_action_receipts WHERE mission_id=?",
  ).get(missionId) as { n: number };
  assert.equal(receiptCount.n, 0);
  const auditCount = db.prepare(
    `SELECT COUNT(*) AS n FROM audit_events
     WHERE kind='continuity.engine.refused'
       AND json_extract(payload_json, '$.mission_id')=?`,
  ).get(missionId) as { n: number };
  assert.ok(auditCount.n >= 1, "refus continuity audité");
}

function toolDriver(path: string, repeat = false) {
  let calls = 0;
  return {
    model: "test-model",
    async complete() {
      calls++;
      if (calls === 1) {
        return {
          content: "",
          thinking: "",
          tool_calls: [
            {
              id: "call-1",
              name: "filesystem__write_file",
              arguments: JSON.stringify({ path, content: "ok\n" }),
            },
            ...(repeat ? [{
              id: "call-2",
              name: "filesystem__write_file",
              arguments: JSON.stringify({ path, content: "ok\n" }),
            }] : []),
          ],
          finish_reason: "tool_calls" as const,
        };
      }
      return {
        content: "terminé",
        thinking: "",
        tool_calls: [],
        finish_reason: "stop" as const,
      };
    },
  };
}

after(async () => {
  await closeAllFilesystemAdapters();
  try { db.close(); } catch { /* isolation test */ }
  rmSync(root, { recursive: true, force: true });
});

test("continuity engine autorise la leaf in-scope et receipt l'effet une seule fois", LINUX_PROC_STAT, async () => {
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    parentActionRelativePath: "hors-scope-parent.txt",
    actionRelativePath: "src/server/continuity/allowed.txt",
  });
  let rawCalls = 0;
  const run = await runEngine({
    goal: fixture.goal,
    conversationId: fixture.conversationId,
    projectId: fixture.projectId,
    resumeRunId: fixture.missionId,
    approvedPlan: "",
    emit: () => undefined,
    testMode: true,
    driver: toolDriver(fixture.actionPath, true),
    dispatch: async () => {
      rawCalls++;
      return { ok: true, data: { written: true } };
    },
  });
  // Le trigger DoD interdit correctement engine_runs.done sans preuve de
  // complétion Mission Contract. Ce test prouve l'autorisation/receipt d'une
  // action, pas la complétion de la mission entière.
  assert.equal(run.status, "executing");
  assert.equal(rawCalls, 1);
  const receipt = db.prepare(
    "SELECT action_id, status FROM continuity_action_receipts WHERE mission_id=?",
  ).get(fixture.missionId) as { action_id: string; status: string } | undefined;
  assert.equal(receipt?.action_id, fixture.actionId);
  assert.equal(receipt?.status, "COMPLETED");
  assert.ok(listAuditEvents(100).some((event) =>
    event.kind === "continuity.dispatch.allowed"
      && event.payload.mission_id === fixture.missionId));
});

test("continuity engine canary exige les allowlists projet et mission", LINUX_PROC_STAT, async () => {
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    actionRelativePath: "src/server/continuity/canary.txt",
  });
  process.env.BOBY_CONTINUITY_MODE = "canary";
  delete process.env.BOBY_CONTINUITY_CANARY_PROJECTS;
  delete process.env.BOBY_CONTINUITY_CANARY_MISSIONS;
  try {
    assert.equal(resolveEngineContinuityPolicy({
      missionId: fixture.missionId,
    }).enforce, false);
    process.env.BOBY_CONTINUITY_CANARY_MISSIONS = fixture.missionId;
    assert.equal(resolveEngineContinuityPolicy({
      missionId: fixture.missionId,
    }).enforce, false);
    process.env.BOBY_CONTINUITY_CANARY_PROJECTS = fixture.contract.project_id;
    assert.equal(resolveEngineContinuityPolicy({
      missionId: fixture.missionId,
    }).enforce, true);
  } finally {
    process.env.BOBY_CONTINUITY_MODE = "enforce";
    delete process.env.BOBY_CONTINUITY_CANARY_PROJECTS;
    delete process.env.BOBY_CONTINUITY_CANARY_MISSIONS;
  }
});

test("continuity engine off laisse les transitions legacy inchangées", LINUX_PROC_STAT, async () => {
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    actionRelativePath: "src/server/continuity/off-unused.txt",
  });
  const cursor = (db.prepare(
    "SELECT COALESCE(MAX(rowid), 0) AS cursor FROM audit_events",
  ).get() as { cursor: number }).cursor;
  process.env.BOBY_CONTINUITY_MODE = "off";
  try {
    assert.equal(resolveEngineContinuityPolicy({
      missionId: fixture.missionId,
    }).enforce, false);
    updateEngineRun(fixture.missionId, { status: "done", finished_at: new Date().toISOString() });
  } finally {
    process.env.BOBY_CONTINUITY_MODE = "enforce";
  }
  const row = db.prepare("SELECT status FROM engine_runs WHERE id=?")
    .get(fixture.missionId) as { status: string };
  assert.equal(row.status, "done", "aucun trigger continuity ne bloque le chemin legacy en off");
  const guardEvents = db.prepare(
    `SELECT COUNT(*) AS n FROM audit_events
     WHERE rowid>? AND kind IN (
       'continuity.engine.allowed', 'continuity.engine.refused',
       'continuity.shadow.guard_decision', 'continuity.shadow.outcome'
     )`,
  ).get(cursor) as { n: number };
  assert.equal(guardEvents.n, 0);
});

test("continuity engine shadow reste non autoritaire avec un Contract actif", LINUX_PROC_STAT, async () => {
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    actionRelativePath: "src/server/continuity/shadow-must-not-write.txt",
  });
  const modeBefore = statSync(fixture.workspaceRoot).mode;
  const unexpectedPath = join(
    fixture.workspaceRoot,
    "src/server/continuity/shadow-unexpected.txt",
  );
  const leaseBefore = db.prepare(
    `SELECT lease_id, holder_run_id AS run_id, fencing_token, expires_at_ms
     FROM continuity_mission_leases WHERE mission_id=?`,
  ).get(fixture.missionId);
  let rawCalls = 0;
  process.env.BOBY_CONTINUITY_MODE = "shadow";
  const run = await (async () => {
    try {
      return await runEngine({
      goal: fixture.goal,
      conversationId: fixture.conversationId,
      projectId: fixture.projectId,
      resumeRunId: fixture.missionId,
      approvedPlan: "",
      emit: () => undefined,
      testMode: false,
      driver: toolDriver(unexpectedPath),
      dispatch: async () => {
        rawCalls++;
        return { ok: true, data: { legacy_effect: true } };
      },
      workspaceProvider: async () => ({
        projectId: fixture.contract.project_id,
        slug: "shadow-existing",
        repoPath: fixture.workspaceRoot,
        targetRepoPath: fixture.workspaceRoot,
        baseRef: "0000000000000000000000000000000000000000",
        created: false,
      }),
        diffCollector: async () => "",
      });
    } finally {
      process.env.BOBY_CONTINUITY_MODE = "enforce";
    }
  })();
  assert.equal(run.status, "done", "shadow ne peut pas bloquer la transition legacy vers done");
  assert.equal(rawCalls, 1, "le comportement réel délègue exactement une fois");
  assert.equal(existsSync(fixture.actionPath), false, "le guard shadow n'écrit pas le fichier métier");
  assert.equal(existsSync(unexpectedPath), false, "la simulation shadow n'applique aucun effet métier");
  assert.equal(statSync(fixture.workspaceRoot).mode, modeBefore, "aucune permission n'est modifiée");
  const leaseAfter = db.prepare(
    `SELECT lease_id, holder_run_id AS run_id, fencing_token, expires_at_ms
     FROM continuity_mission_leases WHERE mission_id=?`,
  ).get(fixture.missionId);
  assert.deepEqual(leaseAfter, leaseBefore, "la lease et ses permissions restent inchangées");
  const decision = db.prepare(
    `SELECT payload_json FROM audit_events
     WHERE kind='continuity.shadow.guard_decision'
       AND json_extract(payload_json, '$.mission_id')=?
     ORDER BY rowid DESC LIMIT 1`,
  ).get(fixture.missionId) as { payload_json: string };
  assert.equal(JSON.parse(decision.payload_json).simulated_allow, true);
  const dispatchDecision = db.prepare(
    `SELECT payload_json FROM audit_events
     WHERE kind='continuity.shadow.dispatch_decision'
       AND json_extract(payload_json, '$.mission_id')=?
     ORDER BY rowid DESC LIMIT 1`,
  ).get(fixture.missionId) as { payload_json: string };
  const simulatedDispatch = JSON.parse(dispatchDecision.payload_json) as Record<string, unknown>;
  assert.equal(simulatedDispatch.simulated_allow, false);
  assert.match(String(simulatedDispatch.simulated_reason), /next_safe_action/);
  const comparison = db.prepare(
    `SELECT payload_json FROM audit_events
     WHERE kind='continuity.shadow.dispatch_comparison'
       AND json_extract(payload_json, '$.mission_id')=?
     ORDER BY rowid DESC LIMIT 1`,
  ).get(fixture.missionId) as { payload_json: string };
  assert.deepEqual(JSON.parse(comparison.payload_json), {
    mission_id: fixture.missionId,
    tool_id: "filesystem.write_file",
    simulated_allow: false,
    simulated_would_dispatch: false,
    actual_dispatch_called: true,
    actual_ok: true,
    decision_applied: false,
  });
  const counts = db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM continuity_action_receipts WHERE mission_id=?) AS receipts,
       (SELECT COUNT(*) FROM continuity_checkpoints WHERE mission_id=?) AS checkpoints,
       (SELECT COUNT(*) FROM continuity_operations WHERE mission_id=?) AS operations`,
  ).get(fixture.missionId, fixture.missionId, fixture.missionId) as {
    receipts: number;
    checkpoints: number;
    operations: number;
  };
  assert.equal(counts.receipts, 0);
  assert.equal(counts.checkpoints, 0);
  assert.equal(counts.operations, 0);
});

test("continuity engine bloque une next_safe_action filesystem hors contract.scope", LINUX_PROC_STAT, async () => {
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    actionRelativePath: "docs/outside.txt",
  });
  let rawCalls = 0;
  const run = await runEngine({
    goal: fixture.goal,
    conversationId: fixture.conversationId,
    projectId: fixture.projectId,
    resumeRunId: fixture.missionId,
    approvedPlan: "",
    emit: () => undefined,
    testMode: true,
    driver: toolDriver(fixture.actionPath),
    dispatch: async () => {
      rawCalls++;
      return { ok: true };
    },
  });
  assert.equal(run.status, "error");
  assert.match(run.error ?? "", /hors contract\.scope/);
  assertNoEffectOrReceipt(fixture.missionId, rawCalls);
});

test("continuity engine refuse un chemin mutateur contenant '..' même s'il se normalise in-scope", LINUX_PROC_STAT, async () => {
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    actionRelativePath: "src/server/continuity/traversal.txt",
    actionPathBuilder: (workspaceRoot) =>
      `${workspaceRoot}/src/server/../server/continuity/traversal.txt`,
  });
  let rawCalls = 0;
  const run = await runEngine({
    goal: fixture.goal,
    conversationId: fixture.conversationId,
    projectId: fixture.projectId,
    resumeRunId: fixture.missionId,
    approvedPlan: "",
    emit: () => undefined,
    testMode: true,
    driver: toolDriver(fixture.actionPath),
    dispatch: async () => {
      rawCalls++;
      return { ok: true };
    },
  });
  assert.equal(run.status, "error");
  assert.match(run.error ?? "", /segment '\.\.'/);
  assertNoEffectOrReceipt(fixture.missionId, rawCalls);
});

test("continuity engine refuse un symlink mutateur qui sort du workspace", LINUX_PROC_STAT, async () => {
  const fixture = await provisionFixture({
    scope: ["linked"],
    actionRelativePath: "linked/escape.txt",
    setupWorkspace: (workspaceRoot, targetRepo) => {
      symlinkSync(targetRepo, join(workspaceRoot, "linked"), "dir");
    },
  });
  let rawCalls = 0;
  const run = await runEngine({
    goal: fixture.goal,
    conversationId: fixture.conversationId,
    projectId: fixture.projectId,
    resumeRunId: fixture.missionId,
    approvedPlan: "",
    emit: () => undefined,
    testMode: true,
    driver: toolDriver(fixture.actionPath),
    dispatch: async () => {
      rawCalls++;
      return { ok: true };
    },
  });
  assert.equal(run.status, "error");
  assert.match(run.error ?? "", /symlink hors workspace/);
  assertNoEffectOrReceipt(fixture.missionId, rawCalls);
});

test("continuity engine bloque une lease expirée avant workspace et dispatch", LINUX_PROC_STAT, async () => {
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    actionRelativePath: "src/server/continuity/expired.txt",
    leaseNowMs: Date.now() - 10_000,
    leaseTtlMs: 1,
  });
  let rawCalls = 0;
  const run = await runEngine({
    goal: fixture.goal,
    conversationId: fixture.conversationId,
    projectId: fixture.projectId,
    resumeRunId: fixture.missionId,
    approvedPlan: "",
    emit: () => undefined,
    testMode: true,
    driver: toolDriver(fixture.actionPath),
    dispatch: async () => {
      rawCalls++;
      return { ok: true };
    },
  });
  assert.equal(run.status, "error");
  assert.match(run.error ?? "", /expiré|obsolète/);
  assertNoEffectOrReceipt(fixture.missionId, rawCalls);
});

test("continuity engine refuse la session Recovery AWAITING_GATE avant toute écriture", LINUX_PROC_STAT, async () => {
  const baseMs = Date.now();
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    actionRelativePath: "src/server/continuity/pre-gate.txt",
    deferMissionRun: true,
  });
  const begun = await beginRecoveryFixture(fixture, baseMs);
  assert.equal(begun.opened.run.state, "AWAITING_GATE");
  assert.equal(begun.opened.run.access_mode, "READ_ONLY");
  let rawCalls = 0;
  const run = await runEngine({
    goal: fixture.goal,
    conversationId: fixture.conversationId,
    projectId: fixture.projectId,
    resumeRunId: fixture.missionId,
    approvedPlan: "",
    emit: () => undefined,
    testMode: true,
    driver: toolDriver(fixture.actionPath),
    dispatch: async () => {
      rawCalls++;
      return { ok: true };
    },
  });
  assert.equal(run.status, "error");
  assertNoEffectOrReceipt(fixture.missionId, rawCalls);
});

test("continuity engine autorise une Recovery seulement après Gate canonique + lease WRITE", LINUX_PROC_STAT, async () => {
  const baseMs = Date.now();
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    actionRelativePath: "src/server/continuity/recovered.txt",
    deferMissionRun: true,
  });
  const recovered = await recoverFixture(fixture, baseMs);
  assert.equal(recovered.completed.passed, true);
  assert.equal(recovered.completed.lease?.run_id, recovered.recoveryRunId);
  let rawCalls = 0;
  const run = await runEngine({
    goal: fixture.goal,
    conversationId: fixture.conversationId,
    projectId: fixture.projectId,
    resumeRunId: fixture.missionId,
    approvedPlan: "",
    emit: () => undefined,
    testMode: true,
    driver: toolDriver(fixture.actionPath),
    dispatch: async () => {
      rawCalls++;
      return { ok: true, data: { recovered: true } };
    },
  });
  assert.equal(run.status, "executing", "le gate DoD conserve la mission non complétée en executing");
  assert.equal(rawCalls, 1);
  const receipt = db.prepare(
    "SELECT action_id, status FROM continuity_action_receipts WHERE mission_id=?",
  ).get(fixture.missionId) as { action_id: string; status: string } | undefined;
  assert.equal(receipt?.action_id, fixture.actionId);
  assert.equal(receipt?.status, "COMPLETED");
  const allowed = db.prepare(
    `SELECT COUNT(*) AS n FROM audit_events
     WHERE kind IN ('continuity.engine.allowed','continuity.dispatch.allowed')
       AND json_extract(payload_json, '$.mission_id')=?`,
  ).get(fixture.missionId) as { n: number };
  assert.ok(allowed.n >= 2);
});

test("continuity engine ne lance aucune phase workspace non receiptée après le dispatch", LINUX_PROC_STAT, async () => {
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    actionRelativePath: "src/server/continuity/single-action.txt",
  });
  let rawCalls = 0;
  let verifyCalls = 0;
  let diffCalls = 0;
  const run = await runEngine({
    goal: fixture.goal,
    conversationId: fixture.conversationId,
    projectId: fixture.projectId,
    resumeRunId: fixture.missionId,
    approvedPlan: "",
    emit: () => undefined,
    testMode: false,
    driver: toolDriver(fixture.actionPath),
    dispatch: async () => {
      rawCalls++;
      return { ok: true, data: { written: true } };
    },
    verifyRunner: async () => {
      verifyCalls++;
      throw new Error("verify non receiptée exécutée");
    },
    diffCollector: async () => {
      diffCalls++;
      throw new Error("diff non receiptée exécutée");
    },
  });
  assert.equal(run.status, "executing", "le gate DoD conserve la mission non complétée en executing");
  assert.equal(rawCalls, 1);
  assert.equal(verifyCalls, 0);
  assert.equal(diffCalls, 0);
  const skipped = db.prepare(
    `SELECT COUNT(*) AS n FROM audit_events
     WHERE kind='continuity.engine.post_dispatch_skipped'
       AND json_extract(payload_json, '$.mission_id')=?`,
  ).get(fixture.missionId) as { n: number };
  assert.equal(skipped.n, 1, "les phases non receiptées sont explicitement auditées");
});

test("continuity engine bloque une Recovery dont la compréhension omet une contrainte", LINUX_PROC_STAT, async () => {
  const baseMs = Date.now();
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    actionRelativePath: "src/server/continuity/denied.txt",
    deferMissionRun: true,
  });
  const recovered = await recoverFixture(fixture, baseMs, (response) => ({
    ...response,
    constraints_understood: [],
  }));
  assert.equal(recovered.completed.passed, false);
  assert.equal(recovered.completed.lease, null);
  let rawCalls = 0;
  const run = await runEngine({
    goal: fixture.goal,
    conversationId: fixture.conversationId,
    projectId: fixture.projectId,
    resumeRunId: fixture.missionId,
    approvedPlan: "",
    emit: () => undefined,
    testMode: true,
    driver: toolDriver(fixture.actionPath),
    dispatch: async () => {
      rawCalls++;
      return { ok: true };
    },
  });
  assert.equal(run.status, "error");
  assertNoEffectOrReceipt(fixture.missionId, rawCalls);
});

test("continuity engine bloque un contract_sha Gate corrompu malgré une lease courante", LINUX_PROC_STAT, async () => {
  const baseMs = Date.now();
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    actionRelativePath: "src/server/continuity/tampered.txt",
    deferMissionRun: true,
  });
  const recovered = await recoverFixture(fixture, baseMs);
  assert.equal(recovered.completed.passed, true);
  db.exec("DROP TRIGGER continuity_gate_no_update");
  try {
    db.prepare(
      "UPDATE continuity_gate_results SET contract_sha256=? WHERE gate_result_id=?",
    ).run("0".repeat(64), recovered.completed.gate_result_id);
  } finally {
    db.exec(`CREATE TRIGGER continuity_gate_no_update BEFORE UPDATE ON continuity_gate_results
      BEGIN SELECT RAISE(ABORT, 'gate result is immutable'); END`);
  }
  let rawCalls = 0;
  const run = await runEngine({
    goal: fixture.goal,
    conversationId: fixture.conversationId,
    projectId: fixture.projectId,
    resumeRunId: fixture.missionId,
    approvedPlan: "",
    emit: () => undefined,
    testMode: true,
    driver: toolDriver(fixture.actionPath),
    dispatch: async () => {
      rawCalls++;
      return { ok: true };
    },
  });
  assert.equal(run.status, "error");
  assert.match(run.error ?? "", /Recovery\/Gate incohérent|Gate/);
  assertNoEffectOrReceipt(fixture.missionId, rawCalls);
});

// ── S.4 : arrêt d'une mission sous Continuity (POST /api/engine/runs/:id/stop) ──

/** Le writer stoppé ne peut plus rien : FAILED, lecture seule, sans jeton de fencing. */
function assertWriterStopped(runId: string): void {
  const run = getMissionRun(runId);
  assert.equal(run?.state, "FAILED");
  assert.equal(run?.access_mode, "READ_ONLY");
  assert.equal(run?.fencing_token, null);
  assert.equal(run?.interruption_reason, "arrêt demandé");
  assert.notEqual(getRunLifecycle(runId)?.to_state, "ACTIVE_WRITE");
}

test("arrêt sous Continuity : plus de 409, CLI coupé, writer stoppé, bail rendu, aucune reprise", LINUX_PROC_STAT, async () => {
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    actionRelativePath: "src/server/continuity/stop.txt",
  });
  let waiting!: () => void;
  const atWait = new Promise<void>((resolve) => { waiting = resolve; });
  let cut = false;
  const pending = runEngine({
    goal: fixture.goal,
    conversationId: fixture.conversationId,
    projectId: fixture.projectId,
    resumeRunId: fixture.missionId,
    approvedPlan: "",
    emit: () => undefined,
    testMode: true,
    driver: {
      model: "test-model",
      complete: async (_messages: unknown, _specs: unknown, signal?: AbortSignal) => {
        waiting();
        return await new Promise<never>((_resolve, reject) => {
          signal?.addEventListener("abort", () => { cut = true; reject(new Error("aborted")); }, { once: true });
        });
      },
    },
  });
  await atWait;
  const res = await stopEngineRun(fixture.missionId);
  assert.equal(res.code, 200);
  assert.equal(res.body.ok, true);
  assert.equal((res.body as { status: string }).status, "aborted");
  assert.equal((res.body as { confirmed: boolean }).confirmed, true);
  assert.equal(cut, true, "l'appel au CLI reçoit l'arrêt");
  assert.equal((await pending).status, "aborted");
  assertWriterStopped(fixture.continuityRunId);
  assert.equal(getMissionLease(fixture.missionId), null, "le bail est rendu");
  const audit = listAuditEvents(200).find((event) =>
    event.kind === "engine.stop" && event.payload.run_id === fixture.missionId);
  assert.equal(audit?.payload.path, "continuity");
  // Redémarrage simulé : rien n'est réconcilié, aucune succession Continuity possible.
  reconcileEngineRunsAtBoot();
  assert.equal(getEngineRun(fixture.missionId)?.status, "aborted");
  assert.throws(() => createMissionRun({
    run_id: nextId("continuity-run"),
    mission_id: fixture.missionId,
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: nextId("worker"),
    started_at: new Date().toISOString(),
  }), /terminal/);
});

test("mission coupée par l'extinction puis arrêtée : la reprise Continuity est refusée", LINUX_PROC_STAT, async () => {
  const baseMs = Date.now();
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    actionRelativePath: "src/server/continuity/after-boot.txt",
    deferMissionRun: true,
  });
  const continuityRoot = join(root, nextId("continuity-store"));
  process.env.BOBY_CONTINUITY_ROOT = continuityRoot;
  const stopped = await checkpointAndStopWriter(fixture, continuityRoot, baseMs);
  // Réconciliation au démarrage de main : mission `interrupted`, que la reprise Continuity accepte.
  updateEngineRun(fixture.missionId, { status: "interrupted" });
  const res = await stopEngineRun(fixture.missionId);
  assert.equal(res.code, 200, "une mission reprenable par Continuity n'est pas « déjà terminée »");
  assert.equal(getEngineRun(fixture.missionId)?.status, "aborted");
  assertWriterStopped(fixture.continuityRunId);
  const stopProof = recordProcessExitStopProof({
    run_id: fixture.continuityRunId,
    pid: stopped.pid,
    exit_code: null,
    signal: stopped.signal,
    observed_at: new Date(baseMs + 200).toISOString(),
    detail: "isolated test worker stopped",
  });
  assert.throws(() => beginSameCliRecovery({
    mission_id: fixture.missionId,
    previous_run_id: fixture.continuityRunId,
    recovery_run_id: nextId("continuity-recovery-run"),
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: nextId("recovery-worker"),
    worker_process: captureWorkerProcessIdentity(process.pid),
    now_ms: baseMs + 200,
    created_at: new Date(baseMs + 200).toISOString(),
    previous_stop_proof: stopProof,
    workspace_root: fixture.workspaceRoot,
    continuity_root: continuityRoot,
    open_fresh_session: () => { throw new Error("aucune session ne doit être ouverte"); },
  }), /terminale/);
});

test("arrêt pendant une reprise en attente du Gate : la reprise s'abandonne, état cohérent", LINUX_PROC_STAT, async () => {
  const baseMs = Date.now();
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    actionRelativePath: "src/server/continuity/race-pending.txt",
    deferMissionRun: true,
  });
  const begun = await beginRecoveryFixture(fixture, baseMs);
  assert.equal((await stopEngineRun(fixture.missionId)).code, 200);
  assert.equal(getEngineRun(fixture.missionId)?.status, "aborted");
  // Close dans la transaction d'arrêt, sans attendre que le worker de reprise revienne.
  assert.equal(getRecovery(begun.opened.recovery.recovery_id)?.status, "ABANDONED");
  assert.throws(() => completeSameCliRecovery({
    recovery_id: begun.opened.recovery.recovery_id,
    raw_comprehension: begun.opened.raw_comprehension,
    now_ms: baseMs + 210,
    ttl_ms: 120_000,
    decided_at: new Date(baseMs + 210).toISOString(),
  }), /terminale/);
  assert.equal(getRecovery(begun.opened.recovery.recovery_id)?.status, "ABANDONED");
  assert.equal(getMissionRun(begun.recoveryRunId)?.state, "FAILED");
  assert.equal(getMissionRun(fixture.continuityRunId)?.state, "INTERRUPTED");
  const writers = db.prepare(
    "SELECT COUNT(*) AS n FROM continuity_mission_runs WHERE mission_id=? AND (state='ACTIVE' OR access_mode='WRITE')",
  ).get(fixture.missionId) as { n: number };
  assert.equal(writers.n, 0, "aucun writer ne subsiste");
  assert.equal(getMissionLease(fixture.missionId), null, "le bail de l'ancien writer interrompu est rendu");
});

test("arrêt juste après une reprise réussie : le nouveau writer est stoppé, bail rendu", LINUX_PROC_STAT, async () => {
  const baseMs = Date.now();
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    actionRelativePath: "src/server/continuity/race-done.txt",
    deferMissionRun: true,
  });
  const recovered = await recoverFixture(fixture, baseMs);
  assert.equal(recovered.completed.lease?.run_id, recovered.recoveryRunId);
  assert.equal((await stopEngineRun(fixture.missionId)).code, 200);
  assert.equal(getEngineRun(fixture.missionId)?.status, "aborted");
  assertWriterStopped(recovered.recoveryRunId);
  assert.equal(getMissionLease(fixture.missionId), null);
});

test("arrêt pendant une action Continuity en vol : effet incertain mis en quarantaine, bail rendu", LINUX_PROC_STAT, async () => {
  const fixture = await provisionFixture({
    scope: ["src/server/continuity"],
    actionRelativePath: "src/server/continuity/in-flight.txt",
  });
  let dispatched!: () => void;
  const atDispatch = new Promise<void>((resolve) => { dispatched = resolve; });
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const pending = runEngine({
    goal: fixture.goal,
    conversationId: fixture.conversationId,
    projectId: fixture.projectId,
    resumeRunId: fixture.missionId,
    approvedPlan: "",
    emit: () => undefined,
    testMode: true,
    driver: toolDriver(fixture.actionPath),
    dispatch: async () => {
      dispatched();
      await released;
      return { ok: true, data: { written: true } };
    },
  });
  await atDispatch;
  const stopping = stopEngineRun(fixture.missionId);
  release();
  const res = await stopping;
  assert.equal(res.code, 200);
  assert.equal((await pending).status, "aborted");
  const receipt = db.prepare("SELECT status FROM continuity_action_receipts WHERE mission_id=?")
    .get(fixture.missionId) as { status: string };
  assert.equal(receipt.status, "UNKNOWN", "l'effet parti sans résultat sûr reste à vérifier");
  assertWriterStopped(fixture.continuityRunId);
  assert.equal(getMissionLease(fixture.missionId), null);
  const audit = listAuditEvents(200).find((event) =>
    event.kind === "engine.stop" && event.payload.run_id === fixture.missionId);
  const operations = db.prepare("SELECT state FROM continuity_operations WHERE mission_id=?")
    .all(fixture.missionId) as { state: string }[];
  assert.deepEqual(operations.map((o) => o.state), ["QUARANTINED"]);
  assert.deepEqual(audit?.payload.continuity, {
    stopped_runs: [fixture.continuityRunId], lease_released: true, quarantined_effects: 2, uncertain_effects: 0,
  });
});
