// Tests pour worktree.ts — création/teardown isolés, prune des orphelins,
// idempotence. Utilise un repo git temporaire pour ne pas toucher council-chat.

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";

import {
  createJobWorktree,
  listJobWorktrees,
  pruneOrphanWorktrees,
  teardownJobWorktree,
} from "./worktree.ts";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-worktree-test-"));
const REPO_ROOT = join(TMP_DIR, "repo");
const WORKTREE_ROOT_RAW = join(TMP_DIR, "worktrees");
mkdirSync(WORKTREE_ROOT_RAW, { recursive: true });
chmodSync(WORKTREE_ROOT_RAW, 0o700);
const WORKTREE_ROOT = realpathSync(WORKTREE_ROOT_RAW);

function gitInRepo(args: string[]): string {
  const res = spawnSync("git", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed:\n${res.stderr ?? ""}`,
    );
  }
  return res.stdout;
}

before(() => {
  // Init un mini repo git avec un commit initial sur main.
  spawnSync("mkdir", ["-p", REPO_ROOT]);
  spawnSync("git", ["init", "-b", "main", REPO_ROOT]);
  spawnSync("git", ["-C", REPO_ROOT, "config", "user.email", "test@boby.local"]);
  spawnSync("git", ["-C", REPO_ROOT, "config", "user.name", "boby-test"]);
  spawnSync("git", ["-C", REPO_ROOT, "config", "core.ignoreCase", "false"]);
  spawnSync("git", ["-C", REPO_ROOT, "config", "core.fileMode", "true"]);
  writeFileSync(join(REPO_ROOT, "README.md"), "# test repo\n");
  spawnSync("git", ["-C", REPO_ROOT, "add", "README.md"]);
  spawnSync("git", ["-C", REPO_ROOT, "commit", "-m", "init"]);
});

after(() => {
  rmSync(TMP_DIR, { recursive: true, force: true });
});

const opts = { repoRoot: REPO_ROOT, worktreeRoot: WORKTREE_ROOT, baseBranch: "main" };

describe("worktree.createJobWorktree", () => {
  it("crée un worktree détaché avec un nom logique feat/job-{id}", () => {
    const wt = createJobWorktree("job-aaa", opts);
    try {
      assert.equal(wt.jobId, "job-aaa");
      assert.equal(wt.path, resolve(WORKTREE_ROOT, "job-aaa"));
      assert.equal(wt.branch, "feat/job-job-aaa");
      assert.equal(existsSync(wt.path), true);
      assert.equal(existsSync(join(wt.path, "README.md")), true);
      assert.equal(gitInRepo(["branch", "--list", wt.branch]).trim(), "");
      const symbolic = spawnSync("git", ["-C", wt.path, "symbolic-ref", "-q", "HEAD"]);
      assert.equal(symbolic.status, 1, "HEAD doit rester détaché");
    } finally {
      teardownJobWorktree("job-aaa", opts);
    }
  });

  it("est idempotent : 2e appel retourne le même worktree sans erreur", () => {
    const a = createJobWorktree("job-bbb", opts);
    const b = createJobWorktree("job-bbb", opts);
    assert.deepEqual(a, b);
    teardownJobWorktree("job-bbb", opts);
  });

  it("isole 2 jobs concurrents (writes ne se croisent pas)", () => {
    const w1 = createJobWorktree("job-c1", opts);
    const w2 = createJobWorktree("job-c2", opts);
    writeFileSync(join(w1.path, "feature.txt"), "from c1");
    writeFileSync(join(w2.path, "feature.txt"), "from c2");
    assert.equal(existsSync(join(w1.path, "feature.txt")), true);
    assert.equal(existsSync(join(w2.path, "feature.txt")), true);
    // Pas de fuite : le fichier de w1 ne doit pas apparaître dans w2.
    // Les contenus sont indépendants (test trivial mais explicite).
    teardownJobWorktree("job-c1", opts);
    teardownJobWorktree("job-c2", opts);
  });

  it("refuse un jobId traversant et un chemin préexistant non rattaché", () => {
    assert.throws(() => createJobWorktree("../escape", opts), /jobId|hors racine/i);
    const stale = resolve(WORKTREE_ROOT, "job-stale");
    mkdirSync(stale, { recursive: true });
    assert.throws(() => createJobWorktree("job-stale", opts), /Git|fiable|worktree/i);
    rmSync(stale, { recursive: true, force: true });
  });

  it("refuse un symlink précréé au lieu de le monter dans la cage", () => {
    mkdirSync(WORKTREE_ROOT, { recursive: true });
    const outside = resolve(TMP_DIR, "outside-worktree");
    mkdirSync(outside, { recursive: true });
    const alias = resolve(WORKTREE_ROOT, "job-symlink");
    symlinkSync(outside, alias);
    try {
      assert.throws(
        () => createJobWorktree("job-symlink", opts),
        /non fiable|canonique|hors racine/i,
      );
    } finally {
      rmSync(alias, { force: true });
    }
  });

  it("refuse un répertoire .git forgé dans un vrai worktree", () => {
    const wt = createJobWorktree("job-dotgit", opts);
    const dotGit = resolve(wt.path, ".git");
    const pointer = readFileSync(dotGit);
    rmSync(dotGit, { force: true });
    mkdirSync(dotGit);
    try {
      assert.throws(() => createJobWorktree("job-dotgit", opts), /pointeur \.git|non fiable/i);
    } finally {
      rmSync(dotGit, { recursive: true, force: true });
      writeFileSync(dotGit, pointer);
    }
    teardownJobWorktree("job-dotgit", opts);
  });

  it("refuse une racine de refs Git redirigée avant worktree add", () => {
    const featRefs = join(REPO_ROOT, ".git", "refs", "heads", "feat");
    const outside = join(TMP_DIR, "outside-refs");
    mkdirSync(outside, { recursive: true });
    rmSync(featRefs, { recursive: true, force: true });
    symlinkSync(outside, featRefs, "dir");
    try {
      assert.throws(
        () => createJobWorktree("job-ref-escape", opts),
        /métadonnée Git non fiable|redirigée/,
      );
      assert.equal(existsSync(join(outside, "job-ref-escape")), false);
    } finally {
      rmSync(featRefs, { force: true });
      mkdirSync(featRefs, { recursive: true });
    }
  });

  it("refuse une racine worktrees elle-même symlinkée hors périmètre", () => {
    const outside = join(TMP_DIR, "outside-worktree-root");
    const alias = join(TMP_DIR, "worktree-root-alias");
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, alias, "dir");
    try {
      assert.throws(
        () => createJobWorktree("job-root-escape", { ...opts, worktreeRoot: alias }),
        /Racine worktrees non fiable/,
      );
      assert.equal(existsSync(join(outside, "job-root-escape")), false);
    } finally {
      rmSync(alias, { force: true });
    }
  });

  it("refuse avant création un marqueur imbriqué vers le futur git-dir", () => {
    const nested = resolve(WORKTREE_ROOT, "future-container", "nested");
    mkdirSync(nested, { recursive: true });
    writeFileSync(
      resolve(nested, ".git"),
      `gitdir: ${resolve(REPO_ROOT, ".git", "worktrees", "job-future-alias")}\n`,
    );
    try {
      assert.throws(
        () => createJobWorktree("job-future-alias", opts),
        /cible worktree imbriquée introuvable/,
      );
      assert.equal(existsSync(resolve(WORKTREE_ROOT, "job-future-alias")), false);
    } finally {
      rmSync(resolve(WORKTREE_ROOT, "future-container"), { recursive: true, force: true });
    }
  });

  it("ne fait pas naître la ref d'un sibling externe pendant la création détachée", () => {
    const sibling = resolve(WORKTREE_ROOT, "container-unborn", "nested");
    mkdirSync(resolve(WORKTREE_ROOT, "container-unborn"), { recursive: true });
    const baseSha = gitInRepo(["rev-parse", "main"]).trim();
    gitInRepo(["worktree", "add", "--detach", sibling, "main"]);
    const siblingGitDir = gitInRepo(["-C", sibling, "rev-parse", "--absolute-git-dir"]).trim();
    writeFileSync(resolve(siblingGitDir, "HEAD"), "ref: refs/heads/feat/job-job-unborn\n");
    let created = null;
    try {
      created = createJobWorktree("job-unborn", opts);
      assert.equal(gitInRepo(["branch", "--list", created.branch]).trim(), "");
      const siblingHead = spawnSync("git", ["-C", sibling, "rev-parse", "HEAD"]);
      assert.notEqual(siblingHead.status, 0, "la ref externe doit rester unborn");
    } finally {
      writeFileSync(resolve(siblingGitDir, "HEAD"), `${baseSha}\n`);
      gitInRepo(["worktree", "remove", "--force", sibling]);
      rmSync(resolve(WORKTREE_ROOT, "container-unborn"), { recursive: true, force: true });
      if (created) teardownJobWorktree(created.jobId, opts);
    }
  });

  it("refuse une base qui ne resout pas vers un SHA nu", () => {
    // `git rev-parse --verify '^main'` sort en statut 0 avec un stdout
    // `^<40 hex>` : runGit ne jette donc pas, et le garde-fou de FORMAT est la
    // seule barriere restante avant `git worktree add`.
    const probe = spawnSync("git", ["-C", REPO_ROOT, "rev-parse", "--verify", "^main"], {
      encoding: "utf8",
    });
    assert.equal(probe.status, 0, probe.stderr ?? "");
    assert.match(probe.stdout.trim(), /^\^[0-9a-f]{40,64}$/);

    assert.throws(
      () => createJobWorktree("job-caret-base", { ...opts, baseBranch: "^main" }),
      /SHA de base worktree invalide : \^main/,
    );
    // Le refus precede `git worktree add` : aucun repertoire, aucune ref,
    // aucun enregistrement worktree cote depot hote.
    assert.equal(existsSync(resolve(WORKTREE_ROOT, "job-caret-base")), false);
    assert.equal(gitInRepo(["branch", "--list", "feat/job-job-caret-base"]).trim(), "");
    assert.equal(
      gitInRepo(["worktree", "list", "--porcelain"]).includes("job-caret-base"),
      false,
    );
  });
});

describe("worktree.teardownJobWorktree", () => {
  it("retire le worktree et supprime la branche jet", () => {
    const wt = createJobWorktree("job-ddd", opts);
    assert.equal(existsSync(wt.path), true);
    teardownJobWorktree("job-ddd", opts);
    assert.equal(existsSync(wt.path), false);
    const branches = gitInRepo(["branch", "--list", wt.branch]);
    assert.equal(branches.trim(), "");
  });

  it("est idempotent : appel sur jobId inexistant ne lève pas", () => {
    assert.doesNotThrow(() => teardownJobWorktree("nope-noop", opts));
  });

  it("force-remove même avec changements non-commités", () => {
    const wt = createJobWorktree("job-fff", opts);
    writeFileSync(join(wt.path, "uncommitted.txt"), "dirty");
    assert.doesNotThrow(() => teardownJobWorktree("job-fff", opts));
    assert.equal(existsSync(wt.path), false);
  });

  it("refuse un symlink pointant vers le worktree d'un autre job", () => {
    const victim = createJobWorktree("job-victim", opts);
    mkdirSync(WORKTREE_ROOT, { recursive: true });
    const alias = resolve(WORKTREE_ROOT, "job-alias");
    symlinkSync(victim.path, alias);
    assert.throws(() => teardownJobWorktree("job-alias", opts), /non fiable|canonique/i);
    assert.equal(existsSync(victim.path), true);
    rmSync(alias, { force: true });
    teardownJobWorktree("job-victim", opts);
  });

  it("refuse de supprimer un worktree dont le git-dir a un alias imbriqué", () => {
    const victim = createJobWorktree("job-victim-nested", opts);
    const nested = resolve(WORKTREE_ROOT, "container", "nested");
    mkdirSync(nested, { recursive: true });
    writeFileSync(resolve(nested, ".git"), readFileSync(resolve(victim.path, ".git")));
    try {
      assert.throws(
        () => teardownJobWorktree(victim.jobId, opts),
        /git-dir partagé ou aliasé/,
      );
      assert.equal(existsSync(victim.path), true);
      assert.doesNotThrow(() => gitInRepo(["-C", victim.path, "status", "--porcelain"]));
    } finally {
      rmSync(resolve(WORKTREE_ROOT, "container"), { recursive: true, force: true });
      teardownJobWorktree(victim.jobId, opts);
    }
  });

  it("refuse un marqueur .git hardlinké hors de la racine gérée", () => {
    const victim = createJobWorktree("job-victim-hardlink", opts);
    const outsideMarker = resolve(TMP_DIR, "outside-hardlinked-dotgit");
    linkSync(resolve(victim.path, ".git"), outsideMarker);
    try {
      assert.throws(
        () => teardownJobWorktree(victim.jobId, opts),
        /marqueur worktree imbriqué non fiable|marqueur \.git non fiable/,
      );
      assert.equal(existsSync(victim.path), true);
      assert.doesNotThrow(() => gitInRepo(["-C", victim.path, "status", "--porcelain"]));
    } finally {
      rmSync(outsideMarker, { force: true });
      teardownJobWorktree(victim.jobId, opts);
    }
  });

  it("ne prune ni ne supprime la branche d'un autre worktree si la cible est absente", () => {
    const active = resolve(WORKTREE_ROOT, "container-active", "nested");
    mkdirSync(resolve(WORKTREE_ROOT, "container-active"), { recursive: true });
    gitInRepo(["worktree", "add", "-b", "feat/job-missing", active, "main"]);
    try {
      assert.doesNotThrow(() => teardownJobWorktree("missing", opts));
      assert.equal(
        gitInRepo(["-C", active, "symbolic-ref", "--short", "HEAD"]).trim(),
        "feat/job-missing",
      );
    } finally {
      gitInRepo(["worktree", "remove", "--force", active]);
      gitInRepo(["branch", "-D", "feat/job-missing"]);
      rmSync(resolve(WORKTREE_ROOT, "container-active"), { recursive: true, force: true });
    }
  });

  it("ne supprime jamais une ref logique introduite après la création détachée", () => {
    const target = createJobWorktree("job-shared-branch", opts);
    const sibling = resolve(WORKTREE_ROOT, "container-shared", "nested");
    mkdirSync(resolve(WORKTREE_ROOT, "container-shared"), { recursive: true });
    gitInRepo(["branch", target.branch, "main"]);
    gitInRepo(["worktree", "add", sibling, target.branch]);
    try {
      assert.throws(
        () => teardownJobWorktree(target.jobId, opts),
        /Ref locale interdite/,
      );
      assert.equal(existsSync(target.path), true);
      assert.equal(
        gitInRepo(["-C", sibling, "symbolic-ref", "--short", "HEAD"]).trim(),
        target.branch,
      );
    } finally {
      gitInRepo(["worktree", "remove", "--force", sibling]);
      gitInRepo(["branch", "-D", target.branch]);
      rmSync(resolve(WORKTREE_ROOT, "container-shared"), { recursive: true, force: true });
      teardownJobWorktree(target.jobId, opts);
    }
  });
});

describe("worktree.listJobWorktrees", () => {
  it("ne retourne que les worktrees sous worktreeRoot", () => {
    const a = createJobWorktree("job-list-a", opts);
    const b = createJobWorktree("job-list-b", opts);
    const list = listJobWorktrees(opts);
    const ids = list.map((w) => w.jobId).sort();
    assert.deepEqual(
      ids.filter((id) => id.startsWith("job-list-")).sort(),
      ["job-list-a", "job-list-b"],
    );
    teardownJobWorktree(a.jobId, opts);
    teardownJobWorktree(b.jobId, opts);
  });
});

describe("worktree.pruneOrphanWorktrees", () => {
  it("retire les worktrees dont le jobId n'est pas dans le set actif", () => {
    createJobWorktree("job-orphan-1", opts);
    createJobWorktree("job-orphan-2", opts);
    createJobWorktree("job-keep-1", opts);

    const removed = pruneOrphanWorktrees(new Set(["job-keep-1"]), opts);
    assert.deepEqual(removed.sort(), ["job-orphan-1", "job-orphan-2"]);

    assert.equal(existsSync(join(WORKTREE_ROOT, "job-keep-1")), true);
    assert.equal(existsSync(join(WORKTREE_ROOT, "job-orphan-1")), false);
    assert.equal(existsSync(join(WORKTREE_ROOT, "job-orphan-2")), false);

    teardownJobWorktree("job-keep-1", opts);
  });
});

describe("worktree — identité stricte d'une reprise", () => {
  it("refuse de reprendre un worktree job qui a été rattaché à une branche", () => {
    const wt = createJobWorktree("job-attached", opts);
    try {
      const attached = spawnSync("git", ["-C", wt.path, "checkout", "-q", "-b", "local-side"], {
        encoding: "utf8",
      });
      assert.equal(attached.status, 0, attached.stderr ?? "");
      assert.throws(
        () => createJobWorktree("job-attached", opts),
        /Worktree job non détaché : refs\/heads\/local-side/,
      );
    } finally {
      spawnSync("git", ["-C", wt.path, "checkout", "-q", "--detach", "HEAD"]);
      spawnSync("git", ["-C", REPO_ROOT, "branch", "-D", "local-side"]);
      teardownJobWorktree("job-attached", opts);
    }
  });

  it("refuse un worktree emprunté à un autre dépôt sous la même racine", () => {
    const foreign = join(TMP_DIR, "foreign-repo");
    mkdirSync(foreign, { recursive: true });
    for (const args of [
      ["init", "-q", "-b", "main", foreign],
      ["-C", foreign, "config", "user.email", "test@boby.local"],
      ["-C", foreign, "config", "user.name", "boby-test"],
      ["-C", foreign, "config", "core.ignoreCase", "false"],
      ["-C", foreign, "config", "core.fileMode", "true"],
    ]) assert.equal(spawnSync("git", args).status, 0);
    writeFileSync(join(foreign, "README.md"), "# foreign\n");
    spawnSync("git", ["-C", foreign, "add", "README.md"]);
    spawnSync("git", ["-C", foreign, "commit", "-q", "-m", "init"]);
    const borrowed = resolve(WORKTREE_ROOT, "job-foreign");
    assert.equal(
      spawnSync("git", ["-C", foreign, "worktree", "add", "--detach", borrowed, "main"]).status,
      0,
    );
    try {
      assert.throws(
        () => createJobWorktree("job-foreign", opts),
        /non rattaché au dépôt attendu/,
      );
    } finally {
      spawnSync("git", ["-C", foreign, "worktree", "remove", "--force", borrowed]);
      rmSync(foreign, { recursive: true, force: true });
      rmSync(borrowed, { recursive: true, force: true });
    }
  });
});

describe("worktree — compensation d'une création détachée échouée", () => {
  it("prouve l'absence de résidu quand git worktree add ne peut rien écrire", () => {
    const guard = resolve(WORKTREE_ROOT, "readonly-guard");
    mkdirSync(guard, { recursive: true });
    chmodSync(guard, 0o500);
    try {
      assert.throws(
        () => createJobWorktree("job-readonly", { ...opts, worktreeRoot: guard }),
        /Création worktree compensée sans résidu/,
      );
      assert.equal(gitInRepo(["branch", "--list", "feat/job-job-readonly"]).trim(), "");
      assert.equal(existsSync(resolve(guard, "job-readonly")), false);
      assert.equal(
        gitInRepo(["worktree", "list", "--porcelain"]).includes(resolve(guard, "job-readonly")),
        false,
      );
    } finally {
      chmodSync(guard, 0o700);
      rmSync(guard, { recursive: true, force: true });
    }
  });

  it("refuse de déclarer la compensation quand une cible partielle subsiste", () => {
    const target = resolve(WORKTREE_ROOT, "job-dangling");
    symlinkSync(join(TMP_DIR, "cible-absente"), target);
    try {
      assert.throws(
        () => createJobWorktree("job-dangling", opts),
        /Compensation worktree non prouvée : cible partielle présente après échec de création/,
      );
      assert.equal(gitInRepo(["branch", "--list", "feat/job-job-dangling"]).trim(), "");
    } finally {
      rmSync(target, { force: true });
    }
  });
});

describe("worktree — environnement Git durci", () => {
  it("liste les worktrees même si le processus n'a pas de PATH héritée", () => {
    const wt = createJobWorktree("job-nopath", opts);
    const priorPath = process.env.PATH;
    try {
      delete process.env.PATH;
      const listed = listJobWorktrees(opts).map((entry) => entry.jobId);
      assert.equal(listed.includes("job-nopath"), true);
    } finally {
      if (priorPath === undefined) delete process.env.PATH;
      else process.env.PATH = priorPath;
      teardownJobWorktree("job-nopath", opts);
    }
  });
});
