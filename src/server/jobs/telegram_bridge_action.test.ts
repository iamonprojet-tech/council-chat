// Pré-validation d'un clic d'approval — toutes les issues de refus.
//
// `describeApprovalAction` est le garde-fou qui rend le handler honnête : il
// décide, SANS rien consommer, si une décision peut être appliquée. Chaque motif
// de refus doit donc être atteignable et nommé.

import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { FrozenPatchReceipt } from "./deploy.ts";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-bridge-action-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");

const { db } = await import("../db.ts");
const { createApproval, getApproval } = await import("../telegram/approvals.ts");
const { deployApprovalId, planApprovalId } = await import("./deploy.ts").then(
  async function withPlanId(deployModule) {
    const bridge = await import("./telegram-bridge.ts");
    return { deployApprovalId: deployModule.deployApprovalId, planApprovalId: bridge.planApprovalId };
  },
);
const { describeApprovalAction } = await import("./telegram-bridge.ts");
const { QUARANTINE_VIA } = await import("./quarantine.ts");
const { appendRunEvent, createJob, getJob } = await import("./store.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

function receiptFor(jobId: string): FrozenPatchReceipt {
  return {
    baseSha: "a".repeat(40),
    commitSha: "b".repeat(40),
    treeSha: "c".repeat(40),
    diffSha256: createHash("sha256").update(jobId, "utf8").digest("hex"),
    diffBytes: 601,
  };
}

/** Job amené jusqu'à AWAITING_APPROVAL, avec son approval de plan exacte. */
function planJob(label: string) {
  const { job } = createJob({ plan: label });
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  const raw = JSON.stringify(job.intent);
  const approval = createApproval({
    id: planApprovalId(job.id),
    kind: "boby.job.gate",
    ref_id: job.id,
    subject: `boby-job:${job.id}`,
    payload: {
      job_id: job.id,
      intent_summary: raw.length > 500 ? `${raw.slice(0, 497)}...` : raw,
    },
  });
  return { jobId: job.id, approval };
}

function deployJob(label: string) {
  const { job } = createJob({ deploy: label });
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "ROUTED");
  const receipt = receiptFor(job.id);
  appendRunEvent(job.id, "WORKTREE_READY", { base_sha: receipt.baseSha });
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
  const raw = JSON.stringify(job.intent);
  const approval = createApproval({
    id: deployApprovalId(job.id, receipt),
    kind: "boby.deploy.gate",
    ref_id: job.id,
    subject: `boby-deploy:${job.id}`,
    payload: {
      job_id: job.id,
      intent_summary: raw,
      diff_bytes: receipt.diffBytes,
      diff_complete: true,
      diff_sha256: receipt.diffSha256,
      commit_sha: receipt.commitSha,
      base_sha: receipt.baseSha,
      tree_sha: receipt.treeSha,
      receipt_version: 2,
      branch: `feat/job-${job.id}`,
      agent_summary_bytes: 0,
    },
  });
  return { jobId: job.id, approval, receipt };
}

describe("pré-validation — décisions applicables", () => {
  it("accepte une approval de plan et nomme l'état cible", () => {
    const { jobId, approval } = planJob("ok");
    for (const [decision, target] of [
      ["approve", "ROUTED"], ["reject", "CANCELLED"], ["defer", "FROZEN"],
    ] as const) {
      const verdict = describeApprovalAction(approval, decision);
      assert.equal(verdict.ok, true, `${decision}: ${verdict.reason}`);
      assert.equal(verdict.target, target);
      assert.equal(verdict.jobId, jobId);
      assert.equal(verdict.code, "actionable");
    }
    appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
  });

  it("accepte une approval deploy dont le reçu est valide", () => {
    const { jobId, approval } = deployJob("ok");
    for (const [decision, target] of [
      ["approve", "FROZEN"], ["reject", "CANCELLED"], ["defer", "FROZEN"],
    ] as const) {
      const verdict = describeApprovalAction(approval, decision);
      assert.equal(verdict.ok, true, `${decision}: ${verdict.reason}`);
      assert.equal(verdict.target, target);
    }
    appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
  });
});

describe("pré-validation — refus", () => {
  it("refuse une approval qui n'est liée à aucun job", () => {
    const approval = createApproval({
      id: "hors-perimetre",
      kind: "boby.autre.gate",
      ref_id: null,
      subject: "quelque chose d'autre",
      payload: {},
    });
    const verdict = describeApprovalAction(approval, "approve");
    assert.equal(verdict.ok, false);
    assert.equal(verdict.code, "not_a_job_approval");
    assert.equal(verdict.jobId, "");
    assert.equal(verdict.target, "");
  });

  it("refuse un sujet illisible sur une approval de job", () => {
    const approval = createApproval({
      id: "sujet-casse",
      kind: "boby.deploy.gate",
      ref_id: "x",
      subject: "sujet sans préfixe",
      payload: {},
    });
    const verdict = describeApprovalAction(approval, "approve");
    assert.equal(verdict.ok, false);
    assert.equal(verdict.code, "subject_invalid");
  });

  it("refuse quand le job est introuvable", () => {
    const approval = createApproval({
      id: "job-fantome",
      kind: "boby.deploy.gate",
      ref_id: "fantome",
      subject: "boby-deploy:job-inexistant-xyz",
      payload: {},
    });
    const verdict = describeApprovalAction(approval, "approve");
    assert.equal(verdict.ok, false);
    assert.equal(verdict.code, "job_missing");
    assert.equal(verdict.jobId, "job-inexistant-xyz");
  });

  it("refuse un job en quarantaine, et le dit avec son motif", () => {
    const { jobId, approval } = deployJob("quarantaine");
    appendRunEvent(jobId, "FROZEN", {
      quarantine: true, reason: "deploy_advance_attempts_exhausted", via: QUARANTINE_VIA,
    });
    const verdict = describeApprovalAction(approval, "approve");
    assert.equal(verdict.ok, false);
    assert.equal(verdict.code, "job_quarantined");
    assert.match(verdict.reason, /deploy_advance_attempts_exhausted/);
    assert.match(verdict.reason, /resume/);
    appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
  });

  it("refuse un job gelé en quarantaine sans motif lisible", () => {
    const { jobId, approval } = deployJob("quarantaine-anonyme");
    appendRunEvent(jobId, "FROZEN", { quarantine: true, via: QUARANTINE_VIA });
    const verdict = describeApprovalAction(approval, "approve");
    assert.equal(verdict.code, "job_quarantined");
    assert.match(verdict.reason, /inconnu/);
    appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
  });

  it("refuse une approval deploy sans reçu v2 — le cas legacy", () => {
    const { job } = createJob({ legacy: "sans-recu" });
    appendRunEvent(job.id, "PARSED");
    appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
    appendRunEvent(job.id, "PLAN_READY");
    appendRunEvent(job.id, "AWAITING_APPROVAL");
    appendRunEvent(job.id, "ROUTED");
    appendRunEvent(job.id, "WORKTREE_READY", { base_sha: "a".repeat(40) });
    appendRunEvent(job.id, "RUNNING");
    appendRunEvent(job.id, "PATCH_READY");
    appendRunEvent(job.id, "AWAITING_DEPLOY_APPROVAL", {
      diff_bytes: 600, via: "patch_ready_auto_advance",
    });
    const approval = createApproval({
      id: "legacy-sans-recu",
      kind: "boby.deploy.gate",
      ref_id: job.id,
      subject: `boby-deploy:${job.id}`,
      payload: { job_id: job.id },
    });
    const verdict = describeApprovalAction(approval, "approve");
    assert.equal(verdict.ok, false);
    assert.equal(verdict.code, "receipt_v2_absent");
    assert.equal(verdict.jobId, job.id);
    appendRunEvent(job.id, "CANCELLED", { via: "fin-de-test" });
  });

  it("refuse une identité d'approval deploy périmée", () => {
    const { jobId } = deployJob("identite-deploy");
    // Approval d'identité divergente : même sujet, payload faux.
    const bogus = createApproval({
      id: "deploy-identite-fausse",
      kind: "boby.deploy.gate",
      ref_id: jobId,
      subject: `boby-deploy:${jobId}`,
      payload: { job_id: jobId, diff_bytes: 1 },
    });
    const verdict = describeApprovalAction(bogus, "approve");
    assert.equal(verdict.ok, false);
    assert.equal(verdict.code, "identity_mismatch");
    assert.match(verdict.reason, /identité d'approval périmée/);
    appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
  });

  it("refuse une identité d'approval de plan périmée", () => {
    const { jobId } = planJob("identite-plan");
    const bogus = createApproval({
      id: "plan-identite-fausse",
      kind: "boby.job.gate",
      ref_id: jobId,
      subject: `boby-job:${jobId}`,
      payload: { job_id: jobId, intent_summary: "autre chose" },
    });
    const verdict = describeApprovalAction(bogus, "approve");
    assert.equal(verdict.ok, false);
    assert.equal(verdict.code, "identity_mismatch");
    appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
  });

  it("refuse une transition illégale depuis l'état courant", () => {
    const { jobId, approval } = planJob("transition");
    // Le job repart : depuis ROUTED, `approve` viserait ROUTED — illégal.
    appendRunEvent(jobId, "ROUTED", { via: "hors-pipeline" });
    assert.equal(getJob(jobId)?.currentState, "ROUTED");
    const verdict = describeApprovalAction(approval, "approve");
    assert.equal(verdict.ok, false);
    assert.equal(verdict.code, "illegal_transition");
    assert.match(verdict.reason, /depuis ROUTED/);
    // `reject` reste possible : CANCELLED est atteignable depuis ROUTED.
    assert.equal(describeApprovalAction(approval, "reject").ok, true);
    assert.equal(getApproval(approval.id)?.status, "pending", "rien n'est consommé");
    appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
  });
});
