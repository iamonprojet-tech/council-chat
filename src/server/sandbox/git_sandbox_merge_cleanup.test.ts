// Sortie de `mergeSandboxWorktree` quand le merge réussit : le nettoyage du
// worktree sandbox est une SECONDE opération, dont l'échec ne doit ni annuler
// le merge (il est déjà dans le dépôt principal) ni être silencieux.

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  autoCommitWorktree,
  createSandboxWorktree,
  mergeSandboxWorktree,
} from "./git_sandbox.ts";
import type { SandboxBranch } from "./types.ts";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function withProject(tag: string, fn: (project: string) => void): void {
  const project = mkdtempSync(join(tmpdir(), `boby-merge-cleanup-${tag}-`));
  const previousRoots = process.env.EXECUTOR_ALLOWED_ROOTS;
  process.env.EXECUTOR_ALLOWED_ROOTS = project;
  try {
    git(project, ["init", "-q", "-b", "main"]);
    git(project, ["config", "user.name", "Sandbox Test"]);
    git(project, ["config", "user.email", "sandbox@example.invalid"]);
    writeFileSync(join(project, "README.md"), "base\n");
    git(project, ["add", "."]);
    git(project, ["commit", "-qm", "base"]);
    fn(project);
  } finally {
    if (previousRoots === undefined) delete process.env.EXECUTOR_ALLOWED_ROOTS;
    else process.env.EXECUTOR_ALLOWED_ROOTS = previousRoots;
    rmSync(project, { recursive: true, force: true });
  }
}

function sandboxCommit(project: string, id: string): { branch: SandboxBranch; head: string } {
  const branch = createSandboxWorktree(project, id);
  writeFileSync(join(branch.worktreePath, "change.txt"), "travail agent\n");
  const head = autoCommitWorktree(branch);
  assert.ok(head, "l'auto-commit doit produire un SHA");
  return { branch, head };
}

test("merge réussi + nettoyage prouvé ne remonte aucune erreur", () => {
  withProject("propre", (project) => {
    const { branch, head } = sandboxCommit(project, "merge-propre");
    const merged = mergeSandboxWorktree(project, branch, { expectedHeadSha: head });
    // Aucune clé `error` : le succès complet est distinguable d'un merge
    // réussi suivi d'un nettoyage douteux.
    assert.deepEqual(merged, { merged: true });
    // Le travail est bien dans la branche principale…
    assert.equal(existsSync(join(project, "change.txt")), true);
    // …et le worktree comme la branche éphémère ont disparu.
    assert.equal(existsSync(branch.worktreePath), false);
    assert.throws(() => git(project, ["rev-parse", "--verify", `refs/heads/${branch.name}`]));
  });
});

test("merge réussi remonte l'échec du nettoyage sans annuler le merge", () => {
  withProject("residu", (project) => {
    const { branch, head } = sandboxCommit(project, "merge-residu");
    // Un tag homonyme rend `rev-parse <nom>` ambigu : il résout le TAG, alors
    // que le nettoyage compare `refs/heads/<nom>`. On fige donc le tag sur le
    // SHA approuvé puis on fait avancer la branche : le merge porte bien le
    // commit revu, mais la branche n'est plus celle qui a été approuvée.
    git(project, ["tag", branch.name, head]);
    writeFileSync(join(branch.worktreePath, "apres-review.txt"), "hors review\n");
    const moved = autoCommitWorktree(branch, "commit posté après review");
    assert.ok(moved && moved !== head);
    branch.headSha = head;

    const merged = mergeSandboxWorktree(project, branch, { expectedHeadSha: head });
    // Le merge a bien eu lieu (il est irréversible côté dépôt principal)…
    assert.equal(merged.merged, true);
    assert.equal(existsSync(join(project, "change.txt")), true);
    // …mais le commit posté après la review n'y est PAS entré.
    assert.equal(existsSync(join(project, "apres-review.txt")), false);
    // …et l'échec du nettoyage est remonté tel quel, jamais avalé.
    assert.match(merged.error ?? "", /Nettoyage refusé/);
    assert.match(merged.error ?? "", new RegExp(moved!));
    // Preuve que le refus a protégé l'état : worktree et branche intacts.
    assert.equal(existsSync(branch.worktreePath), true);
    assert.equal(git(project, ["rev-parse", `refs/heads/${branch.name}`]), moved);

    git(project, ["worktree", "remove", "--force", branch.worktreePath]);
    git(project, ["branch", "-D", branch.name]);
  });
});
