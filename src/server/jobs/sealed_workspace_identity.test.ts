import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  assertManagedWorktreeRootIntegrity,
  assertTrustedHostGitMutationBoundary,
} from "./sealed_workspace.ts";

const GIT = "/usr/bin/git";

function git(cwd: string, args: readonly string[], input?: Buffer): Buffer {
  const result = spawnSync(GIT, args, {
    cwd,
    input,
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

interface LinkedFixture {
  root: string;
  repo: string;
  managed: string;
  worktree: string;
  gitDir: string;
}

/** Dépôt + worktree lié sous une racine gérée : la forme réelle d'une cage. */
function linkedFixture(): LinkedFixture {
  const root = mkdtempSync(join(tmpdir(), "boby-sealed-identity-"));
  const repo = join(root, "repo");
  const managed = join(root, "managed");
  mkdirSync(repo);
  mkdirSync(managed);
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "Boby Test"]);
  git(repo, ["config", "user.email", "boby-test@invalid"]);
  git(repo, ["config", "core.ignoreCase", "false"]);
  writeFileSync(join(repo, "tracked.txt"), "before\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "base"]);
  const worktree = join(managed, "w1");
  git(repo, ["worktree", "add", "-q", worktree, "-b", "w1"]);
  return { root, repo, managed, worktree, gitDir: join(repo, ".git", "worktrees", "w1") };
}

describe("workspace scellé — pointeur .git et registre de worktrees liés", () => {
  it("accepte un worktree lié sain avant toute mutation trusted", () => {
    const fx = linkedFixture();
    try {
      const identity = assertTrustedHostGitMutationBoundary(fx.worktree, fx.managed);
      assert.match(identity, /^[a-f0-9]{64}$/);
      // L'identité est stable tant que rien ne bouge : c'est ce qui permet de
      // la comparer avant/après la cage.
      assert.equal(assertTrustedHostGitMutationBoundary(fx.worktree, fx.managed), identity);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un pointeur .git gonflé au-delà du gabarit lisible", () => {
    const fx = linkedFixture();
    try {
      const pointer = readFileSync(join(fx.worktree, ".git"), "utf8").trimEnd();
      // Git tolère la charge utile en trop ; le courier, lui, refuse de
      // hacher un pointeur qui n'est plus un gabarit borné.
      writeFileSync(join(fx.worktree, ".git"), `${pointer}\n${"\n".repeat(5000)}`);
      assert.equal(
        git(fx.worktree, ["rev-parse", "--absolute-git-dir"]).toString("utf8").trim(),
        fx.gitDir,
      );
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(fx.worktree, fx.managed),
        /pointeur \.git invalide/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un git-dir de worktree déplacé hors du registre worktrees/", () => {
    const fx = linkedFixture();
    try {
      const relocated = join(fx.repo, ".git", "hors-registre", "w1");
      mkdirSync(join(fx.repo, ".git", "hors-registre"));
      renameSync(fx.gitDir, relocated);
      writeFileSync(join(fx.worktree, ".git"), `gitdir: ${relocated}\n`);
      writeFileSync(join(relocated, "gitdir"), `${join(fx.worktree, ".git")}\n`);
      writeFileSync(join(relocated, "commondir"), "../../\n");
      assert.equal(
        git(fx.worktree, ["rev-parse", "--absolute-git-dir"]).toString("utf8").trim(),
        relocated,
      );
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(fx.worktree, fx.managed),
        /git-dir worktree hors common-dir/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un HEAD de worktree sélectionné qui n'est pas UTF-8", () => {
    const fx = linkedFixture();
    try {
      writeFileSync(
        join(fx.gitDir, "HEAD"),
        Buffer.concat([Buffer.from("ref: refs/heads/"), Buffer.from([0xff, 0xfe]), Buffer.from("\n")]),
      );
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(fx.worktree, fx.managed),
        /HEAD worktree imbriqué non UTF-8/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un registre de worktrees dont un chemin n'est pas UTF-8", () => {
    const fx = linkedFixture();
    try {
      git(fx.repo, ["worktree", "add", "-q", join(fx.root, "decoy"), "-b", "decoy"]);
      writeFileSync(
        join(fx.repo, ".git", "worktrees", "decoy", "gitdir"),
        Buffer.concat([
          Buffer.from(join(fx.root, "de")),
          Buffer.from([0xff]),
          Buffer.from("coy/.git\n"),
        ]),
      );
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(fx.worktree, fx.managed),
        /registre worktrees non UTF-8/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un chemin de worktree enregistré qui contient un saut de ligne", () => {
    const fx = linkedFixture();
    try {
      git(fx.repo, ["worktree", "add", "-q", join(fx.root, "decoy"), "-b", "decoy"]);
      writeFileSync(
        join(fx.repo, ".git", "worktrees", "decoy", "gitdir"),
        `${join(fx.root, "de\ncoy")}/.git\n`,
      );
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(fx.worktree, fx.managed),
        /chemin registre worktree invalide/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});

describe("workspace scellé — bornes de parcours", () => {
  function fill(directory: string, count: number): void {
    mkdirSync(directory, { recursive: true });
    for (let index = 0; index < count; index += 1) {
      writeFileSync(join(directory, `f${index}`), "");
    }
  }

  it("refuse de prouver une arborescence de métadonnées Git non bornée", () => {
    const fx = linkedFixture();
    try {
      // Au-delà du budget, l'absence de redirection n'est plus démontrée :
      // le courier doit refuser plutôt que d'abandonner le parcours en silence.
      fill(join(fx.repo, ".git", "junk"), 100_001);
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(fx.worktree, fx.managed),
        /métadonnées Git trop vastes/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse de prouver l'unicité sur une racine de worktrees non bornée", () => {
    const fx = linkedFixture();
    try {
      assert.doesNotThrow(() => assertManagedWorktreeRootIntegrity(fx.managed));
      fill(join(fx.managed, "bruit"), 250_001);
      assert.throws(
        () => assertManagedWorktreeRootIntegrity(fx.managed),
        /racine de worktrees trop vaste pour prouver l'unicité/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});
