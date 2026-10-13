// Réconciliation des jobs au démarrage.
//
// Trois rattrapages, tous issus de la validation contradictoire :
//   * compteurs d'avancement orphelins (un job repris hériterait sinon de la
//     borne de son cycle précédent) ;
//   * approvals restées ouvertes sur un job gelé — c'est le filet qui rend sûre
//     l'absence d'atomicité entre l'écriture `FROZEN` et l'expiration ;
//   * application de la politique de bascule, fail-closed si elle manque ;
//   * rattrapage des décisions d'approval enregistrées sans effet — et la
//     garantie que ce rattrapage ne DÉGÈLE pas les cinq jobs legacy, ni ne
//     fabrique le reçu deploy v2 qui leur manque.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-jobs-boot-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");

const { db } = await import("../db.ts");
const { createApproval, getApproval } = await import("../telegram/approvals.ts");
const { appendRunEvent, createJob } = await import("./store.ts");
const {
  QUARANTINE_VIA,
  bumpAdvanceFailure,
  getAdvanceState,
  listQuarantineAcks,
  revokeQuarantineAck,
} = await import("./quarantine.ts");
const { invalidateDegradationCache } = await import("../health/degradation.ts");
const { QUARANTINE_POLICY_SCHEMA } = await import("../deploy/quarantine_policy.ts");
const { reconcileJobsAtBoot } = await import("./boot.ts");
const { appendRunEvent: appendEvent } = await import("./store.ts");
const { getJob, listJobEvents } = await import("./store.ts");
const { approvalReceiptKey, getApplication, recordApplicationIntent } =
  await import("./approval_application.ts");
const { decideApproval } = await import("../telegram/approvals.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

beforeEach(() => {
  invalidateDegradationCache();
});

const NOW_ISO = "2026-08-20T12:00:00Z";
const NOW_MS = Date.parse(NOW_ISO);
const FUTURE_ISO = "2026-09-30T23:59:59Z";

function writePolicy(name: string, entries: Array<{ job_id: string; reason: string }>, expiresAt: string): string {
  const path = join(TMP_DIR, name);
  writeFileSync(path, JSON.stringify({
    schema_version: QUARANTINE_POLICY_SCHEMA,
    release_id: "boot-test",
    acked_by: "release:boot-test",
    expires_at: expiresAt,
    expected: entries,
  }));
  return path;
}

/** Job gelé en quarantaine, avec une approval encore OUVERTE (cas du crash). */
function quarantinedWithOpenApproval(label: string): { jobId: string; approvalId: string } {
  const { job } = createJob({ boot: label });
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  const approval = createApproval({
    id: `boot${label}xx`,
    kind: "boby.deploy.gate",
    ref_id: job.id,
    subject: `boby-deploy:${job.id}`,
    payload: { job_id: job.id },
  });
  appendRunEvent(job.id, "FROZEN", {
    quarantine: true,
    reason: "deploy_receipt_v2_absent",
    via: QUARANTINE_VIA,
  });
  return { jobId: job.id, approvalId: approval.id };
}

function cleanup(jobId: string): void {
  appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
  revokeQuarantineAck(jobId);
  invalidateDegradationCache();
}

describe("réconciliation des jobs au boot", () => {
  it("expire l'approval restée ouverte sur un job gelé (rattrapage de crash)", () => {
    const { jobId, approvalId } = quarantinedWithOpenApproval("crash");
    assert.equal(getApproval(approvalId)?.status, "pending", "prémisse : approval ouverte");

    const report = reconcileJobsAtBoot({
      policyPath: writePolicy("p1.json", [], FUTURE_ISO),
      nowIso: NOW_ISO,
      nowMs: NOW_MS,
    });
    assert.equal(report.quarantined >= 1, true);
    assert.ok(report.approvalsExpired.includes(approvalId), "approval non rattrapée");
    assert.equal(getApproval(approvalId)?.status, "expired");
    assert.equal(report.degraded, true, "un gel non acquitté doit laisser dégradé");
    cleanup(jobId);
  });

  it("purge les compteurs d'un job qui a changé de phase", () => {
    const { job } = createJob({ boot: "compteur" });
    appendRunEvent(job.id, "PARSED");
    bumpAdvanceFailure({
      jobId: job.id,
      phase: "AWAITING_DEPLOY_APPROVAL",
      nextAtMs: NOW_MS + 60_000,
      lastError: "échec simulé",
      nowIso: NOW_ISO,
    });
    assert.equal(getAdvanceState(job.id, "AWAITING_DEPLOY_APPROVAL")?.attempts, 1);

    const report = reconcileJobsAtBoot({
      policyPath: writePolicy("p2.json", [], FUTURE_ISO),
      nowIso: NOW_ISO,
      nowMs: NOW_MS,
    });
    assert.ok(report.advanceStatesPruned >= 1);
    assert.equal(
      getAdvanceState(job.id, "AWAITING_DEPLOY_APPROVAL"),
      null,
      "compteur orphelin non purgé",
    );
    appendRunEvent(job.id, "CANCELLED", { via: "fin-de-test" });
  });

  it("applique la politique et rend le candidat non dégradé", () => {
    const { jobId } = quarantinedWithOpenApproval("politique");
    const report = reconcileJobsAtBoot({
      policyPath: writePolicy(
        "p3.json",
        [{ job_id: jobId, reason: "deploy_receipt_v2_absent" }],
        FUTURE_ISO,
      ),
      nowIso: NOW_ISO,
      nowMs: NOW_MS,
    });
    assert.equal(report.policyError, "");
    assert.equal(report.policy?.releaseId, "boot-test");
    assert.deepEqual(report.policy?.applied, [jobId]);
    assert.equal(report.degraded, false, "un gel déclaré et acquitté ne dégrade pas");
    assert.equal(
      listQuarantineAcks().some(function isJob(ack) { return ack.jobId === jobId; }),
      true,
    );
    cleanup(jobId);
  });

  it("une politique absente n'empêche pas le boot mais laisse DÉGRADÉ", () => {
    const { jobId } = quarantinedWithOpenApproval("absente");
    const report = reconcileJobsAtBoot({
      policyPath: join(TMP_DIR, "inexistante.json"),
      nowIso: NOW_ISO,
      nowMs: NOW_MS,
    });
    assert.equal(report.policy, null);
    assert.match(report.policyError, /politique de quarantaine introuvable/);
    assert.equal(
      report.degraded,
      true,
      "sans politique, la gate doit refuser la bascule",
    );
    cleanup(jobId);
  });

  it("une politique PÉRIMÉE laisse DÉGRADÉ", () => {
    const { jobId } = quarantinedWithOpenApproval("perimee");
    const report = reconcileJobsAtBoot({
      policyPath: writePolicy(
        "p4.json",
        [{ job_id: jobId, reason: "deploy_receipt_v2_absent" }],
        "2026-08-01T00:00:00Z",
      ),
      nowIso: NOW_ISO,
      nowMs: NOW_MS,
    });
    assert.equal(report.policy?.expired, true);
    assert.deepEqual(report.policy?.applied, []);
    assert.equal(report.degraded, true);
    cleanup(jobId);
  });

  it("est idempotente : deux boots consécutifs donnent le même état", () => {
    const { jobId, approvalId } = quarantinedWithOpenApproval("idem");
    const policyPath = writePolicy(
      "p5.json",
      [{ job_id: jobId, reason: "deploy_receipt_v2_absent" }],
      FUTURE_ISO,
    );
    const first = reconcileJobsAtBoot({ policyPath, nowIso: NOW_ISO, nowMs: NOW_MS });
    const second = reconcileJobsAtBoot({ policyPath, nowIso: NOW_ISO, nowMs: NOW_MS });
    assert.deepEqual(first.policy?.applied, second.policy?.applied);
    assert.equal(second.degraded, false);
    // La deuxième passe n'a plus rien à expirer : l'approval l'a déjà été.
    assert.deepEqual(second.approvalsExpired, []);
    assert.equal(getApproval(approvalId)?.status, "expired");
    cleanup(jobId);
  });
});

// ---------------------------------------------------------------------------
// Les cinq jobs legacy de la release
// ---------------------------------------------------------------------------

/** Les cinq payloads réellement relevés en base le 2026-08-20. */
const REAL_LEGACY_PAYLOADS: ReadonlyArray<{ label: string; diffBytes: number; council: boolean }> = [
  { label: "1e0e2151", diffBytes: 600, council: false },
  { label: "34f2e8a0", diffBytes: 601, council: false },
  { label: "774d1f0f", diffBytes: 508, council: true },
  { label: "dd234f2e", diffBytes: 364, council: true },
  { label: "e67e5645", diffBytes: 371, council: true },
];

/**
 * Job historique : `AWAITING_DEPLOY_APPROVAL` SANS reçu deploy v2, puis gelé en
 * quarantaine — exactement l'état des cinq jobs de production.
 */
function legacyQuarantined(fixture: { label: string; diffBytes: number; council: boolean }): {
  jobId: string;
  approvalId: string;
} {
  const { job } = createJob({ legacy: fixture.label });
  appendEvent(job.id, "PARSED");
  appendEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendEvent(job.id, "PLAN_READY");
  appendEvent(job.id, "AWAITING_APPROVAL");
  appendEvent(job.id, "ROUTED");
  appendEvent(job.id, "WORKTREE_READY", { base_sha: "a".repeat(40) });
  appendEvent(job.id, "RUNNING");
  appendEvent(job.id, "PATCH_READY");
  const payload: Record<string, unknown> = {
    diff_bytes: fixture.diffBytes,
    via: "patch_ready_auto_advance",
  };
  if (fixture.council) payload.council_run = true;
  appendEvent(job.id, "AWAITING_DEPLOY_APPROVAL", payload);
  const approval = createApproval({
    id: `legacy-${fixture.label}`,
    kind: "boby.deploy.gate",
    ref_id: job.id,
    subject: `boby-deploy:${job.id}`,
    payload: { job_id: job.id },
  });
  appendEvent(job.id, "FROZEN", {
    quarantine: true,
    reason: "deploy_receipt_v2_absent",
    via: QUARANTINE_VIA,
  });
  return { jobId: job.id, approvalId: approval.id };
}

function receiptFieldsIn(jobId: string): number {
  return listJobEvents(jobId).filter(function hasReceipt(event) {
    const payload = event.payload;
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return false;
    return (payload as Record<string, unknown>).receipt_version !== undefined;
  }).length;
}

describe("les cinq jobs legacy traversent le boot sans rien fabriquer", () => {
  it("restent gelés, sans reçu v2, même avec une décision enregistrée sur eux", () => {
    const fixtures = REAL_LEGACY_PAYLOADS.map(legacyQuarantined);
    const policyPath = writePolicy(
      "legacy-policy.json",
      fixtures.map(function toEntry(fixture) {
        return { job_id: fixture.jobId, reason: "deploy_receipt_v2_absent" };
      }),
      FUTURE_ISO,
    );

    // Sur DEUX d'entre eux, une décision a été enregistrée et jamais appliquée :
    // c'est précisément ce que le nouveau rattrapage rejoue au boot. Il ne doit
    // ni les dégeler, ni leur inventer le reçu v2 qui leur manque.
    for (const fixture of fixtures.slice(0, 2)) {
      const approval = getApproval(fixture.approvalId);
      assert.ok(approval);
      recordApplicationIntent({
        approvalId: fixture.approvalId,
        decision: "approve",
        jobId: fixture.jobId,
        target: "FROZEN",
        receiptKey: approvalReceiptKey(approval),
      });
      decideApproval(fixture.approvalId, "approve", { actor: "telegram:42" });
    }

    const eventsBefore = fixtures.map(function count(fixture) {
      return listJobEvents(fixture.jobId).length;
    });

    const report = reconcileJobsAtBoot({ policyPath, nowIso: NOW_ISO, nowMs: NOW_MS });

    for (const [index, fixture] of fixtures.entries()) {
      assert.equal(getJob(fixture.jobId)?.currentState, "FROZEN", `${fixture.jobId} dégelé`);
      assert.equal(
        listJobEvents(fixture.jobId).length,
        eventsBefore[index],
        `${fixture.jobId} a reçu un event au boot`,
      );
      assert.equal(receiptFieldsIn(fixture.jobId), 0, `reçu v2 fabriqué pour ${fixture.jobId}`);
    }
    // Les deux décisions sont refusées avec un motif — visibles, jamais muettes.
    assert.equal(report.approvals.refused.length, 2);
    for (const fixture of fixtures.slice(0, 2)) {
      assert.equal(getApplication(fixture.approvalId)?.state, "failed");
      assert.match(
        report.approvals.refused.find(function isOurs(entry) {
          return entry.approvalId === fixture.approvalId;
        })!.reason,
        /quarantaine|reçu deploy v2 absent/,
      );
    }
    // Les cinq quarantaines sont acquittées : la gate est satisfaite sans mentir.
    assert.equal(report.policy?.applied.length, 5);
    assert.equal(report.degraded, false);

    for (const fixture of fixtures) cleanup(fixture.jobId);
  });
});
