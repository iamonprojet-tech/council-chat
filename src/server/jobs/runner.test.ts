// Tests pour runner.ts — exécution agent, capture output, gestion timeout,
// transitions WORKTREE_READY → RUNNING → PATCH_READY/RETRY_WAIT.
//
// Utilise un repo git temp pour le worktree + des commandes shell triviales
// au lieu d'un vrai CLI IA (echo, false, sleep).

import { strict as assert } from "node:assert";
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
import { after, before, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-runner-test-"));
const REPO_ROOT = join(TMP_DIR, "repo");
const WORKTREE_ROOT_RAW = join(TMP_DIR, "worktrees");
mkdirSync(WORKTREE_ROOT_RAW, { recursive: true });
chmodSync(WORKTREE_ROOT_RAW, 0o700);
const WORKTREE_ROOT = realpathSync(WORKTREE_ROOT_RAW);
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.BOBY_REPO_ROOT = REPO_ROOT;
process.env.BOBY_WORKTREE_DIR = WORKTREE_ROOT;
// Les tests de commandes hôte triviales sont explicitement en mode test ;
// l'absence de NODE_ENV reste fail-closed en production et est testée plus bas.
process.env.NODE_ENV = "test";

const { db } = await import("../db.ts");
const { appendRunEvent, createJob, getJob } = await import("./store.ts");
const { createJobWorktree, teardownJobWorktree } = await import("./worktree.ts");
const { agentResultHasPatch, isUnsandboxedJobAllowed, runAgent } = await import("./runner.ts");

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

/** Setup: crée job + worktree + amène à WORKTREE_READY. */
function setupReadyJob(tag: string): { jobId: string; worktreePath: string } {
  const { job } = createJob({ tag });
  // Force le chemin nominal jusqu'à WORKTREE_READY.
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "ROUTED");
  appendRunEvent(job.id, "WORKTREE_READY");
  const wt = createJobWorktree(job.id);
  return { jobId: job.id, worktreePath: wt.path };
}

describe("runner.runAgent", () => {
  it("fait de la preuve courier l'autorité même si git status est vide", () => {
    assert.equal(agentResultHasPatch({ exitCode: 0, workspaceChanged: true }, ""), true);
    assert.equal(agentResultHasPatch({ exitCode: 0, workspaceChanged: false }, " M hidden"), false);
    assert.equal(agentResultHasPatch({ exitCode: 1, workspaceChanged: true }, " M hidden"), false);
  });

  it("fail-closed en production hors cage, y compris pour le stub interne", () => {
    assert.equal(isUnsandboxedJobAllowed({}, { NODE_ENV: "production" }), false);
    assert.equal(isUnsandboxedJobAllowed({}, {}), false);
    assert.equal(isUnsandboxedJobAllowed({ trustedStub: true }, { NODE_ENV: "production" }), false);
    assert.equal(isUnsandboxedJobAllowed({}, { NODE_ENV: "test" }), true);
  });

  it("refuse avant toute transition un agent hôte en production", async () => {
    const { jobId } = setupReadyJob("host-prod-refused");
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await assert.rejects(
        runAgent(jobId, { command: "echo", args: ["interdit"] }),
        /cage rootless obligatoire/,
      );
      assert.equal(getJob(jobId)?.currentState, "WORKTREE_READY");
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
      teardownJobWorktree(jobId);
    }
  });

  it("succès avec patch → finalState PATCH_READY", async () => {
    const { jobId, worktreePath } = setupReadyJob("ok-with-patch");
    // Agent simulé : crée un fichier dans le worktree.
    const res = await runAgent(jobId, {
      command: "sh",
      args: ["-c", "echo content > new-file.txt"],
      timeoutMs: 10000,
    });
    assert.equal(res.finalState, "PATCH_READY");
    assert.equal(res.exitCode, 0);
    assert.ok(res.patchStat && res.patchStat.includes("new-file.txt"));
    assert.equal(getJob(jobId)?.currentState, "PATCH_READY");
    teardownJobWorktree(jobId);
  });

  it("succès sans patch (no-op) → RETRY_WAIT", async () => {
    const { jobId } = setupReadyJob("ok-no-patch");
    const res = await runAgent(jobId, {
      command: "echo",
      args: ["hello world"],
      timeoutMs: 10000,
    });
    assert.equal(res.finalState, "RETRY_WAIT");
    assert.equal(res.exitCode, 0);
    assert.match(res.reason, /no patch/);
    assert.equal(getJob(jobId)?.currentState, "RETRY_WAIT");
    teardownJobWorktree(jobId);
  });

  it("échec non-zero → RETRY_WAIT", async () => {
    const { jobId } = setupReadyJob("fail");
    const res = await runAgent(jobId, {
      command: "sh",
      args: ["-c", "echo oops >&2; exit 7"],
      timeoutMs: 10000,
    });
    assert.equal(res.finalState, "RETRY_WAIT");
    assert.equal(res.exitCode, 7);
    assert.ok(res.stderr.includes("oops"));
    assert.match(res.reason, /code 7/);
    teardownJobWorktree(jobId);
  });

  it("timeout → kill + RETRY_WAIT", async () => {
    const { jobId } = setupReadyJob("timeout");
    const res = await runAgent(jobId, {
      command: "sh",
      args: ["-c", "sleep 5"],
      timeoutMs: 150,
    });
    assert.equal(res.finalState, "RETRY_WAIT");
    assert.match(res.reason, /timeout/);
    assert.ok(res.durationMs < 5000, "doit avoir été killed avant la fin du sleep");
    teardownJobWorktree(jobId);
  });

  it("refuse les jobs hors WORKTREE_READY", async () => {
    const { job } = createJob({ tag: "wrong-state" });
    // Reste en PENDING.
    await assert.rejects(
      runAgent(job.id, {
        command: "echo",
        args: ["x"],
        timeoutMs: 5000,
      }),
      /WORKTREE_READY/,
    );
  });

  it("capture stdout + stderr", async () => {
    const { jobId } = setupReadyJob("capture");
    const res = await runAgent(jobId, {
      command: "sh",
      args: ["-c", "echo out-line; echo err-line >&2"],
      timeoutMs: 10000,
    });
    assert.ok(res.stdout.includes("out-line"));
    assert.ok(res.stderr.includes("err-line"));
    teardownJobWorktree(jobId);
  });
});
