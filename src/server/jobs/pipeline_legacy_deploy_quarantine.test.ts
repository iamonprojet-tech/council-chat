// P0 — jobs historiques en AWAITING_DEPLOY_APPROVAL sans reçu deploy v2.
//
// Fixture FIDÈLE à la production : les cinq payloads réels ont été relevés en
// lecture seule sur `data/council.sqlite`. Ils ne sont PAS identiques — le
// premier rapport affirmait à tort `diff_bytes:601` pour les cinq, alors que
// les valeurs observées sont 600, 601, 508, 364, 371, et que trois seulement
// portent `council_run:true`.
//
// Ce fichier couvre quatre des tests contradictoires exigés :
//   * premier boot avec les cinq fixtures réelles ;
//   * redémarrage avec quarantaines non résolues (ne doit JAMAIS reverdir) ;
//   * résolution humaine puis nouvelle sonde (doit reverdir SANS redémarrage) ;
//   * crash entre la transition durable et la publication de la santé.

import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { FrozenPatchReceipt } from "./deploy.ts";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-legacy-deploy-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.BOBY_COUNCIL_ENABLED = "0";
// `jobWorktreePath` valide désormais la racine (répertoire réel, non-symlink,
// possédé, mode sans écriture pour le groupe/autres) : la fixture doit être
// conforme, sinon l'erreur remontée n'est plus « Worktree absent ».
const WORKTREE_ROOT_RAW = join(TMP_DIR, "worktrees");
mkdirSync(WORKTREE_ROOT_RAW, { recursive: true });
chmodSync(WORKTREE_ROOT_RAW, 0o700);
process.env.BOBY_WORKTREE_DIR = realpathSync(WORKTREE_ROOT_RAW);

const { db } = await import("../db.ts");
const {
  attachTelegramMessage,
  createApproval,
  getApproval,
  listApprovalsForRef,
} = await import("../telegram/approvals.ts");
const { deployApprovalId } = await import("./deploy.ts");
const {
  DEPLOY_ADVANCE_ATTEMPTS_EXHAUSTED,
  DEPLOY_RECEIPT_V2_ABSENT,
  createPipeline,
  deployAdvanceBackoffFor,
} = await import("./pipeline.ts");
const { appendRunEvent, createJob, getJob, listJobEvents, resumeFrozenJob } =
  await import("./store.ts");
const {
  ackQuarantine,
  getAdvanceState,
  listActiveQuarantines,
  clearAllAdvanceState,
} = await import("./quarantine.ts");
const { degradationSnapshot, invalidateDegradationCache, isDegraded } =
  await import("../health/degradation.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

beforeEach(() => {
  invalidateDegradationCache();
});

const NOW_MS = 1_760_000_000_000;
const NOW_ISO = new Date(NOW_MS).toISOString();

function sleep(ms: number): Promise<void> {
  return new Promise(function resolveAfter(resolve) { setTimeout(resolve, ms); });
}

async function waitUntil(
  predicate: () => boolean,
  description: string,
  timeoutMs = 15_000,
): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) return;
    await sleep(5);
  }
  throw new Error(`timeout: ${description}`);
}

/** Horloge pilotée : n'avance que sur ordre explicite du test. */
function makeClock(startMs = NOW_MS) {
  let value = startMs;
  let reads = 0;
  return {
    nowMs: function readClock(): number { reads += 1; return value; },
    advance(deltaMs: number): void { value += deltaMs; },
    get value(): number { return value; },
    get reads(): number { return reads; },
  };
}

/** Les cinq payloads RÉELS, relevés en lecture seule sur la production. */
const REAL_LEGACY_PAYLOADS: ReadonlyArray<{ label: string; diffBytes: number; council: boolean }> = [
  { label: "1e0e2151", diffBytes: 600, council: false },
  { label: "34f2e8a0", diffBytes: 601, council: false },
  { label: "774d1f0f", diffBytes: 508, council: true },
  { label: "dd234f2e", diffBytes: 364, council: true },
  { label: "e67e5645", diffBytes: 371, council: true },
];

function legacyPayload(diffBytes: number, council: boolean): Record<string, unknown> {
  const base: Record<string, unknown> = { diff_bytes: diffBytes, via: "patch_ready_auto_advance" };
  if (council) base.council_run = true;
  return base;
}

function receiptFor(jobId: string): FrozenPatchReceipt {
  return {
    baseSha: "a".repeat(40),
    commitSha: "b".repeat(40),
    treeSha: "c".repeat(40),
    diffSha256: createHash("sha256").update(jobId, "utf8").digest("hex"),
    diffBytes: 601,
  };
}

function setupAwaitingDeploy(intent: unknown, payload: unknown): string {
  const { job } = createJob(intent);
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "ROUTED");
  appendRunEvent(job.id, "WORKTREE_READY", {
    branch: `feat/job-${job.id}`,
    base_sha: "a".repeat(40),
  });
  appendRunEvent(job.id, "RUNNING");
  appendRunEvent(job.id, "PATCH_READY");
  appendRunEvent(job.id, "AWAITING_DEPLOY_APPROVAL", payload);
  return job.id;
}

function setupModernJob(label: string): { jobId: string; receipt: FrozenPatchReceipt } {
  const { job } = createJob({ modern: label });
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "ROUTED");
  const receipt = receiptFor(job.id);
  appendRunEvent(job.id, "WORKTREE_READY", {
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

function createDeployApproval(jobId: string, receipt: FrozenPatchReceipt) {
  const job = getJob(jobId);
  assert.ok(job);
  const raw = typeof job.intent === "string" ? job.intent : JSON.stringify(job.intent);
  return createApproval({
    id: deployApprovalId(jobId, receipt),
    kind: "boby.deploy.gate",
    ref_id: jobId,
    subject: `boby-deploy:${jobId}`,
    payload: {
      job_id: jobId,
      intent_summary: raw.length > 500 ? `${raw.slice(0, 497)}...` : raw,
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

function payloadsTo(jobId: string, state: string): Array<Record<string, unknown>> {
  return listJobEvents(jobId)
    .filter(function keepState(event) { return event.toState === state; })
    .map(function toPayload(event) {
      return event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
        ? event.payload as Record<string, unknown>
        : {};
    });
}

function totalEventCount(jobIds: string[]): number {
  return jobIds.reduce(function addEvents(sum, jobId) {
    return sum + listJobEvents(jobId).length;
  }, 0);
}

describe("premier boot avec les cinq fixtures réelles", () => {
  it("gèle chacun une seule fois, expire son approval, et reste dégradé", async () => {
    const jobIds: string[] = [];
    const approvalIds: string[] = [];
    for (const fixture of REAL_LEGACY_PAYLOADS) {
      const jobId = setupAwaitingDeploy(
        { legacy: fixture.label },
        legacyPayload(fixture.diffBytes, fixture.council),
      );
      jobIds.push(jobId);
      // Comme en production : une approval encore ouverte, déjà poussée sur
      // Telegram, dont le clavier inline est vivant.
      const approval = createApproval({
        id: `legacy${fixture.label}`,
        kind: "boby.deploy.gate",
        ref_id: jobId,
        subject: `boby-deploy:${jobId}`,
        payload: { job_id: jobId },
      });
      assert.equal(attachTelegramMessage(approval.id, 860684596, 40), true);
      approvalIds.push(approval.id);
    }

    const clock = makeClock();
    const errors: string[] = [];
    const notified: string[] = [];
    const pipeline = createPipeline({
      pollMs: 1,
      teardownOnTerminal: false,
      nowMs: clock.nowMs,
      onPatchReady: function recordNotification(jobId) { notified.push(jobId); },
      onError: function recordError(err) {
        errors.push(err instanceof Error ? err.message : String(err));
      },
    });
    pipeline.start();
    try {
      await waitUntil(
        function allFrozen() {
          return jobIds.every(function isFrozen(id) {
            return getJob(id)?.currentState === "FROZEN";
          });
        },
        "les cinq jobs historiques n'ont pas été mis en quarantaine",
      );
      const settledEvents = totalEventCount(jobIds);
      await sleep(250);
      assert.equal(totalEventCount(jobIds), settledEvents, "des events ont continué d'être écrits");
    } finally {
      await pipeline.stop();
    }

    assert.equal(errors.length, 0, errors.join(" | "));
    assert.equal(notified.length, 0, "aucune notification pour un job sans reçu");
    for (const jobId of jobIds) {
      const frozen = payloadsTo(jobId, "FROZEN");
      assert.equal(frozen.length, 1, `quarantaine non idempotente pour ${jobId}`);
      assert.equal(frozen[0]!.quarantine, true);
      assert.equal(frozen[0]!.reason, DEPLOY_RECEIPT_V2_ABSENT);
      assert.equal(frozen[0]!.via, "deploy_advance_quarantine");
      assert.equal(frozen[0]!.receipt_event_seq, 10, "seq identique à la production");
      assert.equal(frozen[0]!.commit_sha, undefined, "aucun reçu fabriqué");
      assert.equal(payloadsTo(jobId, "DONE").length, 0);
    }
    // Les approvals ouvertes sont expirées : plus aucun clic ne peut les brûler.
    for (const approvalId of approvalIds) {
      assert.equal(getApproval(approvalId)?.status, "expired", approvalId);
    }

    invalidateDegradationCache();
    const snapshot = degradationSnapshot(NOW_MS);
    assert.equal(snapshot.degraded, true, "cinq gels non acquittés = dégradé");
    assert.equal(snapshot.quarantined, 5);
    assert.equal(snapshot.unacknowledged, 5);
    assert.equal(snapshot.acknowledged, 0);
    for (const entry of snapshot.entries) {
      assert.equal(entry.code, `jobs.quarantine.${DEPLOY_RECEIPT_V2_ABSENT}`);
      assert.equal(entry.acknowledged, false);
    }
    // Les tests suivants partagent la base : on solde ces cinq gels.
    for (const jobId of jobIds) appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
    invalidateDegradationCache();
  });
});

describe("santé dérivée : redémarrage, résolution, crash", () => {
  it("un redémarrage avec quarantaines non résolues ne reverdit JAMAIS", async () => {
    const jobId = setupAwaitingDeploy({ legacy: "restart" }, legacyPayload(600, false));
    const clock = makeClock();
    const first = createPipeline({ pollMs: 1, teardownOnTerminal: false, nowMs: clock.nowMs });
    first.start();
    try {
      await waitUntil(
        function frozen() { return getJob(jobId)?.currentState === "FROZEN"; },
        "quarantaine initiale non effectuée",
      );
    } finally {
      await first.stop();
    }
    const eventsAfterFirst = totalEventCount([jobId]);
    invalidateDegradationCache();
    assert.equal(isDegraded(NOW_MS), true);

    // « Redémarrage » : nouveau pipeline, registres RAM vides, cache purgé.
    // C'est exactement l'état d'un process neuf.
    invalidateDegradationCache();
    const second = createPipeline({ pollMs: 1, teardownOnTerminal: false, nowMs: clock.nowMs });
    second.start();
    try {
      await sleep(200);
    } finally {
      await second.stop();
    }
    assert.equal(totalEventCount([jobId]), eventsAfterFirst, "un redémarrage a rejoué une transition");
    invalidateDegradationCache();
    assert.equal(
      isDegraded(NOW_MS),
      true,
      "le redémarrage a reverdi alors que la quarantaine n'est pas résolue",
    );
    assert.equal(
      listActiveQuarantines().some(function isJob(q) { return q.jobId === jobId; }),
      true,
    );
  });

  it("une résolution humaine reverdit SANS redémarrage", async () => {
    const jobId = setupAwaitingDeploy({ legacy: "resolution" }, legacyPayload(371, true));
    const clock = makeClock();
    const pipeline = createPipeline({ pollMs: 1, teardownOnTerminal: false, nowMs: clock.nowMs });
    pipeline.start();
    try {
      await waitUntil(
        function frozen() { return getJob(jobId)?.currentState === "FROZEN"; },
        "quarantaine non effectuée",
      );
    } finally {
      await pipeline.stop();
    }
    invalidateDegradationCache();
    assert.equal(isDegraded(NOW_MS), true);

    // Résolution humaine, dans le MÊME process : le job quitte FROZEN.
    resumeFrozenJob(jobId, "bibi");
    clearAllAdvanceState(jobId);
    invalidateDegradationCache();
    assert.equal(getJob(jobId)?.currentState, "PENDING");
    // La base est partagée entre tests : on mesure la disparition DE CE job,
    // ce qui est exactement la propriété recherchée.
    assert.equal(
      degradationSnapshot(NOW_MS).entries.some(function isJob(entry) {
        return entry.jobId === jobId;
      }),
      false,
      "la résolution n'a pas reverdi sans redémarrage",
    );
    appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
    invalidateDegradationCache();
  });

  it("un crash entre la transition durable et la santé ne crée pas de faux vert", async () => {
    // Simulation du crash : la transition FROZEN est écrite DIRECTEMENT, sans
    // qu'aucun code de « publication » ne tourne derrière. C'est l'état exact
    // laissé par un process tué entre les deux écritures de l'ancienne version.
    const jobId = setupAwaitingDeploy({ legacy: "crash" }, legacyPayload(508, true));
    appendRunEvent(jobId, "FROZEN", {
      quarantine: true,
      reason: DEPLOY_RECEIPT_V2_ABSENT,
      via: "deploy_advance_quarantine",
      frozen_at: NOW_ISO,
    });
    // Aucun appel à une quelconque publication : on repart d'un cache vide,
    // comme un process neuf.
    invalidateDegradationCache();
    assert.equal(
      isDegraded(NOW_MS),
      true,
      "faux vert : la quarantaine durable n'est pas vue",
    );
    const snapshot = degradationSnapshot(NOW_MS);
    assert.equal(
      snapshot.entries.some(function isJob(entry) { return entry.jobId === jobId; }),
      true,
    );
    appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
    invalidateDegradationCache();
  });

  it("un acquittement valide verdit, un motif divergent ou périmé non", async () => {
    const jobId = setupAwaitingDeploy({ legacy: "ack" }, legacyPayload(364, true));
    appendRunEvent(jobId, "FROZEN", {
      quarantine: true,
      reason: DEPLOY_RECEIPT_V2_ABSENT,
      via: "deploy_advance_quarantine",
      frozen_at: NOW_ISO,
    });
    invalidateDegradationCache();
    assert.equal(isDegraded(NOW_MS), true);

    // Motif divergent : l'acquittement ne couvre pas.
    ackQuarantine({
      jobId,
      reason: "autre_motif",
      ackedBy: "release:test",
      expiresAt: new Date(NOW_MS + 86_400_000).toISOString(),
      nowIso: NOW_ISO,
    });
    invalidateDegradationCache();
    function entryFor(nowMs: number) {
      const found = degradationSnapshot(nowMs).entries.find(function isJob(entry) {
        return entry.jobId === jobId;
      });
      assert.ok(found, "entrée de dégradation absente pour le job");
      return found;
    }
    assert.equal(entryFor(NOW_MS).acknowledged, false, "un motif divergent ne doit pas couvrir");
    assert.equal(entryFor(NOW_MS).ackRejected, "reason_mismatch");

    // Motif exact : couvert.
    ackQuarantine({
      jobId,
      reason: DEPLOY_RECEIPT_V2_ABSENT,
      ackedBy: "release:test",
      expiresAt: new Date(NOW_MS + 86_400_000).toISOString(),
      nowIso: NOW_ISO,
    });
    invalidateDegradationCache();
    assert.equal(entryFor(NOW_MS).acknowledged, true, "un acquittement exact doit couvrir");
    assert.equal(entryFor(NOW_MS).ackRejected, "");

    // Le même acquittement, une fois périmé, ne couvre plus.
    invalidateDegradationCache();
    assert.equal(
      entryFor(NOW_MS + 2 * 86_400_000).acknowledged,
      false,
      "un acquittement périmé doit redevenir dégradant",
    );
    assert.equal(entryFor(NOW_MS + 2 * 86_400_000).ackRejected, "expired");
    appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
    invalidateDegradationCache();
  });
});

describe("borne inter-redémarrages des tentatives", () => {
  it("le compteur SURVIT au redémarrage du pipeline", async () => {
    const modern = setupModernJob("borne-durable");
    const clock = makeClock();
    const errors: string[] = [];
    function makePipeline() {
      return createPipeline({
        pollMs: 1,
        teardownOnTerminal: false,
        nowMs: clock.nowMs,
        deployAdvanceBackoffMs: 1_000,
        deployAdvanceBackoffMaxMs: 4_000,
        maxDeployAdvanceAttempts: 3,
        onPatchReady: function neverCalled() { throw new Error("ne doit pas notifier"); },
        onError: function recordError(err) {
          errors.push(err instanceof Error ? err.message : String(err));
        },
      });
    }

    // Premier process : une seule tentative, puis on « redémarre ».
    const first = makePipeline();
    first.start();
    try {
      await waitUntil(function once() { return errors.length >= 1; }, "1re tentative absente");
    } finally {
      await first.stop();
    }
    assert.equal(getAdvanceState(modern.jobId, "AWAITING_DEPLOY_APPROVAL")?.attempts, 1);

    // Deuxième process : le compteur DOIT repartir de 1, pas de 0.
    clock.advance(10_000);
    const second = makePipeline();
    second.start();
    try {
      await waitUntil(function twice() { return errors.length >= 2; }, "2e tentative absente");
      clock.advance(10_000);
      await waitUntil(
        function frozen() { return getJob(modern.jobId)?.currentState === "FROZEN"; },
        "la borne n'a pas été atteinte après redémarrage",
      );
    } finally {
      await second.stop();
    }
    assert.equal(errors.length, 3, "exactement maxDeployAdvanceAttempts tentatives, tous process confondus");
    const frozen = payloadsTo(modern.jobId, "FROZEN");
    assert.equal(frozen.length, 1);
    assert.equal(frozen[0]!.reason, DEPLOY_ADVANCE_ATTEMPTS_EXHAUSTED);
    assert.equal(frozen[0]!.failed_attempts, 3);
    assert.equal(frozen[0]!.phase, "AWAITING_DEPLOY_APPROVAL");
    // Le compteur est purgé après la quarantaine.
    assert.equal(getAdvanceState(modern.jobId, "AWAITING_DEPLOY_APPROVAL"), null);
    invalidateDegradationCache();
  });

  it("n'accorde qu'une tentative par fenêtre de backoff", async () => {
    const modern = setupModernJob("backoff");
    const clock = makeClock();
    const errors: string[] = [];
    const pipeline = createPipeline({
      pollMs: 1,
      teardownOnTerminal: false,
      nowMs: clock.nowMs,
      deployAdvanceBackoffMs: 30_000,
      onPatchReady: function neverCalled() { throw new Error("ne doit pas notifier"); },
      onError: function recordError(err) {
        errors.push(err instanceof Error ? err.message : String(err));
      },
    });
    pipeline.start();
    try {
      await waitUntil(function once() { return errors.length >= 1; }, "1re tentative absente");
      const ticksBefore = clock.reads;
      await sleep(300);
      assert.ok(clock.reads - ticksBefore >= 50, "le pipeline doit avoir tické");
      assert.equal(errors.length, 1, "une seule erreur malgré des dizaines de ticks");
      clock.advance(30_001);
      await waitUntil(function twice() { return errors.length >= 2; }, "backoff non réarmé");
      await sleep(150);
      assert.equal(errors.length, 2, "le backoff doit se réarmer après chaque échec");
    } finally {
      await pipeline.stop();
    }
    appendRunEvent(modern.jobId, "CANCELLED", { via: "fin-de-test" });
    invalidateDegradationCache();
  });

  it("un job invalide ne bloque pas les autres et reste réversible", async () => {
    const legacyId = setupAwaitingDeploy({ legacy: "mix" }, legacyPayload(600, false));
    const modern = setupModernJob("mix-moderne");
    const clock = makeClock();
    const errors: string[] = [];
    const pipeline = createPipeline({
      pollMs: 1,
      teardownOnTerminal: false,
      nowMs: clock.nowMs,
      onPatchReady: function recordNotification() { /* worktree absent : lèvera */ },
      onError: function recordError(err) {
        errors.push(err instanceof Error ? err.message : String(err));
      },
    });
    pipeline.start();
    try {
      await waitUntil(
        function frozen() { return getJob(legacyId)?.currentState === "FROZEN"; },
        "le job historique n'a pas été gelé",
      );
      await waitUntil(
        function modernTried() {
          return errors.some(function mentionsWorktree(message) {
            return message.includes("Worktree absent");
          });
        },
        "le job moderne n'a jamais été traité",
      );
    } finally {
      await pipeline.stop();
    }
    assert.equal(getJob(modern.jobId)?.currentState, "AWAITING_DEPLOY_APPROVAL");

    const resumed = resumeFrozenJob(legacyId, "bibi");
    assert.equal(resumed.toState, "PENDING");
    appendRunEvent(legacyId, "CANCELLED", { via: "fin-de-test" });
    appendRunEvent(modern.jobId, "CANCELLED", { via: "fin-de-test" });
    invalidateDegradationCache();
  });

  it("borne le backoff exponentiel et refuse une configuration incohérente", () => {
    assert.equal(deployAdvanceBackoffFor(1, 1_000, 8_000), 1_000);
    assert.equal(deployAdvanceBackoffFor(2, 1_000, 8_000), 2_000);
    assert.equal(deployAdvanceBackoffFor(4, 1_000, 8_000), 8_000);
    assert.equal(deployAdvanceBackoffFor(64, 1_000, 8_000), 8_000);
    assert.equal(deployAdvanceBackoffFor(1, 9_000, 8_000), 8_000);
    assert.throws(
      function badBackoff() { createPipeline({ deployAdvanceBackoffMs: 0 }); },
      /deployAdvanceBackoffMs invalide/,
    );
    assert.throws(
      function badMax() {
        createPipeline({ deployAdvanceBackoffMs: 10, deployAdvanceBackoffMaxMs: 5 });
      },
      /deployAdvanceBackoffMaxMs invalide/,
    );
    assert.throws(
      function badAttempts() { createPipeline({ maxDeployAdvanceAttempts: 0 }); },
      /maxDeployAdvanceAttempts invalide/,
    );
  });

  it("ne double aucun effet quand la décision tombe pendant la tentative", async () => {
    const modern = setupModernJob("contention");
    const approval = createDeployApproval(modern.jobId, modern.receipt);
    const { decideApproval } = await import("../telegram/approvals.ts");
    assert.equal(decideApproval(approval.id, "approve"), true);
    const clock = makeClock();
    const errors: string[] = [];
    const pipeline = createPipeline({
      pollMs: 1,
      teardownOnTerminal: false,
      nowMs: clock.nowMs,
      maxDeployAdvanceAttempts: 1,
      onApprovedDeploy: function decideElsewhere(jobId) {
        appendRunEvent(jobId, "CANCELLED", { via: "decision-hors-pipeline" });
        throw new Error("callback deploy interrompu");
      },
      onError: function recordError(err) {
        errors.push(err instanceof Error ? err.message : String(err));
      },
    });
    pipeline.start();
    try {
      await waitUntil(
        function cancelled() { return getJob(modern.jobId)?.currentState === "CANCELLED"; },
        "la décision externe n'a pas été appliquée",
      );
      await sleep(150);
    } finally {
      await pipeline.stop();
    }
    assert.equal(errors.length, 1, errors.join(" | "));
    assert.match(errors[0]!, /callback deploy interrompu/);
    assert.equal(payloadsTo(modern.jobId, "CANCELLED").length, 1, "aucun double effet");
    assert.equal(payloadsTo(modern.jobId, "FROZEN").length, 0, "aucune quarantaine parasite");
    // Les approvals du job restent consultables pour l'audit.
    assert.equal(listApprovalsForRef(modern.jobId).length, 1);
    invalidateDegradationCache();
  });
});
