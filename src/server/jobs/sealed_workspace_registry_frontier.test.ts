// Frontière d'identité Git : états de dépôt réels que `git` accepte encore de
// servir, mais que le courier scellé doit refuser. Aucun mock : chaque cas est
// un dépôt Git fabriqué sur disque, et chaque sortie Git utilisée par le
// produit provient du vrai binaire.
//
// Destination finale : src/server/jobs/sealed_workspace_registry_frontier.test.ts
// (l'import ci-dessous redevient "./sealed_workspace.ts").

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  assertTrustedHostGitMutationBoundary,
  recoverOrphanedSealedWorkspaceRoot,
} from "./sealed_workspace.ts";

const GIT = "/usr/bin/git";

function git(cwd: string, args: readonly string[]): Buffer {
  const result = spawnSync(GIT, args, {
    cwd,
    encoding: null,
    timeout: 30_000,
    env: {
      PATH: "/usr/bin:/bin",
      HOME: join(cwd, ".test-home"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "Boby Test",
      GIT_AUTHOR_EMAIL: "boby-test@invalid",
      GIT_COMMITTER_NAME: "Boby Test",
      GIT_COMMITTER_EMAIL: "boby-test@invalid",
    },
  });
  if (result.status !== 0) {
    throw new Error(Buffer.from(result.stderr ?? "").toString("utf8"));
  }
  return Buffer.from(result.stdout ?? "");
}

function initRepo(path: string): void {
  mkdirSync(path, { recursive: true });
  git(path, ["init", "-q", "-b", "main"]);
  git(path, ["config", "user.name", "Boby Test"]);
  git(path, ["config", "user.email", "boby-test@invalid"]);
  git(path, ["config", "core.ignoreCase", "false"]);
  git(path, ["config", "core.fileMode", "true"]);
}

function newRoot(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

describe("workspace scellé — frontière des métadonnées Git partagées", () => {
  it("refuse un dépôt principal dont commondir détourne les métadonnées partagées", () => {
    const root = newRoot("boby-sealed-commondir-");
    try {
      const repo = join(root, "repo");
      const decoy = join(root, "decoy");
      initRepo(repo);
      writeFileSync(join(repo, "tracked.txt"), "before\n");
      git(repo, ["add", "-A"]);
      git(repo, ["commit", "-qm", "base"]);
      // `$GIT_DIR/commondir` est une vraie fonctionnalité Git : elle déplace
      // refs/, objects/ et config vers un autre dépôt. Un `.git` répertoire qui
      // l'utilise partage donc ses écritures avec une cible hors preuve.
      initRepo(decoy);
      writeFileSync(join(repo, ".git", "commondir"), `${join(decoy, ".git")}\n`);

      // Git sert toujours le dépôt : c'est bien le courier qui doit refuser.
      assert.equal(
        git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
          .toString("utf8").trim(),
        join(decoy, ".git"),
      );
      assert.equal(
        git(repo, ["rev-parse", "--absolute-git-dir"]).toString("utf8").trim(),
        join(repo, ".git"),
      );

      assert.throws(
        () => assertTrustedHostGitMutationBoundary(repo),
        /dépôt principal Git incohérent/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuse un worktree lié dont le registre worktrees/ n'est plus un répertoire", () => {
    const root = newRoot("boby-sealed-registry-file-");
    try {
      const repo = join(root, "repo");
      const managed = join(root, "managed");
      initRepo(repo);
      mkdirSync(managed);
      writeFileSync(join(repo, "tracked.txt"), "before\n");
      git(repo, ["add", "-A"]);
      git(repo, ["commit", "-qm", "base"]);
      const worktree = join(managed, "w1");
      git(repo, ["worktree", "add", "-q", worktree, "-b", "w1"]);

      // Le git-dir reste à la même profondeur (commondir = "../..") : Git
      // continue de servir le worktree, mais `worktrees/` n'est plus le
      // registre — c'est un fichier ordinaire qui masque toute preuve
      // d'unicité.
      const relocatedParent = join(repo, ".git", "real-worktrees");
      const relocated = join(relocatedParent, "w1");
      mkdirSync(relocatedParent);
      renameSync(join(repo, ".git", "worktrees", "w1"), relocated);
      rmSync(join(repo, ".git", "worktrees"), { recursive: true });
      writeFileSync(join(repo, ".git", "worktrees"), "leurre\n");
      writeFileSync(join(worktree, ".git"), `gitdir: ${relocated}\n`);
      writeFileSync(join(relocated, "gitdir"), `${join(worktree, ".git")}\n`);

      assert.equal(
        git(worktree, ["rev-parse", "--absolute-git-dir"]).toString("utf8").trim(),
        relocated,
      );
      assert.equal(git(worktree, ["status", "--porcelain=v1"]).toString("utf8"), "");

      assert.throws(
        () => assertTrustedHostGitMutationBoundary(worktree, managed),
        /registre worktrees Git redirigé/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuse un registre de worktrees qui enregistre deux fois le même chemin", () => {
    const root = newRoot("boby-sealed-registry-dup-");
    const prior = process.env.BOBY_WORKTREE_DIR;
    try {
      const repo = join(root, "repo");
      const managed = join(root, "managed");
      initRepo(repo);
      mkdirSync(managed);
      writeFileSync(join(repo, "tracked.txt"), "before\n");
      git(repo, ["add", "-A"]);
      git(repo, ["commit", "-qm", "base"]);
      const worktree = join(managed, "w1");
      git(repo, ["worktree", "add", "-q", worktree, "-b", "w1"]);
      process.env.BOBY_WORKTREE_DIR = managed;

      // Une entrée de registre dupliquée fait croire à deux worktrees pour un
      // seul chemin physique : les preuves d'unicité de branche qui suivent
      // deviendraient ambiguës.
      const copied = spawnSync("/bin/cp", [
        "-a",
        join(repo, ".git", "worktrees", "w1"),
        join(repo, ".git", "worktrees", "dup"),
      ]);
      assert.equal(copied.status, 0);
      const registry = git(worktree, ["worktree", "list", "--porcelain", "-z"])
        .toString("utf8").split("\0").filter((field) => field.startsWith("worktree "));
      assert.equal(registry.filter((field) => field === `worktree ${worktree}`).length, 2);

      assert.throws(
        () => assertTrustedHostGitMutationBoundary(worktree, managed),
        /chemin worktree enregistré en double/,
      );
    } finally {
      if (prior === undefined) delete process.env.BOBY_WORKTREE_DIR;
      else process.env.BOBY_WORKTREE_DIR = prior;
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuse un rollback de récupération qui viserait la racine du worktree", () => {
    const root = newRoot("boby-sealed-recover-root-");
    const prior = process.env.BOBY_WORKTREE_DIR;
    try {
      const managed = join(root, "managed");
      const worktree = join(managed, "wt");
      mkdirSync(managed);
      initRepo(worktree);
      // Base au tree vide : le patch de l'agent ne peut alors être qu'un ajout,
      // et `.` devient un « ajout » que le rollback voudrait supprimer.
      git(worktree, ["commit", "-q", "--allow-empty", "-m", "base"]);
      process.env.BOBY_WORKTREE_DIR = managed;
      const baseSha = git(worktree, ["rev-parse", "HEAD"]).toString("utf8").trim();
      const gitIdentity = assertTrustedHostGitMutationBoundary(worktree);

      const courier = join(root, "sandbox-results");
      const active = join(courier, "active");
      mkdirSync(active, { recursive: true, mode: 0o700 });
      const runId = "0123456789abcdef0123456789abcdef";
      writeFileSync(
        join(active, ".boby-recovery.json"),
        `${JSON.stringify({
          version: 1,
          run_id: runId,
          worktree_path: worktree,
          base_sha: baseSha,
          git_identity: gitIdentity,
        })}\n`,
        { mode: 0o600 },
      );
      // `git apply --numstat` accepte de RAPPORTER un chemin que `git apply`
      // refuserait d'appliquer : le courier doit donc revalider lui-même la
      // cible du rollback.
      writeFileSync(
        join(active, "patch"),
        "diff --git a/. b/.\nnew file mode 100644\nindex 0000000..7898192\n" +
          "--- /dev/null\n+++ b/.\n@@ -0,0 +1 @@\n+a\n",
        { mode: 0o600 },
      );

      assert.throws(
        () => recoverOrphanedSealedWorkspaceRoot(courier, runId),
        /chemin rollback hors worktree/,
      );
      // Le worktree survit : la garde protège bien la racine elle-même.
      assert.equal(
        git(worktree, ["rev-parse", "HEAD"]).toString("utf8").trim(),
        baseSha,
      );
    } finally {
      if (prior === undefined) delete process.env.BOBY_WORKTREE_DIR;
      else process.env.BOBY_WORKTREE_DIR = prior;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
