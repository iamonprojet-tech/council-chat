import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

import {
  assertDedicatedRuntimeRoot,
  assertManagedWorktreeRootIntegrity,
  assertSealedTreeNodeBudget,
  assertTrustedHostGitMutationBoundary,
  canonicalProspectivePath,
  cleanupOrphanedSealedWorkspaceRoot,
  importSealedWorkspace,
  prepareSealedWorkspace,
  projectedSealedArchiveBytes,
  recoverOrphanedSealedWorkspaceRoot,
  runBoundedSourceArchive,
  type SealedWorkspaceArtifact,
} from "./sealed_workspace.ts";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_PRLIMIT = linuxOnly("prlimit(1) util-linux — plafond fsize à l'import du workspace scellé");

const GIT = "/usr/bin/git";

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
  const root = mkdtempSync(join(tmpdir(), "boby-sealed-workspace-"));
  const repo = join(root, "repo");
  const artifacts = join(root, "sandbox-results");
  mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "Boby Test"]);
  git(repo, ["config", "user.email", "boby-test@invalid"]);
  // Le courier exige une identité de chemins sensible à la casse, comme le
  // filesystem Linux de production. Cela rend aussi le test déterministe sur
  // les hôtes macOS dont `git init` choisit core.ignoreCase=true.
  git(repo, ["config", "core.ignoreCase", "false"]);
  writeFileSync(join(repo, "tracked.txt"), "before\n");
  writeFileSync(join(repo, "remove.txt"), "remove me\n");
  writeFileSync(join(repo, "script.sh"), "#!/bin/sh\necho before\n");
  chmodSync(join(repo, "script.sh"), 0o644);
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
  overrides: Partial<Record<
    "base_sha" | "patch_sha256" | "patch_bytes" | "agent_exit" | "result_entries" | "result_bytes",
    unknown
  >> = {},
): void {
  writeFileSync(artifact.patchPath, patch);
  writeFileSync(artifact.manifestPath, JSON.stringify({
    version: 2,
    base_sha: artifact.baseSha,
    patch_sha256: createHash("sha256").update(patch).digest("hex"),
    patch_bytes: patch.length,
    agent_exit: 0,
    result_entries: 3,
    result_bytes: 39,
    ...overrides,
  }) + "\n");
}

describe("workspace scellé — courier borné", () => {
  it("borne fichiers et préfixes de répertoires sous les quotas tmpfs", () => {
    assert.doesNotThrow(() => assertSealedTreeNodeBudget([
      "root.txt",
      "dir/child.txt",
      "dir/deep/child.txt",
    ]));
    const inodeBomb = Array.from(
      { length: 12_501 },
      (_, index) => `directory-${index}/file`,
    );
    assert.throws(
      () => assertSealedTreeNodeBudget(inodeBomb),
      /arbre dépasse 25000 fichiers et répertoires/,
    );
  });

  it("refuse par projection un résultat qui ne pourrait pas être la source du tour suivant", () => {
    const longName = `${"a".repeat(250)}/f`;
    const entries = Array.from({ length: 12_000 }, (_, index) => ({
      path: `${index.toString().padStart(5, "0")}-${longName}`,
      mode: "100644" as const,
      size: index < 3 ? 32 * 1024 * 1024 : 0,
    }));
    assert.ok(projectedSealedArchiveBytes(entries) > 112 * 1024 * 1024);
  });

  it("importe exactement un patch texte/binaire/mode sans exposer le worktree en RW", LINUX_PRLIMIT, () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      assert.equal(lstatSync(artifact.patchPath).mode & 0o777, 0o600);
      assert.equal(lstatSync(artifact.manifestPath).mode & 0o777, 0o600);
      const patch = patchFromClone(fx, (clone) => {
        writeFileSync(join(clone, "tracked.txt"), "after\n");
        rmSync(join(clone, "remove.txt"));
        writeFileSync(join(clone, "binary.bin"), Buffer.from([0, 1, 2, 255, 3]));
        chmodSync(join(clone, "script.sh"), 0o755);
      });
      writeCourier(artifact, patch, { result_entries: 3, result_bytes: 33 });
      const indexPath = join(fx.repo, ".git", "index");
      const indexBefore = createHash("sha256").update(readFileSync(indexPath)).digest("hex");
      const imported = importSealedWorkspace(artifact, fx.repo, 0);
      assert.equal(imported.changed, true);
      assert.equal(imported.patchBytes, patch.length);
      assert.equal(readFileSync(join(fx.repo, "tracked.txt"), "utf8"), "after\n");
      assert.equal(readFileSync(join(fx.repo, "binary.bin")).toString("hex"), "000102ff03");
      assert.match(git(fx.repo, ["diff", "HEAD", "--name-status"]).toString("utf8"), /D\s+remove\.txt/);
      assert.equal(git(fx.repo, ["diff", "--cached", "--name-status"]).toString("utf8"), "");
      assert.equal(createHash("sha256").update(readFileSync(indexPath)).digest("hex"), indexBefore);
      assert.equal(lstatSync(join(fx.repo, "script.sh")).mode & 0o111, 0o111);
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("accepte un succès sans changement mais refuse toute sortie agent non nulle", () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      assert.throws(
        () => prepareSealedWorkspace(fx.repo, fx.artifacts),
        /writer ou résidu/,
      );
      writeCourier(artifact, Buffer.alloc(0));
      assert.deepEqual(importSealedWorkspace(artifact, fx.repo, 0), {
        patchBytes: 0,
        patchSha256: createHash("sha256").update(Buffer.alloc(0)).digest("hex"),
        changed: false,
      });
      writeCourier(artifact, Buffer.alloc(0), { agent_exit: 7 });
      assert.throws(() => importSealedWorkspace(artifact!, fx.repo, 7), /sortie agent non réussie/);
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("borne l'archive source au niveau du processus d'archivage", () => {
    const fx = fixture();
    try {
      const oversized = join(fx.root, "bounded.tar");
      assert.throws(
        () => runBoundedSourceArchive(
          fx.repo,
          oversized,
          git(fx.repo, ["rev-parse", "HEAD"]).toString("utf8").trim(),
          512,
        ),
        /archive source dépasserait le plafond durable/,
      );
      assert.ok(lstatSync(oversized).size <= 512);
      const artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      try {
        assert.ok(lstatSync(artifact.sourceArchivePath).size <= 112 * 1024 * 1024);
      } finally {
        artifact.cleanup();
      }
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("fige la source depuis les blobs HEAD et refuse un worktree suivi masqué", () => {
    for (const flag of ["--assume-unchanged", "--skip-worktree"] as const) {
      const fx = fixture();
      try {
        git(fx.repo, ["update-index", flag, "tracked.txt"]);
        writeFileSync(join(fx.repo, "tracked.txt"), "secret\n");
        assert.equal(git(fx.repo, ["status", "--porcelain=v1"]).toString("utf8"), "");
        assert.throws(
          () => prepareSealedWorkspace(fx.repo, fx.artifacts),
          /contenu suivi différent de HEAD/,
          flag,
        );
      } finally {
        rmSync(fx.root, { recursive: true, force: true });
      }
    }
  });

  it("archive tout HEAD sans appliquer export-ignore aux répertoires", () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      mkdirSync(join(fx.repo, "hidden"));
      writeFileSync(join(fx.repo, "hidden", "inside.txt"), "visible to agent\n");
      writeFileSync(join(fx.repo, ".gitattributes"), "hidden export-ignore\n");
      git(fx.repo, ["add", ".gitattributes", "hidden/inside.txt"]);
      git(fx.repo, ["commit", "-q", "-m", "archive semantics"]);
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      const unpacked = join(fx.root, "head-unpacked");
      mkdirSync(unpacked);
      const extracted = spawnSync("/usr/bin/tar", ["-xf", artifact.sourceArchivePath, "-C", unpacked], {
        encoding: "utf8",
        timeout: 15_000,
      });
      assert.equal(extracted.status, 0, extracted.stderr);
      assert.equal(readFileSync(join(unpacked, "hidden", "inside.txt"), "utf8"), "visible to agent\n");
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse hash, manifeste, taille et patch symlink/gitlink avant mutation hôte", () => {
    const cases: Array<{ name: string; mutate: (fx: Fixture, artifact: SealedWorkspaceArtifact) => void }> = [
      {
        name: "hash",
        mutate: (_fx, artifact) => writeCourier(artifact, Buffer.from("invalid patch\n"), { patch_sha256: "0".repeat(64) }),
      },
      {
        name: "manifest",
        mutate: (_fx, artifact) => writeFileSync(artifact.manifestPath, "{broken"),
      },
      {
        name: "oversize",
        mutate: (_fx, artifact) => writeCourier(artifact, Buffer.alloc(0), { patch_bytes: 32 * 1024 * 1024 + 1 }),
      },
      {
        name: "result entry closure",
        mutate: (_fx, artifact) => writeCourier(artifact, Buffer.alloc(0), { result_entries: 12_001 }),
      },
      {
        name: "result byte closure",
        mutate: (_fx, artifact) => writeCourier(artifact, Buffer.alloc(0), { result_bytes: 96 * 1024 * 1024 + 1 }),
      },
      {
        name: "symlink",
        mutate: (fx, artifact) => {
          const patch = patchFromClone(fx, (clone) => symlinkSync("tracked.txt", join(clone, "alias")));
          writeCourier(artifact, patch);
        },
      },
    ];
    for (const current of cases) {
      const fx = fixture();
      let artifact: SealedWorkspaceArtifact | null = null;
      try {
        artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
        current.mutate(fx, artifact);
        assert.throws(
          () => importSealedWorkspace(artifact!, fx.repo, 0),
          Error,
          current.name,
        );
        assert.equal(git(fx.repo, ["status", "--porcelain=v1"]).toString("utf8"), "");
      } finally {
        artifact?.cleanup();
        rmSync(fx.root, { recursive: true, force: true });
      }
    }
  });

  it("refuse une mutation concurrente de HEAD/worktree ou de l'identité Git", () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      writeCourier(artifact, Buffer.alloc(0));
      writeFileSync(join(fx.repo, "concurrent.txt"), "host mutation\n");
      assert.throws(() => importSealedWorkspace(artifact!, fx.repo, 0), /non propre/);
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse racine courier sous worktree, alias symlinké et drivers Git locaux", () => {
    const fx = fixture();
    try {
      assert.throws(
        () => prepareSealedWorkspace(fx.repo, join(fx.repo, "sandbox-results")),
        /racine de worktrees/,
      );
      const alias = join(fx.root, "alias-repo");
      symlinkSync(fx.repo, alias, "dir");
      assert.throws(
        () => prepareSealedWorkspace(fx.repo, join(alias, "sandbox-results")),
        /racine de worktrees/,
      );
      git(fx.repo, ["config", "filter.host.process", resolve(fx.root, "host-command")]);
      assert.throws(
        () => prepareSealedWorkspace(fx.repo, fx.artifacts),
        /configuration Git locale interdite/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse les transformations checkout Git avant la cage et dans le résultat", LINUX_PRLIMIT, () => {
    const baseline = fixture();
    const literal = fixture();
    const result = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      writeFileSync(join(baseline.repo, ".gitattributes"), "tracked.txt ident -diff\n");
      git(baseline.repo, ["add", ".gitattributes"]);
      git(baseline.repo, ["commit", "-q", "-m", "unsafe checkout attribute"]);
      assert.throws(
        () => prepareSealedWorkspace(baseline.repo, baseline.artifacts),
        /attribut checkout interdit \(ident=set/,
      );

      writeFileSync(join(literal.repo, ".gitattributes"), "tracked.txt filter=unspecified -diff\n");
      git(literal.repo, ["add", ".gitattributes"]);
      git(literal.repo, ["commit", "-q", "-m", "ambiguous checkout attribute"]);
      assert.throws(
        () => prepareSealedWorkspace(literal.repo, literal.artifacts),
        /attribut checkout interdit \(filter=unspecified/,
      );

      artifact = prepareSealedWorkspace(result.repo, result.artifacts);
      const patch = patchFromClone(result, (clone) => {
        writeFileSync(join(clone, ".gitattributes"), "tracked.txt ident -diff\n");
      });
      writeCourier(artifact, patch);
      assert.throws(
        () => importSealedWorkspace(artifact!, result.repo, 0),
        /attribut checkout interdit \(ident=set/,
      );
      assert.equal(git(result.repo, ["status", "--porcelain=v1"]).toString("utf8"), "");
    } finally {
      artifact?.cleanup();
      rmSync(baseline.root, { recursive: true, force: true });
      rmSync(literal.root, { recursive: true, force: true });
      rmSync(result.root, { recursive: true, force: true });
    }
  });

  it("refuse les attributs de base même s'ils sont supprimés par le patch", LINUX_PRLIMIT, () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      writeFileSync(join(fx.repo, ".gitattributes"), "bomb ident -diff\n");
      git(fx.repo, ["add", ".gitattributes"]);
      git(fx.repo, ["commit", "-q", "-m", "latent checkout attribute"]);
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      const patch = patchFromClone(fx, (clone) => {
        rmSync(join(clone, ".gitattributes"));
        writeFileSync(join(clone, "bomb"), "$Id$\n");
      });
      writeCourier(artifact, patch);
      assert.throws(
        () => importSealedWorkspace(artifact!, fx.repo, 0),
        /attribut checkout interdit \(ident=set, bomb\)/,
      );
      assert.equal(existsSync(join(fx.repo, "bomb")), false);
      assert.equal(git(fx.repo, ["status", "--porcelain=v1"]).toString("utf8"), "");
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("inspecte aussi la configuration Git propre au worktree", () => {
    const fx = fixture();
    const linked = join(fx.root, "linked");
    const linkedArtifacts = join(fx.root, "linked-artifacts", "sandbox-results");
    try {
      git(fx.repo, ["config", "extensions.worktreeConfig", "true"]);
      git(fx.repo, ["worktree", "add", "-q", "-b", "linked", linked]);
      git(linked, ["config", "--worktree", "filter.unspecified.smudge", "/bin/false"]);
      assert.throws(
        () => prepareSealedWorkspace(linked, linkedArtifacts),
        /configuration Git locale interdite \(filter\.unspecified\.smudge\)/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse les refs Git de remplacement et neutralise leur interprétation", () => {
    const fx = fixture();
    try {
      const original = git(fx.repo, ["hash-object", "-w", "--stdin"], Buffer.from("original\n"))
        .toString("utf8").trim();
      const replacement = git(fx.repo, ["hash-object", "-w", "--stdin"], Buffer.from("replacement\n"))
        .toString("utf8").trim();
      git(fx.repo, ["replace", original, replacement]);
      assert.throws(
        () => prepareSealedWorkspace(fx.repo, fx.artifacts),
        /refs\/replace interdites/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("archive seulement les fichiers Git suivis et conserve un symlink interne sûr", LINUX_PRLIMIT, () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      writeFileSync(join(fx.repo, ".gitignore"), "ignored/\n");
      symlinkSync("tracked.txt", join(fx.repo, "tracked-link"));
      const longRelative = ["a".repeat(90), "b".repeat(90), "c".repeat(90), "inside.txt"].join("/");
      const longPath = join(fx.repo, longRelative);
      mkdirSync(resolve(longPath, ".."), { recursive: true });
      writeFileSync(longPath, "long pax path\n");
      symlinkSync(longRelative, join(fx.repo, "long-target-link"));
      git(fx.repo, ["add", ".gitignore", "tracked-link", "long-target-link", longRelative]);
      git(fx.repo, ["commit", "-q", "-m", "tracked view"]);
      mkdirSync(join(fx.repo, "ignored"));
      writeFileSync(join(fx.repo, "ignored", "large.bin"), Buffer.alloc(2 * 1024 * 1024, 7));
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      const unpacked = join(fx.root, "unpacked");
      mkdirSync(unpacked);
      const extracted = spawnSync("/usr/bin/tar", ["-xf", artifact.sourceArchivePath, "-C", unpacked], {
        encoding: "utf8",
        timeout: 15_000,
      });
      assert.equal(extracted.status, 0, extracted.stderr);
      assert.equal(readFileSync(join(unpacked, "tracked.txt"), "utf8"), "before\n");
      assert.equal(readlinkSync(join(unpacked, "tracked-link")), "tracked.txt");
      assert.equal(readFileSync(join(unpacked, longRelative), "utf8"), "long pax path\n");
      assert.equal(readlinkSync(join(unpacked, "long-target-link")), longRelative);
      assert.equal(existsSync(join(unpacked, "ignored")), false);
      const linkPatch = patchFromClone(fx, (clone) => {
        rmSync(join(clone, "tracked-link"));
        symlinkSync("remove.txt", join(clone, "tracked-link"));
      });
      writeCourier(artifact, linkPatch);
      assert.throws(
        () => importSealedWorkspace(artifact!, fx.repo, 0),
        /symlink\/gitlink interdit/,
      );
      const renamePatch = patchFromClone(fx, (clone) => {
        mkdirSync(join(clone, "nested"));
        git(clone, ["mv", "tracked-link", "nested/tracked-link"]);
      });
      writeCourier(artifact, renamePatch);
      assert.throws(
        () => importSealedWorkspace(artifact!, fx.repo, 0),
        /résultat symlink interdit|modification symlink\/gitlink interdite/,
      );
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un symlink Git suivi qui sortirait du workspace", () => {
    const fx = fixture();
    try {
      writeFileSync(join(fx.root, "outside.txt"), "outside\n");
      symlinkSync("../outside.txt", join(fx.repo, "escape"));
      git(fx.repo, ["add", "escape"]);
      git(fx.repo, ["commit", "-q", "-m", "unsafe link"]);
      assert.throws(
        () => prepareSealedWorkspace(fx.repo, fx.artifacts),
        /symlink source hors worktree/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse l'expansion logique d'un patch binaire avant toute écriture hôte", () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      const patch = patchFromClone(fx, (clone) => {
        const sparsePath = join(clone, "sparse.bin");
        writeFileSync(sparsePath, "");
        truncateSync(sparsePath, 32 * 1024 * 1024 + 1);
      });
      assert.ok(patch.length < 2 * 1024 * 1024, "la bombe doit rester petite dans le courier");
      writeCourier(artifact, patch);
      assert.throws(
        () => importSealedWorkspace(artifact!, fx.repo, 0),
        /résultat binaire déclaré trop volumineux|blob résultat invalide ou trop volumineux/,
      );
      assert.equal(existsSync(join(fx.repo, "sparse.bin")), false);
      assert.equal(git(fx.repo, ["status", "--porcelain=v1"]).toString("utf8"), "");
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse les deltas binaires avant toute création d'objet de quarantaine", () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      const base = Buffer.allocUnsafe(4 * 1024 * 1024);
      let state = 0x6d2b79f5;
      for (let index = 0; index < base.length; index += 1) {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        base[index] = state & 0xff;
      }
      writeFileSync(join(fx.repo, "delta.bin"), base);
      git(fx.repo, ["add", "delta.bin"]);
      git(fx.repo, ["commit", "-q", "-m", "delta base"]);
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      const patch = patchFromClone(fx, (clone) => {
        writeFileSync(join(clone, "delta.bin"), Buffer.concat(Array.from({ length: 16 }, () => base)));
      });
      assert.ok(patch.length < 2 * 1024 * 1024, "le delta Git doit rester petit dans le courier");
      writeCourier(artifact, patch);
      assert.throws(() => importSealedWorkspace(artifact!, fx.repo, 0), /delta binaire Git non supporté/);
      assert.equal(readFileSync(join(fx.repo, "delta.bin")).length, base.length);
      assert.equal(existsSync(join(artifact.dir, "validation")), false);
      assert.equal(git(fx.repo, ["status", "--porcelain=v1"]).toString("utf8"), "");
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un pointeur croisé vers l'index d'un autre worktree géré", () => {
    const fx = fixture();
    const managed = join(fx.root, "managed-worktrees");
    const a = join(managed, "a");
    const b = join(managed, "b");
    const prior = process.env.BOBY_WORKTREE_DIR;
    mkdirSync(managed);
    try {
      git(fx.repo, ["worktree", "add", "-q", "-b", "branch-a", a]);
      git(fx.repo, ["worktree", "add", "-q", "-b", "branch-b", b]);
      process.env.BOBY_WORKTREE_DIR = managed;
      const pointerB = readFileSync(join(b, ".git"), "utf8");
      writeFileSync(join(a, ".git"), pointerB);
      const gitDirB = pointerB.replace(/^gitdir: /, "").trim();
      writeFileSync(join(gitDirB, "gitdir"), `${join(a, ".git")}\n`);
      const indexBefore = createHash("sha256").update(readFileSync(join(gitDirB, "index"))).digest("hex");
      assert.throws(
        () => prepareSealedWorkspace(a, join(fx.root, "cross", "sandbox-results")),
        /git-dir partagé ou aliasé|backlink git-dir/,
      );
      assert.equal(createHash("sha256").update(readFileSync(join(gitDirB, "index"))).digest("hex"), indexBefore);
    } finally {
      if (prior === undefined) delete process.env.BOBY_WORKTREE_DIR;
      else process.env.BOBY_WORKTREE_DIR = prior;
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un alias .git enfoui sous un sibling de la racine gérée", () => {
    const fx = fixture();
    const managed = join(fx.root, "managed-nested-alias");
    const a = join(managed, "a");
    const nested = join(managed, "container", "nested");
    const prior = process.env.BOBY_WORKTREE_DIR;
    mkdirSync(managed);
    try {
      git(fx.repo, ["worktree", "add", "-q", "-b", "nested-alias-a", a]);
      mkdirSync(nested, { recursive: true });
      writeFileSync(join(nested, ".git"), readFileSync(join(a, ".git")));
      process.env.BOBY_WORKTREE_DIR = managed;
      assert.throws(
        () => prepareSealedWorkspace(
          a,
          join(fx.root, "nested-alias-results", "sandbox-results"),
        ),
        /git-dir partagé ou aliasé|unicité/,
      );
      assert.equal(git(a, ["status", "--porcelain=v1"]).toString("utf8"), "");
    } finally {
      if (prior === undefined) delete process.env.BOBY_WORKTREE_DIR;
      else process.env.BOBY_WORKTREE_DIR = prior;
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse toute casse ambiguë d'un marqueur .git imbriqué", () => {
    const fx = fixture();
    const managed = join(fx.root, "managed-casefold-marker");
    const a = join(managed, "a");
    const nested = join(managed, "container", "nested");
    const prior = process.env.BOBY_WORKTREE_DIR;
    mkdirSync(managed);
    try {
      git(fx.repo, ["worktree", "add", "-q", "-b", "casefold-marker-a", a]);
      mkdirSync(nested, { recursive: true });
      writeFileSync(join(nested, ".GIT"), readFileSync(join(a, ".git")));
      process.env.BOBY_WORKTREE_DIR = managed;
      assert.throws(
        () => prepareSealedWorkspace(
          a,
          join(fx.root, "casefold-marker-results", "sandbox-results"),
        ),
        /casse ambiguë du marqueur \.git/,
      );
      assert.equal(git(a, ["status", "--porcelain=v1"]).toString("utf8"), "");
    } finally {
      if (prior === undefined) delete process.env.BOBY_WORKTREE_DIR;
      else process.env.BOBY_WORKTREE_DIR = prior;
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("conserve un symlink suivi vers un répertoire interne au worktree", () => {
    const fx = fixture();
    const managed = join(fx.root, "managed-internal-dir-link");
    const a = join(managed, "a");
    const prior = process.env.BOBY_WORKTREE_DIR;
    let artifact: SealedWorkspaceArtifact | null = null;
    mkdirSync(managed);
    try {
      git(fx.repo, ["worktree", "add", "-q", "-b", "internal-dir-link-a", a]);
      mkdirSync(join(a, "real-dir"));
      writeFileSync(join(a, "real-dir", "inside.txt"), "inside\n");
      symlinkSync("real-dir", join(a, "dir-link"), "dir");
      git(a, ["add", "-A"]);
      git(a, ["commit", "-qm", "internal directory symlink"]);
      process.env.BOBY_WORKTREE_DIR = managed;
      artifact = prepareSealedWorkspace(
        a,
        join(fx.root, "internal-dir-link-results", "sandbox-results"),
      );
      assert.ok(artifact.sourceArchiveSha256.length === 64);
    } finally {
      artifact?.cleanup();
      if (prior === undefined) delete process.env.BOBY_WORKTREE_DIR;
      else process.env.BOBY_WORKTREE_DIR = prior;
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un object store ou fanout Git redirigé hors dépôt", () => {
    for (const mode of ["objects", "fanout"] as const) {
      const fx = fixture();
      try {
        const objects = join(fx.repo, ".git", "objects");
        if (mode === "objects") {
          const external = join(fx.root, "external-objects");
          rmSync(external, { recursive: true, force: true });
          const moved = join(fx.root, "moved-objects");
          // rename via Git-free filesystem primitive, puis symlink externe.
          const renamed = spawnSync("/bin/mv", [objects, moved]);
          assert.equal(renamed.status, 0);
          symlinkSync(moved, objects, "dir");
        } else {
          const oid = git(fx.repo, ["rev-parse", "HEAD:tracked.txt"]).toString("utf8").trim();
          const fanout = join(objects, oid.slice(0, 2));
          const moved = join(fx.root, "moved-fanout");
          const renamed = spawnSync("/bin/mv", [fanout, moved]);
          assert.equal(renamed.status, 0);
          symlinkSync(moved, fanout, "dir");
        }
        assert.throws(
          () => prepareSealedWorkspace(fx.repo, fx.artifacts),
          /object store Git redirigé|fanout object store Git redirigé|entrée object store Git non fiable/,
        );
      } finally {
        rmSync(fx.root, { recursive: true, force: true });
      }
    }
  });

  it("refuse les reflogs et fichiers de commit Git redirigés hors dépôt", () => {
    for (const [relativePath, kind] of [
      ["logs/HEAD", "symlink"],
      ["COMMIT_EDITMSG", "symlink"],
      ["logs/HEAD", "hardlink"],
    ] as const) {
      const fx = fixture();
      try {
        const gitDir = join(fx.repo, ".git");
        const target = join(gitDir, relativePath);
        const sentinel = join(fx.root, `outside-${kind}-${relativePath.replaceAll("/", "-")}`);
        writeFileSync(sentinel, "NE PAS MODIFIER\n");
        mkdirSync(join(target, ".."), { recursive: true });
        rmSync(target, { force: true });
        if (kind === "symlink") symlinkSync(sentinel, target);
        else linkSync(sentinel, target);

        assert.throws(
          () => assertTrustedHostGitMutationBoundary(fx.repo),
          /métadonnée Git non fiable/,
        );
        assert.throws(
          () => prepareSealedWorkspace(fx.repo, fx.artifacts),
          /métadonnée Git non fiable/,
        );
        assert.equal(readFileSync(sentinel, "utf8"), "NE PAS MODIFIER\n");
      } finally {
        rmSync(fx.root, { recursive: true, force: true });
      }
    }
  });

  it("refuse un objet loose exact redirigé ou placé sous le mauvais OID", () => {
    for (const mode of ["symlink", "wrong-regular"] as const) {
      const fx = fixture();
      try {
        const expectedOid = git(fx.repo, ["rev-parse", "HEAD:tracked.txt"]).toString("utf8").trim();
        const evilOid = git(fx.repo, ["hash-object", "-w", "--stdin"], Buffer.from("EVIL!!!\n"))
          .toString("utf8").trim();
        const objects = join(fx.repo, ".git", "objects");
        const expectedPath = join(objects, expectedOid.slice(0, 2), expectedOid.slice(2));
        const evilPath = join(objects, evilOid.slice(0, 2), evilOid.slice(2));
        rmSync(expectedPath, { force: true });
        if (mode === "symlink") symlinkSync(evilPath, expectedPath);
        else copyFileSync(evilPath, expectedPath);
        assert.throws(
          () => prepareSealedWorkspace(fx.repo, fx.artifacts),
          /entrée object store Git non fiable|fsck|contenu blob Git différent de son OID/,
        );
      } finally {
        rmSync(fx.root, { recursive: true, force: true });
      }
    }
  });

  it("refuse les drapeaux, la casse ambiguë et excludes privés qui cacheraient un import non stagé", () => {
    for (const mode of ["assume", "exclude", "ignorecase"] as const) {
      const fx = fixture();
      try {
        if (mode === "assume") {
          git(fx.repo, ["update-index", "--assume-unchanged", "tracked.txt"]);
        } else if (mode === "exclude") {
          writeFileSync(join(fx.repo, ".git", "info", "exclude"), "future.txt\n");
        } else {
          git(fx.repo, ["config", "core.ignoreCase", "true"]);
        }
        assert.throws(
          () => prepareSealedWorkspace(fx.repo, fx.artifacts),
          /assume-unchanged\/skip-worktree interdits|exclude Git privé interdit|core.ignoreCase=true/,
        );
      } finally {
        rmSync(fx.root, { recursive: true, force: true });
      }
    }
  });

  it("rollback intégralement un git apply partiel avant de rendre l'erreur", LINUX_PRLIMIT, () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    const blockedDir = join(fx.repo, "zz");
    try {
      mkdirSync(blockedDir);
      writeFileSync(join(blockedDir, "b.txt"), "old-b\n");
      git(fx.repo, ["add", "zz/b.txt"]);
      git(fx.repo, ["commit", "-q", "-m", "rollback base"]);
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      const patch = patchFromClone(fx, (clone) => {
        writeFileSync(join(clone, "tracked.txt"), "new-a\n");
        writeFileSync(join(clone, "zz", "b.txt"), "new-b\n");
      });
      writeCourier(artifact, patch, { result_entries: 4, result_bytes: 44 });
      chmodSync(blockedDir, 0o555);
      assert.throws(
        () => importSealedWorkspace(artifact!, fx.repo, 0),
        (error: unknown) => error instanceof Error &&
          /rollback prouvé/.test(error.message) &&
          (error as { rollbackProven?: boolean }).rollbackProven === true,
      );
      assert.equal(readFileSync(join(fx.repo, "tracked.txt"), "utf8"), "before\n");
      assert.equal(readFileSync(join(blockedDir, "b.txt"), "utf8"), "old-b\n");
      assert.equal(git(fx.repo, ["status", "--porcelain=v1"]).toString("utf8"), "");
    } finally {
      try { chmodSync(blockedDir, 0o755); } catch { /* absent */ }
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});

describe("workspace scellé — résidus, recovery et racines runtime", () => {
  const RUN_ID = "1234567890abcdef1234567890abcdef";

  it("canonicalProspectivePath résout un chemin futur via realpath de l'ancêtre", () => {
    const root = mkdtempSync(join(tmpdir(), "boby-sealed-canonical-"));
    try {
      mkdirSync(join(root, "existing"));
      const future = join(root, "existing", "not-yet-created", "leaf");
      assert.equal(
        canonicalProspectivePath(future),
        join(realpathSync(root), "existing", "not-yet-created", "leaf"),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("cleanupOrphanedSealedWorkspaceRoot supprime active quand le runId correspond", () => {
    const root = mkdtempSync(join(tmpdir(), "boby-sealed-cleanup-"));
    const results = join(root, "sandbox-results");
    try {
      mkdirSync(results, { mode: 0o700 });
      mkdirSync(join(results, "active"), { mode: 0o700 });
      writeFileSync(join(results, "active", ".boby-run-id"), `${RUN_ID}\n`, { mode: 0o600 });
      cleanupOrphanedSealedWorkspaceRoot(results, RUN_ID);
      assert.equal(existsSync(join(results, "active")), false);
      cleanupOrphanedSealedWorkspaceRoot(results);
      const wrongName = join(root, "not-results");
      mkdirSync(wrongName, { mode: 0o700 });
      assert.throws(
        () => cleanupOrphanedSealedWorkspaceRoot(wrongName),
        /racine de résidus non fiable/,
      );
      mkdirSync(join(results, "active"), { mode: 0o700 });
      writeFileSync(join(results, "active", ".boby-run-id"), `${RUN_ID}\n`, { mode: 0o600 });
      assert.throws(
        () => cleanupOrphanedSealedWorkspaceRoot(results, "abcdefabcdefabcdefabcdefabcdefab"),
        /résidu active attribué à un autre run/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("assertDedicatedRuntimeRoot refuse racines trop larges ou sous worktree", () => {
    const root = mkdtempSync(join(tmpdir(), "boby-sealed-runtime-"));
    const worktree = join(root, "worktree");
    const trusted = join(root, "sandbox-results");
    try {
      mkdirSync(worktree);
      mkdirSync(trusted);
      assert.equal(assertDedicatedRuntimeRoot(trusted, worktree, trusted), realpathSync(trusted));
      assert.throws(
        () => assertDedicatedRuntimeRoot(join(root, "sandbox-gw-tmp"), worktree, trusted),
        /racine runtime différente/,
      );
      assert.throws(
        () => assertDedicatedRuntimeRoot("/", worktree, "/"),
        /trop large/,
      );
      assert.throws(
        () => assertDedicatedRuntimeRoot(join(worktree, "nested", "sandbox-results"), worktree, trusted),
        /racine runtime différente|sous aucune racine de worktrees|trop large/,
      );
      assert.throws(
        () => assertDedicatedRuntimeRoot(join(root, "unknown-root"), worktree, join(root, "unknown-root")),
        /nom dédié reconnu/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("assertManagedWorktreeRootIntegrity valide l'unicité des git-dir gérés", () => {
    const fx = fixture();
    const managed = join(fx.root, "managed-integrity");
    const a = join(managed, "a");
    const prior = process.env.BOBY_WORKTREE_DIR;
    mkdirSync(managed);
    try {
      git(fx.repo, ["worktree", "add", "-q", "-b", "integrity-a", a]);
      process.env.BOBY_WORKTREE_DIR = managed;
      assert.doesNotThrow(() => assertManagedWorktreeRootIntegrity(managed));
      const alias = join(managed, "alias-root");
      symlinkSync(managed, alias, "dir");
      assert.throws(
        () => assertManagedWorktreeRootIntegrity(alias),
        /racine de worktrees non fiable/,
      );
    } finally {
      if (prior === undefined) delete process.env.BOBY_WORKTREE_DIR;
      else process.env.BOBY_WORKTREE_DIR = prior;
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("recoverOrphanedSealedWorkspaceRoot rollback un patch interrompu sous racine isolée", () => {
    const fx = fixture();
    const managed = join(fx.root, "managed-recovery");
    const worktree = join(managed, "wt");
    const results = join(fx.root, "recovery-results", "sandbox-results");
    const prior = process.env.BOBY_WORKTREE_DIR;
    let artifact: SealedWorkspaceArtifact | null = null;
    mkdirSync(managed);
    try {
      git(fx.repo, ["worktree", "add", "-q", "-b", "recovery-branch", worktree]);
      process.env.BOBY_WORKTREE_DIR = managed;
      artifact = prepareSealedWorkspace(worktree, results, RUN_ID);
      const patch = patchFromClone(fx, (clone) => {
        writeFileSync(join(clone, "tracked.txt"), "recovery\n");
      });
      writeFileSync(artifact.patchPath, patch);
      writeFileSync(join(worktree, "tracked.txt"), "dirty\n");
      recoverOrphanedSealedWorkspaceRoot(results, RUN_ID);
      assert.equal(readFileSync(join(worktree, "tracked.txt"), "utf8"), "before\n");
      assert.equal(existsSync(join(results, "active")), false);
      assert.throws(
        () => recoverOrphanedSealedWorkspaceRoot(results, "not-a-valid-run-id"),
        /runId recovery invalide/,
      );
    } finally {
      artifact?.cleanup();
      if (prior === undefined) delete process.env.BOBY_WORKTREE_DIR;
      else process.env.BOBY_WORKTREE_DIR = prior;
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});

describe("workspace scellé — arbre source et arbre résultat", () => {
  it("refuse un gitlink dans l'arbre HEAD avant toute production d'archive", () => {
    const fx = fixture();
    try {
      const sub = join(fx.root, "sub-repo");
      mkdirSync(sub);
      git(sub, ["init", "-q", "-b", "main"]);
      git(sub, ["config", "user.name", "Boby Test"]);
      git(sub, ["config", "user.email", "boby-test@invalid"]);
      writeFileSync(join(sub, "inside.txt"), "inside\n");
      git(sub, ["add", "-A"]);
      git(sub, ["commit", "-q", "-m", "sub"]);
      const subSha = git(sub, ["rev-parse", "HEAD"]).toString("utf8").trim();
      const nested = join(fx.repo, "nested");
      mkdirSync(nested);
      git(nested, ["init", "-q", "-b", "main"]);
      git(nested, ["fetch", "-q", "--no-tags", sub, "main"]);
      git(nested, ["checkout", "-q", subSha]);
      git(fx.repo, ["update-index", "--add", "--cacheinfo", `160000,${subSha},nested`]);
      git(fx.repo, ["commit", "-q", "-m", "gitlink"]);
      assert.throws(
        () => prepareSealedWorkspace(fx.repo, fx.artifacts),
        /arbre HEAD contient une entrée non supportée/,
      );
      assert.equal(existsSync(join(fx.artifacts, "active")), false);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un symlink source dont la cible est absolue", () => {
    const fx = fixture();
    try {
      symlinkSync("/etc/hostname", join(fx.repo, "absolu"));
      git(fx.repo, ["add", "-A"]);
      git(fx.repo, ["commit", "-q", "-m", "symlink absolu"]);
      assert.throws(
        () => prepareSealedWorkspace(fx.repo, fx.artifacts),
        /cible symlink source invalide/,
      );
      assert.equal(existsSync(join(fx.artifacts, "active")), false);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("importe un patch en préservant un symlink suivi non touché par le patch", LINUX_PRLIMIT, () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      symlinkSync("tracked.txt", join(fx.repo, "alias.txt"));
      git(fx.repo, ["add", "-A"]);
      git(fx.repo, ["commit", "-q", "-m", "symlink suivi"]);
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      const patch = patchFromClone(fx, (clone) => {
        writeFileSync(join(clone, "tracked.txt"), "après\n");
      });
      writeCourier(artifact, patch, { result_entries: 4, result_bytes: 50 });
      const imported = importSealedWorkspace(artifact, fx.repo, 0);
      assert.equal(imported.changed, true);
      assert.equal(readFileSync(join(fx.repo, "tracked.txt"), "utf8"), "après\n");
      assert.equal(readlinkSync(join(fx.repo, "alias.txt")), "tracked.txt");
      assert.equal(lstatSync(join(fx.repo, "alias.txt")).isSymbolicLink(), true);
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un résultat dont les métriques diffèrent du manifeste trusted", LINUX_PRLIMIT, () => {
    const fx = fixture();
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      const patch = patchFromClone(fx, (clone) => {
        writeFileSync(join(clone, "tracked.txt"), "après\n");
      });
      writeCourier(artifact, patch, { result_entries: 99 });
      assert.throws(
        () => importSealedWorkspace(artifact!, fx.repo, 0),
        /métriques du résultat différentes du manifeste trusted/,
      );
      assert.equal(readFileSync(join(fx.repo, "tracked.txt"), "utf8"), "before\n");
      assert.equal(git(fx.repo, ["status", "--porcelain=v1"]).toString("utf8"), "");
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse une racine d'artefacts dont le chemin casserait la quarantaine objets", () => {
    const fx = fixture();
    const artifacts = join(fx.root, "resultats:etranges", "sandbox-results");
    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      artifact = prepareSealedWorkspace(fx.repo, artifacts);
      const patch = patchFromClone(fx, (clone) => {
        writeFileSync(join(clone, "tracked.txt"), "après\n");
      });
      writeCourier(artifact, patch);
      assert.throws(
        () => importSealedWorkspace(artifact!, fx.repo, 0),
        /chemin Git incompatible avec la quarantaine objets/,
      );
      assert.equal(readFileSync(join(fx.repo, "tracked.txt"), "utf8"), "before\n");
    } finally {
      artifact?.cleanup();
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});
