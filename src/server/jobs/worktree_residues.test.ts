// Chemins d'échec de worktree.ts non couverts par worktree.test.ts :
// compensation refusée quand un enregistrement Git fantôme subsiste, et
// remontée d'une erreur d'inspection autre qu'ENOENT au lieu de l'assimiler
// à une absence.
// Tout se passe dans un dépôt git jetable : ni council-chat ni Docker.

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";

import { createJobWorktree } from "./worktree.ts";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-worktree-residue-"));
const REPO_ROOT = join(TMP_DIR, "repo");
const WORKTREE_ROOT_RAW = join(TMP_DIR, "worktrees");
mkdirSync(WORKTREE_ROOT_RAW, { recursive: true });
chmodSync(WORKTREE_ROOT_RAW, 0o700);
const WORKTREE_ROOT = realpathSync(WORKTREE_ROOT_RAW);

function gitInRepo(args: string[]): string {
  const res = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed:\n${res.stderr ?? ""}`);
  }
  return res.stdout;
}

before(() => {
  mkdirSync(REPO_ROOT, { recursive: true });
  spawnSync("git", ["init", "-q", "-b", "main", REPO_ROOT]);
  for (const [key, value] of [
    ["user.email", "test@boby.local"],
    ["user.name", "boby-test"],
    ["core.ignoreCase", "false"],
    ["core.fileMode", "true"],
  ]) {
    spawnSync("git", ["-C", REPO_ROOT, "config", key!, value!]);
  }
  writeFileSync(join(REPO_ROOT, "README.md"), "# residue repo\n");
  spawnSync("git", ["-C", REPO_ROOT, "add", "README.md"]);
  spawnSync("git", ["-C", REPO_ROOT, "commit", "-q", "-m", "init"]);
});

after(() => {
  rmSync(TMP_DIR, { recursive: true, force: true });
});

const opts = { repoRoot: REPO_ROOT, worktreeRoot: WORKTREE_ROOT, baseBranch: "main" };

describe("worktree — compensation d'une création détachée échouée (résidus)", () => {
  it("refuse la compensation quand le worktree reste enregistré sans répertoire", () => {
    const ghost = createJobWorktree("job-ghost", opts);
    // Le répertoire disparaît (crash disque, nettoyage manuel) mais Git garde
    // l'enregistrement : `worktree add` refusera alors de recréer la cible.
    rmSync(ghost.path, { recursive: true, force: true });
    assert.equal(existsSync(ghost.path), false);
    assert.equal(
      gitInRepo(["worktree", "list", "--porcelain"]).includes(`worktree ${ghost.path}`),
      true,
    );
    try {
      assert.throws(
        () => createJobWorktree("job-ghost", opts),
        /Compensation worktree non prouvée : worktree partiel encore enregistré après échec/,
      );
      // Aucune ref logique n'a été inventée au passage.
      assert.equal(gitInRepo(["branch", "--list", "feat/job-job-ghost"]).trim(), "");
    } finally {
      gitInRepo(["worktree", "prune"]);
    }
  });

  it("remonte une erreur d'inspection autre qu'ENOENT au lieu de la lire comme absence", () => {
    // Racine lisible mais non traversable : lstat de la cible renvoie EACCES.
    const guard = resolve(WORKTREE_ROOT, "noexec-guard");
    mkdirSync(guard, { recursive: true });
    chmodSync(guard, 0o600);
    try {
      assert.throws(
        () => createJobWorktree("job-noexec", { ...opts, worktreeRoot: guard }),
        /Compensation worktree non prouvée : EACCES/,
      );
      assert.equal(gitInRepo(["branch", "--list", "feat/job-job-noexec"]).trim(), "");
      assert.equal(
        gitInRepo(["worktree", "list", "--porcelain"]).includes(resolve(guard, "job-noexec")),
        false,
      );
    } finally {
      chmodSync(guard, 0o700);
      rmSync(guard, { recursive: true, force: true });
    }
  });
});
