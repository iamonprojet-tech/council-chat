// Test end-to-end du pipeline : intent → createJob → pipeline →
// PATCH_READY. Vérifie que toutes les briques s'enchaînent correctement
// avec un agent stub qui crée un fichier dans le worktree.

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-pipeline-test-"));
const REPO_ROOT = join(TMP_DIR, "repo");
const WORKTREE_ROOT_RAW = join(TMP_DIR, "worktrees");
mkdirSync(WORKTREE_ROOT_RAW, { recursive: true });
chmodSync(WORKTREE_ROOT_RAW, 0o700);
const WORKTREE_ROOT = realpathSync(WORKTREE_ROOT_RAW);
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.BOBY_REPO_ROOT = REPO_ROOT;
process.env.BOBY_WORKTREE_DIR = WORKTREE_ROOT;
process.env.NODE_ENV = "test";

const { db } = await import("../db.ts");
const { createJob, getJob, listJobEvents } = await import("./store.ts");
const { createPipeline } = await import("./pipeline.ts");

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
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForState(
  jobId: string,
  target: string,
  timeoutMs = 3000,
): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const j = getJob(jobId);
    if (j?.currentState === target) return j.currentState;
    await sleep(20);
  }
  const final = getJob(jobId)?.currentState ?? "(unknown)";
  throw new Error(
    `timeout: job ${jobId} reste en ${final} au lieu de ${target}`,
  );
}

describe("pipeline end-to-end", () => {
  it("intent → PATCH_READY (chaîne complète avec autoApprove)", async () => {
    const { job } = createJob({ intent: "create greeting file" });

    const pipeline = createPipeline({
      autoApprove: true,
      pollMs: 20,
      agentBuilder: () => ({
        command: "sh",
        args: ["-c", "echo 'hello boby' > greeting.txt"],
        timeoutMs: 5000,
      }),
    });
    pipeline.start();
    try {
      await waitForState(job.id, "PATCH_READY", 5000);
    } finally {
      await pipeline.stop();
    }

    const final = getJob(job.id);
    assert.equal(final?.currentState, "PATCH_READY");

    // Vérifie la chaîne complète d'events.
    const events = listJobEvents(job.id);
    const states = events.map((e) => e.toState);
    assert.deepEqual(states, [
      "PENDING",
      "PARSED",
      "PREFLIGHT_ESTIMATED",
      "PLAN_READY",
      "AWAITING_APPROVAL",
      "ROUTED",
      "WORKTREE_READY",
      "RUNNING",
      "PATCH_READY",
    ]);

    // Vérifie que le fichier a bien été créé dans le worktree.
    const wtPath = join(WORKTREE_ROOT, job.id);
    assert.equal(existsSync(join(wtPath, "greeting.txt")), true);
  });

  it("sans autoApprove : reste bloqué en AWAITING_APPROVAL", async () => {
    const { job } = createJob({ intent: "needs human ok" });

    const pipeline = createPipeline({
      autoApprove: false,
      pollMs: 20,
      agentBuilder: () => ({
        command: "echo",
        args: ["noop"],
        timeoutMs: 5000,
      }),
    });
    pipeline.start();
    try {
      await waitForState(job.id, "AWAITING_APPROVAL", 2000);
      // Laisse tourner un peu pour vérifier qu'il ne dépasse pas.
      await sleep(200);
      assert.equal(getJob(job.id)?.currentState, "AWAITING_APPROVAL");
    } finally {
      await pipeline.stop();
    }
  });

  it("3 jobs en parallèle : tous arrivent à PATCH_READY", async () => {
    const jobs = [
      createJob({ tag: "p1" }).job,
      createJob({ tag: "p2" }).job,
      createJob({ tag: "p3" }).job,
    ];

    const pipeline = createPipeline({
      autoApprove: true,
      pollMs: 20,
      agentBuilder: (job) => ({
        command: "sh",
        args: ["-c", `echo ${job.id} > file-${job.id}.txt`],
        timeoutMs: 5000,
      }),
    });
    pipeline.start();
    try {
      for (const j of jobs) {
        await waitForState(j.id, "PATCH_READY", 8000);
      }
    } finally {
      await pipeline.stop();
    }

    for (const j of jobs) {
      assert.equal(getJob(j.id)?.currentState, "PATCH_READY");
    }
  });

  it("reprise après crash : job en PARSED avance à PREFLIGHT_ESTIMATED et poursuit", async () => {
    const { job } = createJob({ intent: "recover from PARSED" });
    const { appendRunEvent } = await import("./store.ts");
    appendRunEvent(job.id, "PARSED", { picked_at: new Date().toISOString() });

    const pipeline = createPipeline({
      autoApprove: true,
      pollMs: 20,
      agentBuilder: () => ({
        command: "sh",
        args: ["-c", "echo 'recovered' > parsed-rec.txt"],
        timeoutMs: 5000,
      }),
    });
    pipeline.start();
    try {
      await waitForState(job.id, "PATCH_READY", 5000);
    } finally {
      await pipeline.stop();
    }
    const final = getJob(job.id);
    assert.equal(final?.currentState, "PATCH_READY");
  });

  it("retry après RETRY_WAIT : job repassé en ROUTED après backoff", async () => {
    const { job } = createJob({ intent: "test retry backoff" });

    const { appendRunEvent } = await import("./store.ts");
    appendRunEvent(job.id, "PARSED");
    appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
    appendRunEvent(job.id, "PLAN_READY");
    appendRunEvent(job.id, "AWAITING_APPROVAL");
    appendRunEvent(job.id, "ROUTED");

    appendRunEvent(job.id, "WORKTREE_READY", { worktree_path: join(WORKTREE_ROOT, job.id), branch: "feat/job-" + job.id });
    appendRunEvent(job.id, "RUNNING");
    appendRunEvent(job.id, "RETRY_WAIT", { reason: "agent failed" });

    const pipeline = createPipeline({
      autoApprove: true,
      pollMs: 20,
      retryBackoffMs: 0,
      agentBuilder: () => ({
        command: "sh",
        args: ["-c", "echo 'fixed' > retry.txt"],
        timeoutMs: 5000,
      }),
    });
    pipeline.start();
    try {
      await waitForState(job.id, "PATCH_READY", 5000);
    } finally {
      await pipeline.stop();
    }

    const final = getJob(job.id);
    assert.equal(final?.currentState, "PATCH_READY");
  });
});
