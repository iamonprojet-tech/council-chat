import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  importSealedWorkspace,
  prepareSealedWorkspace,
  recoverOrphanedSealedWorkspaceRoot,
  SealedWorkspaceImportError,
  type SealedWorkspaceArtifact,
} from "./sealed_workspace.ts";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_PRLIMIT = linuxOnly("prlimit(1) util-linux — plafond fsize à l'import du workspace scellé");

const GIT = "/usr/bin/git";
const RUN_ID = "0123456789abcdef0123456789abcdef";

function git(cwd: string, args: readonly string[], input?: Buffer): Buffer {
  const result = spawnSync(GIT, args, {
    cwd,
    input,
    encoding: null,
    timeout: 60_000,
    maxBuffer: 128 * 1024 * 1024,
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

interface Fixture {
  root: string;
  repo: string;
  artifacts: string;
}

/** Dépôt dont l'arbre suivi contient un répertoire réel (`dir/inner.txt`). */
function fixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "boby-sealed-import-"));
  const repo = join(root, "repo");
  const artifacts = join(root, "sandbox-results");
  mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "Boby Test"]);
  git(repo, ["config", "user.email", "boby-test@invalid"]);
  git(repo, ["config", "core.ignoreCase", "false"]);
  mkdirSync(join(repo, "dir"));
  writeFileSync(join(repo, "dir", "inner.txt"), "inner\n");
  writeFileSync(join(repo, "tracked.txt"), "before\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "base"]);
  return { root, repo, artifacts };
}

function patchFromClone(fx: Fixture, mutate: (clone: string) => void): Buffer {
  const clone = join(fx.root, `clone-${Math.random().toString(16).slice(2)}`);
  git(fx.root, ["clone", "-q", "--no-hardlinks", fx.repo, clone]);
  try {
    mutate(clone);
    git(clone, ["add", "-A"]);
    return git(clone, ["diff", "--cached", "--binary", "--no-ext-diff", "--no-textconv", "HEAD"]);
  } finally {
    rmSync(clone, { recursive: true, force: true });
  }
}

function writeCourier(
  artifact: SealedWorkspaceArtifact,
  patch: Buffer,
  overrides: Record<string, unknown> = {},
): void {
  writeFileSync(artifact.patchPath, patch);
  writeFileSync(artifact.manifestPath, JSON.stringify({
    version: 2,
    base_sha: artifact.baseSha,
    patch_sha256: createHash("sha256").update(patch).digest("hex"),
    patch_bytes: patch.length,
    agent_exit: 0,
    result_entries: 2,
    result_bytes: 16,
    ...overrides,
  }) + "\n");
}

/** Le patch qui transforme le répertoire suivi `dir/` en fichier régulier. */
function directoryToFilePatch(fx: Fixture): Buffer {
  return patchFromClone(fx, (clone) => {
    rmSync(join(clone, "dir"), { recursive: true, force: true });
    writeFileSync(join(clone, "dir"), "iamafile\n");
  });
}

function captureImportError(
  artifact: SealedWorkspaceArtifact,
  worktreePath: string,
): SealedWorkspaceImportError {
  try {
    importSealedWorkspace(artifact, worktreePath, 0);
  } catch (error) {
    assert.ok(error instanceof SealedWorkspaceImportError, String(error));
    return error;
  }
  throw new Error("import accepté alors qu'il devait être refusé");
}

describe("workspace scellé — résultat qui écrase un répertoire suivi", () => {
  it("refuse et annule un résultat qui remplace un répertoire par un fichier", LINUX_PRLIMIT, () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      const patch = directoryToFilePatch(fx);
      writeCourier(artifact, patch);
      const error = captureImportError(artifact, fx.repo);
      assert.match(error.message, /import refusé, rollback prouvé/);
      assert.equal(error.rollbackProven, true);
      // La suppression de `dir/inner.txt` ne peut pas être prouvée quand un
      // fichier occupe le chemin du répertoire : le courier doit dérouler.
      assert.equal(readFileSync(join(fx.repo, "dir", "inner.txt"), "utf8"), "inner\n");
      assert.equal(lstatSync(join(fx.repo, "dir")).isDirectory(), true);
      assert.equal(git(fx.repo, ["status", "--porcelain=v1"]).toString("utf8").trim(), "");
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("signale un rollback non prouvé quand le dépôt hôte refuse le reset", LINUX_PRLIMIT, () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    const gitDir = join(fx.repo, ".git");
    try {
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      const patch = directoryToFilePatch(fx);
      writeCourier(artifact, patch);
      // Le worktree reste inscriptible (le patch s'applique) mais le dépôt ne
      // peut plus poser son verrou d'index : `reset --hard` échoue.
      chmodSync(gitDir, 0o500);
      const error = captureImportError(artifact, fx.repo);
      assert.match(error.message, /import partiel et rollback non prouvé/);
      assert.equal(error.rollbackProven, false);
    } finally {
      chmodSync(gitDir, 0o700);
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});

describe("workspace scellé — chemins de patch interdits", () => {
  it("refuse un patch qui écrit dans un répertoire .git imbriqué", () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      const patch = Buffer.from(
        "diff --git a/sub/.git/config b/sub/.git/config\nnew file mode 100644\n" +
          "--- /dev/null\n+++ b/sub/.git/config\n@@ -0,0 +1 @@\n" +
          "+[core]\n",
        "utf8",
      );
      // Git accepte de compter ce patch : c'est bien le courier qui interdit
      // le segment `.git`, avant toute écriture hôte.
      assert.match(
        git(fx.repo, ["apply", "--numstat", "-z", "--binary", "-"], patch).toString("utf8"),
        /sub\/\.git\/config/,
      );
      writeCourier(artifact, patch);
      assert.throws(
        () => importSealedWorkspace(artifact!, fx.repo, 0),
        /chemin patch interdit/,
      );
      assert.equal(existsSync(join(fx.repo, "sub")), false);
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});

describe("workspace scellé — bornes de l'arbre résultat", () => {
  it("refuse un résultat au-delà de 12000 entrées avant tout blob", LINUX_PRLIMIT, () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      const hunks: string[] = [];
      for (let index = 0; index < 12_000; index += 1) {
        const path = `bulk/f${index.toString().padStart(6, "0")}`;
        hunks.push(
          `diff --git a/${path} b/${path}\nnew file mode 100644\n` +
          `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+x\n`,
        );
      }
      // 12 000 ajouts + les 2 entrées déjà suivies = 12 002 entrées d'index.
      const patch = Buffer.from(hunks.join(""), "utf8");
      writeCourier(artifact, patch, { result_entries: 12_000, result_bytes: 24_016 });
      assert.throws(
        () => importSealedWorkspace(artifact!, fx.repo, 0),
        /résultat dépasse 12000 entrées/,
      );
      assert.equal(existsSync(join(fx.repo, "bulk")), false);
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un résultat logique au-delà de 96 Mio", LINUX_PRLIMIT, () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      // Trois fichiers de 32 Mio : la source est pile au plafond, un seul
      // octet de plus dans le résultat doit suffire à refuser l'import.
      for (let index = 0; index < 3; index += 1) {
        writeFileSync(join(fx.repo, `bulk-${index}`), Buffer.alloc(32 * 1024 * 1024, 0x62));
      }
      rmSync(join(fx.repo, "dir"), { recursive: true, force: true });
      rmSync(join(fx.repo, "tracked.txt"), { force: true });
      git(fx.repo, ["add", "-A"]);
      git(fx.repo, ["commit", "-q", "-m", "source au plafond"]);
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      const patch = Buffer.from(
        "diff --git a/goutte b/goutte\nnew file mode 100644\n" +
        "--- /dev/null\n+++ b/goutte\n@@ -0,0 +1 @@\n+x\n",
        "utf8",
      );
      writeCourier(artifact, patch, { result_entries: 4, result_bytes: 100_663_296 });
      assert.throws(
        () => importSealedWorkspace(artifact!, fx.repo, 0),
        /résultat logique dépasse 96 Mio/,
      );
      assert.equal(existsSync(join(fx.repo, "goutte")), false);
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});

describe("workspace scellé — clôture ré-archivable du résultat", () => {
  it("refuse un résultat que l'archive source du tour suivant ne pourrait pas porter", LINUX_PRLIMIT, () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      // 90 Mio de contenu suivi (sous le plafond logique de 96 Mio) plus
      // 11 997 ajouts à chemin long : chacun coûte un en-tête PAX complet,
      // ce qui pousse la projection au-delà des 112 Mio d'archive durable.
      for (let index = 0; index < 3; index += 1) {
        writeFileSync(join(fx.repo, `bulk-${index}`), Buffer.alloc(30 * 1024 * 1024, 0x62));
      }
      rmSync(join(fx.repo, "dir"), { recursive: true, force: true });
      rmSync(join(fx.repo, "tracked.txt"), { force: true });
      git(fx.repo, ["add", "-A"]);
      git(fx.repo, ["commit", "-q", "-m", "source volumineuse"]);
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);

      const dirs = `${"a".repeat(150)}/${"b".repeat(150)}/${"c".repeat(150)}`;
      const hunks: string[] = [];
      for (let index = 0; index < 11_997; index += 1) {
        const path = `${dirs}/${index.toString().padStart(5, "0")}${"d".repeat(145)}`;
        hunks.push(
          `diff --git a/${path} b/${path}\nnew file mode 100644\n` +
          `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+x\n`,
        );
      }
      const patch = Buffer.from(hunks.join(""), "utf8");
      writeCourier(artifact, patch, { result_entries: 12_000, result_bytes: 94_395_834 });
      assert.throws(
        () => importSealedWorkspace(artifact!, fx.repo, 0),
        /résultat non ré-archivable sous le plafond de 112 Mio/,
      );
      assert.equal(existsSync(join(fx.repo, "a".repeat(150))), false);
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});

describe("workspace scellé — courier de récupération borné", () => {
  function recoveryFixture(fx: Fixture): { managed: string; worktree: string; results: string } {
    const managed = join(fx.root, "managed-recovery");
    mkdirSync(managed);
    const worktree = join(managed, "wt");
    git(fx.repo, ["worktree", "add", "-q", "-b", "recovery-branch", worktree]);
    return { managed, worktree, results: join(fx.root, "recovery-results", "sandbox-results") };
  }

  it("refuse un patch de récupération au-delà du plafond de 32 Mio", () => {
    const fx = fixture();
    const prior = process.env.BOBY_WORKTREE_DIR;
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      const rec = recoveryFixture(fx);
      process.env.BOBY_WORKTREE_DIR = rec.managed;
      artifact = prepareSealedWorkspace(rec.worktree, rec.results, RUN_ID);
      writeFileSync(artifact.patchPath, Buffer.alloc(32 * 1024 * 1024 + 1, 0x20));
      assert.throws(
        () => recoverOrphanedSealedWorkspaceRoot(rec.results, RUN_ID),
        /patch recovery trop grand/,
      );
      // Fail-closed : le courier reste en place tant que rien n'est prouvé.
      assert.equal(existsSync(join(rec.results, "active")), true);
    } finally {
      artifact?.cleanup();
      if (prior === undefined) delete process.env.BOBY_WORKTREE_DIR;
      else process.env.BOBY_WORKTREE_DIR = prior;
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un patch de récupération dont un chemin n'est pas UTF-8", () => {
    const fx = fixture();
    const prior = process.env.BOBY_WORKTREE_DIR;
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      const rec = recoveryFixture(fx);
      process.env.BOBY_WORKTREE_DIR = rec.managed;
      artifact = prepareSealedWorkspace(rec.worktree, rec.results, RUN_ID);
      const name = Buffer.concat([Buffer.from("caf"), Buffer.from([0xe9]), Buffer.from(".txt")]);
      const patch = Buffer.concat([
        Buffer.from("diff --git a/"), name, Buffer.from(" b/"), name,
        Buffer.from("\nnew file mode 100644\n--- /dev/null\n+++ b/"), name,
        Buffer.from("\n@@ -0,0 +1 @@\n+x\n"),
      ]);
      writeFileSync(artifact.patchPath, patch);
      assert.throws(
        () => recoverOrphanedSealedWorkspaceRoot(rec.results, RUN_ID),
        /numstat patch contient un chemin non UTF-8/,
      );
    } finally {
      artifact?.cleanup();
      if (prior === undefined) delete process.env.BOBY_WORKTREE_DIR;
      else process.env.BOBY_WORKTREE_DIR = prior;
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});
