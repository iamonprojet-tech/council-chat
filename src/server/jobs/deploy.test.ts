// Tests pour deploy.ts.
//
// readJobDiff : on crée un worktree git temporaire avec modifs + un
// fichier untracked, on appelle readJobDiff, on vérifie qu'on retrouve
// les deux dans le diff.
//
// pushAndOpenPR : non testé en unit (touche gh CLI + remote). Validé
// en E2E live via Telegram.

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { readJobDiff } from "./deploy.ts";

const TMP = mkdtempSync(join(tmpdir(), "boby-deploy-test-"));
const WORKTREE = join(TMP, "wt");

before(() => {
  spawnSync("mkdir", ["-p", WORKTREE]);
  spawnSync("git", ["init", "-b", "main", WORKTREE]);
  spawnSync("git", ["-C", WORKTREE, "config", "user.email", "test@boby.local"]);
  spawnSync("git", ["-C", WORKTREE, "config", "user.name", "boby-test"]);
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
