// Nettoyage sandbox SANS SHA attendu explicite : le défaut retombe sur le head
// du worktree, puis sur le SHA de base quand aucun commit n'a été fait. Dépôts
// Git réels et jetables — aucune simulation de sortie Git.

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { autoCommitWorktree, cleanupSandboxWorktree, createSandboxWorktree } from "./git_sandbox.ts";
import type { SandboxBranch } from "./types.ts";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function createProject(tag: string): string {
  const project = mkdtempSync(join(tmpdir(), `boby-git-sandbox-${tag}-`));
  git(project, ["init", "-q", "-b", "main"]);
  git(project, ["config", "user.name", "Sandbox Test"]);
  git(project, ["config", "user.email", "sandbox@example.invalid"]);
  writeFileSync(join(project, "README.md"), "base\n");
  git(project, ["add", "."]);
  git(project, ["commit", "-qm", "base"]);
  return project;
}

function withProject(tag: string, run: (project: string) => void): void {
  const project = createProject(tag);
  const previousRoots = process.env.EXECUTOR_ALLOWED_ROOTS;
  process.env.EXECUTOR_ALLOWED_ROOTS = project;
  try {
    run(project);
  } finally {
    if (previousRoots === undefined) delete process.env.EXECUTOR_ALLOWED_ROOTS;
    else process.env.EXECUTOR_ALLOWED_ROOTS = previousRoots;
    rmSync(project, { recursive: true, force: true });
  }
}

test("cleanup sans SHA attendu retombe sur le SHA de base quand rien n'a été commité", () => {
  withProject("default-base", (project) => {
    const branch: SandboxBranch = createSandboxWorktree(project, "default-base");
    assert.equal(branch.headSha, null, "un worktree neuf n'a pas encore de head propre");
    assert.deepEqual(cleanupSandboxWorktree(project, branch), { cleaned: true });
    assert.equal(existsSync(branch.worktreePath), false);
  });
});

test("cleanup sans SHA attendu suit le head du worktree après auto-commit", () => {
  withProject("default-head", (project) => {
    const branch: SandboxBranch = createSandboxWorktree(project, "default-head");
    writeFileSync(join(branch.worktreePath, "change.txt"), "change\n");
    const head = autoCommitWorktree(branch);
    assert.ok(head);
    assert.equal(branch.headSha, head, "l'auto-commit publie le head sur la branche");
    assert.deepEqual(cleanupSandboxWorktree(project, branch), { cleaned: true });
    assert.equal(existsSync(branch.worktreePath), false);
  });
});
