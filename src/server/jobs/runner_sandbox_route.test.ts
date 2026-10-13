// Runner : routage cage Docker (`opts.sandbox`) et remontée d'échec.
//
// Les suites existantes n'exercent que le spawn hôte. Ici on prouve :
//  1. qu'`opts.sandbox` route bien vers `runInSandbox` (et pas vers le spawn
//     nu hôte) — le message d'erreur du transport Docker en est la preuve ;
//  2. que l'échec du transport laisse une trace `RETRY_WAIT` dans la chaîne
//     d'events AVANT de re-propager l'exception ;
//  3. qu'en NODE_ENV=production le refus reste fail-closed, quelles que soient
//     les options de cage demandées (avec ou sans `user`).
//
// NOTE D'HONNÊTETÉ : ce fichier ne prouve PAS le durcissement lui-même
// (`noSudo`/`requireRootless`/`user` forcés dans runner.ts:285-291). Vérifié par
// mutation : supprimer tout le durcissement laisse ces 3 tests verts, parce que
// `runInSandbox` appelle `isDockerAvailable(...)` en première instruction et lève
// avant d'avoir lu ces champs. Prouver le durcissement demanderait un daemon
// Docker réel (suite `src/server/jobs/live/`).
//
// Aucun daemon Docker n'est requis : DOCKER_HOST pointe un socket inexistant,
// `runInSandbox` refuse donc immédiatement (fail-closed).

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

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-runner-sandbox-"));
const REPO_ROOT = join(TMP_DIR, "repo");
const WORKTREE_ROOT_RAW = join(TMP_DIR, "worktrees");
mkdirSync(WORKTREE_ROOT_RAW, { recursive: true });
chmodSync(WORKTREE_ROOT_RAW, 0o700);
const WORKTREE_ROOT = realpathSync(WORKTREE_ROOT_RAW);
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.BOBY_REPO_ROOT = REPO_ROOT;
process.env.BOBY_WORKTREE_DIR = WORKTREE_ROOT;
process.env.NODE_ENV = "test";
// Socket Docker volontairement absent : le transport doit refuser, jamais
// retomber sur un spawn hôte.
process.env.DOCKER_HOST = `unix://${join(TMP_DIR, "docker-absent.sock")}`;

const ABS = "..";
const { db } = await import(`${ABS}/db.ts`);
const { appendRunEvent, createJob, getJob, listJobEvents } = await import(`${ABS}/jobs/store.ts`);
const { createJobWorktree, teardownJobWorktree } = await import(`${ABS}/jobs/worktree.ts`);
const { runAgent } = await import(`${ABS}/jobs/runner.ts`);

before(() => {
  spawnSync("mkdir", ["-p", REPO_ROOT]);
  spawnSync("git", ["init", "-b", "main", REPO_ROOT]);
  spawnSync("git", ["-C", REPO_ROOT, "config", "user.email", "test@boby.local"]);
  spawnSync("git", ["-C", REPO_ROOT, "config", "user.name", "boby-test"]);
  // macOS (FS insensible à la casse) : git init pose core.ignoreCase=true, refusé par le gel.
  spawnSync("git", ["-C", REPO_ROOT, "config", "core.ignoreCase", "false"]);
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

function setupReadyJob(tag: string): string {
  const { job } = createJob({ tag });
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "ROUTED");
  appendRunEvent(job.id, "WORKTREE_READY");
  createJobWorktree(job.id);
  return job.id;
}

async function withNodeEnv<T>(value: string, fn: () => Promise<T>): Promise<T> {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = value;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
}

describe("runner : routage cage Docker", () => {
  it("route vers runInSandbox et journalise RETRY_WAIT quand le transport refuse", async () => {
    const jobId = setupReadyJob("sandbox-route");
    try {
      await assert.rejects(
        runAgent(jobId, {
          command: "sh",
          args: ["-c", "echo jamais-execute-sur-l-hote > leak.txt"],
          timeoutMs: 10_000,
          sandbox: { profile: "saas-test", noSudo: true, user: "rootless" },
        }),
        /runInSandbox: Docker indisponible/,
      );
      // Preuve que la commande n'a PAS été spawnée sur l'hôte : le fichier
      // que l'agent aurait créé n'existe pas et git ne voit aucun changement.
      const status = spawnSync("git", ["-C", join(WORKTREE_ROOT, jobId), "status", "--porcelain"], {
        encoding: "utf8",
      });
      assert.equal(status.stdout.trim(), "");

      // L'échec du transport est tracé avant re-propagation.
      const events = listJobEvents(jobId);
      const last = events.at(-1)!;
      assert.equal(last.toState, "RETRY_WAIT");
      assert.equal((last.payload as { via?: string }).via, "runner_exception");
      assert.match(
        (last.payload as { reason?: string }).reason ?? "",
        /runInSandbox: Docker indisponible/,
      );
      assert.equal(getJob(jobId)?.currentState, "RETRY_WAIT");
    } finally {
      teardownJobWorktree(jobId);
    }
  });

  it("refuse fail-closed en production, avec ou sans `user` de cage", async () => {
    const withUser = setupReadyJob("sandbox-prod-user");
    const withoutUser = setupReadyJob("sandbox-prod-default-user");
    try {
      await withNodeEnv("production", async () => {
        // Le refus vient du transport Docker absent. On n'assère ici QUE ce
        // refus : les valeurs effectives de noSudo/requireRootless/user ne sont
        // pas observables sans daemon (cf. note d'honnêteté en tête de fichier).
        await assert.rejects(
          runAgent(withUser, {
            command: "sh",
            args: ["-c", "true"],
            timeoutMs: 10_000,
            sandbox: { profile: "saas-test", noSudo: false, user: "0:0" },
          }),
          /runInSandbox: Docker indisponible/,
        );
        // Même refus quand `user` n'est pas fourni du tout.
        await assert.rejects(
          runAgent(withoutUser, {
            command: "sh",
            args: ["-c", "true"],
            timeoutMs: 10_000,
            sandbox: { profile: "saas-test" },
          }),
          /runInSandbox: Docker indisponible/,
        );
      });
      assert.equal(getJob(withUser)?.currentState, "RETRY_WAIT");
      assert.equal(getJob(withoutUser)?.currentState, "RETRY_WAIT");
    } finally {
      teardownJobWorktree(withUser);
      teardownJobWorktree(withoutUser);
    }
  });

  it("sans opts.sandbox, l'exécution reste le spawn hôte (alternative du routage)", async () => {
    const jobId = setupReadyJob("host-route");
    try {
      const res = await runAgent(jobId, {
        command: "sh",
        args: ["-c", "echo hote > cree-sur-l-hote.txt"],
        timeoutMs: 10_000,
      });
      assert.equal(res.exitCode, 0);
      assert.equal(res.finalState, "PATCH_READY");
      assert.ok(res.patchStat?.includes("cree-sur-l-hote.txt"));
    } finally {
      teardownJobWorktree(jobId);
    }
  });
});
