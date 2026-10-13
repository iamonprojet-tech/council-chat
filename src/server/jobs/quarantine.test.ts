// État durable des quarantaines et des compteurs — surface complète.
//
// Ces fonctions portent la borne inter-redémarrages et la réconciliation de
// boot : leurs cas limites (payload illisible, motif absent, phase inconnue,
// compteur orphelin) doivent être tenus explicitement, pas par accident.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-quarantine-unit-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");

const { db } = await import("../db.ts");
const { appendRunEvent, createJob } = await import("./store.ts");
const {
  QUARANTINE_VIA,
  ackQuarantine,
  bumpAdvanceFailure,
  clearAdvanceState,
  clearAllAdvanceState,
  getAdvanceState,
  judgeQuarantines,
  listActiveQuarantines,
  listAdvanceStates,
  listQuarantineAcks,
  reconcileAdvanceStateAtBoot,
  revokeQuarantineAck,
} = await import("./quarantine.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

const NOW_ISO = "2026-08-20T12:00:00Z";
const FUTURE_ISO = "2026-09-30T23:59:59Z";

function jobFrozenWith(payload: unknown): string {
  const { job } = createJob({ q: "unit" });
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "FROZEN", payload);
  return job.id;
}

function cleanup(jobId: string): void {
  appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
  revokeQuarantineAck(jobId);
  clearAllAdvanceState(jobId);
}

describe("lecture des quarantaines actives", () => {
  it("ignore un payload sans motif exploitable", () => {
    // `reason` absent : on ne fabrique pas de motif, la quarantaine n'est pas
    // reconnue — mieux vaut ne rien compter qu'inventer une étiquette.
    const noReason = jobFrozenWith({ quarantine: true, via: QUARANTINE_VIA });
    assert.equal(
      listActiveQuarantines().some(function isJob(q) { return q.jobId === noReason; }),
      false,
    );
    // Motif d'un type inattendu : même traitement.
    const badReason = jobFrozenWith({ quarantine: true, via: QUARANTINE_VIA, reason: 42 });
    assert.equal(
      listActiveQuarantines().some(function isJob(q) { return q.jobId === badReason; }),
      false,
    );
    cleanup(noReason);
    cleanup(badReason);
  });

  it("ignore un payload non-objet ou nul", () => {
    const scalar = jobFrozenWith("gelé");
    const empty = jobFrozenWith(null);
    const listed = listActiveQuarantines().map(function toId(q) { return q.jobId; });
    assert.equal(listed.includes(scalar), false);
    assert.equal(listed.includes(empty), false);
    cleanup(scalar);
    cleanup(empty);
  });

  it("expose seq et horodatage du gel", () => {
    const jobId = jobFrozenWith({
      quarantine: true, via: QUARANTINE_VIA, reason: "deploy_receipt_v2_absent",
    });
    const found = listActiveQuarantines().find(function isJob(q) { return q.jobId === jobId; });
    assert.ok(found);
    assert.equal(found.reason, "deploy_receipt_v2_absent");
    assert.equal(found.seq, 6, "le gel est le 6e event de la chaîne");
    assert.match(found.frozenAt, /^\d{4}-\d{2}-\d{2}T/);
    cleanup(jobId);
  });
});

describe("acquittements", () => {
  it("juge chaque quarantaine et nomme le motif du refus", () => {
    const jobId = jobFrozenWith({
      quarantine: true, via: QUARANTINE_VIA, reason: "deploy_receipt_v2_absent",
    });
    let verdict = judgeQuarantines(NOW_ISO).find(function isJob(v) {
      return v.quarantine.jobId === jobId;
    });
    assert.ok(verdict);
    assert.equal(verdict.ack, null);
    assert.equal(verdict.ackRejected, "");

    ackQuarantine({ jobId, reason: "autre", ackedBy: "op", expiresAt: FUTURE_ISO, nowIso: NOW_ISO });
    verdict = judgeQuarantines(NOW_ISO).find(function isJob(v) {
      return v.quarantine.jobId === jobId;
    });
    assert.equal(verdict?.ackRejected, "reason_mismatch");

    ackQuarantine({
      jobId, reason: "deploy_receipt_v2_absent", ackedBy: "op",
      expiresAt: FUTURE_ISO, nowIso: NOW_ISO, note: "attendu",
    });
    verdict = judgeQuarantines(NOW_ISO).find(function isJob(v) {
      return v.quarantine.jobId === jobId;
    });
    assert.equal(verdict?.ack?.note, "attendu");
    assert.equal(verdict?.ackRejected, "");

    // Périmé.
    verdict = judgeQuarantines("2026-12-31T00:00:00Z").find(function isJob(v) {
      return v.quarantine.jobId === jobId;
    });
    assert.equal(verdict?.ackRejected, "expired");
    assert.equal(
      listQuarantineAcks().some(function isJob(ack) { return ack.jobId === jobId; }),
      true,
    );
    cleanup(jobId);
  });

  it("le retrait d'un acquittement inexistant est un no-op", () => {
    assert.equal(revokeQuarantineAck("jamais-vu"), false);
  });
});

describe("compteurs d'avancement durables", () => {
  it("incrémente, relit, et efface par phase", () => {
    const { job } = createJob({ q: "compteur" });
    assert.equal(getAdvanceState(job.id, "AWAITING_DEPLOY_APPROVAL"), null);

    const first = bumpAdvanceFailure({
      jobId: job.id, phase: "AWAITING_DEPLOY_APPROVAL",
      nextAtMs: 1_000, lastError: "erreur 1", nowIso: NOW_ISO,
    });
    assert.equal(first.attempts, 1);
    const second = bumpAdvanceFailure({
      jobId: job.id, phase: "AWAITING_DEPLOY_APPROVAL",
      nextAtMs: 2_000, lastError: "erreur 2", nowIso: NOW_ISO,
    });
    assert.equal(second.attempts, 2, "le compteur s'incrémente");
    assert.equal(getAdvanceState(job.id, "AWAITING_DEPLOY_APPROVAL")?.nextAtMs, 2_000);
    assert.equal(getAdvanceState(job.id, "AWAITING_DEPLOY_APPROVAL")?.lastError, "erreur 2");

    // Les phases sont indépendantes.
    bumpAdvanceFailure({
      jobId: job.id, phase: "PATCH_READY", nextAtMs: 3_000, lastError: "gel", nowIso: NOW_ISO,
    });
    assert.equal(getAdvanceState(job.id, "PATCH_READY")?.attempts, 1);

    const listed = listAdvanceStates().filter(function isJob(state) {
      return state.jobId === job.id;
    });
    assert.equal(listed.length, 2);
    assert.deepEqual(
      listed.map(function toPhase(state) { return state.phase; }).sort(),
      ["AWAITING_DEPLOY_APPROVAL", "PATCH_READY"],
    );

    clearAdvanceState(job.id, "PATCH_READY");
    assert.equal(getAdvanceState(job.id, "PATCH_READY"), null);
    assert.equal(getAdvanceState(job.id, "AWAITING_DEPLOY_APPROVAL")?.attempts, 2);
    clearAllAdvanceState(job.id);
    assert.equal(getAdvanceState(job.id, "AWAITING_DEPLOY_APPROVAL"), null);
    appendRunEvent(job.id, "CANCELLED", { via: "fin-de-test" });
  });

  it("tronque un message d'erreur démesuré", () => {
    const { job } = createJob({ q: "long" });
    const state = bumpAdvanceFailure({
      jobId: job.id, phase: "PATCH_READY",
      nextAtMs: 1, lastError: "x".repeat(2_000), nowIso: NOW_ISO,
    });
    assert.equal(state.lastError.length, 500);
    clearAllAdvanceState(job.id);
    appendRunEvent(job.id, "CANCELLED", { via: "fin-de-test" });
  });

  it("la réconciliation de boot purge les compteurs orphelins et garde les autres", () => {
    const { job: orphan } = createJob({ q: "orphelin" });
    appendRunEvent(orphan.id, "PARSED");
    bumpAdvanceFailure({
      jobId: orphan.id, phase: "AWAITING_DEPLOY_APPROVAL",
      nextAtMs: 1, lastError: "e", nowIso: NOW_ISO,
    });
    // Un job réellement dans la phase comptée : son compteur doit survivre.
    const { job: current } = createJob({ q: "courant" });
    appendRunEvent(current.id, "PARSED");
    appendRunEvent(current.id, "PREFLIGHT_ESTIMATED");
    appendRunEvent(current.id, "PLAN_READY");
    appendRunEvent(current.id, "AWAITING_APPROVAL");
    appendRunEvent(current.id, "ROUTED");
    appendRunEvent(current.id, "WORKTREE_READY", { base_sha: "a".repeat(40) });
    appendRunEvent(current.id, "RUNNING");
    appendRunEvent(current.id, "PATCH_READY");
    bumpAdvanceFailure({
      jobId: current.id, phase: "PATCH_READY", nextAtMs: 1, lastError: "e", nowIso: NOW_ISO,
    });

    const pruned = reconcileAdvanceStateAtBoot();
    assert.ok(pruned >= 1);
    assert.equal(getAdvanceState(orphan.id, "AWAITING_DEPLOY_APPROVAL"), null);
    assert.equal(
      getAdvanceState(current.id, "PATCH_READY")?.attempts,
      1,
      "un compteur de la phase courante ne doit pas être purgé",
    );
    // Idempotence : une seconde passe ne purge plus rien.
    assert.equal(reconcileAdvanceStateAtBoot(), 0);
    clearAllAdvanceState(current.id);
    appendRunEvent(orphan.id, "CANCELLED", { via: "fin-de-test" });
    appendRunEvent(current.id, "CANCELLED", { via: "fin-de-test" });
  });
});
