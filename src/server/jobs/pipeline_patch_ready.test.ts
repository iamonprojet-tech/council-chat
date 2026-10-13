// Chemin PATCH_READY → AWAITING_DEPLOY_APPROVAL du pipeline : il n'est
// atteignable qu'avec un `onPatchReady` fourni (le bridge Telegram en prod).
// Sans lui `advancePatchReady` rend `false` et le job reste en PATCH_READY,
// ce qui laissait tout le gel du patch, le reçu durable v2 et la
// re-notification sans aucune couverture.
//
// Vrai dépôt Git, vrais worktrees, vraie base SQLite : rien n'est simulé.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-pipeline-patch-ready-"));
const REPO_ROOT = join(TMP_DIR, "repo");
const WORKTREE_ROOT_RAW = join(TMP_DIR, "worktrees");
mkdirSync(WORKTREE_ROOT_RAW, { recursive: true });
chmodSync(WORKTREE_ROOT_RAW, 0o700);
const WORKTREE_ROOT = realpathSync(WORKTREE_ROOT_RAW);
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.BOBY_REPO_ROOT = REPO_ROOT;
process.env.BOBY_WORKTREE_DIR = WORKTREE_ROOT;
process.env.NODE_ENV = "test";
// Le council appelle de vrais CLI d'agent : hors périmètre de ce test, on
// mesure la chaîne de gel/reçu, pas l'audit council.
process.env.BOBY_COUNCIL_ENABLED = "0";

const { db } = await import("../db.ts");
const { appendRunEvent, createJob, getJob, listJobEvents } = await import("./store.ts");
const { createPipeline } = await import("./pipeline.ts");

interface PatchReadyCall {
  jobId: string;
  intent: unknown;
  diff: string;
  summary: string;
  frozen: { baseSha: string; commitSha: string; treeSha: string; diffSha256: string; diffBytes: number };
}

before(() => {
  spawnSync("mkdir", ["-p", REPO_ROOT]);
  spawnSync("git", ["init", "-b", "main", REPO_ROOT]);
  spawnSync("git", ["-C", REPO_ROOT, "config", "user.email", "test@boby.local"]);
  spawnSync("git", ["-C", REPO_ROOT, "config", "user.name", "boby-test"]);
  spawnSync("git", ["-C", REPO_ROOT, "config", "core.ignoreCase", "false"]);
  spawnSync("git", ["-C", REPO_ROOT, "config", "core.fileMode", "true"]);
  writeFileSync(join(REPO_ROOT, "README.md"), "# test repo\n");
  spawnSync("git", ["-C", REPO_ROOT, "add", "README.md"]);
  spawnSync("git", ["-C", REPO_ROOT, "commit", "-m", "init"]);
});

after(() => {
  try {
    db.close();
  } catch {
    /* ignore */
  }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

async function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function waitForState(jobId: string, target: string, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (getJob(jobId)?.currentState === target) return;
    await sleep(20);
  }
  throw new Error(`timeout: job ${jobId} en ${getJob(jobId)?.currentState} au lieu de ${target}`);
}

function payloadOf(jobId: string, state: string): Record<string, unknown> {
  const event = [...listJobEvents(jobId)].reverse().find((e) => e.toState === state);
  assert.ok(event, `aucun event ${state} pour ${jobId}`);
  const raw = event.payload;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
}

describe("PATCH_READY → AWAITING_DEPLOY_APPROVAL", () => {
  it("fige le patch, écrit un reçu v2 durable, notifie, puis sait re-notifier", async () => {
    const { job } = createJob({ intent: "figer un patch approuvable" });
    const calls: PatchReadyCall[] = [];

    const pipeline = createPipeline({
      autoApprove: true,
      pollMs: 20,
      agentBuilder: () => ({
        command: "sh",
        args: ["-c", "echo 'contenu approuvable' > livrable.txt"],
        timeoutMs: 5000,
      }),
      onPatchReady: async (jobId, intent, diff, summary, frozen) => {
        calls.push({ jobId, intent, diff, summary, frozen });
      },
    });
    pipeline.start();
    try {
      await waitForState(job.id, "AWAITING_DEPLOY_APPROVAL");
    } finally {
      await pipeline.stop();
    }

    // 1. Le hook a reçu le diff réel et le reçu figé.
    const notified = calls.filter((call) => call.jobId === job.id);
    assert.ok(notified.length >= 1, "le hook doit être appelé au moins une fois");
    const first = notified[0]!;
    // Une éventuelle re-notification du même tick porte le MÊME reçu figé.
    for (const call of notified) assert.equal(call.frozen.commitSha, first.frozen.commitSha);
    assert.deepEqual(first.intent, { intent: "figer un patch approuvable" });
    assert.match(first.diff, /livrable\.txt/);
    assert.match(first.diff, /contenu approuvable/);
    assert.match(first.frozen.diffSha256, /^[0-9a-f]{64}$/);
    assert.match(first.frozen.commitSha, /^[0-9a-f]{40,64}$/);
    assert.ok(first.frozen.diffBytes > 0);

    // 2. Le reçu durable est écrit AVANT la notification : un clic ne peut
    //    pas pousser depuis PATCH_READY.
    const receipt = payloadOf(job.id, "AWAITING_DEPLOY_APPROVAL");
    assert.equal(receipt.receipt_version, 2);
    assert.equal(receipt.base_sha, first.frozen.baseSha);
    assert.equal(receipt.commit_sha, first.frozen.commitSha);
    assert.equal(receipt.tree_sha, first.frozen.treeSha);
    assert.equal(receipt.diff_sha256, first.frozen.diffSha256);
    assert.equal(receipt.diff_bytes, first.frozen.diffBytes);
    assert.equal(receipt.branch, `feat/job-${job.id}`);
    assert.equal(receipt.council_run, false);
    assert.equal(receipt.via, "patch_ready_auto_advance");

    // 3. Le commit figé est détaché : HEAD du worktree n'a pas bougé.
    const worktree = join(WORKTREE_ROOT, job.id);
    const head = spawnSync("git", ["-C", worktree, "rev-parse", "HEAD"], { encoding: "utf8" })
      .stdout.trim();
    assert.equal(head, first.frozen.baseSha);

    // 4. Re-notification : un nouveau pipeline relit le reçu durable et
    //    reproduit le MÊME diff, sans nouvelle transition d'état.
    const replayed: PatchReadyCall[] = [];
    const eventsBefore = listJobEvents(job.id).length;
    const replay = createPipeline({
      autoApprove: true,
      pollMs: 20,
      agentBuilder: () => null,
      onPatchReady: async (jobId, intent, diff, summary, frozen) => {
        replayed.push({ jobId, intent, diff, summary, frozen });
      },
    });
    replay.start();
    try {
      const deadline = Date.now() + 10_000;
      while (!replayed.some((call) => call.jobId === job.id) && Date.now() < deadline) {
        await sleep(20);
      }
    } finally {
      await replay.stop();
    }
    const again = replayed.find((call) => call.jobId === job.id);
    assert.ok(again, "la re-notification doit repartir du reçu durable");
    assert.equal(again.diff, first.diff);
    assert.equal(again.frozen.commitSha, first.frozen.commitSha);
    assert.equal(again.summary, String(receipt.agent_summary ?? ""));
    assert.equal(getJob(job.id)?.currentState, "AWAITING_DEPLOY_APPROVAL");
    assert.equal(listJobEvents(job.id).length, eventsBefore, "aucune transition parasite");
  });

  it("une notification qui échoue n'annule ni le reçu ni l'état durable", async () => {
    const { job } = createJob({ intent: "notification en échec" });
    const errors: { state: string; jobId?: string }[] = [];

    const pipeline = createPipeline({
      autoApprove: true,
      pollMs: 20,
      agentBuilder: () => ({
        command: "sh",
        args: ["-c", "echo 'malgre tout' > livrable-bis.txt"],
        timeoutMs: 5000,
      }),
      onPatchReady: async (jobId) => {
        if (jobId === job.id) throw new Error("Telegram indisponible");
      },
      onError: (_err, ctx) => {
        errors.push(ctx);
      },
    });
    pipeline.start();
    try {
      await waitForState(job.id, "AWAITING_DEPLOY_APPROVAL");
      await sleep(100);
    } finally {
      await pipeline.stop();
    }

    // L'état durable est acquis même si la notification a levé.
    assert.equal(getJob(job.id)?.currentState, "AWAITING_DEPLOY_APPROVAL");
    assert.equal(payloadOf(job.id, "AWAITING_DEPLOY_APPROVAL").receipt_version, 2);
    assert.ok(
      errors.some((ctx) => ctx.jobId === job.id && ctx.state === "AWAITING_DEPLOY_APPROVAL"),
      "l'échec de notification doit être remonté à onError",
    );
  });

  it("une seule nouvelle tentative automatique : le second RETRY_WAIT annule le job", async () => {
    const { job } = createJob({ intent: "retry au-delà de la limite" });
    for (const state of ["PARSED", "PREFLIGHT_ESTIMATED", "PLAN_READY", "AWAITING_APPROVAL", "ROUTED"] as const) {
      appendRunEvent(job.id, state);
    }
    appendRunEvent(job.id, "WORKTREE_READY", {
      worktree_path: join(WORKTREE_ROOT, job.id),
      branch: `feat/job-${job.id}`,
    });
    appendRunEvent(job.id, "RUNNING");
    appendRunEvent(job.id, "RETRY_WAIT", { reason: "premier échec agent" });
    appendRunEvent(job.id, "ROUTED", { via: "retry" });
    appendRunEvent(job.id, "WORKTREE_READY", {
      worktree_path: join(WORKTREE_ROOT, job.id),
      branch: `feat/job-${job.id}`,
    });
    appendRunEvent(job.id, "RUNNING");
    appendRunEvent(job.id, "RETRY_WAIT", { reason: "second échec agent" });

    const pipeline = createPipeline({
      autoApprove: true,
      pollMs: 20,
      retryBackoffMs: 0,
      agentBuilder: () => null,
    });
    pipeline.start();
    try {
      await waitForState(job.id, "CANCELLED");
    } finally {
      await pipeline.stop();
    }

    const cancelled = payloadOf(job.id, "CANCELLED");
    assert.equal(cancelled.via, "retry_limit");
    assert.equal(cancelled.retry_count, 2);
    assert.match(String(cancelled.reason), /Une seule nouvelle tentative automatique/);
  });

  it("un backoff de retry invalide est refusé à la construction", () => {
    for (const retryBackoffMs of [-1, 1.5, Number.NaN]) {
      assert.throws(
        () => createPipeline({ retryBackoffMs }),
        /retryBackoffMs invalide/,
        String(retryBackoffMs),
      );
    }
  });
});
