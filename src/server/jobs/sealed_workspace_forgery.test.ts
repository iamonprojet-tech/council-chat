// Gardes d'intégrité du courier scellé qu'aucune suite n'obligeait jusqu'ici :
// leurs lignes s'exécutaient sans que leur suppression ne casse un seul test.
// Chaque cas ci-dessous TUE la mutation correspondante (garde neutralisée).
//
//  - `importSealedWorkspace` : manifeste dont `patch_sha256` ne décrit pas le
//    patch réellement présent dans le courier.
//  - `runBoundedSourceArchive` : objet Git servi sous un OID qui n'est pas le
//    sien (objet loose substitué), c'est-à-dire une source falsifiée que
//    `cat-file` rend sans broncher.
//
// Tout se passe dans un dépôt Git jetable sous $TMPDIR : ni Docker, ni réseau.

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import {
  importSealedWorkspace,
  prepareSealedWorkspace,
  runBoundedSourceArchive,
  type SealedWorkspaceArtifact,
} from "./sealed_workspace.ts";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_PRLIMIT = linuxOnly("prlimit(1) util-linux — plafond fsize à l'import du workspace scellé");

const GIT = "/usr/bin/git";
const scratch: string[] = [];
after(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});

function git(cwd: string, args: readonly string[], input?: Buffer): Buffer {
  const result = spawnSync(GIT, args, {
    cwd,
    input,
    encoding: null,
    timeout: 60_000,
    maxBuffer: 64 * 1024 * 1024,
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
  if (result.status !== 0) throw new Error(Buffer.from(result.stderr ?? "").toString("utf8"));
  return Buffer.from(result.stdout ?? "");
}

function repository(prefix: string): { root: string; repo: string; artifacts: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(root);
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "Boby Test"]);
  git(repo, ["config", "user.email", "boby-test@invalid"]);
  git(repo, ["config", "core.ignoreCase", "false"]);
  writeFileSync(join(repo, "tracked.txt"), "before\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "base"]);
  return { root, repo, artifacts: join(root, "sandbox-results") };
}

describe("workspace scellé — manifeste qui ne décrit pas le patch livré", () => {
  it("refuse un patch dont le hash annoncé n'est pas le sien", LINUX_PRLIMIT, () => {
    const { root, repo, artifacts } = repository("boby-sealed-forged-hash-");
    const clone = join(root, "clone");
    git(root, ["clone", "-q", "--no-hardlinks", repo, clone]);
    writeFileSync(join(clone, "tracked.txt"), "after\n");
    git(clone, ["add", "-A"]);
    const patch = git(clone, [
      "diff", "--cached", "--binary", "--no-ext-diff", "--no-textconv", "HEAD",
    ]);
    rmSync(clone, { recursive: true, force: true });
    assert.ok(patch.length > 0, "le patch de référence doit être non vide");

    const honest = createHash("sha256").update(patch).digest("hex");
    // Hash syntaxiquement valide (64 hexa) mais décrivant un AUTRE contenu :
    // le manifeste passe son contrôle de forme, seul le recalcul le démasque.
    const forged = createHash("sha256").update(Buffer.concat([patch, Buffer.from("x")]))
      .digest("hex");
    assert.notEqual(forged, honest);

    let artifact: SealedWorkspaceArtifact | null = null;
    try {
      artifact = prepareSealedWorkspace(repo, artifacts);
      writeFileSync(artifact.patchPath, patch);
      writeFileSync(artifact.manifestPath, `${JSON.stringify({
        version: 2,
        base_sha: artifact.baseSha,
        patch_sha256: forged,
        // Taille exacte : la garde de taille passe, c'est bien le hash qui
        // doit trancher.
        patch_bytes: patch.length,
        agent_exit: 0,
        result_entries: 1,
        result_bytes: 6,
      })}\n`);

      assert.throws(
        () => importSealedWorkspace(artifact!, repo, 0),
        /workspace scellé : hash patch incohérent/,
      );
      // Refus AVANT toute écriture hôte : le worktree reste à la base.
      assert.equal(git(repo, ["status", "--porcelain=v1"]).toString("utf8").trim(), "");
      assert.equal(
        git(repo, ["show", "HEAD:tracked.txt"]).toString("utf8"),
        "before\n",
      );

      // Contrôle de non-trivialité : avec le hash honnête, le MÊME courier est
      // accepté. Le refus vient donc du hash, pas d'un autre invariant.
      writeFileSync(artifact.manifestPath, `${JSON.stringify({
        version: 2,
        base_sha: artifact.baseSha,
        patch_sha256: honest,
        patch_bytes: patch.length,
        agent_exit: 0,
        result_entries: 1,
        result_bytes: 6,
      })}\n`);
      const imported = importSealedWorkspace(artifact, repo, 0);
      assert.equal(imported.changed, true);
      assert.equal(imported.patchSha256, honest);
    } finally {
      if (artifact) rmSync(artifact.dir, { recursive: true, force: true });
    }
  });
});

describe("workspace scellé — objet Git servi sous un OID qui n'est pas le sien", () => {
  it("refuse une source dont un blob ne re-hashe pas vers son OID déclaré", () => {
    const { root, repo } = repository("boby-sealed-forged-blob-");

    const honestOid = git(repo, ["hash-object", "-w", "--stdin"], Buffer.from("contenu honnête\n"))
      .toString("utf8").trim();
    const intruderOid = git(repo, ["hash-object", "-w", "--stdin"], Buffer.from("charge utile substituée\n"))
      .toString("utf8").trim();
    assert.notEqual(honestOid, intruderOid);

    // Substitution du fichier objet loose : `cat-file` sert désormais la charge
    // utile de l'intrus SOUS l'OID honnête, sans jamais re-hasher.
    const loose = (oid: string) => join(repo, ".git", "objects", oid.slice(0, 2), oid.slice(2));
    chmodSync(loose(honestOid), 0o600);
    copyFileSync(loose(intruderOid), loose(honestOid));
    chmodSync(loose(honestOid), 0o444);
    assert.equal(
      git(repo, ["cat-file", "blob", honestOid]).toString("utf8"),
      "charge utile substituée\n",
      "Git doit bien servir la charge substituée : sans cela le test ne prouve rien",
    );

    // Arbre écrit littéralement : il pointe l'OID honnête, dont le contenu ment.
    const payload = Buffer.concat([
      Buffer.from("100644 fichier\0", "utf8"),
      Buffer.from(honestOid, "hex"),
    ]);
    const tree = git(repo, ["hash-object", "-t", "tree", "-w", "--literally", "--stdin"], payload)
      .toString("utf8").trim();

    const archive = join(root, "forged-source.tar");
    assert.throws(
      () => runBoundedSourceArchive(repo, archive, tree),
      /workspace scellé : contenu blob Git différent de son OID/,
    );
    // Le refus intervient AVANT que la charge substituée n'entre dans
    // l'archive : rien de falsifié n'est remis à la cage.
    const produced = existsSync(archive) ? readFileSync(archive) : Buffer.alloc(0);
    assert.equal(produced.includes("charge utile substituée"), false);
  });
});
