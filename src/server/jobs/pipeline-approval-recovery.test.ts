// Reprise durable des décisions humaines après crash du callback Telegram.
// Aucun client Telegram ni fournisseur externe n'est configuré ici.

import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { FrozenPatchReceipt } from "./deploy.ts";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-pipeline-approval-recovery-"));
const REPO_ROOT = join(TMP_DIR, "repo");
const WORKTREE_ROOT_RAW = join(TMP_DIR, "worktrees");
mkdirSync(WORKTREE_ROOT_RAW, { recursive: true });
chmodSync(WORKTREE_ROOT_RAW, 0o700);
const WORKTREE_ROOT = realpathSync(WORKTREE_ROOT_RAW);
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.BOBY_REPO_ROOT = REPO_ROOT;
process.env.BOBY_WORKTREE_DIR = WORKTREE_ROOT;
process.env.BOBY_COUNCIL_ENABLED = "0";

spawnSync("git", ["init", "-b", "main", REPO_ROOT]);
spawnSync("git", ["-C", REPO_ROOT, "config", "user.email", "test@boby.local"]);
spawnSync("git", ["-C", REPO_ROOT, "config", "user.name", "boby-test"]);
spawnSync("git", ["-C", REPO_ROOT, "config", "core.ignoreCase", "false"]);
spawnSync("git", ["-C", REPO_ROOT, "config", "core.fileMode", "true"]);
writeFileSync(join(REPO_ROOT, "README.md"), "# test repo\n");
spawnSync("git", ["-C", REPO_ROOT, "add", "README.md"]);
spawnSync("git", ["-C", REPO_ROOT, "commit", "-m", "init"]);

const { db } = await import("../db.ts");
const {
  attachTelegramMessage,
  createApproval,
  decideApproval,
  getApproval,
} = await import("../telegram/approvals.ts");
const { deployApprovalId } = await import("./deploy.ts");
const {
  currentDeployApprovalId,
  currentPlanApprovalId,
  finalizeApprovedDeployReceipt,
  onApprovalDecided,
  planApprovalId,
  sendApprovalToTelegram,
} = await import("./telegram-bridge.ts");
const { createPipeline } = await import("./pipeline.ts");
const {
  HashChainError,
  appendRunEvent,
  createJob,
  getJob,
  listJobEvents,
  resumeFrozenJob,
  verifyHashChain,
} = await import("./store.ts");

after(() => {
  try {
    db.close();
  } catch {
    // ignore
  }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

function setupAwaitingPlan(intent: unknown): string {
  const { job } = createJob(intent);
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  return job.id;
}

function receiptFor(jobId: string): FrozenPatchReceipt {
  return {
    baseSha: "a".repeat(40),
    commitSha: "b".repeat(40),
    treeSha: "c".repeat(40),
    diffSha256: createHash("sha256").update(jobId, "utf8").digest("hex"),
    diffBytes: 1,
  };
}

function setupAwaitingDeploy(intent: unknown): {
  jobId: string;
  receipt: FrozenPatchReceipt;
} {
  const { job } = createJob(intent);
  const receipt = receiptFor(job.id);
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "ROUTED");
  appendRunEvent(job.id, "WORKTREE_READY", {
    worktree_path: join(WORKTREE_ROOT, job.id),
    branch: `feat/job-${job.id}`,
    base_sha: receipt.baseSha,
  });
  appendRunEvent(job.id, "RUNNING");
  appendRunEvent(job.id, "PATCH_READY");
  appendRunEvent(job.id, "AWAITING_DEPLOY_APPROVAL", {
    receipt_version: 2,
    base_sha: receipt.baseSha,
    commit_sha: receipt.commitSha,
    tree_sha: receipt.treeSha,
    diff_sha256: receipt.diffSha256,
    diff_bytes: receipt.diffBytes,
    branch: `feat/job-${job.id}`,
    agent_summary: "",
  });
  return { jobId: job.id, receipt };
}

function createPlanApproval(jobId: string) {
  const job = getJob(jobId);
  assert.ok(job);
  return createApproval({
    id: planApprovalId(jobId),
    kind: "boby.job.gate",
    ref_id: jobId,
    subject: `boby-job:${jobId}`,
    payload: {
      job_id: jobId,
      intent_summary: summarizeTestIntent(job.intent),
    },
  });
}

function createDeployApproval(jobId: string, receipt: FrozenPatchReceipt) {
  const job = getJob(jobId);
  assert.ok(job);
  return createApproval({
    id: deployApprovalId(jobId, receipt),
    kind: "boby.deploy.gate",
    ref_id: jobId,
    subject: `boby-deploy:${jobId}`,
    payload: {
      job_id: jobId,
      intent_summary: summarizeTestIntent(job.intent),
      diff_bytes: receipt.diffBytes,
      diff_complete: true,
      diff_sha256: receipt.diffSha256,
      commit_sha: receipt.commitSha,
      base_sha: receipt.baseSha,
      tree_sha: receipt.treeSha,
      receipt_version: 2,
      branch: `feat/job-${jobId}`,
      agent_summary_bytes: 0,
    },
  });
}

function summarizeTestIntent(intent: unknown): string {
  const raw = typeof intent === "string" ? intent : JSON.stringify(intent);
  return raw.length > 500 ? `${raw.slice(0, 497)}...` : raw;
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(
  predicate: () => boolean,
  description: string,
  timeoutMs = 5000,
): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) return;
    await sleep(20);
  }
  throw new Error(`timeout: ${description}`);
}

describe("pipeline approval recovery", () => {
  it("rejoue approve/reject/defer du plan après crash du callback", async () => {
    const approvedJob = setupAwaitingPlan({ decision: "approve" });
    const rejectedJob = setupAwaitingPlan({ decision: "reject" });
    const deferredJob = setupAwaitingPlan({ decision: "defer" });
    const approved = createPlanApproval(approvedJob);
    const rejected = createPlanApproval(rejectedJob);
    const deferred = createPlanApproval(deferredJob);
    assert.equal(decideApproval(approved.id, "approve"), true);
    assert.equal(decideApproval(rejected.id, "reject"), true);
    assert.equal(decideApproval(deferred.id, "defer"), true);

    const pipeline = createPipeline({
      pollMs: 10,
      autoApprove: false,
      onAwaitingApproval: sendApprovalToTelegram,
      teardownOnTerminal: false,
    });
    pipeline.start();
    try {
      await waitUntil(
        () => listJobEvents(approvedJob).some((event) => event.toState === "ROUTED"),
        "approval plan approuvée non rejouée",
      );
      await waitUntil(
        () => getJob(rejectedJob)?.currentState === "CANCELLED",
        "approval plan rejetée non rejouée",
      );
      await waitUntil(
        () => getJob(deferredJob)?.currentState === "FROZEN",
        "approval plan différée non rejouée",
      );
    } finally {
      await pipeline.stop();
    }
  });

  it("persiste la demande plan même si Telegram est absent", async () => {
    const jobId = setupAwaitingPlan({ delivery: "offline" });
    const pipeline = createPipeline({
      pollMs: 10,
      autoApprove: false,
      onAwaitingApproval: sendApprovalToTelegram,
      teardownOnTerminal: false,
    });
    pipeline.start();
    try {
      await waitUntil(
        () => getApproval(planApprovalId(jobId)) !== null,
        "approval durable non créée sans Telegram",
      );
    } finally {
      await pipeline.stop();
    }
    assert.equal(getApproval(planApprovalId(jobId))?.status, "pending");
    assert.equal(getJob(jobId)?.currentState, "AWAITING_APPROVAL");
  });

  it("rejoue reject/defer deploy après crash du callback", async () => {
    const rejected = setupAwaitingDeploy({ decision: "reject" });
    const deferred = setupAwaitingDeploy({ decision: "defer" });
    const rejectedApproval = createDeployApproval(rejected.jobId, rejected.receipt);
    const deferredApproval = createDeployApproval(deferred.jobId, deferred.receipt);
    assert.equal(decideApproval(rejectedApproval.id, "reject"), true);
    assert.equal(decideApproval(deferredApproval.id, "defer"), true);

    const pipeline = createPipeline({
      pollMs: 10,
      onApprovedDeploy: finalizeApprovedDeployReceipt,
      teardownOnTerminal: false,
    });
    pipeline.start();
    try {
      await waitUntil(
        () => getJob(rejected.jobId)?.currentState === "CANCELLED",
        "approval deploy rejetée non rejouée",
      );
      await waitUntil(
        () => getJob(deferred.jobId)?.currentState === "FROZEN",
        "approval deploy différée non rejouée",
      );
    } finally {
      await pipeline.stop();
    }
  });

  it("gèle explicitement les approvals plan et deploy expirées", async () => {
    const planJob = setupAwaitingPlan({ expired: "plan" });
    const deployJob = setupAwaitingDeploy({ expired: "deploy" });
    const planApproval = createPlanApproval(planJob);
    const deployApproval = createDeployApproval(deployJob.jobId, deployJob.receipt);
    const decidedAt = new Date().toISOString();
    db.prepare(
      "UPDATE approvals SET status = 'expired', decided_by = 'system', decided_at = ? WHERE id IN (?, ?)",
    ).run(decidedAt, planApproval.id, deployApproval.id);

    const pipeline = createPipeline({ pollMs: 10, teardownOnTerminal: false });
    pipeline.start();
    try {
      await waitUntil(
        () => getJob(planJob)?.currentState === "FROZEN",
        "approval plan expirée non gelée",
      );
      await waitUntil(
        () => getJob(deployJob.jobId)?.currentState === "FROZEN",
        "approval deploy expirée non gelée",
      );
    } finally {
      await pipeline.stop();
    }
  });

  it("une reprise après defer crée une nouvelle génération d'approval", async () => {
    const planJobId = setupAwaitingPlan({ resume: "plan" });
    const firstPlan = createPlanApproval(planJobId);
    assert.equal(decideApproval(firstPlan.id, "defer"), true);
    assert.equal(onApprovalDecided(firstPlan.id, "defer").transitioned, true);
    assert.equal(getJob(planJobId)?.currentState, "FROZEN");
    resumeFrozenJob(planJobId, "telegram:42");

    const pipeline = createPipeline({
      pollMs: 10,
      autoApprove: false,
      onAwaitingApproval: sendApprovalToTelegram,
      teardownOnTerminal: false,
    });
    pipeline.start();
    try {
      await waitUntil(
        () => getJob(planJobId)?.currentState === "AWAITING_APPROVAL",
        "job plan repris non revenu à l'approval",
      );
      await waitUntil(
        () => getApproval(currentPlanApprovalId(planJobId)) !== null,
        "nouvelle génération plan absente",
      );
    } finally {
      await pipeline.stop();
    }
    const secondPlanId = currentPlanApprovalId(planJobId);
    assert.notEqual(secondPlanId, firstPlan.id);
    assert.equal(getApproval(firstPlan.id)?.status, "deferred");
    assert.equal(getApproval(secondPlanId)?.status, "pending");

    const deploy = setupAwaitingDeploy({ resume: "deploy" });
    const firstDeploy = createDeployApproval(deploy.jobId, deploy.receipt);
    assert.equal(decideApproval(firstDeploy.id, "defer"), true);
    assert.equal(onApprovalDecided(firstDeploy.id, "defer").transitioned, true);
    resumeFrozenJob(deploy.jobId, "telegram:42");
    appendRunEvent(deploy.jobId, "PARSED");
    appendRunEvent(deploy.jobId, "PREFLIGHT_ESTIMATED");
    appendRunEvent(deploy.jobId, "PLAN_READY");
    appendRunEvent(deploy.jobId, "AWAITING_APPROVAL");
    appendRunEvent(deploy.jobId, "ROUTED");
    appendRunEvent(deploy.jobId, "WORKTREE_READY", {
      worktree_path: join(WORKTREE_ROOT, deploy.jobId),
      branch: `feat/job-${deploy.jobId}`,
      base_sha: deploy.receipt.baseSha,
    });
    appendRunEvent(deploy.jobId, "RUNNING");
    appendRunEvent(deploy.jobId, "PATCH_READY");
    appendRunEvent(deploy.jobId, "AWAITING_DEPLOY_APPROVAL", {
      receipt_version: 2,
      base_sha: deploy.receipt.baseSha,
      commit_sha: deploy.receipt.commitSha,
      tree_sha: deploy.receipt.treeSha,
      diff_sha256: deploy.receipt.diffSha256,
      diff_bytes: deploy.receipt.diffBytes,
      branch: `feat/job-${deploy.jobId}`,
      agent_summary: "",
    });
    assert.notEqual(
      currentDeployApprovalId(deploy.jobId, deploy.receipt),
      firstDeploy.id,
    );
  });

  it("refuse une approval durable dont l'identité ne correspond pas au job", async () => {
    const jobId = setupAwaitingPlan({ guarded: true });
    const approval = createApproval({
      id: planApprovalId(jobId),
      kind: "boby.job.gate",
      ref_id: jobId,
      subject: `boby-job:${jobId}`,
      payload: { job_id: jobId, intent_summary: "substitution" },
    });
    assert.equal(decideApproval(approval.id, "approve"), true);
    const errors: unknown[] = [];
    const pipeline = createPipeline({
      pollMs: 10,
      teardownOnTerminal: false,
      onError: (error) => errors.push(error),
    });
    pipeline.start();
    try {
      await waitUntil(() => errors.length > 0, "identité étrangère non refusée");
    } finally {
      await pipeline.stop();
    }
    assert.equal(getJob(jobId)?.currentState, "AWAITING_APPROVAL");
    assert.match(String(errors[0]), /Identité de l'approval plan incohérente/);
  });

  it("ne laisse pas 50 demandes livrées affamer la 51e déjà approuvée", async () => {
    for (let index = 0; index < 50; index += 1) {
      const pending = setupAwaitingDeploy({ index });
      const approval = createDeployApproval(pending.jobId, pending.receipt);
      assert.equal(attachTelegramMessage(approval.id, 999, index + 1), true);
    }
    const target = setupAwaitingDeploy({ index: 50 });
    const targetApproval = createDeployApproval(target.jobId, target.receipt);
    assert.equal(decideApproval(targetApproval.id, "approve"), true);

    const pipeline = createPipeline({
      pollMs: 10,
      onApprovedDeploy: finalizeApprovedDeployReceipt,
      teardownOnTerminal: false,
    });
    pipeline.start();
    try {
      await waitUntil(
        () => getJob(target.jobId)?.currentState === "FROZEN",
        "51e approval deploy approuvée affamée par la première page",
      );
    } finally {
      await pipeline.stop();
    }
    const lastEvent = listJobEvents(target.jobId).at(-1);
    assert.equal(lastEvent?.toState, "FROZEN");
    assert.equal(
      (lastEvent?.payload as Record<string, unknown>).remote_side_effect,
      false,
    );
  });

  it("refuse tout append et toute reprise si la chaîne durable est corrompue", async () => {
    const jobId = setupAwaitingPlan({ corrupt: true });
    const approval = createPlanApproval(jobId);
    assert.equal(decideApproval(approval.id, "approve"), true);
    db.prepare(
      "UPDATE job_events SET hash = ? WHERE job_id = ? AND seq = 1",
    ).run("0".repeat(64), jobId);
    assert.equal(verifyHashChain(jobId).ok, false);
    assert.throws(
      () => appendRunEvent(jobId, "ROUTED"),
      (error: unknown) => error instanceof HashChainError,
    );

    const errors: unknown[] = [];
    const pipeline = createPipeline({
      pollMs: 10,
      teardownOnTerminal: false,
      onError: (error) => errors.push(error),
    });
    pipeline.start();
    try {
      await waitUntil(
        () => errors.some((error) => error instanceof HashChainError),
        "chaîne corrompue non signalée",
      );
    } finally {
      await pipeline.stop();
    }
    assert.equal(getJob(jobId)?.currentState, "AWAITING_APPROVAL");
  });
});
