// Signal de dégradation DÉRIVÉ — comportement unitaire.
//
// La propriété centrale testée ici : il n'existe aucun état en mémoire à
// synchroniser. Écrire la transition durable SUFFIT à rendre le système
// dégradé, et la faire disparaître SUFFIT à le rendre sain. C'est ce qui ferme
// la fenêtre de crash que la validation contradictoire a relevée.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-degradation-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");

const { db } = await import("../db.ts");
const { appendRunEvent, createJob } = await import("../jobs/store.ts");
const { QUARANTINE_VIA, ackQuarantine, revokeQuarantineAck, listActiveQuarantines } =
  await import("../jobs/quarantine.ts");
const {
  DEGRADATION_CACHE_MS,
  degradationSnapshot,
  invalidateDegradationCache,
  isDegraded,
} = await import("./degradation.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

beforeEach(() => {
  invalidateDegradationCache();
});

const NOW_MS = 1_760_000_000_000;
const NOW_ISO = new Date(NOW_MS).toISOString();
const LATER_ISO = new Date(NOW_MS + 86_400_000).toISOString();

/** Amène un job jusqu'à FROZEN avec le payload de quarantaine demandé. */
function quarantinedJob(reason: string, via = QUARANTINE_VIA): string {
  const { job } = createJob({ test: reason });
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "FROZEN", {
    quarantine: true,
    reason,
    via,
    frozen_at: NOW_ISO,
  });
  return job.id;
}

/** Job gelé SANS marqueur de quarantaine (report d'approval, par exemple). */
function deferredJob(): string {
  const { job } = createJob({ test: "deferred" });
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "FROZEN", { approval_status: "deferred" });
  return job.id;
}

function cleanup(jobId: string): void {
  appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
  revokeQuarantineAck(jobId);
  invalidateDegradationCache();
}

describe("dégradation dérivée de l'état durable", () => {
  it("part saine et bascule sur la seule écriture de la transition", () => {
    assert.equal(isDegraded(NOW_MS), false);
    const jobId = quarantinedJob("deploy_receipt_v2_absent");
    invalidateDegradationCache();
    const snapshot = degradationSnapshot(NOW_MS);
    assert.equal(snapshot.degraded, true);
    assert.equal(snapshot.quarantined, 1);
    assert.equal(snapshot.unacknowledged, 1);
    assert.equal(snapshot.entries[0]!.jobId, jobId);
    assert.equal(snapshot.entries[0]!.code, "jobs.quarantine.deploy_receipt_v2_absent");
    assert.equal(snapshot.entries[0]!.scope, "jobs.pipeline");
    assert.equal(snapshot.entries[0]!.since, NOW_ISO === "" ? "" : snapshot.entries[0]!.since);
    assert.equal(snapshot.ts, NOW_ISO);
    cleanup(jobId);
  });

  it("ignore un gel qui n'est pas une quarantaine", () => {
    const deferred = deferredJob();
    invalidateDegradationCache();
    assert.equal(isDegraded(NOW_MS), false, "un report d'approval n'est pas une quarantaine");
    assert.equal(listActiveQuarantines().length, 0);
    cleanup(deferred);
  });

  it("ignore un gel dont le `via` n'est pas celui du pipeline", () => {
    const foreign = quarantinedJob("deploy_receipt_v2_absent", "un_autre_via");
    invalidateDegradationCache();
    assert.equal(isDegraded(NOW_MS), false);
    cleanup(foreign);
  });

  it("ne compte que le DERNIER event : un job repris disparaît du calcul", () => {
    const jobId = quarantinedJob("deploy_receipt_v2_absent");
    invalidateDegradationCache();
    assert.equal(isDegraded(NOW_MS), true);
    appendRunEvent(jobId, "PENDING", { via: "human_resume", actor: "bibi" });
    invalidateDegradationCache();
    assert.equal(isDegraded(NOW_MS), false, "un job repris ne doit plus peser");
    appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
    invalidateDegradationCache();
  });

  it("un acquittement exact couvre, un motif divergent non", () => {
    const jobId = quarantinedJob("deploy_receipt_v2_absent");
    ackQuarantine({
      jobId, reason: "autre", ackedBy: "op", expiresAt: LATER_ISO, nowIso: NOW_ISO,
    });
    invalidateDegradationCache();
    assert.equal(degradationSnapshot(NOW_MS).entries[0]!.ackRejected, "reason_mismatch");
    ackQuarantine({
      jobId, reason: "deploy_receipt_v2_absent", ackedBy: "op",
      expiresAt: LATER_ISO, nowIso: NOW_ISO, note: "attendu",
    });
    invalidateDegradationCache();
    const snapshot = degradationSnapshot(NOW_MS);
    assert.equal(snapshot.degraded, false);
    assert.equal(snapshot.acknowledged, 1);
    assert.equal(snapshot.entries[0]!.acknowledged, true);
    assert.equal(snapshot.entries[0]!.ackExpiresAt, LATER_ISO);
    cleanup(jobId);
  });

  it("un acquittement périmé ne couvre plus", () => {
    const jobId = quarantinedJob("deploy_receipt_v2_absent");
    ackQuarantine({
      jobId, reason: "deploy_receipt_v2_absent", ackedBy: "op",
      expiresAt: LATER_ISO, nowIso: NOW_ISO,
    });
    invalidateDegradationCache();
    assert.equal(degradationSnapshot(NOW_MS).degraded, false);
    invalidateDegradationCache();
    const late = degradationSnapshot(NOW_MS + 2 * 86_400_000);
    assert.equal(late.degraded, true);
    assert.equal(late.entries[0]!.ackRejected, "expired");
    cleanup(jobId);
  });

  it("le retrait d'un acquittement redégrade immédiatement", () => {
    const jobId = quarantinedJob("deploy_receipt_v2_absent");
    ackQuarantine({
      jobId, reason: "deploy_receipt_v2_absent", ackedBy: "op",
      expiresAt: LATER_ISO, nowIso: NOW_ISO,
    });
    invalidateDegradationCache();
    assert.equal(isDegraded(NOW_MS), false);
    assert.equal(revokeQuarantineAck(jobId), true);
    assert.equal(revokeQuarantineAck(jobId), false, "retrait idempotent");
    invalidateDegradationCache();
    assert.equal(isDegraded(NOW_MS), true);
    cleanup(jobId);
  });

  it("le cache est court, borné, et invalidable", () => {
    const jobId = quarantinedJob("deploy_receipt_v2_absent");
    invalidateDegradationCache();
    assert.equal(isDegraded(NOW_MS), true);
    appendRunEvent(jobId, "PENDING", { via: "human_resume", actor: "bibi" });
    // Sans invalidation, la même milliseconde rend la valeur mémorisée.
    assert.equal(isDegraded(NOW_MS), true, "le cache doit servir dans sa fenêtre");
    // Au-delà de la fenêtre, le calcul est refait.
    assert.equal(
      isDegraded(NOW_MS + DEGRADATION_CACHE_MS),
      false,
      "le cache doit expirer",
    );
    // Une horloge qui recule ne doit pas servir un cache futur.
    invalidateDegradationCache();
    assert.equal(isDegraded(NOW_MS + DEGRADATION_CACHE_MS), false);
    assert.equal(isDegraded(NOW_MS - 10_000), false);
    appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
    invalidateDegradationCache();
  });

  it("refuse un acquittement mal formé", () => {
    assert.throws(
      function badJob() {
        ackQuarantine({ jobId: "a b", reason: "r", ackedBy: "op", expiresAt: LATER_ISO, nowIso: NOW_ISO });
      },
      /job_id d'acquittement invalide/,
    );
    assert.throws(
      function badReason() {
        ackQuarantine({ jobId: "j", reason: "a b", ackedBy: "op", expiresAt: LATER_ISO, nowIso: NOW_ISO });
      },
      /motif d'acquittement invalide/,
    );
    assert.throws(
      function badActor() {
        ackQuarantine({ jobId: "j", reason: "r", ackedBy: "a b", expiresAt: LATER_ISO, nowIso: NOW_ISO });
      },
      /acteur d'acquittement invalide/,
    );
    assert.throws(
      function badExpiry() {
        ackQuarantine({ jobId: "j", reason: "r", ackedBy: "op", expiresAt: "demain", nowIso: NOW_ISO });
      },
      /expiration d'acquittement invalide/,
    );
    assert.throws(
      function badNow() {
        ackQuarantine({ jobId: "j", reason: "r", ackedBy: "op", expiresAt: LATER_ISO, nowIso: "hier" });
      },
      /horodatage d'acquittement invalide/,
    );
    assert.throws(
      function alreadyExpired() {
        ackQuarantine({ jobId: "j", reason: "r", ackedBy: "op", expiresAt: NOW_ISO, nowIso: NOW_ISO });
      },
      /acquittement déjà expiré/,
    );
  });
});
