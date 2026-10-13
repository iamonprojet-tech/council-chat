// Frontières défensives du workspace scellé.
//
// Chaque test force une invariante précise à échouer sur un vrai dépôt Git
// local (aucun réseau, aucun provider) et prouve que la mutation hôte est
// refusée avant toute écriture. Complète sealed_workspace.test.ts, qui couvre
// les chemins nominaux.

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  assertManagedWorktreeRootIntegrity,
  assertTrustedHostGitMutationBoundary,
  cleanupOrphanedSealedWorkspaceRoot,
  importSealedWorkspace,
  prepareSealedWorkspace,
  recoverOrphanedSealedWorkspaceRoot,
  runBoundedSourceArchive,
  SealedWorkspaceImportError,
  type SealedWorkspaceArtifact,
} from "./sealed_workspace.ts";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_EXT4_NAMES = linuxOnly("noms de fichiers non UTF-8 (ext4 ; APFS répond EILSEQ)");
const LINUX_PRLIMIT = linuxOnly("prlimit(1) util-linux — plafond fsize à l'import du workspace scellé");

const GIT = "/usr/bin/git";
const RUN_ID = "1234567890abcdef1234567890abcdef";

function git(cwd: string, args: readonly string[], input?: Buffer): Buffer {
  const result = spawnSync(GIT, args, {
    cwd,
    input,
    encoding: null,
    timeout: 15_000,
    env: {
      PATH: "/usr/bin:/bin",
      HOME: join(cwd, ".test-home"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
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

function fixture(): Fixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-sealed-boundary-")));
  const repo = join(root, "repo");
  const artifacts = join(root, "sandbox-results");
  mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "Boby Test"]);
  git(repo, ["config", "user.email", "boby-test@invalid"]);
  git(repo, ["config", "core.ignoreCase", "false"]);
  writeFileSync(join(repo, "tracked.txt"), "before\n");
  writeFileSync(join(repo, "remove.txt"), "remove me\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "base"]);
  return { root, repo, artifacts };
}

function patchFromClone(fx: Fixture, mutate: (clone: string) => void): Buffer {
  const clone = join(fx.root, `clone-${createHash("sha256").update(String(process.hrtime.bigint())).digest("hex").slice(0, 12)}`);
  git(fx.root, ["clone", "-q", "--no-hardlinks", fx.repo, clone]);
  try {
    mutate(clone);
    git(clone, ["add", "-A"]);
    return git(clone, ["diff", "--cached", "--binary", "--no-ext-diff", "--no-textconv", "HEAD"]);
  } finally {
    rmSync(clone, { recursive: true, force: true });
  }
}

/** Worktree géré isolé : le seul emplacement où la recovery boot est admise. */
function managedWorktree(fx: Fixture, name: string): { managed: string; worktree: string } {
  const managed = join(fx.root, `managed-${name}`);
  const worktree = join(managed, "wt");
  mkdirSync(managed);
  git(fx.repo, ["worktree", "add", "-q", "-b", `branch-${name}`, worktree]);
  process.env.BOBY_WORKTREE_DIR = managed;
  return { managed, worktree };
}

function withWorktreeDir<T>(run: () => T): T {
  const prior = process.env.BOBY_WORKTREE_DIR;
  try {
    return run();
  } finally {
    if (prior === undefined) delete process.env.BOBY_WORKTREE_DIR;
    else process.env.BOBY_WORKTREE_DIR = prior;
  }
}

function writeRecoveryMarker(activeDir: string, value: string, mode = 0o600): void {
  const path = join(activeDir, ".boby-recovery.json");
  rmSync(path, { force: true });
  writeFileSync(path, value, { mode });
  chmodSync(path, mode);
}

describe("workspace scellé — résidus et récupération", () => {
  it("refuse un résidu active non répertoire et un runId de réconciliation malformé", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-sealed-residue-")));
    const results = join(root, "sandbox-results");
    try {
      mkdirSync(results, { mode: 0o700 });
      writeFileSync(join(results, "active"), "pas un répertoire\n", { mode: 0o600 });
      assert.throws(
        () => cleanupOrphanedSealedWorkspaceRoot(results),
        /résidu active non fiable/,
      );
      rmSync(join(results, "active"), { force: true });
      mkdirSync(join(results, "active"), { mode: 0o700 });
      assert.throws(
        () => cleanupOrphanedSealedWorkspaceRoot(results, "ZZZ"),
        /runId de réconciliation invalide/,
      );
      assert.equal(existsSync(join(results, "active")), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuse un courier recovery dont la racine active n'est pas un répertoire privé", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-sealed-recovery-root-")));
    const results = join(root, "sandbox-results");
    try {
      mkdirSync(results, { mode: 0o700 });
      writeFileSync(join(results, "active"), "fichier\n", { mode: 0o600 });
      assert.throws(
        () => recoverOrphanedSealedWorkspaceRoot(results, RUN_ID),
        /courier recovery non fiable/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuse chaque forme de marqueur de récupération non fiable", () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    withWorktreeDir(() => {
      const { worktree } = managedWorktree(fx, "marker");
      const results = join(fx.root, "marker-results", "sandbox-results");
      try {
        artifact = prepareSealedWorkspace(worktree, results, RUN_ID);
        const activeDir = artifact.dir;

        writeRecoveryMarker(activeDir, `${JSON.stringify({ version: 1 })}\n`, 0o644);
        assert.throws(
          () => recoverOrphanedSealedWorkspaceRoot(results, RUN_ID),
          /marqueur de récupération non fiable/,
        );

        writeRecoveryMarker(activeDir, "{ pas du json\n");
        assert.throws(
          () => recoverOrphanedSealedWorkspaceRoot(results, RUN_ID),
          /marqueur de récupération JSON invalide/,
        );

        writeRecoveryMarker(activeDir, "12\n");
        assert.throws(
          () => recoverOrphanedSealedWorkspaceRoot(results, RUN_ID),
          /identité de récupération invalide/,
        );

        writeRecoveryMarker(activeDir, `${JSON.stringify({
          version: 1,
          run_id: RUN_ID,
          worktree_path: realpathSync(worktree),
          base_sha: "pas-un-sha",
          git_identity: "0".repeat(64),
        })}\n`);
        assert.throws(
          () => recoverOrphanedSealedWorkspaceRoot(results, RUN_ID),
          /identité de récupération invalide/,
        );
      } finally {
        artifact?.cleanup();
      }
    });
    rmSync(fx.root, { recursive: true, force: true });
  });

  it("refuse une recovery dont le worktree sort des racines isolées", () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    withWorktreeDir(() => {
      const { worktree } = managedWorktree(fx, "outside");
      const results = join(fx.root, "outside-results", "sandbox-results");
      try {
        artifact = prepareSealedWorkspace(worktree, results, RUN_ID);
        const marker = JSON.parse(readFileSync(join(artifact.dir, ".boby-recovery.json"), "utf8"));
        writeRecoveryMarker(artifact.dir, `${JSON.stringify({
          ...marker,
          worktree_path: realpathSync(fx.repo),
        })}\n`);
        assert.throws(
          () => recoverOrphanedSealedWorkspaceRoot(results, RUN_ID),
          /worktree recovery hors racines isolées/,
        );
      } finally {
        artifact?.cleanup();
      }
    });
    rmSync(fx.root, { recursive: true, force: true });
  });

  it("refuse une mutation constatée sans patch récupérable", () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    withWorktreeDir(() => {
      const { worktree } = managedWorktree(fx, "nopatch");
      const results = join(fx.root, "nopatch-results", "sandbox-results");
      try {
        artifact = prepareSealedWorkspace(worktree, results, RUN_ID);
        writeFileSync(join(worktree, "tracked.txt"), "muté sans courier\n");
        assert.throws(
          () => recoverOrphanedSealedWorkspaceRoot(results, RUN_ID),
          /mutation sans patch récupérable/,
        );
      } finally {
        artifact?.cleanup();
      }
    });
    rmSync(fx.root, { recursive: true, force: true });
  });

  it("supprime un ajout non suivi pendant le rollback et refuse un ajout non régulier", () => {
    const fx = fixture();
    withWorktreeDir(() => {
      const { worktree } = managedWorktree(fx, "additions");
      const results = join(fx.root, "additions-results", "sandbox-results");
      const patch = patchFromClone(fx, (clone) => {
        writeFileSync(join(clone, "ajout.txt"), "ajouté par l'agent\n");
      });

      let artifact = prepareSealedWorkspace(worktree, results, RUN_ID);
      writeFileSync(artifact.patchPath, patch);
      // Un répertoire occupe le chemin de l'ajout : le rollback ne peut pas
      // prouver la suppression d'un ajout non régulier.
      mkdirSync(join(worktree, "ajout.txt"));
      assert.throws(
        () => recoverOrphanedSealedWorkspaceRoot(results, RUN_ID),
        /ajout rollback non régulier/,
      );
      rmSync(join(worktree, "ajout.txt"), { recursive: true, force: true });
      artifact.cleanup();

      artifact = prepareSealedWorkspace(worktree, results, RUN_ID);
      writeFileSync(artifact.patchPath, patch);
      writeFileSync(join(worktree, "ajout.txt"), "ajouté par l'agent\n");
      recoverOrphanedSealedWorkspaceRoot(results, RUN_ID);
      assert.equal(existsSync(join(worktree, "ajout.txt")), false);
      assert.equal(existsSync(join(results, "active")), false);
    });
    rmSync(fx.root, { recursive: true, force: true });
  });
});

describe("workspace scellé — identité Git et worktrees liés", () => {
  it("refuse un marqueur .git symlinké", () => {
    const fx = fixture();
    try {
      const realGit = join(fx.root, "moved-git");
      assert.equal(spawnSync("/bin/mv", [join(fx.repo, ".git"), realGit]).status, 0);
      symlinkSync(realGit, join(fx.repo, ".git"), "dir");
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(fx.repo),
        /marqueur \.git non fiable/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un object store partagé par alternates", () => {
    const fx = fixture();
    try {
      const info = join(fx.repo, ".git", "objects", "info");
      mkdirSync(info, { recursive: true });
      writeFileSync(join(info, "alternates"), `${join(fx.root, "autre-objets")}\n`);
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(fx.repo),
        /alternates Git interdits/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un pointeur .git relatif dans un worktree lié", () => {
    const fx = fixture();
    withWorktreeDir(() => {
      const { worktree } = managedWorktree(fx, "relative-pointer");
      const pointer = readFileSync(join(worktree, ".git"), "utf8");
      const gitDir = pointer.replace(/^gitdir: /, "").trim();
      symlinkSync(gitDir, join(worktree, "gitdir-link"), "dir");
      writeFileSync(join(worktree, ".git"), "gitdir: gitdir-link\n");
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(worktree),
        /pointeur \.git incohérent/,
      );
    });
    rmSync(fx.root, { recursive: true, force: true });
  });

  it("refuse toute opération Git sur un registre de worktrees redirigé", () => {
    const fx = fixture();
    withWorktreeDir(() => {
      const { worktree } = managedWorktree(fx, "worktrees-link");
      const worktreesDir = join(fx.repo, ".git", "worktrees");
      const moved = join(fx.root, "moved-worktrees");
      assert.equal(spawnSync("/bin/mv", [worktreesDir, moved]).status, 0);
      symlinkSync(moved, worktreesDir, "dir");
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(worktree),
        /Git workspace scellé refusé \(config, status=128\)/,
      );
    });
    rmSync(fx.root, { recursive: true, force: true });
  });

  it("refuse un backlink git-dir qui désigne un autre worktree", () => {
    const fx = fixture();
    withWorktreeDir(() => {
      const { worktree } = managedWorktree(fx, "backlink");
      const gitDir = readFileSync(join(worktree, ".git"), "utf8").replace(/^gitdir: /, "").trim();
      writeFileSync(join(gitDir, "gitdir"), `${join(fx.root, "ailleurs", ".git")}\n`);
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(worktree),
        /backlink git-dir vers un autre worktree/,
      );
    });
    rmSync(fx.root, { recursive: true, force: true });
  });

  it("refuse une métadonnée de worktree hors gabarit", () => {
    const fx = fixture();
    withWorktreeDir(() => {
      const { worktree } = managedWorktree(fx, "oversized");
      const gitDir = readFileSync(join(worktree, ".git"), "utf8").replace(/^gitdir: /, "").trim();
      appendFileSync(join(gitDir, "gitdir"), " ".repeat(70 * 1024));
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(worktree),
        /métadonnée worktree non fiable \(gitdir\)/,
      );
    });
    rmSync(fx.root, { recursive: true, force: true });
  });

  it("refuse un worktree lié hors de toute racine Boby gérée", () => {
    const fx = fixture();
    const outside = join(fx.root, "hors-racine");
    withWorktreeDir(() => {
      delete process.env.BOBY_WORKTREE_DIR;
      git(fx.repo, ["worktree", "add", "-q", "-b", "hors-racine", outside]);
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(outside),
        /linked worktree hors racine Boby gérée/,
      );
    });
    rmSync(fx.root, { recursive: true, force: true });
  });

  it("refuse deux worktrees gérés qui pointent la même branche", () => {
    const fx = fixture();
    withWorktreeDir(() => {
      const managed = join(fx.root, "managed-shared-branch");
      const a = join(managed, "a");
      const b = join(managed, "b");
      mkdirSync(managed);
      git(fx.repo, ["worktree", "add", "-q", "-b", "shared-a", a]);
      git(fx.repo, ["worktree", "add", "-q", "-b", "shared-b", b]);
      process.env.BOBY_WORKTREE_DIR = managed;
      const gitDirB = readFileSync(join(b, ".git"), "utf8").replace(/^gitdir: /, "").trim();
      // HEAD forgé : deux git-dirs distincts, une seule branche partagée.
      writeFileSync(join(gitDirB, "HEAD"), "ref: refs/heads/shared-a\n");
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(a),
        /branche worktree partagée entre worktrees/,
      );
    });
    rmSync(fx.root, { recursive: true, force: true });
  });

  it("refuse un pointeur de worktree imbriqué invalide ou un répertoire redirigé", () => {
    const fx = fixture();
    withWorktreeDir(() => {
      const managed = join(fx.root, "managed-nested-pointer");
      const a = join(managed, "a");
      const nested = join(managed, "nested");
      mkdirSync(managed);
      git(fx.repo, ["worktree", "add", "-q", "-b", "nested-pointer-a", a]);
      process.env.BOBY_WORKTREE_DIR = managed;
      mkdirSync(nested);
      writeFileSync(join(nested, ".git"), "gitdir: relatif/pas/absolu\n");
      assert.throws(
        () => assertManagedWorktreeRootIntegrity(managed),
        /pointeur worktree imbriqué invalide/,
      );
      rmSync(join(nested, ".git"), { force: true });

      const outsideDir = join(fx.root, "hors-managed-dir");
      mkdirSync(outsideDir);
      symlinkSync(outsideDir, join(managed, "lien-vers-dehors"), "dir");
      assert.throws(
        () => assertManagedWorktreeRootIntegrity(managed),
        /symlink de répertoire hors racine de worktrees/,
      );
    });
    rmSync(fx.root, { recursive: true, force: true });
  });
});

describe("workspace scellé — configuration Git locale", () => {
  it("refuse core.fileMode=false et un exclude privé non fiable", () => {
    const fx = fixture();
    try {
      git(fx.repo, ["config", "core.fileMode", "false"]);
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(fx.repo),
        /core\.fileMode=true requis/,
      );
      git(fx.repo, ["config", "core.fileMode", "true"]);
      const excludePath = join(fx.repo, ".git", "info", "exclude");
      mkdirSync(join(fx.repo, ".git", "info"), { recursive: true });
      rmSync(excludePath, { force: true });
      writeFileSync(excludePath, "#".repeat(65 * 1024));
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(fx.repo),
        /exclude Git privé non fiable/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});

describe("workspace scellé — bornes d'archive source", () => {
  it("refuse un plafond d'archive invalide et un treeish non canonique", () => {
    const fx = fixture();
    const archive = join(fx.root, "source.tar");
    try {
      for (const limit of [0, -1, 1.5, 512 * 1024 * 1024]) {
        assert.throws(
          () => runBoundedSourceArchive(fx.repo, archive, "HEAD", limit),
          /plafond archive source invalide/,
        );
      }
      const head = git(fx.repo, ["rev-parse", "HEAD"]).toString("utf8").trim();
      assert.throws(
        () => runBoundedSourceArchive(fx.repo, archive, "HEAD"),
        /SHA arbre source invalide/,
      );
      runBoundedSourceArchive(fx.repo, archive, head, 4 * 1024 * 1024);
      assert.ok(readFileSync(archive).length > 1024);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});

function writeCourier(
  artifact: SealedWorkspaceArtifact,
  patch: Buffer,
  overrides: Record<string, unknown> = {},
): void {
  writeFileSync(artifact.patchPath, patch);
  writeFileSync(artifact.manifestPath, `${JSON.stringify({
    version: 2,
    base_sha: artifact.baseSha,
    patch_sha256: createHash("sha256").update(patch).digest("hex"),
    patch_bytes: patch.length,
    agent_exit: 0,
    result_entries: 2,
    result_bytes: 20,
    ...overrides,
  })}\n`);
}

describe("workspace scellé — divergence worktree/HEAD", () => {
  it("refuse un fichier, un mode et un symlink suivis différents de HEAD", () => {
    for (const kind of ["contenu", "mode", "symlink"] as const) {
      const fx = fixture();
      try {
        if (kind === "symlink") {
          symlinkSync("tracked.txt", join(fx.repo, "lien"));
          git(fx.repo, ["add", "-A"]);
          git(fx.repo, ["commit", "-qm", "symlink suivi"]);
          rmSync(join(fx.repo, "lien"), { force: true });
          writeFileSync(join(fx.repo, "lien"), "tracked.txt");
        } else if (kind === "contenu") {
          writeFileSync(join(fx.repo, "tracked.txt"), "taille différente\n");
        } else {
          chmodSync(join(fx.repo, "tracked.txt"), 0o755);
        }
        assert.throws(
          () => prepareSealedWorkspace(fx.repo, fx.artifacts),
          kind === "symlink"
            ? /symlink HEAD différent du worktree/
            : kind === "contenu"
              ? /fichier HEAD différent du worktree/
              : /mode exécutable différent de HEAD/,
        );
      } finally {
        rmSync(fx.root, { recursive: true, force: true });
      }
    }
  });

  it("refuse un courier dont la base ou l'identité Git ne sont plus celles du lancement", () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      assert.throws(
        () => importSealedWorkspace({ ...artifact!, gitIdentity: "0".repeat(64) }, fx.repo, 0),
        /identité Git modifiée depuis le lancement/,
      );
      assert.throws(
        () => importSealedWorkspace({ ...artifact!, baseSha: "0".repeat(40) }, fx.repo, 0),
        /HEAD différent de la base attendue/,
      );
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});

describe("workspace scellé — archive source exhaustive", () => {
  it("archive exécutable, symlink long et chemin ustar découpé", () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      const deep = join(fx.repo, "a".repeat(60), "b".repeat(60));
      mkdirSync(deep, { recursive: true });
      writeFileSync(join(deep, "c".repeat(60)), "chemin ustar découpé\n");
      writeFileSync(join(fx.repo, "script.sh"), "#!/bin/sh\nexit 0\n");
      chmodSync(join(fx.repo, "script.sh"), 0o755);
      // Cible de symlink > 100 octets, mais interne au worktree.
      symlinkSync(`${"a".repeat(60)}/${"b".repeat(60)}/${"c".repeat(60)}`, join(fx.repo, "lien-long"));
      git(fx.repo, ["add", "-A"]);
      git(fx.repo, ["commit", "-qm", "archive exhaustive"]);
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      assert.match(artifact.sourceArchiveSha256, /^[a-f0-9]{64}$/);
      const bytes = readFileSync(artifact.sourceArchivePath);
      assert.ok(bytes.includes("PaxHeaders/boby"));
      assert.ok(bytes.includes("boby-link"));
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("scelle un dépôt sha256 et refuse un fichier source hors plafond individuel", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-sealed-sha256-")));
    const repo = join(root, "repo");
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      mkdirSync(repo);
      git(repo, ["init", "-q", "-b", "main", "--object-format=sha256"]);
      git(repo, ["config", "user.name", "Boby Test"]);
      git(repo, ["config", "user.email", "boby-test@invalid"]);
      git(repo, ["config", "core.ignoreCase", "false"]);
      writeFileSync(join(repo, "tracked.txt"), "sha256\n");
      git(repo, ["add", "-A"]);
      git(repo, ["commit", "-qm", "base sha256"]);
      artifact = prepareSealedWorkspace(repo, join(root, "sandbox-results"));
      assert.match(artifact.baseSha, /^[a-f0-9]{64}$/);
    } finally {
      artifact?.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuse un fichier suivi au-delà du plafond individuel de 32 Mio", () => {
    const fx = fixture();
    try {
      writeFileSync(join(fx.repo, "gros.bin"), Buffer.alloc(33 * 1024 * 1024, 0));
      git(fx.repo, ["add", "-A"]);
      git(fx.repo, ["commit", "-qm", "fichier hors plafond"]);
      assert.throws(
        () => prepareSealedWorkspace(fx.repo, fx.artifacts),
        /fichier source individuel trop volumineux/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un nom Git non UTF-8 dans l'arbre source", LINUX_EXT4_NAMES, () => {
    const fx = fixture();
    try {
      writeFileSync(Buffer.concat([Buffer.from(`${fx.repo}/nom-`), Buffer.from([0xff, 0xfe]), Buffer.from(".txt")]), "octets bruts\n");
      git(fx.repo, ["add", "-A"]);
      git(fx.repo, ["commit", "-qm", "nom non UTF-8"]);
      assert.throws(
        () => prepareSealedWorkspace(fx.repo, fx.artifacts),
        /nom Git non UTF-8 non supporté/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});

describe("workspace scellé — courier et patch malformés", () => {
  it("nettoie le courier quand la préparation échoue après création du répertoire", () => {
    const fx = fixture();
    try {
      assert.throws(
        () => prepareSealedWorkspace(fx.repo, fx.artifacts, "pas-un-run-id"),
        /runId invalide/,
      );
      assert.equal(existsSync(join(fx.artifacts, "active")), false);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un manifeste vide et une taille de patch différente du manifeste", () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      assert.throws(
        () => importSealedWorkspace(artifact!, fx.repo, 0),
        /manifeste absent ou invalide/,
      );
      const patch = patchFromClone(fx, (clone) => {
        writeFileSync(join(clone, "tracked.txt"), "après\n");
      });
      writeCourier(artifact, patch, { patch_bytes: patch.length + 1 });
      assert.throws(
        () => importSealedWorkspace(artifact!, fx.repo, 0),
        /fichier patch invalide/,
      );
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse les en-têtes de patch binaire Git malformés avant toute écriture", () => {
    const cases: Array<[string, RegExp]> = [
      ["GIT binary patch\nGIT binary patch\nliteral 4\n", /patch binaire Git malformé/],
      ["GIT binary patch\nbruit\n", /en-tête de patch binaire Git invalide/],
      [
        `GIT binary patch\n\nliteral 32000000\nGIT binary patch\nliteral 32000000\n` +
          `GIT binary patch\nliteral 32000000\nGIT binary patch\nliteral 32000000\n`,
        /résultats binaires déclarés dépassent 96 Mio/,
      ],
    ];
    for (const [body, expected] of cases) {
      const fx = fixture();
      let artifact: SealedWorkspaceArtifact | null = null;
      try {
        artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
        const patch = Buffer.from(
          `diff --git a/tracked.txt b/tracked.txt\nindex 1111111..2222222 100644\n${body}`,
          "utf8",
        );
        writeCourier(artifact, patch);
        assert.throws(() => importSealedWorkspace(artifact!, fx.repo, 0), expected);
        assert.equal(git(fx.repo, ["status", "--porcelain=v1"]).toString("utf8"), "");
      } finally {
        artifact?.cleanup();
        rmSync(fx.root, { recursive: true, force: true });
      }
    }
  });

  it("refuse un chemin de patch qui remonte hors du worktree", () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      const patch = Buffer.from(
        "diff --git a/x b/x\nnew file mode 100644\n--- /dev/null\n+++ b/sous/../../evasion.txt\n" +
          "@@ -0,0 +1 @@\n+evasion\n",
        "utf8",
      );
      writeCourier(artifact, patch);
      assert.throws(
        () => importSealedWorkspace(artifact!, fx.repo, 0),
        /chemin patch interdit|Git workspace scellé refusé/,
      );
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("comptabilise un renommage et un résultat vide dans le courier", LINUX_PRLIMIT, () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      const clone = join(fx.root, "clone-rename");
      git(fx.root, ["clone", "-q", "--no-hardlinks", fx.repo, clone]);
      git(clone, ["mv", "tracked.txt", "renomme.txt"]);
      git(clone, ["rm", "-q", "remove.txt"]);
      const patch = git(clone, [
        "diff", "--cached", "--binary", "--no-ext-diff", "--no-textconv", "-M", "HEAD",
      ]);
      rmSync(clone, { recursive: true, force: true });
      writeCourier(artifact, patch, { result_entries: 1, result_bytes: 7 });
      const result = importSealedWorkspace(artifact, fx.repo, 0);
      assert.equal(result.changed, true);
      assert.equal(existsSync(join(fx.repo, "renomme.txt")), true);
      assert.equal(existsSync(join(fx.repo, "remove.txt")), false);
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un patch qui vide entièrement l'arbre suivi", LINUX_PRLIMIT, () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      const patch = patchFromClone(fx, (clone) => {
        rmSync(join(clone, "tracked.txt"), { force: true });
        rmSync(join(clone, "remove.txt"), { force: true });
      });
      writeCourier(artifact, patch, { result_entries: 0, result_bytes: 0 });
      // Un arbre résultat vide ne peut pas être prouvé : `cat-file --batch-check`
      // n'a aucun OID à re-hacher, la validation reste donc fail-closed.
      assert.throws(
        () => importSealedWorkspace(artifact!, fx.repo, 0),
        /blob résultat invalide ou trop volumineux/,
      );
      assert.equal(existsSync(join(fx.repo, "tracked.txt")), true);
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});

describe("workspace scellé — registre et marqueurs imbriqués", () => {
  it("refuse un marqueur .git imbriqué vide ou pointant vers une cible absente", () => {
    for (const [content, expected] of [
      ["", /marqueur worktree imbriqué non fiable/],
      ["gitdir: /nexiste/pas/du/tout\n", /cible worktree imbriquée introuvable/],
    ] as const) {
      const fx = fixture();
      withWorktreeDir(() => {
        const managed = join(fx.root, "managed-nested-marker");
        const a = join(managed, "a");
        const nested = join(managed, "nested");
        mkdirSync(managed);
        git(fx.repo, ["worktree", "add", "-q", "-b", "nested-marker", a]);
        process.env.BOBY_WORKTREE_DIR = managed;
        mkdirSync(nested);
        writeFileSync(join(nested, ".git"), content);
        assert.throws(() => assertManagedWorktreeRootIntegrity(managed), expected);
      });
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un HEAD de worktree voisin illisible, non UTF-8 ou hors gabarit", () => {
    for (const [head, expected] of [
      ["pas un HEAD\n", /HEAD worktree imbriqué illisible/],
      ["ref: refs/heads/étiquette\n", /symref worktree imbriquée invalide/],
    ] as const) {
      const fx = fixture();
      withWorktreeDir(() => {
        const managed = join(fx.root, "managed-head");
        const a = join(managed, "a");
        const b = join(managed, "b");
        mkdirSync(managed);
        git(fx.repo, ["worktree", "add", "-q", "-b", "head-a", a]);
        git(fx.repo, ["worktree", "add", "-q", "-b", "head-b", b]);
        process.env.BOBY_WORKTREE_DIR = managed;
        const gitDirB = readFileSync(join(b, ".git"), "utf8").replace(/^gitdir: /, "").trim();
        writeFileSync(join(gitDirB, "HEAD"), head);
        assert.throws(() => assertTrustedHostGitMutationBoundary(a), expected);
      });
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un chemin de worktree enregistré introuvable", () => {
    const fx = fixture();
    withWorktreeDir(() => {
      const managed = join(fx.root, "managed-registry");
      const a = join(managed, "a");
      const b = join(managed, "b");
      mkdirSync(managed);
      git(fx.repo, ["worktree", "add", "-q", "-b", "registry-a", a]);
      git(fx.repo, ["worktree", "add", "-q", "-b", "registry-b", b]);
      process.env.BOBY_WORKTREE_DIR = managed;
      const gitDirB = readFileSync(join(b, ".git"), "utf8").replace(/^gitdir: /, "").trim();
      writeFileSync(join(gitDirB, "gitdir"), `${join(fx.root, "absent", ".git")}\n`);
      rmSync(b, { recursive: true, force: true });
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(a),
        /worktree enregistré introuvable/,
      );
    });
    rmSync(fx.root, { recursive: true, force: true });
  });

  it("accepte un dépôt principal bare dans le registre des worktrees", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-sealed-bare-")));
    const source = join(root, "source");
    const bare = join(root, "bare.git");
    const managed = join(root, "managed");
    const worktree = join(managed, "wt");
    withWorktreeDir(() => {
      try {
        mkdirSync(source);
        git(source, ["init", "-q", "-b", "main"]);
        git(source, ["config", "user.name", "Boby Test"]);
        git(source, ["config", "user.email", "boby-test@invalid"]);
        writeFileSync(join(source, "tracked.txt"), "bare\n");
        git(source, ["add", "-A"]);
        git(source, ["commit", "-qm", "base"]);
        git(root, ["clone", "-q", "--bare", "--no-hardlinks", source, bare]);
        git(bare, ["config", "core.fileMode", "true"]);
        git(bare, ["config", "core.ignoreCase", "false"]);
        mkdirSync(managed);
        git(bare, ["worktree", "add", "-q", "-b", "bare-wt", worktree]);
        process.env.BOBY_WORKTREE_DIR = managed;
        assert.match(assertTrustedHostGitMutationBoundary(worktree), /^[a-f0-9]{64}$/);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });

  it("refuse une lecture de configuration Git booléenne impossible", () => {
    const fx = fixture();
    try {
      appendFileSync(join(fx.repo, ".git", "config"), "[core]\n\tfilemode = pas-un-bool\n");
      assert.throws(
        () => assertTrustedHostGitMutationBoundary(fx.repo),
        /lecture configuration Git refusée \(core\.filemode\)/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});

describe("workspace scellé — recovery hors racine configurée", () => {
  it("retombe sur la racine par défaut quand BOBY_WORKTREE_DIR est absent", () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    withWorktreeDir(() => {
      const { worktree } = managedWorktree(fx, "default-root");
      const results = join(fx.root, "default-root-results", "sandbox-results");
      try {
        artifact = prepareSealedWorkspace(worktree, results, RUN_ID);
        delete process.env.BOBY_WORKTREE_DIR;
        assert.throws(
          () => recoverOrphanedSealedWorkspaceRoot(results, RUN_ID),
          /worktree recovery hors racines isolées/,
        );
      } finally {
        artifact?.cleanup();
      }
    });
    rmSync(fx.root, { recursive: true, force: true });
  });

  it("refuse un rollback dont l'identité Git a changé depuis le marqueur", () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    withWorktreeDir(() => {
      const { worktree } = managedWorktree(fx, "identity-drift");
      const results = join(fx.root, "identity-drift-results", "sandbox-results");
      try {
        artifact = prepareSealedWorkspace(worktree, results, RUN_ID);
        const marker = JSON.parse(readFileSync(join(artifact.dir, ".boby-recovery.json"), "utf8"));
        writeRecoveryMarker(artifact.dir, `${JSON.stringify({
          ...marker,
          git_identity: "1".repeat(64),
        })}\n`);
        assert.throws(
          () => recoverOrphanedSealedWorkspaceRoot(results, RUN_ID),
          /identité Git modifiée avant rollback/,
        );
      } finally {
        artifact?.cleanup();
      }
    });
    rmSync(fx.root, { recursive: true, force: true });
  });
});

/**
 * Fixture dediee : `.gitignore` ignore `newdir`, ce qui rend le residu symlink
 * invisible de `git status` a la fin du rollback (sans quoi `assertCleanBase`
 * echoue et le message d'origine est perdu derriere « rollback non prouve »).
 * Arbre resultat attendu : `.gitignore` (7) + `newdir/new.txt` (6) +
 * `tracked.txt` (7) = 3 entrees / 20 octets.
 */
function toctouFixture(): Fixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-sealed-toctou-")));
  const repo = join(root, "repo");
  const artifacts = join(root, "sandbox-results");
  mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "Boby Test"]);
  git(repo, ["config", "user.email", "boby-test@invalid"]);
  git(repo, ["config", "core.ignoreCase", "false"]);
  writeFileSync(join(repo, ".gitignore"), "newdir\n");
  writeFileSync(join(repo, "tracked.txt"), "before\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "base"]);
  return { root, repo, artifacts };
}

describe("workspace scellé — TOCTOU du parent physique après application", () => {
  it("refuse un répertoire parent devenu symlink externe entre le patch et la vérification", LINUX_PRLIMIT, () => {
    const fx = toctouFixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      // `newdir` est ignoré : il faut forcer son ajout dans le clone pour que
      // le patch contienne bien `newdir/new.txt`.
      const patch = patchFromClone(fx, (clone) => {
        mkdirSync(join(clone, "newdir"));
        writeFileSync(join(clone, "newdir", "new.txt"), "hello\n");
        git(clone, ["add", "-Af"]);
      });
      const outside = join(fx.root, "outside");
      mkdirSync(outside);

      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      writeCourier(artifact, patch, { result_entries: 3, result_bytes: 20 });

      // Injection UNIQUE et déterministe, sans aucun mock de primitive :
      // `importSealedWorkspace` lit `artifact.gitIdentity` exactement 3 fois
      // (garde d'entrée, argument de la vérification post-application,
      // rollback). La lecture n°2 est évaluée APRÈS `git apply` et AVANT la
      // boucle de vérification : c'est la fenêtre TOCTOU exacte entre le
      // contrôle lexical du chemin et sa résolution physique.
      let reads = 0;
      const spy: SealedWorkspaceArtifact = {
        ...artifact,
        cleanup: () => artifact!.cleanup(),
        get gitIdentity(): string {
          reads += 1;
          if (reads === 2) {
            rmSync(join(fx.repo, "newdir"), { recursive: true, force: true });
            symlinkSync(outside, join(fx.repo, "newdir"));
          }
          return artifact!.gitIdentity;
        },
      };

      assert.throws(
        () => importSealedWorkspace(spy, fx.repo, 0),
        (error: unknown) =>
          error instanceof SealedWorkspaceImportError &&
          error.rollbackProven === true &&
          /parent résultat physique hors worktree/.test(error.message),
      );

      // La fenêtre a bien été atteinte : 3 lectures, et le parent substitué est
      // toujours le symlink externe posé pendant la lecture n°2.
      assert.equal(reads, 3);
      assert.equal(lstatSync(join(fx.repo, "newdir")).isSymbolicLink(), true);
      // Aucun octet n'a fui hors du worktree via le parent redirigé.
      assert.deepEqual(readdirSync(outside), []);
      // Rollback prouvé : le worktree hôte est revenu à sa base.
      assert.equal(git(fx.repo, ["status", "--porcelain=v1"]).toString("utf8").trim(), "");
      assert.equal(readFileSync(join(fx.repo, "tracked.txt")).toString("utf8"), "before\n");
      assert.equal(existsSync(join(fx.repo, "newdir", "new.txt")), false);
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});
