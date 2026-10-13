import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import {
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
  prepareSealedWorkspace,
  projectedSealedArchiveBytes,
  runBoundedSourceArchive,
} from "./sealed_workspace.ts";

const GIT = "/usr/bin/git";

function git(cwd: string, args: readonly string[], input?: Buffer): Buffer {
  const result = spawnSync(GIT, args, {
    cwd,
    input,
    encoding: null,
    timeout: 60_000,
    maxBuffer: 256 * 1024 * 1024,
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

function fixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "boby-sealed-guards-"));
  const repo = join(root, "repo");
  const artifacts = join(root, "sandbox-results");
  mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "Boby Test"]);
  git(repo, ["config", "user.email", "boby-test@invalid"]);
  git(repo, ["config", "core.ignoreCase", "false"]);
  writeFileSync(join(repo, "tracked.txt"), "before\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "base"]);
  return { root, repo, artifacts };
}

/**
 * Écrit un objet tree brut : c'est le seul moyen d'obtenir un arbre que la
 * porcelaine Git refuse de construire (entrée `.git`, budget d'entrées
 * dépassé) tout en restant un objet Git authentique lisible par `ls-tree`.
 */
function writeRawTree(
  repo: string,
  entries: ReadonlyArray<{ mode: string; name: string; oid: string }>,
): string {
  const payload = Buffer.concat(entries.map((entry) => Buffer.concat([
    Buffer.from(`${entry.mode} ${entry.name}\0`, "utf8"),
    Buffer.from(entry.oid, "hex"),
  ])));
  return git(repo, ["hash-object", "-t", "tree", "-w", "--literally", "--stdin"], payload)
    .toString("utf8").trim();
}

function writeBlob(repo: string, content: Buffer | string): string {
  return git(repo, ["hash-object", "-w", "--stdin"], Buffer.from(content))
    .toString("utf8").trim();
}

describe("workspace scellé — projection d'archive et bornes arithmétiques", () => {
  it("compte l'en-tête PAX linkpath seulement pour les symlinks de cible longue", () => {
    const shortLink = { path: "a", mode: "120000" as const, size: 1, linkname: "b" };
    const longTarget = `${"t".repeat(120)}`;
    const longLink = { path: "b", mode: "120000" as const, size: longTarget.length, linkname: longTarget };
    const regular = { path: "c", mode: "100644" as const, size: 1 };

    // Symlink court : un seul bloc d'en-tête, aucun contenu (les symlinks ne
    // portent pas de données dans le flux tar).
    assert.equal(projectedSealedArchiveBytes([shortLink]), 1024 + 512);
    // Symlink long : en-tête PAX (512) + charge utile paddée (512) en plus.
    assert.equal(projectedSealedArchiveBytes([longLink]), 1024 + 512 + 512 + 512);
    // Fichier régulier : en-tête + contenu paddé.
    assert.equal(projectedSealedArchiveBytes([regular]), 1024 + 512 + 512);
    assert.equal(
      projectedSealedArchiveBytes([shortLink, longLink, regular]),
      1024 + 512 + (512 + 512 + 512) + (512 + 512),
    );
  });

  it("traite un symlink sans cible connue comme une cible vide", () => {
    // `linkname` absent ne doit jamais être confondu avec une cible longue :
    // sans l'opérande de repli, la projection ajouterait un en-tête PAX
    // fantôme et refuserait un résultat pourtant ré-archivable.
    assert.equal(
      projectedSealedArchiveBytes([{ path: "orphan", mode: "120000" as const, size: 0 }]),
      1024 + 512,
    );
    assert.equal(
      projectedSealedArchiveBytes([
        { path: "orphan", mode: "120000" as const, size: 0 },
        { path: "named", mode: "120000" as const, size: 3, linkname: "abc" },
      ]),
      1024 + 512 + 512,
    );
  });

  it("refuse une projection dont le total sort des entiers sûrs", () => {
    assert.throws(
      () => projectedSealedArchiveBytes([
        { path: "huge", mode: "100644" as const, size: Number.MAX_SAFE_INTEGER },
      ]),
      /projection archive source invalide/,
    );
  });
});

describe("workspace scellé — arbre source forgé", () => {
  it("refuse un arbre HEAD qui contient une entrée nommée .git", () => {
    const fx = fixture();
    try {
      const blob = writeBlob(fx.repo, "payload\n");
      const tree = writeRawTree(fx.repo, [{ mode: "100644", name: ".git", oid: blob }]);
      // L'arbre existe réellement côté Git : c'est bien le courier qui refuse.
      assert.match(
        git(fx.repo, ["ls-tree", "-r", "--long", tree]).toString("utf8"),
        /\.git$/m,
      );
      assert.throws(
        () => runBoundedSourceArchive(fx.repo, join(fx.root, "forged.tar"), tree),
        /chemin source interdit/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un arbre source au-delà du plafond d'entrées", () => {
    const fx = fixture();
    try {
      const blob = writeBlob(fx.repo, "x");
      const entries = Array.from({ length: 12_001 }, (_, index) => ({
        mode: "100644",
        name: `f${index.toString().padStart(6, "0")}`,
        oid: blob,
      }));
      const tree = writeRawTree(fx.repo, entries);
      assert.throws(
        () => runBoundedSourceArchive(fx.repo, join(fx.root, "too-many.tar"), tree),
        /source dépasse 12000 entrées/,
      );
      assert.equal(existsSync(join(fx.root, "too-many.tar")), false);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });

  it("refuse un arbre source dont le volume suivi dépasse 96 Mio", () => {
    const fx = fixture();
    try {
      // Un seul blob de 25 Mio référencé quatre fois : l'arbre pèse 100 Mio
      // logiques sans écrire 100 Mio d'objets Git.
      const big = writeBlob(fx.repo, Buffer.alloc(25 * 1024 * 1024, 0x62));
      const tree = writeRawTree(fx.repo, Array.from({ length: 4 }, (_, index) => ({
        mode: "100644",
        name: `big-${index}`,
        oid: big,
      })));
      assert.throws(
        () => runBoundedSourceArchive(fx.repo, join(fx.root, "too-big.tar"), tree),
        /source suivie dépasse 96 Mio/,
      );
      // Trois entrées (75 Mio) restent sous le plafond : la borne porte bien
      // sur le cumul, pas sur la taille d'un fichier isolé.
      const tree3 = writeRawTree(fx.repo, Array.from({ length: 3 }, (_, index) => ({
        mode: "100644",
        name: `big-${index}`,
        oid: big,
      })));
      const archive = join(fx.root, "under.tar");
      runBoundedSourceArchive(fx.repo, archive, tree3);
      assert.ok(lstatSync(archive).size > 75 * 1024 * 1024);
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});

describe("workspace scellé — préparation refusée", () => {
  it("détruit le courier et propage l'erreur quand le runId est invalide", () => {
    const fx = fixture();
    try {
      assert.throws(
        () => prepareSealedWorkspace(fx.repo, fx.artifacts, "pas-un-run-id"),
        /runId invalide/,
      );
      // Le répertoire `active` doit avoir été détruit, sinon aucun writer
      // ultérieur ne pourrait plus prendre le verrou.
      assert.equal(existsSync(join(fx.artifacts, "active")), false);
      const artifact = prepareSealedWorkspace(fx.repo, fx.artifacts);
      try {
        assert.equal(readFileSync(artifact.patchPath, "utf8"), "");
      } finally {
        artifact.cleanup();
      }
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  });
});
