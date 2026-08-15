import "../test_helpers/force_test_db.ts";

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { db } from "../db.ts";
import { createEngineRun } from "../engine/store.ts";
import { decideConfirm } from "../mcp/gateway/human_confirm.ts";
import {
  activateMissionContract,
  createMissionContractDraft,
  requestMissionContractActivation,
} from "./contract.ts";
import {
  CONTINUITY_IDENTITY_MISMATCH,
  getEngineContinuityMode,
  legacyEngineConversationMissionId,
  resolveContinuityMissionId,
  resolveEngineContinuityPolicy,
  resolveMissionIdentityBadge,
  withMissionIdentityBadge,
} from "./policy.ts";

process.env.BOBY_GATEWAY_KEY ??= "e".repeat(64);

const previous = {
  mode: process.env.BOBY_CONTINUITY_MODE,
  projects: process.env.BOBY_CONTINUITY_CANARY_PROJECTS,
  missions: process.env.BOBY_CONTINUITY_CANARY_MISSIONS,
};

function restoreEnv(): void {
  if (previous.mode === undefined) delete process.env.BOBY_CONTINUITY_MODE;
  else process.env.BOBY_CONTINUITY_MODE = previous.mode;
  if (previous.projects === undefined) delete process.env.BOBY_CONTINUITY_CANARY_PROJECTS;
  else process.env.BOBY_CONTINUITY_CANARY_PROJECTS = previous.projects;
  if (previous.missions === undefined) delete process.env.BOBY_CONTINUITY_CANARY_MISSIONS;
  else process.env.BOBY_CONTINUITY_CANARY_MISSIONS = previous.missions;
}

function seedMission(): { missionId: string; projectId: string } {
  const suffix = `${process.pid}-${Date.now()}`;
  const missionId = `policy-mission-${suffix}`;
  const projectId = `policy-project-${suffix}`;
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
  ).run(projectId, "policy lot1", now, now);
  createEngineRun({
    id: missionId,
    conversation_id: `conv-${suffix}`,
    project_id: projectId,
    goal: "lot1 identity",
    test_mode: true,
  });
  return { missionId, projectId };
}

function activateContract(missionId: string, projectId: string): void {
  const now = new Date().toISOString();
  const draft = createMissionContractDraft({
    contract_id: `policy-contract-${missionId}`,
    mission_id: missionId,
    project_id: projectId,
    version: 1,
    objective: "lot1 identity",
    scope: ["src/server/continuity"],
    out_of_scope: ["production"],
    immutable_constraints: ["no production write"],
    forbidden_actions: ["deploy"],
    definition_of_done: [{
      criterion_id: "lot1",
      description: "identité",
      required: true,
      acceptance_test_ids: ["lot1-test"],
    }],
    acceptance_tests: [{
      test_id: "lot1-test",
      command: ["node", "--test"],
      required: true,
    }],
    budget_policy: { max_context_bytes: 1000 },
    human_approval_policy: { activation_required: true },
    supersedes_contract_id: null,
    created_at: now,
  });
  const pending = requestMissionContractActivation({
    contract_id: draft.contract_id,
    user_id: "bibi-test",
  });
  assert.equal(decideConfirm(pending.id, "bibi-test", "approved").ok, true);
  activateMissionContract({
    contract_id: draft.contract_id,
    confirm_id: pending.id,
    user_id: "bibi-test",
  });
}

test("policy: mode absent ou inconnu reste off sans activer le guard", () => {
  delete process.env.BOBY_CONTINUITY_MODE;
  try {
    assert.equal(getEngineContinuityMode(), "off");
    assert.deepEqual(resolveEngineContinuityPolicy({ missionId: "any" }), {
      mode: "off",
      enforce: false,
      shadow: false,
    });
    process.env.BOBY_CONTINUITY_MODE = "ENFORCE";
    assert.equal(getEngineContinuityMode(), "off");
    process.env.BOBY_CONTINUITY_MODE = "enforce ";
    assert.equal(getEngineContinuityMode(), "off");
  } finally {
    restoreEnv();
  }
});

test("policy: off ne consulte pas les contracts (mission avec Contract actif reste non forcée)", () => {
  const { missionId, projectId } = seedMission();
  activateContract(missionId, projectId);
  process.env.BOBY_CONTINUITY_MODE = "off";
  try {
    assert.deepEqual(resolveEngineContinuityPolicy({ missionId }), {
      mode: "off",
      enforce: false,
      shadow: false,
    });
    assert.equal(resolveMissionIdentityBadge({ mission_id: missionId }), "OFF");
  } finally {
    restoreEnv();
  }
});

test("policy: enforce/shadow/canary inchangés", () => {
  const { missionId, projectId } = seedMission();
  activateContract(missionId, projectId);
  try {
    process.env.BOBY_CONTINUITY_MODE = "enforce";
    assert.deepEqual(resolveEngineContinuityPolicy({ missionId }), {
      mode: "enforce",
      enforce: true,
      shadow: false,
    });
    process.env.BOBY_CONTINUITY_MODE = "shadow";
    assert.deepEqual(resolveEngineContinuityPolicy({ missionId }), {
      mode: "shadow",
      enforce: false,
      shadow: true,
    });
    process.env.BOBY_CONTINUITY_MODE = "canary";
    delete process.env.BOBY_CONTINUITY_CANARY_PROJECTS;
    delete process.env.BOBY_CONTINUITY_CANARY_MISSIONS;
    assert.equal(resolveEngineContinuityPolicy({ missionId }).enforce, false);
    process.env.BOBY_CONTINUITY_CANARY_MISSIONS = missionId;
    assert.equal(resolveEngineContinuityPolicy({ missionId }).enforce, false);
    process.env.BOBY_CONTINUITY_CANARY_PROJECTS = projectId;
    assert.equal(resolveEngineContinuityPolicy({ missionId }).enforce, true);
  } finally {
    restoreEnv();
  }
});

test("mission_id: typé seul, legacy seul, identités égales, conflit refusé", () => {
  assert.deepEqual(resolveContinuityMissionId({
    mission_id: "typed-id",
    conversation_id: "conv-regular",
  }), { ok: true, mission_id: "typed-id" });
  assert.deepEqual(resolveContinuityMissionId({
    conversation_id: "engine:legacy-id",
  }), { ok: true, mission_id: "legacy-id" });
  assert.equal(legacyEngineConversationMissionId("engine:legacy-id"), "legacy-id");
  assert.deepEqual(resolveContinuityMissionId({
    mission_id: "same-id",
    conversation_id: "engine:same-id",
  }), { ok: true, mission_id: "same-id" });
  assert.deepEqual(resolveContinuityMissionId({ conversation_id: "conv-regular" }), {
    ok: true,
    mission_id: null,
  });
  assert.equal(legacyEngineConversationMissionId("conv-regular"), null);
  assert.equal(legacyEngineConversationMissionId("engine:"), null);
  assert.deepEqual(resolveContinuityMissionId({ mission_id: "", conversation_id: "engine:x" }), {
    ok: true,
    mission_id: "x",
  });
  assert.deepEqual(resolveContinuityMissionId({
    mission_id: "typed-id",
    conversation_id: "engine:legacy-id",
  }), { ok: false, reason: CONTINUITY_IDENTITY_MISMATCH });
});

test("badge: OFF / CANDIDATE / CONTRACT_ACTIVE, jamais VERIFIED sans pack", () => {
  const { missionId, projectId } = seedMission();
  delete process.env.BOBY_CONTINUITY_MODE;
  try {
    assert.equal(resolveMissionIdentityBadge({ mission_id: missionId }), "OFF");
    process.env.BOBY_CONTINUITY_MODE = "enforce";
    assert.equal(resolveMissionIdentityBadge({ mission_id: missionId }), "CANDIDATE");
    activateContract(missionId, projectId);
    assert.equal(resolveMissionIdentityBadge({ mission_id: missionId }), "CONTRACT_ACTIVE");
    assert.equal(resolveMissionIdentityBadge({ conversation_id: `engine:${missionId}` }), "CONTRACT_ACTIVE");
    assert.equal(resolveMissionIdentityBadge({
      mission_id: "other-id",
      conversation_id: `engine:${missionId}`,
    }), "OFF", "conflit d'identité: pas de badge CONTRACT_ACTIVE");
    const decorated = withMissionIdentityBadge({ id: missionId, status: "created" });
    assert.equal(decorated.identity_badge, "CONTRACT_ACTIVE");
    assert.equal("VERIFIED" in { OFF: 1, CANDIDATE: 1, CONTRACT_ACTIVE: 1 }, false);
    assert.notEqual(decorated.identity_badge, "VERIFIED");
  } finally {
    restoreEnv();
  }
});
