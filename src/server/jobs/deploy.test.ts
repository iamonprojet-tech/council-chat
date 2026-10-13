// Tests pour deploy.ts.
//
// readJobDiff : on crée un worktree git temporaire avec modifs + un
// fichier untracked, on appelle readJobDiff, on vérifie qu'on retrouve
// les deux dans le diff.
//
// pushAndOpenPR : revalide le reçu local puis doit rester fail-closed.
// Aucun test ne contacte de remote ni de provider.

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { deflateSync } from "node:zlib";

import {
  collectTrustedWorkspaceDiff,
  freezePatchForApproval,
  pushAndOpenPR,
  readJobDiff,
} from "./deploy.ts";
import { workspaceContentIdentity } from "../projects/workspace_identity.ts";

const TMP = mkdtempSync(join(tmpdir(), "boby-deploy-test-"));
const WORKTREE = join(TMP, "wt");

before(() => {
  spawnSync("mkdir", ["-p", WORKTREE]);
  spawnSync("git", ["init", "-b", "main", WORKTREE]);
  spawnSync("git", ["-C", WORKTREE, "config", "user.email", "test@boby.local"]);
  spawnSync("git", ["-C", WORKTREE, "config", "user.name", "boby-test"]);
  spawnSync("git", ["-C", WORKTREE, "config", "core.ignoreCase", "false"]);
  spawnSync("git", ["-C", WORKTREE, "config", "core.fileMode", "true"]);
  writeFileSync(join(WORKTREE, "README.md"), "# initial\n");
  spawnSync("git", ["-C", WORKTREE, "add", "README.md"]);
  spawnSync("git", ["-C", WORKTREE, "commit", "-m", "init"]);
});

after(() => {
  rmSync(TMP, { recursive: true, force: true });
});

describe("readJobDiff", () => {
  it("inclut les modifs sur fichiers trackés", () => {
    writeFileSync(join(WORKTREE, "README.md"), "# modifié\n");
    const diff = readJobDiff(WORKTREE);
    assert.match(diff, /README\.md/);
    assert.match(diff, /modifié/);
    // Reset pour ne pas polluer le test suivant
    spawnSync("git", ["-C", WORKTREE, "checkout", "--", "README.md"]);
  });

  it("inclut les fichiers untracked via intent-to-add", () => {
    writeFileSync(join(WORKTREE, "nouveau.txt"), "contenu nouveau\n");
    const diff = readJobDiff(WORKTREE);
    assert.match(diff, /nouveau\.txt/);
    // Cleanup
    rmSync(join(WORKTREE, "nouveau.txt"));
  });

  it("retourne string vide si rien à diff", () => {
    const diff = readJobDiff(WORKTREE);
    assert.equal(diff, "");
  });

  it("tronque les diffs trop gros à maxBytes", () => {
    writeFileSync(join(WORKTREE, "big.txt"), "x".repeat(10_000));
    const diff = readJobDiff(WORKTREE, 1024);
    assert.ok(diff.length <= 1024 + 200); // marge pour le suffixe "(tronqué…)"
    assert.match(diff, /tronqué/);
    rmSync(join(WORKTREE, "big.txt"));
  });

  it("ne laisse pas d'état git polluant (untracked redevient untracked)", () => {
    writeFileSync(join(WORKTREE, "temp.txt"), "x");
    readJobDiff(WORKTREE);
    // Après readJobDiff, le fichier doit toujours être untracked (??)
    const status = spawnSync("git", ["-C", WORKTREE, "status", "--porcelain=v1"], {
      encoding: "utf8",
    });
    assert.match(status.stdout, /\?\? temp\.txt/);
    rmSync(join(WORKTREE, "temp.txt"));
  });
});

describe("collectTrustedWorkspaceDiff", () => {
  it("inclut les fichiers suivis et non suivis sans modifier HEAD ni l'index", () => {
    const root = mkdtempSync(join(tmpdir(), "boby-engine-diff-"));
    try {
      spawnSync("git", ["init", "-q", "-b", "main", root]);
      // macOS (FS insensible à la casse) : git init pose core.ignoreCase=true, refusé par le gel.
      spawnSync("git", ["-C", root, "config", "core.ignoreCase", "false"]);
      spawnSync("git", ["-C", root, "config", "user.email", "test@boby.local"]);
      spawnSync("git", ["-C", root, "config", "user.name", "boby-test"]);
      writeFileSync(join(root, "tracked.txt"), "base\n");
      spawnSync("git", ["-C", root, "add", "tracked.txt"]);
      spawnSync("git", ["-C", root, "commit", "-qm", "base"]);
      const baseSha = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], {
        encoding: "utf8",
      }).stdout.trim();
      const beforeIndex = spawnSync("git", ["-C", root, "write-tree"], {
        encoding: "utf8",
      }).stdout.trim();
      writeFileSync(join(root, "tracked.txt"), "changed\n");
      writeFileSync(join(root, "index.html"), "<main>game</main>\n");
      const beforeIdentity = workspaceContentIdentity(root);
      assert.ok(beforeIdentity);

      const diff = collectTrustedWorkspaceDiff(root, baseSha);
      assert.match(diff, /tracked\.txt/);
      assert.match(diff, /index\.html/);
      assert.match(diff, /<main>game<\/main>/);
      assert.equal(
        spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim(),
        baseSha,
      );
      assert.equal(
        spawnSync("git", ["-C", root, "write-tree"], { encoding: "utf8" }).stdout.trim(),
        beforeIndex,
      );
      assert.equal(
        workspaceContentIdentity(root),
        beforeIdentity,
        "collecter le diff ne doit écrire aucun objet dans le dépôt testé",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuse une base divergente", () => {
    assert.throws(
      () => collectTrustedWorkspaceDiff(WORKTREE, "1".repeat(40)),
      /divergé de sa base immuable/,
    );
  });

  it("refuse un SHA mal formé, HEAD détachée et un index réel modifié", () => {
    assert.throws(() => collectTrustedWorkspaceDiff(WORKTREE, "bad-sha"), /SHA de base/);
    const baseSha = spawnSync("git", ["-C", WORKTREE, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).stdout.trim();
    spawnSync("git", ["-C", WORKTREE, "checkout", "--detach", "-q"]);
    assert.throws(() => collectTrustedWorkspaceDiff(WORKTREE, baseSha), /HEAD détachée/);
    spawnSync("git", ["-C", WORKTREE, "checkout", "main", "-q"]);

    writeFileSync(join(WORKTREE, "staged.txt"), "staged\n");
    spawnSync("git", ["-C", WORKTREE, "add", "staged.txt"]);
    assert.throws(() => collectTrustedWorkspaceDiff(WORKTREE, baseSha), /Index réel/);
    spawnSync("git", ["-C", WORKTREE, "reset", "-q", "HEAD", "--", "staged.txt"]);
    rmSync(join(WORKTREE, "staged.txt"));
  });

  it("refuse un patch dépassant la limite déterministe", () => {
    const baseSha = spawnSync("git", ["-C", WORKTREE, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).stdout.trim();
    writeFileSync(join(WORKTREE, "oversized.txt"), "x".repeat(10 * 1024 * 1024 + 1024));
    try {
      assert.throws(() => collectTrustedWorkspaceDiff(WORKTREE, baseSha), /Taille du patch refusée/);
    } finally {
      rmSync(join(WORKTREE, "oversized.txt"));
    }
  });
});

describe("approbation exacte du patch", () => {
  it("fige un commit sans exécuter les hooks versionnés puis refuse toute mutation", () => {
    const root = mkdtempSync(join(tmpdir(), "boby-deploy-freeze-"));
    const marker = join(root, "HOOK_EXECUTED");
    const jobId = "approval-test";
    const branch = `feat/job-${jobId}`;
    try {
      spawnSync("git", ["init", "-q", "-b", branch, root]);
      spawnSync("git", ["-C", root, "config", "user.email", "test@boby.local"]);
      spawnSync("git", ["-C", root, "config", "user.name", "boby-test"]);
      spawnSync("git", ["-C", root, "config", "core.ignoreCase", "false"]);
      spawnSync("git", ["-C", root, "config", "core.fileMode", "true"]);
      writeFileSync(join(root, "README.md"), "base\n");
      spawnSync("git", ["-C", root, "add", "README.md"]);
      spawnSync("git", ["-C", root, "commit", "-qm", "base"]);
      spawnSync("git", ["-C", root, "config", "core.hooksPath", ".githooks"]);
      mkdirSync(join(root, ".githooks"));
      writeFileSync(join(root, ".githooks/pre-commit"), `#!/bin/sh\n/usr/bin/touch ${marker}\n`);
      chmodSync(join(root, ".githooks/pre-commit"), 0o755);
      writeFileSync(join(root, "change.txt"), "approved\n");
      const baseSha = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], {
        encoding: "utf8",
      }).stdout.trim();

      const frozen = freezePatchForApproval({
        jobId,
        worktreePath: root,
        branch,
        intent: "patch sûr",
        expectedBaseSha: baseSha,
      });
      assert.equal(existsSync(marker), false, "aucun hook agent ne doit tourner sur l'hôte");
      assert.match(frozen.commitSha, /^[0-9a-f]{40,64}$/);
      assert.match(frozen.diffSha256, /^[0-9a-f]{64}$/);
      assert.match(frozen.diff, /change\.txt/);
      assert.equal(
        spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim(),
        baseSha,
        "le commit reçu doit rester détaché de HEAD",
      );
      assert.equal(
        spawnSync("git", ["-C", root, "diff", "--cached", "--name-only"], {
          encoding: "utf8",
        }).stdout,
        "",
        "l'index réel ne doit pas être modifié par le gel",
      );
      assert.equal(
        spawnSync("git", ["-C", root, "cat-file", "-t", frozen.commitSha], {
          encoding: "utf8",
        }).stdout.trim(),
        "commit",
      );

      spawnSync("git", ["-C", root, "gc", "--prune=now"]);
      assert.notEqual(
        spawnSync("git", ["-C", root, "cat-file", "-e", `${frozen.commitSha}^{commit}`]).status,
        0,
        "le fixture doit réellement supprimer l'objet dangling",
      );

      assert.throws(() => pushAndOpenPR({
        jobId,
        worktreePath: root,
        branch,
        intent: "patch sûr",
        expectedBaseSha: frozen.baseSha,
        expectedCommitSha: frozen.commitSha,
        expectedTreeSha: frozen.treeSha,
        expectedDiffSha256: frozen.diffSha256,
        expectedDiffBytes: frozen.diffBytes,
      }), /Livraison distante désactivée/);
      assert.equal(
        spawnSync("git", ["-C", root, "cat-file", "-t", frozen.commitSha], {
          encoding: "utf8",
        }).stdout.trim(),
        "commit",
        "la relecture doit réhydrater exactement le commit reçu",
      );
      assert.equal(existsSync(marker), false);

      writeFileSync(join(root, "after-approval.txt"), "mutation\n");
      assert.throws(() => pushAndOpenPR({
        jobId,
        worktreePath: root,
        branch,
        intent: "patch sûr",
        expectedBaseSha: frozen.baseSha,
        expectedCommitSha: frozen.commitSha,
        expectedTreeSha: frozen.treeSha,
        expectedDiffSha256: frozen.diffSha256,
        expectedDiffBytes: frozen.diffBytes,
      }), /changé après l'approbation/);
      assert.equal(existsSync(marker), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuse tout commit intermédiaire absent du diff final base → HEAD", () => {
    const root = mkdtempSync(join(tmpdir(), "boby-deploy-history-"));
    const jobId = "history-test";
    const branch = `feat/job-${jobId}`;
    try {
      spawnSync("git", ["init", "-q", "-b", branch, root]);
      spawnSync("git", ["-C", root, "config", "user.email", "test@boby.local"]);
      spawnSync("git", ["-C", root, "config", "user.name", "boby-test"]);
      spawnSync("git", ["-C", root, "config", "core.ignoreCase", "false"]);
      spawnSync("git", ["-C", root, "config", "core.fileMode", "true"]);
      writeFileSync(join(root, "README.md"), "base\n");
      spawnSync("git", ["-C", root, "add", "-A"]);
      spawnSync("git", ["-C", root, "commit", "-qm", "base"]);
      const baseSha = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], {
        encoding: "utf8",
      }).stdout.trim();
      writeFileSync(join(root, "SECRET.txt"), "SECRET_NON_APPROUVE\n");
      spawnSync("git", ["-C", root, "add", "-A"]);
      spawnSync("git", ["-C", root, "commit", "-qm", "secret intermédiaire"]);
      rmSync(join(root, "SECRET.txt"));
      spawnSync("git", ["-C", root, "add", "-A"]);
      spawnSync("git", ["-C", root, "commit", "-qm", "cache le secret"]);
      writeFileSync(join(root, "visible.txt"), "visible\n");

      assert.throws(() => freezePatchForApproval({
        jobId,
        worktreePath: root,
        branch,
        intent: "visible seulement",
        expectedBaseSha: baseSha,
      }), /Historique intermédiaire hors reçu|Un reçu existe déjà/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuse un diff contenant des octets non UTF-8 au lieu de les remplacer", () => {
    const root = mkdtempSync(join(tmpdir(), "boby-deploy-invalid-utf8-"));
    const jobId = "invalid-utf8";
    const branch = `feat/job-${jobId}`;
    try {
      spawnSync("git", ["init", "-q", "-b", branch, root]);
      spawnSync("git", ["-C", root, "config", "user.email", "test@boby.local"]);
      spawnSync("git", ["-C", root, "config", "user.name", "boby-test"]);
      spawnSync("git", ["-C", root, "config", "core.ignoreCase", "false"]);
      spawnSync("git", ["-C", root, "config", "core.fileMode", "true"]);
      writeFileSync(join(root, "README.md"), "base\n");
      spawnSync("git", ["-C", root, "add", "-A"]);
      spawnSync("git", ["-C", root, "commit", "-qm", "base"]);
      const baseSha = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], {
        encoding: "utf8",
      }).stdout.trim();
      writeFileSync(join(root, "invalid.txt"), Buffer.from([0x66, 0x66, 0xff, 0x0a]));

      assert.throws(() => freezePatchForApproval({
        jobId,
        worktreePath: root,
        branch,
        intent: "octet exact",
        expectedBaseSha: baseSha,
      }), /Sortie Git non UTF-8 refusée/);
      const headAfter = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], {
        encoding: "utf8",
      }).stdout.trim();
      const cachedAfter = spawnSync(
        "git",
        ["-C", root, "diff", "--cached", "--name-only", baseSha],
        { encoding: "utf8" },
      ).stdout;
      const statusAfter = spawnSync(
        "git",
        ["-C", root, "status", "--porcelain=v1"],
        { encoding: "utf8" },
      ).stdout;
      assert.equal(headAfter, baseSha, "aucun commit sans reçu ne doit subsister");
      assert.equal(cachedAfter, "", "l'index doit être revenu exactement à la base");
      assert.match(statusAfter, /\?\? invalid\.txt/, "les octets agent restent récupérables");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuse les drapeaux index qui masquent les octets physiques", () => {
    const root = mkdtempSync(join(tmpdir(), "boby-deploy-index-flags-"));
    const jobId = "index-flags";
    const branch = `feat/job-${jobId}`;
    try {
      spawnSync("git", ["init", "-q", "-b", branch, root]);
      spawnSync("git", ["-C", root, "config", "user.email", "test@boby.local"]);
      spawnSync("git", ["-C", root, "config", "user.name", "boby-test"]);
      spawnSync("git", ["-C", root, "config", "core.ignoreCase", "false"]);
      spawnSync("git", ["-C", root, "config", "core.fileMode", "true"]);
      writeFileSync(join(root, "tracked.txt"), "base\n");
      spawnSync("git", ["-C", root, "add", "-A"]);
      spawnSync("git", ["-C", root, "commit", "-qm", "base"]);
      const baseSha = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], {
        encoding: "utf8",
      }).stdout.trim();
      spawnSync("git", ["-C", root, "update-index", "--assume-unchanged", "tracked.txt"]);
      writeFileSync(join(root, "tracked.txt"), "agent\n");

      assert.throws(() => freezePatchForApproval({
        jobId,
        worktreePath: root,
        branch,
        intent: "octets physiques",
        expectedBaseSha: baseSha,
      }), /assume-unchanged\/skip-worktree/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuse un objet Git régulier placé sous un OID mensonger", () => {
    const root = mkdtempSync(join(tmpdir(), "boby-deploy-object-hash-"));
    const jobId = "wrong-object";
    const branch = `feat/job-${jobId}`;
    try {
      spawnSync("git", ["init", "-q", "-b", branch, root]);
      spawnSync("git", ["-C", root, "config", "user.email", "test@boby.local"]);
      spawnSync("git", ["-C", root, "config", "user.name", "boby-test"]);
      spawnSync("git", ["-C", root, "config", "core.ignoreCase", "false"]);
      spawnSync("git", ["-C", root, "config", "core.fileMode", "true"]);
      writeFileSync(join(root, "tracked.txt"), "visible\n");
      spawnSync("git", ["-C", root, "add", "-A"]);
      spawnSync("git", ["-C", root, "commit", "-qm", "base"]);
      const baseSha = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], {
        encoding: "utf8",
      }).stdout.trim();
      const blobOid = spawnSync("git", ["-C", root, "rev-parse", "HEAD:tracked.txt"], {
        encoding: "utf8",
      }).stdout.trim();
      const forged = Buffer.from("EVIL!!!\n");
      const looseObjectPath = join(root, ".git", "objects", blobOid.slice(0, 2), blobOid.slice(2));
      chmodSync(looseObjectPath, 0o600);
      writeFileSync(
        looseObjectPath,
        deflateSync(Buffer.concat([Buffer.from(`blob ${forged.length}\0`), forged])),
      );

      assert.throws(() => freezePatchForApproval({
        jobId,
        worktreePath: root,
        branch,
        intent: "objet exact",
        expectedBaseSha: baseSha,
      }), /fsck|échoué/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
