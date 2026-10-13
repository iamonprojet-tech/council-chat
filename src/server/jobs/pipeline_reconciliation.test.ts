// Chemins de réconciliation du pipeline non couverts ailleurs :
// base immuable d'un job rejoué, notification deploy sans répertoire de
// worktrees configuré, et décision deploy déjà appliquée par une autre voie.
//
// Vrai dépôt Git temporaire, vraie base SQLite, aucun réseau ni Telegram.

import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import type { FrozenPatchReceipt } from "./deploy.ts";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_CI_WORKTREES = linuxOnly("/var/lib/boby/worktrees provisionné par la CI Linux (ci.yml)");

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-pipeline-reconcile-"));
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
const { attachTelegramMessage, createApproval, decideApproval } =
  await import("../telegram/approvals.ts");
const { deployApprovalId } = await import("./deploy.ts");
const { createPipeline } = await import("./pipeline.ts");
const { appendRunEvent, createJob, getJob, listJobEvents } = await import("./store.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

const MAIN_SHA = spawnSync("git", ["-C", REPO_ROOT, "rev-parse", "main"], { encoding: "utf8" })
  .stdout.trim();

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate: () => boolean, description: string, timeoutMs = 15_000): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) return;
    await sleep(20);
  }
  throw new Error(`timeout: ${description}`);
}

function summarizeTestIntent(intent: unknown): string {
  const raw = typeof intent === "string" ? intent : JSON.stringify(intent);
  return raw.length > 500 ? `${raw.slice(0, 497)}...` : raw;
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

/** Job en ROUTED, après `attempts` cycles worktree → retry. */
function setupRoutedAfterRetries(intent: unknown, basePayloads: Array<unknown>): string {
  const { job } = createJob(intent);
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "ROUTED");
  for (const payload of basePayloads) {
    appendRunEvent(job.id, "WORKTREE_READY", payload);
    appendRunEvent(job.id, "RUNNING");
    appendRunEvent(job.id, "RETRY_WAIT", { reason: "échec agent simulé" });
    appendRunEvent(job.id, "ROUTED", { via: "retry" });
  }
  return job.id;
}

function setupAwaitingDeploy(
  intent: unknown,
  extraPayload: Record<string, unknown> = {},
): { jobId: string; receipt: FrozenPatchReceipt } {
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
    ...extraPayload,
  });
  return { jobId: job.id, receipt };
}

function createDeployApproval(jobId: string, receipt: FrozenPatchReceipt, agentSummary = "") {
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
      agent_summary_bytes: agentSummary.length,
    },
  });
}

function eventsTo(jobId: string, state: string): Array<Record<string, unknown>> {
  return listJobEvents(jobId)
    .filter((event) => event.toState === state)
    .map((event) => (event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
      ? event.payload as Record<string, unknown>
      : {}));
}

describe("pipeline — base immuable d'un job rejoué", () => {
  it("repart du worktree quand aucune tentative n'a enregistré de base", async () => {
    // La tentative précédente a écrit un WORKTREE_READY sans payload : il n'y
    // a pas de base à préserver, la base du nouveau worktree fait foi.
    const jobId = setupRoutedAfterRetries({ base: "absente" }, [null]);
    const errors: unknown[] = [];
    const pipeline = createPipeline({
      pollMs: 10,
      agentBuilder: () => null,
      teardownOnTerminal: false,
      onError: (err) => errors.push(err),
    });
    pipeline.start();
    try {
      await waitUntil(
        () => getJob(jobId)?.currentState === "WORKTREE_READY",
        "le job rejoué n'a pas obtenu de worktree",
      );
    } finally {
      await pipeline.stop();
    }
    const worktreeEvents = listJobEvents(jobId).filter((e) => e.toState === "WORKTREE_READY");
    assert.equal(worktreeEvents.length, 2);
    assert.equal(worktreeEvents[0]!.payload, null, "la tentative précédente n'a rien enregistré");
    assert.equal(eventsTo(jobId, "WORKTREE_READY")[1]!.base_sha, MAIN_SHA);
    assert.equal(errors.length, 0);
  });

  it("refuse de rejouer un job dont la base a changé entre deux tentatives", async () => {
    const jobId = setupRoutedAfterRetries({ base: "divergente" }, [
      { base_sha: "a".repeat(40), branch: "feat/job-x" },
      { base_sha: "b".repeat(40), branch: "feat/job-x" },
    ]);
    const errors: string[] = [];
    const pipeline = createPipeline({
      pollMs: 10,
      agentBuilder: () => null,
      teardownOnTerminal: false,
      onError: (err, ctx) => {
        if (ctx.jobId === jobId) errors.push(err instanceof Error ? err.message : String(err));
      },
    });
    pipeline.start();
    try {
      await waitUntil(() => errors.length > 0, "aucune erreur de base immuable remontée");
    } finally {
      await pipeline.stop();
    }
    assert.match(errors[0]!, /Base immuable du job modifiée entre deux tentatives/);
    // Le job n'avance pas : aucun WORKTREE_READY supplémentaire n'est écrit.
    assert.equal(getJob(jobId)?.currentState, "ROUTED");
    assert.equal(eventsTo(jobId, "WORKTREE_READY").length, 2);
    // Le job resterait bloqué à chaque tick : on le termine pour ne pas
    // polluer les pipelines des tests suivants.
    appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
  });
});

describe("pipeline — notification deploy", () => {
  it("réconcilie un rejet même quand le reçu ne porte aucun résumé d'agent", async () => {
    const { jobId, receipt } = setupAwaitingDeploy({ deploy: "sans résumé" });
    const approval = createDeployApproval(jobId, receipt);
    assert.equal(decideApproval(approval.id, "reject"), true);

    const pipeline = createPipeline({ pollMs: 10, teardownOnTerminal: false });
    pipeline.start();
    try {
      await waitUntil(
        () => getJob(jobId)?.currentState === "CANCELLED",
        "rejet deploy non réconcilié sans agent_summary",
      );
    } finally {
      await pipeline.stop();
    }
    const cancelled = eventsTo(jobId, "CANCELLED");
    assert.equal(cancelled.length, 1);
    assert.equal(cancelled[0]!.approval_status, "rejected");
    assert.equal(cancelled[0]!.reconciled_after_decision, true);
  });

  it("retombe sur /var/lib/boby/worktrees quand BOBY_WORKTREE_DIR est absent", LINUX_CI_WORKTREES, async () => {
    const libre = setupAwaitingDeploy({ deploy: "sans approval" }, { agent_summary: "" });
    const attente = setupAwaitingDeploy({ deploy: "approval en attente" }, { agent_summary: "" });
    const notifie = setupAwaitingDeploy({ deploy: "déjà notifié" }, { agent_summary: "" });
    createDeployApproval(attente.jobId, attente.receipt);
    const dejaNotifie = createDeployApproval(notifie.jobId, notifie.receipt);
    assert.equal(attachTelegramMessage(dejaNotifie.id, 4242, 7), true);

    const errors = new Map<string, string>();
    const notified: string[] = [];
    const previousDir = process.env.BOBY_WORKTREE_DIR;
    delete process.env.BOBY_WORKTREE_DIR;
    const pipeline = createPipeline({
      pollMs: 10,
      teardownOnTerminal: false,
      onPatchReady: (jobId) => { notified.push(jobId); },
      onError: (err, ctx) => {
        if (ctx.jobId) errors.set(ctx.jobId, err instanceof Error ? err.message : String(err));
      },
    });
    pipeline.start();
    try {
      await waitUntil(
        () => errors.has(libre.jobId) && errors.has(attente.jobId),
        "les jobs notifiables n'ont pas tenté de relire leur patch",
      );
    } finally {
      await pipeline.stop();
      if (previousDir === undefined) delete process.env.BOBY_WORKTREE_DIR;
      else process.env.BOBY_WORKTREE_DIR = previousDir;
    }

    // Sans BOBY_WORKTREE_DIR, le chemin par défaut du service est utilisé tel
    // quel : la relecture échoue en nommant ce chemin, sans rien inventer.
    // Sur un VPS partagé, la racine existe déjà mais appartient au service.
    // Le refus de propriété précède alors le contrôle du job absent : il est
    // également attendu, et ne doit jamais conduire à changer ses permissions.
    for (const job of [libre, attente]) {
      assert.ok([
        `Worktree absent : /var/lib/boby/worktrees/${job.jobId}`,
        "Racine worktrees non fiable : /var/lib/boby/worktrees",
      ].includes(errors.get(job.jobId) ?? ""), errors.get(job.jobId));
    }
    // Une approval déjà poussée sur Telegram n'est jamais re-notifiée.
    assert.equal(errors.has(notifie.jobId), false);
    assert.equal(notified.length, 0);
    for (const job of [libre, attente, notifie]) {
      assert.equal(getJob(job.jobId)?.currentState, "AWAITING_DEPLOY_APPROVAL");
    }
  });

  it("ne rejoue ni ne signale une décision deploy déjà appliquée ailleurs", async () => {
    // Ordre de création = ordre de parcours de la page (created_at, rowid).
    const approuve = setupAwaitingDeploy({ deploy: "approuvé" }, { agent_summary: "" });
    const differe = setupAwaitingDeploy({ deploy: "différé hors pipeline" }, { agent_summary: "" });
    const rejete = setupAwaitingDeploy({ deploy: "rejeté hors pipeline" }, { agent_summary: "" });
    const approbation = createDeployApproval(approuve.jobId, approuve.receipt);
    const rejet = createDeployApproval(rejete.jobId, rejete.receipt);
    const report = createDeployApproval(differe.jobId, differe.receipt);
    assert.equal(decideApproval(approbation.id, "approve"), true);
    assert.equal(decideApproval(rejet.id, "reject"), true);
    assert.equal(decideApproval(report.id, "defer"), true);

    const errors: Array<{ jobId?: string; message: string }> = [];
    let pass = 0;
    // Le pipeline régule désormais les re-tentatives d'un job deploy en échec
    // (backoff exponentiel). Ce test observe la réconciliation, pas la cadence :
    // on lui injecte une horloge qui avance d'une minute à chaque lecture, donc
    // le backoff est toujours écoulé et le parcours de page reprend au tick
    // suivant, comme avant l'ajout du garde-fou.
    let virtualNowMs = Date.now();
    const pipeline = createPipeline({
      pollMs: 10,
      teardownOnTerminal: false,
      nowMs: function advanceVirtualClock() {
        virtualNowMs += 60_000;
        return virtualNowMs;
      },
      onApprovedDeploy: (jobId) => {
        // Une autre voie (callback Telegram) applique la décision du job
        // suivant pendant que le pipeline itère encore sur la page.
        if (jobId === approuve.jobId) {
          pass += 1;
          if (pass === 1) {
            appendRunEvent(differe.jobId, "FROZEN", { via: "decision-hors-pipeline" });
          } else if (pass === 2) {
            appendRunEvent(rejete.jobId, "CANCELLED", { via: "decision-hors-pipeline" });
          }
        }
        throw new Error("callback deploy interrompu");
      },
      onError: (err, ctx) => {
        errors.push({ jobId: ctx.jobId, message: err instanceof Error ? err.message : String(err) });
      },
    });
    pipeline.start();
    try {
      await waitUntil(
        () => errors.filter((e) => e.jobId === approuve.jobId).length >= 3,
        "le pipeline n'a pas repassé sur la page après les décisions externes",
      );
    } finally {
      await pipeline.stop();
    }

    assert.equal(getJob(rejete.jobId)?.currentState, "CANCELLED");
    const cancelled = eventsTo(rejete.jobId, "CANCELLED");
    assert.equal(cancelled.length, 1, "aucune transition CANCELLED en double");
    assert.equal(cancelled[0]!.via, "decision-hors-pipeline");
    assert.equal(errors.some((e) => e.jobId === rejete.jobId), false);
    // Même contention silencieuse pour un gel déjà appliqué.
    assert.equal(getJob(differe.jobId)?.currentState, "FROZEN");
    const frozen = eventsTo(differe.jobId, "FROZEN");
    assert.equal(frozen.length, 1, "aucune transition FROZEN en double");
    assert.equal(frozen[0]!.via, "decision-hors-pipeline");
    assert.equal(errors.some((e) => e.jobId === differe.jobId), false);
    assert.match(
      errors.find((e) => e.jobId === approuve.jobId)!.message,
      /callback deploy interrompu/,
    );
  });
});
