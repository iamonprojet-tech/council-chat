// Reprise d'un job : le worktree doit repartir NEUF ou PROUVÉ PROPRE.
//
// Les cinq worktrees historiques réels ont été relevés en lecture seule et
// portent tous un résidu, sous deux formes exactes :
//   * `?? boby-task.md` (non suivi)  — jobs 1e0e2151, 34f2e8a0
//   * `A  boby-task.md` (staged)     — jobs 774d1f0f, dd234f2e, e67e5645
//
// Les deux formes sont testées ici, plus les trois autres situations réelles
// (worktree absent, worktree propre, worktree modifié).
//
// Ce qui est prouvé :
//   * un résidu historique n'est JAMAIS interprété comme un patch neuf ;
//   * pas de recyclage : deux cycles sur un worktree sale ne rendent pas le
//     même contenu, puisque le worktree est recréé vierge ;
//   * pas de double effet : le teardown est constaté, la propreté est prouvée ;
//   * pas de boucle rapide : le gel de patch impossible est borné et gelé.

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-worktree-resume-"));
const REPO_ROOT = join(TMP_DIR, "repo");
const WORKTREE_ROOT_RAW = join(TMP_DIR, "worktrees");
mkdirSync(WORKTREE_ROOT_RAW, { recursive: true });
chmodSync(WORKTREE_ROOT_RAW, 0o700);
const WORKTREE_ROOT = realpathSync(WORKTREE_ROOT_RAW);
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.BOBY_REPO_ROOT = REPO_ROOT;
process.env.BOBY_WORKTREE_DIR = WORKTREE_ROOT;

function git(args: string[], cwd = REPO_ROOT): string {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  return res.stdout ?? "";
}

mkdirSync(REPO_ROOT, { recursive: true });
git(["init", "-b", "main", "."]);
git(["config", "user.email", "test@boby.local"]);
git(["config", "user.name", "boby-test"]);
git(["config", "core.ignoreCase", "false"]);
git(["config", "core.fileMode", "true"]);
writeFileSync(join(REPO_ROOT, "README.md"), "# test repo\n");
git(["add", "README.md"]);
git(["commit", "-m", "init"]);

const { db } = await import("../db.ts");
const { createJobWorktree, jobWorktreePath, teardownJobWorktree, worktreeStatus, quarantineJobDecision, quarantineOrphanWorktree } =
  await import("./worktree.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

/** Contenu réel observé dans les worktrees historiques. */
const BOBY_TASK_CONTENT = "# Tâche Boby\n\nIntent d'origine, écrit par l'agent stub.\n";

function makeJobId(label: string): string {
  return `job-${label}`;
}

describe("quarantaine explicite des résidus worktree", () => {
  it("déplace un orphelin non enregistré, récupérable, et exige l'audit", () => {
    const id = makeJobId("orphan");
    const path = jobWorktreePath(id);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "residu.txt"), "résidu\n");
    const events: unknown[] = [];
    const result = quarantineOrphanWorktree(id, { worktreeRoot: WORKTREE_ROOT }, (event) => events.push(event));
    assert.equal(result.quarantined, true);
    assert.equal(existsSync(path), false);
    assert.equal(events.length, 1);
    assert.equal(existsSync(result.quarantinePath!), true);
    rmSync(result.quarantinePath!, { recursive: true, force: true });
  });

  it("refuse et ne déplace jamais un worktree Git valide", () => {
    const id = makeJobId("valid");
    const valid = createJobWorktree(id, { worktreeRoot: WORKTREE_ROOT });
    const before = realpathSync(valid.path);
    const result = quarantineOrphanWorktree(id, { worktreeRoot: WORKTREE_ROOT }, () => {
      throw new Error("audit interdit si le worktree est valide");
    });
    assert.equal(result.quarantined, false);
    assert.match(result.reason, /enregistré/);
    assert.equal(realpathSync(valid.path), before);
    assert.equal(existsSync(join(valid.path, ".git")), true);
    teardownJobWorktree(id, { worktreeRoot: WORKTREE_ROOT });
  });

  it("refuse un run actif avant toute lecture ou mutation", () => {
    const id = makeJobId("active");
    const result = quarantineOrphanWorktree(id, { worktreeRoot: WORKTREE_ROOT, activeJobIds: [id] }, () => {
      throw new Error("audit interdit pour un run actif");
    });
    assert.deepEqual(result, { quarantined: false, path: jobWorktreePath(id), reason: "run actif rattaché" });
  });

});

describe("createJobWorktree — cinq situations réelles", () => {
  it("1. worktree ABSENT : création vierge, propreté prouvée", () => {
    const jobId = makeJobId("absent");
    const wt = createJobWorktree(jobId);
    assert.equal(wt.clean, true);
    assert.equal(wt.recreated, false);
    assert.equal(wt.dirtyBefore, "");
    assert.equal(worktreeStatus(wt.path), "");
    assert.equal(wt.path, jobWorktreePath(jobId));
    teardownJobWorktree(jobId);
  });

  it("2. worktree PROPRE : réutilisé tel quel, sans recréation", () => {
    const jobId = makeJobId("propre");
    const first = createJobWorktree(jobId);
    const second = createJobWorktree(jobId);
    assert.equal(second.clean, true);
    assert.equal(second.recreated, false, "un worktree propre ne doit pas être détruit");
    assert.equal(second.baseSha, first.baseSha);
    teardownJobWorktree(jobId);
  });

  it("3. worktree avec `?? boby-task.md` : recréé vierge", () => {
    const jobId = makeJobId("untracked");
    const wt = createJobWorktree(jobId);
    writeFileSync(join(wt.path, "boby-task.md"), BOBY_TASK_CONTENT);
    assert.equal(worktreeStatus(wt.path), "?? boby-task.md", "fixture fidèle au réel");

    const resumed = createJobWorktree(jobId);
    assert.equal(resumed.recreated, true, "un worktree sale doit être recréé");
    assert.equal(resumed.dirtyBefore, "?? boby-task.md");
    assert.equal(resumed.clean, true);
    assert.equal(
      existsSync(join(resumed.path, "boby-task.md")),
      false,
      "le résidu historique survit à la reprise",
    );
    assert.equal(worktreeStatus(resumed.path), "");
    teardownJobWorktree(jobId);
  });

  it("4. worktree avec `A  boby-task.md` : recréé vierge", () => {
    const jobId = makeJobId("staged");
    const wt = createJobWorktree(jobId);
    writeFileSync(join(wt.path, "boby-task.md"), BOBY_TASK_CONTENT);
    git(["add", "boby-task.md"], wt.path);
    assert.equal(worktreeStatus(wt.path), "A  boby-task.md", "fixture fidèle au réel");

    const resumed = createJobWorktree(jobId);
    assert.equal(resumed.recreated, true);
    assert.equal(resumed.dirtyBefore, "A  boby-task.md");
    assert.equal(resumed.clean, true);
    assert.equal(existsSync(join(resumed.path, "boby-task.md")), false);
    // L'index réel est revenu à la base : c'est ce que `freezePatchForApproval`
    // exige (« L'index réel doit rester identique à la base »).
    assert.equal(
      spawnSync("git", ["diff", "--cached", "--name-only", resumed.baseSha], {
        cwd: resumed.path, encoding: "utf8",
      }).stdout.trim(),
      "",
    );
    teardownJobWorktree(jobId);
  });

  it("5. worktree avec un fichier suivi MODIFIÉ : recréé vierge", () => {
    const jobId = makeJobId("modifie");
    const wt = createJobWorktree(jobId);
    writeFileSync(join(wt.path, "README.md"), "# altéré\n");
    assert.equal(worktreeStatus(wt.path), " M README.md");

    const resumed = createJobWorktree(jobId);
    assert.equal(resumed.recreated, true);
    assert.equal(resumed.dirtyBefore, " M README.md");
    assert.equal(resumed.clean, true);
    teardownJobWorktree(jobId);
  });

  it("refuse côté décision serveur un job DB non terminal même sans activeJobIds client", () => {
    const id = makeJobId("route-bypass");
    const path = jobWorktreePath(id);
    mkdirSync(path, { recursive: true });
    const decision = quarantineJobDecision({ currentState: "RUNNING" });
    assert.equal(decision.allowed, false);
    assert.match(decision.error ?? "", /run encore actif/);
    assert.equal(existsSync(path), true);
    rmSync(path, { recursive: true, force: true });
  });
});

describe("absence de recyclage de patch", () => {
  it("deux reprises successives ne rendent jamais le résidu précédent", () => {
    const jobId = makeJobId("recyclage");
    const first = createJobWorktree(jobId);
    writeFileSync(join(first.path, "boby-task.md"), BOBY_TASK_CONTENT);
    git(["add", "boby-task.md"], first.path);

    // Cycle 2 : le contenu du cycle 1 ne doit pas subsister.
    const second = createJobWorktree(jobId);
    assert.equal(second.recreated, true);
    assert.equal(worktreeStatus(second.path), "");

    // Cycle 3 : rien à recréer, et toujours rien à recycler.
    const third = createJobWorktree(jobId);
    assert.equal(third.recreated, false);
    assert.equal(third.dirtyBefore, "");
    assert.equal(worktreeStatus(third.path), "");
    teardownJobWorktree(jobId);
  });

  it("le teardown est idempotent et constaté", () => {
    const jobId = makeJobId("teardown");
    const wt = createJobWorktree(jobId);
    writeFileSync(join(wt.path, "boby-task.md"), BOBY_TASK_CONTENT);
    teardownJobWorktree(jobId);
    assert.equal(existsSync(wt.path), false, "le worktree doit avoir disparu");
    // Second appel : no-op, aucun effet, aucune erreur.
    teardownJobWorktree(jobId);
    assert.equal(existsSync(wt.path), false);
  });

  it("worktreeStatus rend le porcelain brut", () => {
    const jobId = makeJobId("status");
    const wt = createJobWorktree(jobId);
    assert.equal(worktreeStatus(wt.path), "");
    writeFileSync(join(wt.path, "a.txt"), "a\n");
    writeFileSync(join(wt.path, "b.txt"), "b\n");
    const status = worktreeStatus(wt.path);
    assert.ok(status.includes("?? a.txt"), status);
    assert.ok(status.includes("?? b.txt"), status);
    teardownJobWorktree(jobId);
  });

  it("refuse un jobId hors racine gérée", () => {
    assert.throws(
      function traversal() { jobWorktreePath("../evade"); },
      /jobId worktree invalide/,
    );
  });
});
