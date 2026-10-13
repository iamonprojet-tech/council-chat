import "../../test_helpers/force_test_db.ts";

// PR74 — Tests unitaires gateway.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { db, insertAuditEvent } from "../../db.ts";
import { createEngineRun } from "../../engine/store.ts";
import {
  compileMissionCapsule,
  saveMissionCapsule,
} from "../../continuity/capsule.ts";
import {
  completeMissionAction,
  failMissionAction,
  getActionReceipt,
  markMissionActionUnknown,
  prepareMissionAction,
} from "../../continuity/action-receipt.ts";
import { canonicalJson, sha256Canonical, type JsonValue } from "../../continuity/canonical.ts";
import {
  activateMissionContract,
  createMissionContractDraft,
  requestMissionContractActivation,
} from "../../continuity/contract.ts";
import { requestContextDecision } from "../../continuity/decision.ts";
import {
  createReceiptGuardedMissionDispatch,
  previewReceiptGuardedMissionDispatch,
} from "../../continuity/dispatch-guard.ts";
import {
  acquireMissionLease,
  createMissionRun,
  getMissionLease,
} from "../../continuity/lease.ts";
import {
  getOperation,
  prepareOperation,
  rejectOperation,
  startOperation,
} from "../../continuity/operation-journal.ts";
import { CONTINUITY_IDENTITY_MISMATCH } from "../../continuity/policy.ts";
import { dispatchToServer } from "../../workflows/dispatch.ts";
import { storeCredential } from "./credentials.ts";
import {
  createPendingConfirm,
  decideConfirm,
  getPendingConfirm,
  listPendingForUser,
} from "./human_confirm.ts";
import { _resetRateLimitForTest, checkRateLimit } from "./policy.ts";
import { registerToolsV2Routes } from "./routes_v2.ts";
import { markVerified } from "./service_honesty.ts";
import { upsertEntry } from "./tools_registry.ts";
import {
  callTool,
  getAdapter,
  getServerStatus,
  listKnownServers,
  setServerStateForConv,
} from "./gateway.ts";
import { linuxOnly } from "../../test_helpers/linux_only.ts";
const LINUX_PROC_STAT = linuxOnly("/proc/<pid>/stat — identité de processus du bail continuity");

const CONV = "test-conv-gateway-" + Math.random().toString(36).slice(2, 8);
let continuitySequence = 0;
process.env.BOBY_CONTINUITY_MODE = "off";

function provisionReceiptMission(
  args: Record<string, unknown>,
  toolId = "tavily.search",
  userId = "bibi-test",
) {
  const suffix = `${process.pid}-${++continuitySequence}`;
  const missionId = `gateway-receipt-mission-${suffix}`;
  const projectId = `gateway-receipt-project-${suffix}`;
  const conversationId = `engine:${missionId}`;
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  db.prepare(
    "INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
  ).run(projectId, "Gateway receipt proof", now, now);
  createEngineRun({
    id: missionId,
    conversation_id: `source-${suffix}`,
    project_id: projectId,
    goal: "prouver le chokepoint gateway receipté",
    test_mode: true,
  });
  const draft = createMissionContractDraft({
    contract_id: `gateway-contract-${suffix}`,
    mission_id: missionId,
    project_id: projectId,
    version: 1,
    objective: "prouver le chokepoint gateway receipté",
    scope: ["gateway-test"],
    out_of_scope: ["production"],
    immutable_constraints: ["une action receiptée"],
    forbidden_actions: ["deploy"],
    definition_of_done: [{
      criterion_id: "gateway-effect-once",
      description: "un seul effet gateway",
      required: true,
      acceptance_test_ids: ["gateway-test"],
    }],
    acceptance_tests: [{
      test_id: "gateway-test",
      command: ["node", "--test"],
      required: true,
    }],
    budget_policy: { max_context_bytes: 10_000 },
    human_approval_policy: { activation_required: true },
    supersedes_contract_id: null,
    created_at: now,
  });
  const activation = requestMissionContractActivation({
    contract_id: draft.contract_id,
    user_id: userId,
  });
  assert.equal(decideConfirm(activation.id, userId, "approved").ok, true);
  const contract = activateMissionContract({
    contract_id: draft.contract_id,
    confirm_id: activation.id,
    user_id: userId,
  });
  const actionId = `gateway-action-${suffix}`;
  const actionData = {
    tool_id: toolId,
    args: args as unknown as JsonValue,
    context: { user_id: userId, conversation_id: conversationId },
  };
  const actionDecision = requestContextDecision({
    mission_id: missionId,
    project_id: projectId,
    category: "next_safe_action",
    data: actionData,
    user_id: userId,
  });
  assert.equal(decideConfirm(actionDecision.id, userId, "approved").ok, true);
  const budgetData = { mission_id: missionId, context_bytes_remaining: 5_000 };
  const budgetSource = insertAuditEvent("continuity.budget.observed", "continuity", budgetData);
  const cursor = (db.prepare(
    "SELECT COALESCE(MAX(rowid), 0) AS cursor FROM audit_events",
  ).get() as { cursor: number }).cursor;
  const capsule = compileMissionCapsule({
    project_id: projectId,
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
      id: `gateway-budget-${suffix}`,
      data: budgetData,
      source_references: [{ event_id: budgetSource.id }],
    },
    next_safe_action: {
      id: actionId,
      data: actionData,
      source_references: [{ decision_id: actionDecision.id }],
    },
  });
  saveMissionCapsule(capsule);
  const runId = `gateway-run-${suffix}`;
  createMissionRun({
    run_id: runId,
    mission_id: missionId,
    provider: "gateway-test-provider",
    cli: "gateway-test-cli",
    provider_session_id: `gateway-session-${suffix}`,
    worker_instance_id: `gateway-worker-${suffix}`,
    started_at: now,
  });
  acquireMissionLease({
    run_id: runId,
    now_ms: nowMs,
    ttl_ms: 60_000,
    previous_writer_stopped: false,
  });
  return { actionId, conversationId, missionId, nowMs, projectId, runId };
}

type ReceiptMissionFixture = ReturnType<typeof provisionReceiptMission>;

function preparePreviewOperation(
  fixture: ReceiptMissionFixture,
  toolId: string,
  args: Record<string, JsonValue>,
  withReceipt: boolean,
  projectId = fixture.projectId,
  capabilities?: Parameters<typeof prepareOperation>[0]["capabilities"],
) {
  const lease = getMissionLease(fixture.missionId);
  assert.ok(lease);
  const context = { user_id: "bibi-test", conversation_id: fixture.conversationId };
  const request: Record<string, JsonValue> = { tool_id: toolId, args, context };
  const requestSha256 = sha256Canonical(request);
  const contract = db.prepare(
    "SELECT contract_sha256 FROM continuity_contracts WHERE mission_id=? AND status='ACTIVE'",
  ).get(fixture.missionId) as { contract_sha256: string };
  const operationKey = sha256Canonical({
    mission_id: fixture.missionId,
    contract_sha256: contract.contract_sha256,
    action_id: fixture.actionId,
    request_sha256: requestSha256,
  });
  const operation = prepareOperation({
    project_id: projectId,
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    lease,
    idempotency_key: operationKey,
    action_type: toolId,
    target: { action_id: fixture.actionId, ...request },
    precondition_hashes: {
      contract_sha256: contract.contract_sha256,
      request_sha256: requestSha256,
    },
    now_ms: fixture.nowMs + 1,
    prepared_at: new Date(fixture.nowMs + 1).toISOString(),
    capabilities,
  }).operation;
  if (withReceipt) {
    prepareMissionAction({
      lease,
      now_ms: fixture.nowMs + 1,
      action_id: fixture.actionId,
      request,
      prepared_at: new Date(fixture.nowMs + 1).toISOString(),
    });
  }
  return { context, lease, operation, request };
}

test("gateway: listKnownServers inclut tavily (PR74)", () => {
  const servers = listKnownServers();
  assert.ok(servers.includes("tavily"));
});

test("shadow preview: le receipt guard est évalué sans aucune écriture", LINUX_PROC_STAT, () => {
  const args = { query: "shadow receipt preview" };
  const fixture = provisionReceiptMission(args);
  const context = { user_id: "bibi-test", conversation_id: fixture.conversationId };
  const countRows = () => db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM continuity_action_receipts WHERE mission_id=?) AS receipts,
       (SELECT COUNT(*) FROM continuity_operations WHERE mission_id=?) AS operations`,
  ).get(fixture.missionId, fixture.missionId) as { receipts: number; operations: number };
  assert.deepEqual({ ...countRows() }, { receipts: 0, operations: 0 });
  const fresh = previewReceiptGuardedMissionDispatch({
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    tool_id: "tavily.search",
    args,
    context,
    clock: () => fixture.nowMs + 1,
  });
  assert.deepEqual(fresh, {
    allow: true,
    reason: "fresh receipt would be prepared",
    action_id: fixture.actionId,
    would_dispatch: true,
  });
  assert.deepEqual({ ...countRows() }, { receipts: 0, operations: 0 });
  const lease = getMissionLease(fixture.missionId);
  assert.ok(lease);
  prepareMissionAction({
    lease,
    now_ms: fixture.nowMs + 2,
    action_id: fixture.actionId,
    request: { tool_id: "tavily.search", args, context },
    prepared_at: new Date(fixture.nowMs + 2).toISOString(),
  });
  const beforeDenied = { ...countRows() };
  const denied = previewReceiptGuardedMissionDispatch({
    mission_id: fixture.missionId,
    run_id: fixture.runId,
    tool_id: "tavily.search",
    args,
    context,
    clock: () => fixture.nowMs + 3,
  });
  assert.equal(denied.allow, false);
  assert.match(denied.reason, /receipt pending/);
  assert.deepEqual({ ...countRows() }, beforeDenied);
});

test("shadow preview: un retry REJECTED sûr est autorisé sans mutation", LINUX_PROC_STAT, () => {
  for (const decision of [
    "NO_EFFECT_STARTED",
    "AUTO_REPLAY_ALLOWED",
    "EFFECT_ABSENT_RETRY_SAFE",
  ]) {
    const args = { query: `shadow retry ${decision}` };
    const fixture = provisionReceiptMission(args);
    const { context, lease, operation } = preparePreviewOperation(
      fixture,
      "tavily.search",
      args,
      true,
    );
    rejectOperation({
      operation_id: operation.operation_id,
      failure_reason: "retry sûr simulé",
      reconciliation_result: { decision },
    });
    const before = {
      lease: getMissionLease(fixture.missionId),
      operation: getOperation(operation.operation_id),
      receipt: getActionReceipt(fixture.missionId, fixture.actionId),
    };
    const preview = previewReceiptGuardedMissionDispatch({
      mission_id: fixture.missionId,
      run_id: fixture.runId,
      tool_id: "tavily.search",
      args,
      context,
      clock: () => fixture.nowMs + 2,
    });
    assert.deepEqual(preview, {
      allow: true,
      reason: "fresh receipt would be prepared",
      action_id: fixture.actionId,
      would_dispatch: true,
    });
    assert.deepEqual({
      lease: getMissionLease(fixture.missionId),
      operation: getOperation(operation.operation_id),
      receipt: getActionReceipt(fixture.missionId, fixture.actionId),
    }, before);
  }
});

test("shadow preview: couvre les refus pré-effet et le replay sans dispatch", LINUX_PROC_STAT, () => {
  const mismatchArgs = { query: "shadow mismatch" };
  const mismatch = provisionReceiptMission(mismatchArgs);
  assert.match(previewReceiptGuardedMissionDispatch({
    mission_id: mismatch.missionId,
    run_id: "run-introuvable",
    tool_id: "tavily.search",
    args: mismatchArgs,
    context: { user_id: "bibi-test", conversation_id: mismatch.conversationId },
  }).reason, /write lease required/);
  assert.match(previewReceiptGuardedMissionDispatch({
    mission_id: mismatch.missionId,
    run_id: mismatch.runId,
    tool_id: "tavily.search",
    args: { query: "requête différente" },
    context: { user_id: "bibi-test", conversation_id: mismatch.conversationId },
  }).reason, /requête différente de next_safe_action/);

  const replayArgs = { query: "shadow replay" };
  const replay = provisionReceiptMission(replayArgs);
  const replayLease = getMissionLease(replay.missionId);
  assert.ok(replayLease);
  const replayContext = { user_id: "bibi-test", conversation_id: replay.conversationId };
  prepareMissionAction({
    lease: replayLease,
    now_ms: replay.nowMs + 1,
    action_id: replay.actionId,
    request: { tool_id: "tavily.search", args: replayArgs, context: replayContext },
    prepared_at: new Date(replay.nowMs + 1).toISOString(),
  });
  completeMissionAction({
    lease: replayLease,
    now_ms: replay.nowMs + 2,
    action_id: replay.actionId,
    result: { ok: true, data: { cached: true } },
    resolution_proof: { source: "test" },
    finished_at: new Date(replay.nowMs + 2).toISOString(),
  });
  assert.deepEqual(previewReceiptGuardedMissionDispatch({
    mission_id: replay.missionId,
    run_id: replay.runId,
    tool_id: "tavily.search",
    args: replayArgs,
    context: replayContext,
    clock: () => replay.nowMs + 3,
  }), {
    allow: true,
    reason: "receipt replay completed",
    action_id: replay.actionId,
    would_dispatch: false,
  });
});

test("shadow preview: refuse les receipts terminaux et opérations non démarrables", LINUX_PROC_STAT, () => {
  for (const receiptStatus of ["FAILED", "UNKNOWN"] as const) {
    const args = { query: `shadow ${receiptStatus}` };
    const fixture = provisionReceiptMission(args);
    const lease = getMissionLease(fixture.missionId);
    assert.ok(lease);
    const context = { user_id: "bibi-test", conversation_id: fixture.conversationId };
    prepareMissionAction({
      lease,
      now_ms: fixture.nowMs + 1,
      action_id: fixture.actionId,
      request: { tool_id: "tavily.search", args, context },
      prepared_at: new Date(fixture.nowMs + 1).toISOString(),
    });
    if (receiptStatus === "FAILED") {
      failMissionAction({
        lease,
        now_ms: fixture.nowMs + 2,
        action_id: fixture.actionId,
        error: { error: "test" },
        finished_at: new Date(fixture.nowMs + 2).toISOString(),
      });
    } else {
      markMissionActionUnknown({
        mission_id: fixture.missionId,
        action_id: fixture.actionId,
        proof: { source: "test" },
        failure_reason: "test",
        detected_at: new Date(fixture.nowMs + 2).toISOString(),
        quarantine_head: false,
      });
    }
    const preview = previewReceiptGuardedMissionDispatch({
      mission_id: fixture.missionId,
      run_id: fixture.runId,
      tool_id: "tavily.search",
      args,
      context,
      clock: () => fixture.nowMs + 3,
    });
    assert.equal(preview.allow, false);
    assert.match(preview.reason, new RegExp(receiptStatus.toLowerCase()));
  }

  const destructiveTool = `slack.destructive-shadow-${process.pid}-${++continuitySequence}`;
  upsertEntry({
    tool_id: destructiveTool,
    server_id: "slack",
    description: "shadow destructive proof",
    capabilities: ["irreversible"],
    requires_confirm: true,
  });
  const destructiveArgs = { channel: "C-TEST", text: "do not send" };
  const destructive = provisionReceiptMission(destructiveArgs, destructiveTool);
  const destructivePreview = previewReceiptGuardedMissionDispatch({
    mission_id: destructive.missionId,
    run_id: destructive.runId,
    tool_id: destructiveTool,
    args: destructiveArgs,
    context: { user_id: "bibi-test", conversation_id: destructive.conversationId },
    clock: () => destructive.nowMs + 1,
  });
  assert.equal(destructivePreview.allow, false);
  assert.match(destructivePreview.reason, /DESTRUCTIVE/);

  const startedArgs = { query: "shadow started" };
  const started = provisionReceiptMission(startedArgs);
  const prepared = preparePreviewOperation(started, "tavily.search", startedArgs, false);
  startOperation({
    operation_id: prepared.operation.operation_id,
    lease: prepared.lease,
    now_ms: started.nowMs + 1,
    started_at: new Date(started.nowMs + 1).toISOString(),
  });
  const startedPreview = previewReceiptGuardedMissionDispatch({
    mission_id: started.missionId,
    run_id: started.runId,
    tool_id: "tavily.search",
    args: startedArgs,
    context: prepared.context,
    clock: () => started.nowMs + 1,
  });
  assert.equal(startedPreview.allow, false);
  assert.match(startedPreview.reason, /operation STARTED/);
});

test("shadow preview: refuse les conflits operation/receipt sans mutation", LINUX_PROC_STAT, () => {
  const ownedArgs = { query: "shadow ownership" };
  const owned = provisionReceiptMission(ownedArgs);
  preparePreviewOperation(owned, "tavily.search", ownedArgs, false);
  const ownershipPreview = previewReceiptGuardedMissionDispatch({
    mission_id: owned.missionId,
    run_id: owned.runId,
    tool_id: "tavily.search",
    args: ownedArgs,
    context: { user_id: "bibi-test", conversation_id: owned.conversationId },
    clock: () => owned.nowMs + 2,
  });
  assert.equal(ownershipPreview.allow, false);
  assert.match(ownershipPreview.reason, /opération intermédiaire détenue/);

  const operationArgs = { query: "shadow operation conflict" };
  const operationConflict = provisionReceiptMission(operationArgs);
  const otherProjectId = `gateway-other-project-${process.pid}-${++continuitySequence}`;
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
  ).run(otherProjectId, "Other project", now, now);
  preparePreviewOperation(
    operationConflict,
    "tavily.search",
    operationArgs,
    false,
    otherProjectId,
  );
  const operationPreview = previewReceiptGuardedMissionDispatch({
    mission_id: operationConflict.missionId,
    run_id: operationConflict.runId,
    tool_id: "tavily.search",
    args: operationArgs,
    context: { user_id: "bibi-test", conversation_id: operationConflict.conversationId },
    clock: () => operationConflict.nowMs + 1,
  });
  assert.equal(operationPreview.allow, false);
  assert.match(operationPreview.reason, /conflit d'idempotence/);

  const receiptArgs = { query: "shadow receipt conflict" };
  const receiptConflict = provisionReceiptMission(receiptArgs);
  const receiptLease = getMissionLease(receiptConflict.missionId);
  assert.ok(receiptLease);
  const receiptContext = {
    user_id: "bibi-test",
    conversation_id: receiptConflict.conversationId,
  };
  const request = { tool_id: "tavily.search", args: receiptArgs, context: receiptContext };
  db.prepare(
    `INSERT INTO continuity_action_receipts
       (mission_id, action_id, action_key, request_json, request_sha256,
        prepared_by_run_id, prepared_fencing_token, status, result_json,
        result_sha256, resolution_proof_json, prepared_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'PREPARED', NULL, NULL, NULL, ?, NULL)`,
  ).run(
    receiptConflict.missionId,
    receiptConflict.actionId,
    "f".repeat(64),
    canonicalJson(request),
    sha256Canonical(request),
    receiptConflict.runId,
    receiptLease.fencing_token,
    new Date(receiptConflict.nowMs + 1).toISOString(),
  );
  const receiptPreview = previewReceiptGuardedMissionDispatch({
    mission_id: receiptConflict.missionId,
    run_id: receiptConflict.runId,
    tool_id: "tavily.search",
    args: receiptArgs,
    context: receiptContext,
    clock: () => receiptConflict.nowMs + 1,
  });
  assert.equal(receiptPreview.allow, false);
  assert.match(receiptPreview.reason, /action receipt: conflit d'idempotence/);
});

test("shadow preview: refuse un replay incohérent STARTED ou DESTRUCTIVE", LINUX_PROC_STAT, () => {
  const startedArgs = { query: "shadow started replay" };
  const started = provisionReceiptMission(startedArgs);
  const startedAttempt = preparePreviewOperation(started, "tavily.search", startedArgs, true);
  startOperation({
    operation_id: startedAttempt.operation.operation_id,
    lease: startedAttempt.lease,
    now_ms: started.nowMs + 1,
    started_at: new Date(started.nowMs + 1).toISOString(),
  });
  completeMissionAction({
    lease: startedAttempt.lease,
    now_ms: started.nowMs + 1,
    action_id: started.actionId,
    result: { ok: true },
    resolution_proof: { source: "test" },
    finished_at: new Date(started.nowMs + 1).toISOString(),
  });
  const startedPreview = previewReceiptGuardedMissionDispatch({
    mission_id: started.missionId,
    run_id: started.runId,
    tool_id: "tavily.search",
    args: startedArgs,
    context: startedAttempt.context,
    clock: () => started.nowMs + 1,
  });
  assert.equal(startedPreview.allow, false);
  assert.match(startedPreview.reason, /operation STARTED/);

  const destructiveTool = `slack.destructive-replay-${process.pid}-${++continuitySequence}`;
  upsertEntry({
    tool_id: destructiveTool,
    server_id: "slack",
    description: "destructive replay proof",
    capabilities: ["irreversible"],
    requires_confirm: true,
  });
  const destructiveArgs = { channel: "C-TEST", text: "do not send" };
  const destructive = provisionReceiptMission(destructiveArgs, destructiveTool);
  const destructiveAttempt = preparePreviewOperation(
    destructive,
    destructiveTool,
    destructiveArgs,
    true,
    destructive.projectId,
    { irreversible: true },
  );
  completeMissionAction({
    lease: destructiveAttempt.lease,
    now_ms: destructive.nowMs + 1,
    action_id: destructive.actionId,
    result: { ok: true },
    resolution_proof: { source: "test" },
    finished_at: new Date(destructive.nowMs + 1).toISOString(),
  });
  const destructivePreview = previewReceiptGuardedMissionDispatch({
    mission_id: destructive.missionId,
    run_id: destructive.runId,
    tool_id: destructiveTool,
    args: destructiveArgs,
    context: destructiveAttempt.context,
    clock: () => destructive.nowMs + 1,
  });
  assert.equal(destructivePreview.allow, false);
  assert.match(destructivePreview.reason, /DESTRUCTIVE/);
});

test("gateway continuity: enforce/canary refusent, shadow observe et off reste inchangé", LINUX_PROC_STAT, async () => {
  const args = { query: "continuity gateway proof" };
  const fixture = provisionReceiptMission(args);
  const { missionId, conversationId, projectId } = fixture;
  const adapter = getAdapter("tavily");
  assert.ok(adapter);
  const originalCall = adapter.call;
  const originalIsConnected = adapter.isConnected;
  let effects = 0;
  adapter.isConnected = () => true;
  adapter.call = async () => {
    effects += 1;
    return { ok: true, data: { effect: effects } };
  };
  setServerStateForConv(conversationId, "tavily", {
    enabled: true,
    grantedScopes: ["web:read"],
  });

  try {
    process.env.BOBY_CONTINUITY_MODE = "enforce";
    const denied = await callTool({
      server: "tavily",
      tool: "tavily.search",
      args,
      conversationId,
    });
    assert.equal(denied.status, 403);
    assert.match(denied.body.error ?? "", /receipt-guarded engine dispatch context required/);
    assert.equal(effects, 0, "aucun effet adapter avant le refus");
    assert.equal((db.prepare(
      "SELECT COUNT(*) AS n FROM continuity_action_receipts WHERE mission_id=?",
    ).get(missionId) as { n: number }).n, 0, "aucune receipt hors guard");
    const audited = db.prepare(
      `SELECT payload_json FROM audit_events
       WHERE kind='mcp.tool.call.deny'
         AND json_extract(payload_json, '$.conversation_id')=?
       ORDER BY rowid DESC LIMIT 1`,
    ).get(conversationId) as { payload_json: string } | undefined;
    assert.ok(audited, "refus gateway audité");
    assert.match(audited.payload_json, /receipt-guarded engine dispatch context required/);

    process.env.BOBY_CONTINUITY_MODE = "shadow";
    const shadow = await callTool({
      server: "tavily",
      tool: "tavily.search",
      args,
      conversationId,
    });
    assert.equal(shadow.status, 200, "shadow n'applique pas le refus simulé");
    assert.equal(effects, 1);
    const shadowAudit = db.prepare(
      `SELECT payload_json FROM audit_events
       WHERE kind='continuity.shadow.gateway_decision'
         AND json_extract(payload_json, '$.mission_id')=?
       ORDER BY rowid DESC LIMIT 1`,
    ).get(missionId) as { payload_json: string } | undefined;
    assert.ok(shadowAudit);
    const shadowDecision = JSON.parse(shadowAudit.payload_json) as Record<string, unknown>;
    assert.equal(shadowDecision.mission_id, missionId);
    assert.equal(shadowDecision.tool_id, "tavily.search");
    assert.equal(shadowDecision.simulated_allow, false);
    assert.match(String(shadowDecision.simulated_reason), /receipt-guarded engine dispatch context required/);
    assert.equal(shadowDecision.decision_applied, false);
    const correlationId = shadowDecision.correlation_id;
    if (typeof correlationId !== "string") assert.fail("correlation_id shadow absente");
    assert.match(correlationId, /^[0-9a-f-]{36}$/);
    const shadowComparison = db.prepare(
      `SELECT payload_json FROM audit_events
       WHERE kind='continuity.shadow.gateway_comparison'
         AND json_extract(payload_json, '$.correlation_id')=?
       ORDER BY rowid DESC LIMIT 1`,
    ).get(correlationId) as { payload_json: string } | undefined;
    assert.ok(shadowComparison);
    assert.deepEqual(JSON.parse(shadowComparison.payload_json), {
      correlation_id: correlationId,
      mission_id: missionId,
      tool_id: "tavily.search",
      simulated_allow: false,
      effect_started: true,
      actual_ok: true,
      actual_status: 200,
      decision_applied: false,
    });

    const unknownShadow = await callTool({
      server: "tavily",
      tool: "tavily.unknown-shadow-tool",
      args,
      conversationId,
    });
    assert.equal(unknownShadow.status, 404);
    const unknownDecision = db.prepare(
      `SELECT payload_json FROM audit_events
       WHERE kind='continuity.shadow.gateway_decision'
         AND json_extract(payload_json, '$.mission_id')=?
         AND json_extract(payload_json, '$.tool_id')='tavily.unknown-shadow-tool'
       ORDER BY rowid DESC LIMIT 1`,
    ).get(missionId) as { payload_json: string };
    const unknownCorrelation = (JSON.parse(unknownDecision.payload_json) as { correlation_id: string })
      .correlation_id;
    const unknownComparison = db.prepare(
      `SELECT payload_json FROM audit_events
       WHERE kind='continuity.shadow.gateway_comparison'
         AND json_extract(payload_json, '$.correlation_id')=?`,
    ).get(unknownCorrelation) as { payload_json: string };
    assert.equal(JSON.parse(unknownComparison.payload_json).effect_started, false);

    process.env.BOBY_CONTINUITY_MODE = "off";
    const legacy = await callTool({
      server: "tavily",
      tool: "tavily.search",
      args,
      conversationId,
    });
    assert.equal(
      legacy.status,
      200,
      `flag OFF conserve le dispatch gateway historique: ${JSON.stringify(legacy.body)}`,
    );
    assert.equal(effects, 2);

    process.env.BOBY_CONTINUITY_MODE = "canary";
    process.env.BOBY_CONTINUITY_CANARY_MISSIONS = missionId;
    process.env.BOBY_CONTINUITY_CANARY_PROJECTS = "project-not-allowlisted";
    const outsideCanary = await callTool({
      server: "tavily",
      tool: "tavily.search",
      args,
      conversationId,
    });
    assert.equal(outsideCanary.status, 200, "une paire hors canary conserve le chemin legacy");
    assert.equal(effects, 3);
    process.env.BOBY_CONTINUITY_CANARY_PROJECTS = projectId;
    const insideCanary = await callTool({
      server: "tavily",
      tool: "tavily.search",
      args,
      conversationId,
    });
    assert.equal(insideCanary.status, 403, "la paire canary exacte applique le guard");
    assert.equal(effects, 3);
  } finally {
    process.env.BOBY_CONTINUITY_MODE = "off";
    delete process.env.BOBY_CONTINUITY_CANARY_PROJECTS;
    delete process.env.BOBY_CONTINUITY_CANARY_MISSIONS;
    adapter.call = originalCall;
    adapter.isConnected = originalIsConnected;
  }
});

test("gateway continuity: identités typée et legacy divergentes refusent avant policy et effet", async () => {
  const adapter = getAdapter("tavily");
  assert.ok(adapter);
  const originalCall = adapter.call;
  const originalIsConnected = adapter.isConnected;
  let effects = 0;
  adapter.isConnected = () => true;
  adapter.call = async () => {
    effects += 1;
    return { ok: true, data: { effect: effects } };
  };
  const args = { query: "identity conflict" };
  const previous = process.env.BOBY_CONTINUITY_MODE;
  process.env.BOBY_CONTINUITY_MODE = "off";
  try {
    const conflictConv = "engine:legacy-id";
    setServerStateForConv(conflictConv, "tavily", {
      enabled: true,
      grantedScopes: ["web:read"],
    });
    const denied = await callTool({
      server: "tavily",
      tool: "tavily.search",
      args,
      conversationId: conflictConv,
      mission_id: "typed-id",
    });
    assert.equal(denied.status, 403);
    assert.match(denied.body.error ?? "", new RegExp(CONTINUITY_IDENTITY_MISMATCH));
    assert.equal(effects, 0, "aucun effet adapter avant le refus d'identité");

    const equalConv = "engine:same-id";
    setServerStateForConv(equalConv, "tavily", {
      enabled: true,
      grantedScopes: ["web:read"],
    });
    const equal = await callTool({
      server: "tavily",
      tool: "tavily.search",
      args,
      conversationId: equalConv,
      mission_id: "same-id",
    });
    assert.equal(equal.status, 200, "identités égales: chemin inchangé");
    assert.equal(effects, 1);

    setServerStateForConv("conv-typed-only", "tavily", {
      enabled: true,
      grantedScopes: ["web:read"],
    });
    const typedOnly = await callTool({
      server: "tavily",
      tool: "tavily.search",
      args,
      conversationId: "conv-typed-only",
      mission_id: "typed-only",
    });
    assert.equal(typedOnly.status, 200, "mission_id typé seul: chemin inchangé");
    assert.equal(effects, 2);

    setServerStateForConv("engine:legacy-only", "tavily", {
      enabled: true,
      grantedScopes: ["web:read"],
    });
    const legacyOnly = await callTool({
      server: "tavily",
      tool: "tavily.search",
      args,
      conversationId: "engine:legacy-only",
    });
    assert.equal(legacyOnly.status, 200, "legacy seul: chemin inchangé");
    assert.equal(effects, 3);
  } finally {
    if (previous === undefined) delete process.env.BOBY_CONTINUITY_MODE;
    else process.env.BOBY_CONTINUITY_MODE = previous;
    adapter.call = originalCall;
    adapter.isConnected = originalIsConnected;
  }
});

test("gateway continuity: le contexte receipté exact est one-shot et complète une seule receipt", LINUX_PROC_STAT, async () => {
  const args = { query: "receipt one-shot" };
  const fixture = provisionReceiptMission(args);
  const adapter = getAdapter("tavily");
  assert.ok(adapter);
  const originalCall = adapter.call;
  const originalIsConnected = adapter.isConnected;
  let effects = 0;
  const replayDecisions: Array<Awaited<ReturnType<typeof callTool>>> = [];
  adapter.isConnected = () => true;
  adapter.call = async () => {
    effects += 1;
    return { ok: true, data: { effect: effects } };
  };
  setServerStateForConv(fixture.conversationId, "tavily", {
    enabled: true,
    grantedScopes: ["web:read"],
  });

  try {
    process.env.BOBY_CONTINUITY_MODE = "enforce";
    const guarded = createReceiptGuardedMissionDispatch({
      mission_id: fixture.missionId,
      run_id: fixture.runId,
      action_id: fixture.actionId,
      clock: () => fixture.nowMs + 1,
      dispatch: async (tool, exactArgs, context) => {
        const first = await callTool({
          server: "tavily",
          tool,
          args: exactArgs,
          conversationId: context.conversation_id,
        });
        replayDecisions.push(await callTool({
          server: "tavily",
          tool,
          args: exactArgs,
          conversationId: context.conversation_id,
        }));
        return first.body.error === undefined
          ? { ok: first.body.ok, data: first.body.data }
          : { ok: first.body.ok, data: first.body.data, error: first.body.error };
      },
    });
    const result = await guarded("tavily.search", args, {
      user_id: "bibi-test",
      conversation_id: fixture.conversationId,
    });
    assert.equal(result.ok, true, result.error);
    assert.equal(effects, 1, "le contexte exact ne déclenche qu'un effet adapter");
    const replayDecision = replayDecisions[0];
    assert.equal(replayDecision?.status, 403, "le second callTool du même contexte est refusé");
    assert.match(
      replayDecision?.body.error ?? "",
      /receipt-guarded engine dispatch context required/,
    );
    const receipt = db.prepare(
      `SELECT action_id, status FROM continuity_action_receipts
       WHERE mission_id=? AND prepared_by_run_id=?`,
    ).get(fixture.missionId, fixture.runId) as { action_id: string; status: string } | undefined;
    assert.equal(receipt?.action_id, fixture.actionId);
    assert.equal(receipt?.status, "COMPLETED");
    assert.equal((db.prepare(
      `SELECT COUNT(*) AS n FROM audit_events
       WHERE kind='mcp.tool.call.deny'
         AND json_extract(payload_json, '$.conversation_id')=?`,
    ).get(fixture.conversationId) as { n: number }).n, 1);
  } finally {
    process.env.BOBY_CONTINUITY_MODE = "off";
    adapter.call = originalCall;
    adapter.isConnected = originalIsConnected;
  }
});

test("gateway continuity: le live dispatch interne exige et consomme la receipt une seule fois", LINUX_PROC_STAT, async () => {
  const args = { channel: "C-TEST", text: "receipted-live-effect" };
  const toolId = "slack.post_message";
  upsertEntry({
    tool_id: toolId,
    server_id: "slack",
    description: "Post a Slack message",
    required_scopes: ["chat:write"],
    category: "comms",
    capabilities: [],
    install_status: "ready",
    risk_level: "low",
    requires_confirm: false,
  });
  const fixture = provisionReceiptMission(args, toolId, "bibi");
  storeCredential({
    user_id: "bibi",
    service_name: "slack",
    field_name: "bot_token",
    value: "lab-token-placeholder",
  });
  markVerified("bibi", "slack");
  const originalFetch = globalThis.fetch;
  let effects = 0;
  globalThis.fetch = (async () => {
    effects += 1;
    return new Response(JSON.stringify({ ok: true, ts: "test-ts" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  try {
    process.env.BOBY_CONTINUITY_MODE = "enforce";
    const direct = await dispatchToServer(toolId, "slack", args, {
      user_id: "bibi",
      conversation_id: fixture.conversationId,
    });
    assert.equal(direct.ok, false);
    assert.equal(direct.terminal, true);
    assert.match(direct.error ?? "", /receipt-guarded engine dispatch context required/);
    assert.equal(effects, 0, "aucun effet live hors receipt");
    assert.equal((db.prepare(
      "SELECT COUNT(*) AS n FROM continuity_action_receipts WHERE mission_id=?",
    ).get(fixture.missionId) as { n: number }).n, 0);

    process.env.BOBY_CONTINUITY_MODE = "shadow";
    const shadowLive = await dispatchToServer(toolId, "slack", args, {
      user_id: "bibi",
      conversation_id: fixture.conversationId,
    });
    assert.equal(shadowLive.ok, true, shadowLive.error);
    assert.equal(effects, 1, "shadow laisse l'effet live réel s'exécuter");
    assert.equal((db.prepare(
      "SELECT COUNT(*) AS n FROM continuity_action_receipts WHERE mission_id=?",
    ).get(fixture.missionId) as { n: number }).n, 0, "shadow ne prépare aucune receipt");
    const shadowDecision = db.prepare(
      `SELECT payload_json FROM audit_events
       WHERE kind='continuity.shadow.gateway_decision'
         AND json_extract(payload_json, '$.mission_id')=?
         AND json_extract(payload_json, '$.tool_id')=?
       ORDER BY rowid DESC LIMIT 1`,
    ).get(fixture.missionId, toolId) as { payload_json: string };
    const shadowPayload = JSON.parse(shadowDecision.payload_json) as Record<string, unknown>;
    assert.equal(shadowPayload.simulated_allow, false);
    const correlationId = shadowPayload.correlation_id;
    if (typeof correlationId !== "string") assert.fail("correlation_id shadow absente");
    const shadowComparison = db.prepare(
      `SELECT payload_json FROM audit_events
       WHERE kind='continuity.shadow.gateway_comparison'
         AND json_extract(payload_json, '$.correlation_id')=?`,
    ).get(correlationId) as { payload_json: string };
    assert.deepEqual(JSON.parse(shadowComparison.payload_json), {
      correlation_id: correlationId,
      mission_id: fixture.missionId,
      tool_id: toolId,
      simulated_allow: false,
      effect_started: true,
      actual_ok: true,
      actual_status: 200,
      decision_applied: false,
    });

    const unsupportedTool = "slack.unsupported-shadow-tool";
    upsertEntry({
      tool_id: unsupportedTool,
      server_id: "slack",
      description: "Unsupported Slack tool used to prove shadow accounting",
      category: "comms",
      capabilities: [],
      install_status: "ready",
      risk_level: "low",
      requires_confirm: false,
    });
    const unsupported = await dispatchToServer(unsupportedTool, "slack", args, {
      user_id: "bibi",
      conversation_id: fixture.conversationId,
    });
    assert.equal(unsupported.ok, false);
    assert.match(unsupported.error ?? "", /not handled/);
    assert.equal(effects, 1, "un outil inconnu ne démarre aucun effet live");
    const unsupportedDecision = db.prepare(
      `SELECT payload_json FROM audit_events
       WHERE kind='continuity.shadow.gateway_decision'
         AND json_extract(payload_json, '$.mission_id')=?
         AND json_extract(payload_json, '$.tool_id')=?
       ORDER BY rowid DESC LIMIT 1`,
    ).get(fixture.missionId, unsupportedTool) as { payload_json: string };
    const unsupportedCorrelation = (
      JSON.parse(unsupportedDecision.payload_json) as { correlation_id: string }
    ).correlation_id;
    const unsupportedComparison = db.prepare(
      `SELECT payload_json FROM audit_events
       WHERE kind='continuity.shadow.gateway_comparison'
         AND json_extract(payload_json, '$.correlation_id')=?`,
    ).get(unsupportedCorrelation) as { payload_json: string };
    assert.equal(JSON.parse(unsupportedComparison.payload_json).effect_started, false);

    process.env.BOBY_CONTINUITY_MODE = "enforce";
    const effectsBeforeGuarded = effects;

    const guarded = createReceiptGuardedMissionDispatch({
      mission_id: fixture.missionId,
      run_id: fixture.runId,
      action_id: fixture.actionId,
      clock: () => fixture.nowMs + 1,
      dispatch: async (tool, exactArgs, context) => {
        const first = await dispatchToServer(tool, "slack", exactArgs, context);
        const replay = await dispatchToServer(tool, "slack", exactArgs, context);
        assert.equal(replay.ok, false);
        assert.equal(replay.terminal, true);
        return first.error === undefined
          ? { ok: first.ok, data: first.data }
          : first;
      },
    });
    const receipted = await guarded(toolId, args, {
      user_id: "bibi",
      conversation_id: fixture.conversationId,
    });
    assert.equal(receipted.ok, true, receipted.error);
    assert.equal(effects, effectsBeforeGuarded + 1, "un seul effet live pour le one-shot receipté");
    const receipt = db.prepare(
      `SELECT status FROM continuity_action_receipts
       WHERE mission_id=? AND prepared_by_run_id=?`,
    ).get(fixture.missionId, fixture.runId) as { status: string } | undefined;
    assert.equal(receipt?.status, "COMPLETED");
    const refusedBoundaries = db.prepare(
      `SELECT COUNT(*) AS n FROM audit_events
       WHERE kind='continuity.dispatch.refused'
         AND json_extract(payload_json, '$.mission_id')=?
         AND json_extract(payload_json, '$.boundary')='workflows.dispatch.live_integration'`,
    ).get(fixture.missionId) as { n: number };
    assert.equal(refusedBoundaries.n, 2, "appel direct et rejeu one-shot refusés/audités");
  } finally {
    process.env.BOBY_CONTINUITY_MODE = "off";
    globalThis.fetch = originalFetch;
  }
});

test("gateway continuity: /api/tools/invoke bloque une intégration live avant rate/confirm/effet", LINUX_PROC_STAT, async () => {
  const Fastify = (await import("fastify")).default;
  const app = Fastify({ logger: false });
  const suffix = `${process.pid}-${++continuitySequence}`;
  const toolId = "slack.post_message";
  const args = { channel: "C-TEST", text: "must-not-send" };
  upsertEntry({
    tool_id: toolId,
    server_id: "slack",
    description: "continuity live route proof",
    required_scopes: ["chat:write"],
    category: "comms",
    capabilities: ["external_write"],
    install_status: "ready",
    risk_level: "high",
    requires_confirm: true,
  });
  const { conversationId, missionId } = provisionReceiptMission(args, toolId);
  storeCredential({
    user_id: "bibi",
    service_name: "slack",
    field_name: "bot_token",
    value: "lab-token-placeholder",
  });
  const pending = createPendingConfirm({
    user_id: "bibi",
    tool_id: toolId,
    args,
    server: "slack",
    conversationId,
    risk_level: "high",
    reason: "route continuity proof",
  });
  assert.equal(decideConfirm(pending.id, "bibi", "approved").ok, true);
  _resetRateLimitForTest();
  registerToolsV2Routes(app);
  await app.ready();
  const originalFetch = globalThis.fetch;
  let effects = 0;
  globalThis.fetch = (async () => {
    effects += 1;
    return new Response(JSON.stringify({ ok: true, ts: "route-shadow-ts" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    process.env.BOBY_CONTINUITY_MODE = "enforce";
    const response = await app.inject({
      method: "POST",
      url: "/api/tools/invoke",
      headers: { "x-boby-user": "bibi", "x-boby-agent": "human" },
      payload: {
        tool_id: toolId,
        args,
        conversation_id: conversationId,
        confirm_id: pending.id,
      },
    });
    assert.equal(response.statusCode, 403);
    assert.match(response.json().error, /receipt-guarded engine dispatch context required/);
    assert.equal(getPendingConfirm(pending.id)?.status, "approved", "confirm non consommée");
    assert.equal(listPendingForUser("bibi").some((item) => item.id === pending.id), false);
    const firstRateObservation = checkRateLimit("bibi", toolId, 1);
    assert.equal(firstRateObservation.allow, true, "aucun slot rate-limit consommé par le refus");
    assert.equal(firstRateObservation.calls_in_window, 1);
    const audit = db.prepare(
      `SELECT payload_json FROM audit_events
       WHERE kind='continuity.dispatch.refused'
         AND json_extract(payload_json, '$.tool_id')=?
       ORDER BY rowid DESC LIMIT 1`,
    ).get(toolId) as { payload_json: string } | undefined;
    assert.ok(audit);
    assert.match(audit.payload_json, /api\.tools\.invoke\.live_integration/);

    _resetRateLimitForTest();
    process.env.BOBY_CONTINUITY_MODE = "shadow";
    const shadowResponse = await app.inject({
      method: "POST",
      url: "/api/tools/invoke",
      headers: { "x-boby-user": "bibi", "x-boby-agent": "human" },
      payload: {
        tool_id: toolId,
        args,
        conversation_id: conversationId,
        confirm_id: pending.id,
      },
    });
    assert.equal(shadowResponse.statusCode, 200, shadowResponse.body);
    assert.equal(effects, 1, "shadow route laisse exactement un effet live réel");
    const shadowDecision = db.prepare(
      `SELECT payload_json FROM audit_events
       WHERE kind='continuity.shadow.gateway_decision'
         AND json_extract(payload_json, '$.mission_id')=?
         AND json_extract(payload_json, '$.tool_id')=?
       ORDER BY rowid DESC LIMIT 1`,
    ).get(missionId, toolId) as { payload_json: string };
    const shadowPayload = JSON.parse(shadowDecision.payload_json) as Record<string, unknown>;
    assert.equal(shadowPayload.simulated_allow, false);
    const correlationId = shadowPayload.correlation_id;
    if (typeof correlationId !== "string") assert.fail("correlation_id shadow absente");
    const comparison = db.prepare(
      `SELECT payload_json FROM audit_events
       WHERE kind='continuity.shadow.gateway_comparison'
         AND json_extract(payload_json, '$.correlation_id')=?`,
    ).get(correlationId) as { payload_json: string };
    assert.equal(JSON.parse(comparison.payload_json).effect_started, true);
    assert.equal(JSON.parse(comparison.payload_json).actual_ok, true);
  } finally {
    process.env.BOBY_CONTINUITY_MODE = "off";
    globalThis.fetch = originalFetch;
    _resetRateLimitForTest();
    await app.close();
  }
});

test("gateway: callTool refuse 403 quand toggle OFF", async () => {
  // état par défaut = pas activé
  const result = await callTool({
    server: "tavily",
    tool: "tavily.search",
    args: { query: "test" },
    conversationId: CONV,
  });
  assert.equal(result.status, 403);
  assert.equal(result.body.ok, false);
  assert.match(result.body.error ?? "", /denied/);
  assert.equal(result.body.safety?.allow, false);
});

test("gateway: callTool refuse 404 pour serveur inconnu", async () => {
  // @ts-expect-error : on force un serveur inconnu volontairement
  const result = await callTool({ server: "fake", tool: "x", args: {}, conversationId: CONV });
  assert.equal(result.status, 404);
});

test("gateway: callTool refuse 404 pour tool inconnu sur Tavily", async () => {
  setServerStateForConv(CONV, "tavily", { enabled: true, grantedScopes: ["web:read"] });
  const result = await callTool({
    server: "tavily",
    tool: "tavily.deepscan",
    args: { q: "test" },
    conversationId: CONV,
  });
  assert.equal(result.status, 404);
});

test("gateway: getServerStatus reflète l'état conv (enabled + scopes)", () => {
  upsertEntry({
    tool_id: "tavily.search",
    server_id: "tavily",
    description: "Search the web",
    required_scopes: ["web:read"],
    category: "search",
    capabilities: ["external_read"],
    install_status: "ready",
    risk_level: "low",
    requires_confirm: false,
  });
  setServerStateForConv(CONV, "tavily", { enabled: true, grantedScopes: ["web:read"] });
  const status = getServerStatus(CONV);
  const tavily = status.find((s) => s.id === "tavily");
  assert.ok(tavily, "tavily présent");
  assert.equal(tavily.enabledForConv, true);
  assert.deepEqual(tavily.grantedScopes, ["web:read"]);
  assert.ok(tavily.tools.length >= 1, "au moins 1 tool déclaré");
});

test("gateway: callTool block dangerous args même si scope OK", async () => {
  setServerStateForConv(CONV, "tavily", { enabled: true, grantedScopes: ["web:read"] });
  const result = await callTool({
    server: "tavily",
    tool: "tavily.search",
    args: { query: "read /etc/passwd" },
    conversationId: CONV,
  });
  assert.equal(result.status, 403);
  assert.match(result.body.error ?? "", /denied/);
});

test("gateway: callTool 502 quand TAVILY_API_KEY absente", async () => {
  // Ne marche que si la clé n'est PAS dans .env (PR74 baseline).
  delete process.env.TAVILY_API_KEY;
  setServerStateForConv(CONV, "tavily", { enabled: true, grantedScopes: ["web:read"] });
  const result = await callTool({
    server: "tavily",
    tool: "tavily.search",
    args: { query: "what is bitcoin price" },
    conversationId: CONV,
  });
  // 502 (connect failed) attendu, JAMAIS fallback vers exec host.
  assert.equal(result.status, 502);
  assert.match(result.body.error ?? "", /connect failed|TAVILY_API_KEY/);
});
