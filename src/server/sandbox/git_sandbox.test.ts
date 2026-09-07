import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import {
  autoCommitWorktree,
  captureDiff,
  captureDiffStats,
  cleanupSandboxWorktree,
  createSandboxWorktree,
  listChangedFiles,
  mergeSandboxWorktree,
  preflightSandboxProject,
} from "./git_sandbox.ts";
import { sandboxesRoot } from "../data_root.ts";
import type { SandboxBranch } from "./types.ts";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

test("autoCommit refuse un filter Git avant toute exécution hôte", () => {
  const parent = sandboxesRoot();
  mkdirSync(parent, { recursive: true });
  const worktree = mkdtempSync(join(parent, "filter-guard-"));
  const marker = join(tmpdir(), `boby-filter-marker-${process.pid}`);
  try {
    git(worktree, ["init", "-q"]);
    git(worktree, ["config", "user.name", "Sandbox Test"]);
    git(worktree, ["config", "user.email", "sandbox@example.invalid"]);
    writeFileSync(join(worktree, "target.txt"), "base\n");
    git(worktree, ["add", "."]);
    git(worktree, ["commit", "-qm", "base"]);
    git(worktree, ["config", "filter.evil.clean", `/usr/bin/touch ${marker}`]);
    writeFileSync(join(worktree, ".gitattributes"), "*.txt filter=evil\n");
    writeFileSync(join(worktree, "target.txt"), "changed\n");
    const branch: SandboxBranch = {
      name: "sandbox/filter-test",
      worktreePath: worktree,
      baseSha: git(worktree, ["rev-parse", "HEAD"]),
      headSha: null,
      originalBranch: "main",
      createdAt: new Date().toISOString(),
    };
    assert.throws(() => autoCommitWorktree(branch), /Driver Git local interdit/);
    assert.equal(existsSync(marker), false, "le filter hostile ne doit jamais être lancé");
  } finally {
    rmSync(worktree, { recursive: true, force: true });
    rmSync(marker, { force: true });
  }
});

test("autoCommit refuse un chemin hors data/sandboxes avant Git", () => {
  const worktree = mkdtempSync(join(tmpdir(), "boby-sandbox-outside-"));
  try {
    assert.throws(() => autoCommitWorktree({
      name: "sandbox/outside",
      worktreePath: worktree,
      baseSha: "0".repeat(40),
      headSha: null,
      originalBranch: "main",
      createdAt: new Date().toISOString(),
    }), /hors racine autorisée/);
  } finally {
    rmSync(worktree, { recursive: true, force: true });
  }
});

test("preflight refuse core.worktree avant toute écriture hors allowlist", () => {
  const parent = mkdtempSync(join(tmpdir(), "boby-core-worktree-"));
  const project = join(parent, "project");
  const outside = join(parent, "outside");
  mkdirSync(project);
  mkdirSync(outside);
  const previousRoots = process.env.EXECUTOR_ALLOWED_ROOTS;
  process.env.EXECUTOR_ALLOWED_ROOTS = project;
  try {
    git(project, ["init", "-q", "-b", "main"]);
    git(project, ["config", "core.worktree", outside]);
    assert.throws(
      () => preflightSandboxProject(project),
      /Worktree Git hors projet autorisé|Driver Git local interdit/,
    );
    assert.deepEqual(readdirSync(outside), []);
  } finally {
    if (previousRoots === undefined) delete process.env.EXECUTOR_ALLOWED_ROOTS;
    else process.env.EXECUTOR_ALLOWED_ROOTS = previousRoots;
    rmSync(parent, { recursive: true, force: true });
  }
});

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

test("cleanup supprime uniquement la branche liée au SHA attendu", () => {
  const project = createProject("cleanup");
  const previousRoots = process.env.EXECUTOR_ALLOWED_ROOTS;
  process.env.EXECUTOR_ALLOWED_ROOTS = project;
  let branch: SandboxBranch | null = null;
  try {
    branch = createSandboxWorktree(project, "cleanup-sha");
    writeFileSync(join(branch.worktreePath, "change.txt"), "change\n");
    const head = autoCommitWorktree(branch);
    assert.ok(head);
    const cleanup = cleanupSandboxWorktree(project, branch, head);
    assert.deepEqual(cleanup, { cleaned: true });
    assert.equal(existsSync(branch.worktreePath), false);
    assert.throws(() => git(project, ["rev-parse", "--verify", `refs/heads/${branch!.name}`]));
    branch = null;
  } finally {
    if (branch) {
      try { git(project, ["worktree", "remove", "--force", branch.worktreePath]); } catch { /* test cleanup */ }
      try { git(project, ["branch", "-D", branch.name]); } catch { /* test cleanup */ }
    }
    if (previousRoots === undefined) delete process.env.EXECUTOR_ALLOWED_ROOTS;
    else process.env.EXECUTOR_ALLOWED_ROOTS = previousRoots;
    rmSync(project, { recursive: true, force: true });
  }
});

test("cleanup refuse une branche repointée et préserve le worktree", () => {
  const project = createProject("repointed");
  const previousRoots = process.env.EXECUTOR_ALLOWED_ROOTS;
  process.env.EXECUTOR_ALLOWED_ROOTS = project;
  const branch = createSandboxWorktree(project, "cleanup-repointed");
  try {
    const expected = branch.baseSha;
    writeFileSync(join(project, "main-change.txt"), "main\n");
    git(project, ["add", "."]);
    git(project, ["commit", "-qm", "main moved"]);
    const moved = git(project, ["rev-parse", "HEAD"]);
    git(project, ["update-ref", `refs/heads/${branch.name}`, moved]);
    const cleanup = cleanupSandboxWorktree(project, branch, expected);
    assert.equal(cleanup.cleaned, false);
    assert.match(cleanup.error ?? "", /Nettoyage refusé/);
    assert.equal(existsSync(branch.worktreePath), true);
    git(project, ["update-ref", `refs/heads/${branch.name}`, expected]);
    assert.equal(cleanupSandboxWorktree(project, branch, expected).cleaned, true);
  } finally {
    try { git(project, ["worktree", "remove", "--force", branch.worktreePath]); } catch { /* test cleanup */ }
    try { git(project, ["branch", "-D", branch.name]); } catch { /* test cleanup */ }
    if (previousRoots === undefined) delete process.env.EXECUTOR_ALLOWED_ROOTS;
    else process.env.EXECUTOR_ALLOWED_ROOTS = previousRoots;
    rmSync(project, { recursive: true, force: true });
  }
});

test("merge refuse si le HEAD principal a changé depuis la création", () => {
  const project = createProject("merge-head");
  const previousRoots = process.env.EXECUTOR_ALLOWED_ROOTS;
  process.env.EXECUTOR_ALLOWED_ROOTS = project;
  const branch = createSandboxWorktree(project, "merge-head-changed");
  try {
    writeFileSync(join(branch.worktreePath, "sandbox.txt"), "sandbox\n");
    const sandboxHead = autoCommitWorktree(branch);
    assert.ok(sandboxHead);
    writeFileSync(join(project, "main.txt"), "main\n");
    git(project, ["add", "."]);
    git(project, ["commit", "-qm", "main changed"]);
    const result = mergeSandboxWorktree(project, branch, { expectedHeadSha: sandboxHead });
    assert.equal(result.merged, false);
    assert.match(result.error ?? "", /HEAD principal changé/);
    assert.equal(existsSync(join(project, "sandbox.txt")), false);
    assert.equal(cleanupSandboxWorktree(project, branch, sandboxHead).cleaned, true);
  } finally {
    try { git(project, ["worktree", "remove", "--force", branch.worktreePath]); } catch { /* test cleanup */ }
    try { git(project, ["branch", "-D", branch.name]); } catch { /* test cleanup */ }
    if (previousRoots === undefined) delete process.env.EXECUTOR_ALLOWED_ROOTS;
    else process.env.EXECUTOR_ALLOWED_ROOTS = previousRoots;
    rmSync(project, { recursive: true, force: true });
  }
});

function withProject<T>(tag: string, body: (project: string) => T): T {
  const project = createProject(tag);
  const previousRoots = process.env.EXECUTOR_ALLOWED_ROOTS;
  process.env.EXECUTOR_ALLOWED_ROOTS = project;
  try {
    return body(project);
  } finally {
    if (previousRoots === undefined) delete process.env.EXECUTOR_ALLOWED_ROOTS;
    else process.env.EXECUTOR_ALLOWED_ROOTS = previousRoots;
    rmSync(project, { recursive: true, force: true });
  }
}

test("merge applique la sandbox puis nettoie worktree et branche", () => {
  withProject("merge-ok", (project) => {
    const branch = createSandboxWorktree(project, "merge-ok");
    writeFileSync(join(branch.worktreePath, "feature.txt"), "feature\n");
    writeFileSync(join(project, "README.md"), "base\n");
    const head = autoCommitWorktree(branch, "sandbox: feature");
    assert.ok(head);
    const diff = captureDiff(branch.worktreePath, branch.baseSha);
    assert.equal(diff.truncated, false);
    assert.match(diff.diff, /feature\.txt/);
    assert.deepEqual(captureDiffStats(branch.worktreePath, branch.baseSha), {
      filesChanged: 1,
      additions: 1,
      deletions: 0,
    });
    assert.deepEqual(listChangedFiles(branch.worktreePath, branch.baseSha), ["feature.txt"]);
    const merged = mergeSandboxWorktree(project, branch, { expectedHeadSha: head! });
    assert.deepEqual(merged, { merged: true });
    assert.equal(readFileSync(join(project, "feature.txt"), "utf8"), "feature\n");
    assert.equal(existsSync(branch.worktreePath), false);
    assert.throws(() => git(project, ["rev-parse", "--verify", `refs/heads/${branch.name}`]));
  });
});

test("merge tronque un diff trop long et refuse les SHA attendus non prouvés", () => {
  withProject("merge-guards", (project) => {
    const branch = createSandboxWorktree(project, "merge-guards");
    writeFileSync(join(branch.worktreePath, "big.txt"), `${"x".repeat(400)}\n`.repeat(200));
    const head = autoCommitWorktree(branch);
    assert.ok(head);
    const diff = captureDiff(branch.worktreePath, branch.baseSha, 1_000);
    assert.equal(diff.truncated, true);
    assert.match(diff.diff, /tronqué/);

    assert.deepEqual(mergeSandboxWorktree(project, branch, {}), {
      merged: false,
      error: "SHA sandbox attendu obligatoire",
    });
    assert.deepEqual(mergeSandboxWorktree(project, branch, { expectedHeadSha: "pas-un-sha" }), {
      merged: false,
      error: "SHA sandbox attendu invalide",
    });
    assert.deepEqual(mergeSandboxWorktree(project, branch, { expectedHeadSha: "0".repeat(40) }), {
      merged: false,
      error: "Commit sandbox attendu introuvable",
    });
    assert.equal(existsSync(branch.worktreePath), true);
    assert.equal(cleanupSandboxWorktree(project, branch, head!).cleaned, true);
  });
});

test("merge refuse quand la branche principale n'est plus celle d'origine", () => {
  withProject("merge-branch", (project) => {
    const branch = createSandboxWorktree(project, "merge-branch");
    writeFileSync(join(branch.worktreePath, "sandbox.txt"), "sandbox\n");
    const head = autoCommitWorktree(branch);
    assert.ok(head);
    git(project, ["checkout", "-q", "-b", "autre-branche"]);
    const result = mergeSandboxWorktree(project, branch, { expectedHeadSha: head! });
    assert.equal(result.merged, false);
    assert.match(result.error ?? "", /Branche principale changée depuis la création \(main attendu\)/);
    assert.equal(existsSync(join(project, "sandbox.txt")), false);
    git(project, ["checkout", "-q", "main"]);
    assert.equal(cleanupSandboxWorktree(project, branch, head!).cleaned, true);
  });
});

test("autoCommit sans changement adopte le HEAD courant sans créer de commit", () => {
  withProject("noop-commit", (project) => {
    const branch = createSandboxWorktree(project, "noop-commit");
    assert.equal(autoCommitWorktree(branch), null);
    assert.equal(branch.headSha, branch.baseSha);
    assert.deepEqual(listChangedFiles(branch.worktreePath, branch.baseSha), []);
    assert.deepEqual(captureDiffStats(branch.worktreePath, branch.baseSha), {
      filesChanged: 0,
      additions: 0,
      deletions: 0,
    });
    assert.equal(cleanupSandboxWorktree(project, branch, branch.baseSha).cleaned, true);
  });
});

test("cleanup reste idempotent et supprime un worktree que Git ne reconnaît plus", () => {
  withProject("cleanup-broken", (project) => {
    const branch = createSandboxWorktree(project, "cleanup-broken");
    const head = autoCommitWorktree(branch);
    assert.equal(head, null);
    // Marqueur .git retiré : `git worktree remove` échoue, le dossier reste.
    rmSync(join(branch.worktreePath, ".git"), { force: true });
    assert.deepEqual(cleanupSandboxWorktree(project, branch, branch.baseSha), { cleaned: true });
    assert.equal(existsSync(branch.worktreePath), false);
    // Second passage : branche déjà absente, worktree déjà supprimé.
    assert.deepEqual(cleanupSandboxWorktree(project, branch, branch.baseSha), { cleaned: true });
  });
});

test("cleanup refuse un SHA attendu ou un nom de branche non conformes", () => {
  withProject("cleanup-guards", (project) => {
    const branch = createSandboxWorktree(project, "cleanup-guards");
    try {
      assert.deepEqual(cleanupSandboxWorktree(project, branch, "zzzz"), {
        cleaned: false,
        error: "SHA attendu invalide pour le nettoyage sandbox",
      });
      const forged = { ...branch, name: "sandbox/../../evil" };
      const refused = cleanupSandboxWorktree(project, forged, branch.baseSha);
      assert.equal(refused.cleaned, false);
      assert.match(refused.error ?? "", /Nom de branche sandbox invalide/);
      assert.equal(existsSync(branch.worktreePath), true);
    } finally {
      cleanupSandboxWorktree(project, branch, branch.baseSha);
    }
  });
});

test("preflight refuse un dépôt absent, un .git symlinké ou des métadonnées hors projet", () => {
  const parent = mkdtempSync(join(tmpdir(), "boby-git-marker-"));
  const project = join(parent, "project");
  const previousRoots = process.env.EXECUTOR_ALLOWED_ROOTS;
  mkdirSync(project);
  process.env.EXECUTOR_ALLOWED_ROOTS = parent;
  try {
    assert.throws(() => preflightSandboxProject(project), /Pas un repo git/);
    const real = join(parent, "real-repo");
    mkdirSync(real);
    git(real, ["init", "-q", "-b", "main"]);
    symlinkSync(join(real, ".git"), join(project, ".git"), "dir");
    assert.throws(() => preflightSandboxProject(project), /Dépôt Git non canonique/);
    rmSync(join(project, ".git"), { force: true });

    // Worktree lié : son git-dir vit sous le dépôt d'origine, pas sous ce .git.
    git(real, ["config", "user.name", "Sandbox Test"]);
    git(real, ["config", "user.email", "sandbox@example.invalid"]);
    writeFileSync(join(real, "README.md"), "base\n");
    git(real, ["add", "."]);
    git(real, ["commit", "-qm", "base"]);
    const linked = join(parent, "linked");
    git(real, ["worktree", "add", "-q", "--detach", linked, "main"]);
    assert.throws(
      () => preflightSandboxProject(linked),
      /Métadonnées Git hors projet autorisé/,
    );
  } finally {
    if (previousRoots === undefined) delete process.env.EXECUTOR_ALLOWED_ROOTS;
    else process.env.EXECUTOR_ALLOWED_ROOTS = previousRoots;
    rmSync(parent, { recursive: true, force: true });
  }
});

test("preflight admet un attribut diff/merge booléen mais refuse un filter nommé", () => {
  withProject("attrs", (project) => {
    writeFileSync(join(project, ".gitattributes"), "*.md diff merge\n");
    assert.doesNotThrow(() => preflightSandboxProject(project));
    writeFileSync(join(project, ".gitattributes"), "*.md filter=evil\n");
    assert.throws(
      () => preflightSandboxProject(project),
      /Driver Git externe interdit pour README\.md: filter=evil/,
    );
  });
});

test("les chemins sandbox inexistants restent refusés hors racine autorisée", () => {
  const outside = join(tmpdir(), `boby-sandbox-absent-${process.pid}`);
  assert.throws(
    () => captureDiff(outside, "0".repeat(40)),
    /Chemin sandbox hors racine autorisée/,
  );
  assert.equal(existsSync(outside), false);
});

test("refuse une racine data ou sandboxes détournée par un symlink", () => {
  const parent = mkdtempSync(join(tmpdir(), "boby-sandbox-root-"));
  const previousCwd = process.cwd();
  // La racine de données est désormais explicite (BOBY_DATA_ROOT) : l'attaque
  // porte sur la racine CONFIGURÉE, plus sur le cwd. La garde symlink reste
  // exercée à l'identique, y compris pour une instance isolée.
  const previousDataRoot = process.env.BOBY_DATA_ROOT;
  const previousSandboxesRoot = process.env.BOBY_SANDBOXES_ROOT;
  try {
    process.chdir(parent);
    process.env.BOBY_DATA_ROOT = join(parent, "data");
    delete process.env.BOBY_SANDBOXES_ROOT;
    const elsewhere = join(parent, "elsewhere");
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(parent, "data"), "dir");
    assert.throws(
      () => captureDiff(join(parent, "data", "sandboxes", "x"), "0".repeat(40)),
      /Racine data symlink interdite/,
    );
    rmSync(join(parent, "data"), { force: true });
    mkdirSync(join(parent, "data"));
    symlinkSync(elsewhere, join(parent, "data", "sandboxes"), "dir");
    assert.throws(
      () => captureDiff(join(parent, "data", "sandboxes", "x"), "0".repeat(40)),
      /Racine sandboxes symlink interdite/,
    );
    assert.deepEqual(readdirSync(elsewhere), []);
  } finally {
    process.chdir(previousCwd);
    if (previousDataRoot === undefined) delete process.env.BOBY_DATA_ROOT;
    else process.env.BOBY_DATA_ROOT = previousDataRoot;
    if (previousSandboxesRoot === undefined) delete process.env.BOBY_SANDBOXES_ROOT;
    else process.env.BOBY_SANDBOXES_ROOT = previousSandboxesRoot;
    rmSync(parent, { recursive: true, force: true });
  }
});

test("les commandes Git sandbox tournent sans PATH héritée du processus", () => {
  withProject("nopath", (project) => {
    const branch = createSandboxWorktree(project, "nopath");
    const priorPath = process.env.PATH;
    try {
      delete process.env.PATH;
      assert.deepEqual(listChangedFiles(branch.worktreePath, branch.baseSha), []);
    } finally {
      if (priorPath === undefined) delete process.env.PATH;
      else process.env.PATH = priorPath;
      cleanupSandboxWorktree(project, branch, branch.baseSha);
    }
  });
});
