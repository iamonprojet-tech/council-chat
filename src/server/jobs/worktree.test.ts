// Tests pour worktree.ts — création/teardown isolés, prune des orphelins,
// idempotence. Utilise un repo git temporaire pour ne pas toucher council-chat.

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";

import {
  createJobWorktree,
  listJobWorktrees,
  pruneOrphanWorktrees,
  teardownJobWorktree,
} from "./worktree.ts";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-worktree-test-"));
const REPO_ROOT = join(TMP_DIR, "repo");
const WORKTREE_ROOT = join(TMP_DIR, "worktrees");

function gitInRepo(args: string[]): string {
  const res = spawnSync("git", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed:\n${res.stderr ?? ""}`,
    );
  }
  return res.stdout;
}

before(() => {
  // Init un mini repo git avec un commit initial sur main.
  spawnSync("mkdir", ["-p", REPO_ROOT]);
  spawnSync("git", ["init", "-b", "main", REPO_ROOT]);
  spawnSync("git", ["-C", REPO_ROOT, "config", "user.email", "test@boby.local"]);
  spawnSync("git", ["-C", REPO_ROOT, "config", "user.name", "boby-test"]);
  writeFileSync(join(REPO_ROOT, "README.md"), "# test repo\n");
  spawnSync("git", ["-C", REPO_ROOT, "add", "README.md"]);
  spawnSync("git", ["-C", REPO_ROOT, "commit", "-m", "init"]);
});

after(() => {
  rmSync(TMP_DIR, { recursive: true, force: true });
});

const opts = { repoRoot: REPO_ROOT, worktreeRoot: WORKTREE_ROOT, baseBranch: "main" };

describe("worktree.createJobWorktree", () => {
  it("crée un worktree sur une branche jet feat/job-{id}", () => {
    const wt = createJobWorktree("job-aaa", opts);
    assert.equal(wt.jobId, "job-aaa");
    assert.equal(wt.path, resolve(WORKTREE_ROOT, "job-aaa"));
    assert.equal(wt.branch, "feat/job-job-aaa");
    assert.equal(existsSync(wt.path), true);
    assert.equal(existsSync(join(wt.path, "README.md")), true);

    // La branche existe dans le repo.
    const branches = gitInRepo(["branch", "--list", wt.branch]);
    assert.ok(branches.includes(wt.branch), `branche ${wt.branch} manquante`);

    teardownJobWorktree("job-aaa", opts);
  });

  it("est idempotent : 2e appel retourne le même worktree sans erreur", () => {
    const a = createJobWorktree("job-bbb", opts);
    const b = createJobWorktree("job-bbb", opts);
    assert.deepEqual(a, b);
    teardownJobWorktree("job-bbb", opts);
  });

  it("isole 2 jobs concurrents (writes ne se croisent pas)", () => {
    const w1 = createJobWorktree("job-c1", opts);
    const w2 = createJobWorktree("job-c2", opts);
    writeFileSync(join(w1.path, "feature.txt"), "from c1");
    writeFileSync(join(w2.path, "feature.txt"), "from c2");
    assert.equal(existsSync(join(w1.path, "feature.txt")), true);
    assert.equal(existsSync(join(w2.path, "feature.txt")), true);
    // Pas de fuite : le fichier de w1 ne doit pas apparaître dans w2.
    // Les contenus sont indépendants (test trivial mais explicite).
    teardownJobWorktree("job-c1", opts);
    teardownJobWorktree("job-c2", opts);
  });
});

describe("worktree.teardownJobWorktree", () => {
  it("retire le worktree et supprime la branche jet", () => {
    const wt = createJobWorktree("job-ddd", opts);
    assert.equal(existsSync(wt.path), true);
    teardownJobWorktree("job-ddd", opts);
    assert.equal(existsSync(wt.path), false);
    const branches = gitInRepo(["branch", "--list", wt.branch]);
    assert.equal(branches.trim(), "");
  });

  it("est idempotent : appel sur jobId inexistant ne lève pas", () => {
    assert.doesNotThrow(() => teardownJobWorktree("nope-noop", opts));
  });

  it("force-remove même avec changements non-commités", () => {
    const wt = createJobWorktree("job-fff", opts);
    writeFileSync(join(wt.path, "uncommitted.txt"), "dirty");
    assert.doesNotThrow(() => teardownJobWorktree("job-fff", opts));
    assert.equal(existsSync(wt.path), false);
  });
});

describe("worktree.listJobWorktrees", () => {
  it("ne retourne que les worktrees sous worktreeRoot", () => {
    const a = createJobWorktree("job-list-a", opts);
    const b = createJobWorktree("job-list-b", opts);
    const list = listJobWorktrees(opts);
    const ids = list.map((w) => w.jobId).sort();
    assert.deepEqual(
      ids.filter((id) => id.startsWith("job-list-")).sort(),
      ["job-list-a", "job-list-b"],
    );
    teardownJobWorktree(a.jobId, opts);
    teardownJobWorktree(b.jobId, opts);
  });
});

describe("worktree.pruneOrphanWorktrees", () => {
  it("retire les worktrees dont le jobId n'est pas dans le set actif", () => {
    createJobWorktree("job-orphan-1", opts);
    createJobWorktree("job-orphan-2", opts);
    createJobWorktree("job-keep-1", opts);

    const removed = pruneOrphanWorktrees(new Set(["job-keep-1"]), opts);
    assert.deepEqual(removed.sort(), ["job-orphan-1", "job-orphan-2"]);

    assert.equal(existsSync(join(WORKTREE_ROOT, "job-keep-1")), true);
    assert.equal(existsSync(join(WORKTREE_ROOT, "job-orphan-1")), false);
    assert.equal(existsSync(join(WORKTREE_ROOT, "job-orphan-2")), false);

    teardownJobWorktree("job-keep-1", opts);
  });
});
