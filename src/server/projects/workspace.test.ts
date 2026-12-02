// Tests unitaires : slug validation, slugify, collision suffix, path traversal,
// ensureRepoExists (git init idempotent).

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

// Override la racine workspace AVANT d'importer le module (la const est
// résolue au module load).
const TMP_PROJECTS = mkdtempSync(join(tmpdir(), "boby-projects-test-"));
process.env.BOBY_PROJECTS_ROOT = TMP_PROJECTS;
process.env.BOBY_DB_PATH = join(TMP_PROJECTS, "test.sqlite");

const {
  PROJECTS_ROOT,
  SLUG_REGEX,
  SlugError,
  PathTraversalError,
  validateSlug,
  slugify,
  nextAvailableSlug,
  projectDirFor,
  repoPathFor,
  assertUnderProjectsRoot,
  ensureRepoExists,
  getRepoHead,
  getRepoDiff,
} = await import("./workspace.ts");

const { db, createProject } = await import("../db.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_PROJECTS, { recursive: true, force: true });
});

beforeEach(() => {
  db.prepare("DELETE FROM patch_proposals").run();
  db.prepare("DELETE FROM projects").run();
});

describe("PROJECTS_ROOT override", () => {
  it("respecte BOBY_PROJECTS_ROOT", () => {
    assert.equal(PROJECTS_ROOT, TMP_PROJECTS);
  });
});

describe("SLUG_REGEX + validateSlug", () => {
  const valid = ["a", "a1", "ab", "boby", "my-project", "x-y-z", "p1-p2-p3", "a".repeat(63)];
  const invalid = [
    "",                                  // vide
    "A",                                 // uppercase
    "Foo",                               // mixed case
    "-foo",                              // leading hyphen
    "foo-",                              // trailing hyphen
    "foo bar",                           // espace
    "foo/bar",                           // slash
    "foo.bar",                           // point
    "foo..bar",                          // double point
    "foo:bar",                           // colon
    "../etc/passwd",                     // path traversal classique
    "foo/../etc",                        // traversal
    "a".repeat(64),                      // trop long
    "é",                                 // non-ASCII
    "_foo",                              // underscore
  ];

  for (const s of valid) {
    it(`accepte "${s.length > 20 ? s.slice(0, 20) + '…' : s}"`, () => {
      assert.doesNotThrow(() => validateSlug(s));
      assert.ok(SLUG_REGEX.test(s));
    });
  }
  for (const s of invalid) {
    it(`rejette "${s}"`, () => {
      assert.throws(() => validateSlug(s), (err: unknown) => err instanceof SlugError);
    });
  }
});

describe("slugify", () => {
  it("génère un slug minimal valide depuis un nom normal", () => {
    assert.equal(slugify("Mon Projet"), "mon-projet");
  });

  it("strip diacritiques", () => {
    assert.equal(slugify("Café Génial"), "cafe-genial");
  });

  it("collapse multiples séparateurs", () => {
    assert.equal(slugify("foo  --  bar"), "foo-bar");
  });

  it("strip leading/trailing hyphens", () => {
    assert.equal(slugify("---foo---"), "foo");
  });

  it("fallback 'project' si vide", () => {
    assert.equal(slugify("!!!"), "project");
    assert.equal(slugify(""), "project");
  });

  it("respecte 63 chars max", () => {
    const long = "x".repeat(200);
    const s = slugify(long);
    assert.ok(s.length <= 63);
  });

  it("le résultat passe validateSlug", () => {
    for (const name of ["Foo", "Bar  Baz", "Café !!!", "a".repeat(100)]) {
      const s = slugify(name);
      assert.doesNotThrow(() => validateSlug(s), `slugify("${name}") = "${s}" doit être valide`);
    }
  });
});

describe("nextAvailableSlug", () => {
  it("renvoie base si libre", () => {
    assert.equal(nextAvailableSlug("free-slug"), "free-slug");
  });

  it("suffixe -2 si base prise", () => {
    createProject("Foo", null, undefined, "foo", null);
    assert.equal(nextAvailableSlug("foo"), "foo-2");
  });

  it("monte -3, -4 si plusieurs collisions", () => {
    createProject("F1", null, undefined, "foo", null);
    createProject("F2", null, undefined, "foo-2", null);
    createProject("F3", null, undefined, "foo-3", null);
    assert.equal(nextAvailableSlug("foo"), "foo-4");
  });

  it("garde un slug valide quand la troncature finit sur un séparateur", () => {
    const stem = "a".repeat(62);
    assert.equal(slugify(stem + " autre"), stem);
  });

  it("réserve la longueur des suffixes, y compris au passage de 9 à 10", () => {
    const stem = "a".repeat(60) + "-bc";
    createProject("Initial", null, undefined, stem, null);
    for (let i = 2; i <= 10; i++) {
      const slug = nextAvailableSlug(stem);
      assert.doesNotThrow(() => validateSlug(slug));
      assert.equal(slug, "a".repeat(60) + "-" + i);
      createProject("Copie " + i, null, undefined, slug, null);
    }
  });

  it("rejette base invalide", () => {
    assert.throws(() => nextAvailableSlug("Foo"), (err: unknown) => err instanceof SlugError);
  });
});

describe("projectDirFor + repoPathFor", () => {
  it("retourne chemin sous PROJECTS_ROOT", () => {
    const dir = projectDirFor("foo");
    assert.ok(dir.startsWith(PROJECTS_ROOT));
    assert.ok(dir.endsWith("/foo"));
    const repo = repoPathFor("foo");
    assert.equal(repo, join(PROJECTS_ROOT, "foo", "repo"));
  });

  it("rejette slug invalide", () => {
    assert.throws(() => projectDirFor("../etc"), (err: unknown) => err instanceof SlugError);
  });
});

describe("assertUnderProjectsRoot (anti path-traversal)", () => {
  it("accepte un chemin sous root", () => {
    const ok = join(PROJECTS_ROOT, "valid", "repo");
    // mkdir pour que realpath fonctionne
    execFileSync("mkdir", ["-p", ok]);
    assert.doesNotThrow(() => assertUnderProjectsRoot(realpathSync(ok)));
  });

  it("rejette un chemin hors root", () => {
    assert.throws(
      () => assertUnderProjectsRoot("/etc/passwd"),
      (err: unknown) => err instanceof PathTraversalError,
    );
  });
});

describe("ensureRepoExists (git init idempotent)", () => {
  it("refuse un slug précréé comme symlink avant toute écriture hors racine", async () => {
    const outside = mkdtempSync(join(tmpdir(), "boby-projects-outside-"));
    try {
      symlinkSync(outside, projectDirFor("symlink-escape"), "dir");
      await assert.rejects(
        () => ensureRepoExists("symlink-escape"),
        (err: unknown) => err instanceof PathTraversalError,
      );
      assert.deepEqual(readdirSync(outside), [], "aucun repo/.git ne doit être créé hors racine");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("crée dossier + git init + commit initial vide", async () => {
    const slug = "test-init";
    const repoPath = await ensureRepoExists(slug);
    assert.ok(existsSync(repoPath));
    assert.ok(existsSync(join(repoPath, ".git")));
    const head = await getRepoHead(repoPath);
    assert.ok(head && head.length >= 7, `HEAD valide attendu, got ${head}`);
  });

  it("idempotent : second appel ne casse pas", async () => {
    const slug = "test-idem";
    const a = await ensureRepoExists(slug);
    const b = await ensureRepoExists(slug);
    assert.equal(a, b);
  });

  it("rejette slug invalide", async () => {
    await assert.rejects(
      ensureRepoExists("../etc"),
      (err: unknown) => err instanceof SlugError,
    );
  });
});

describe("git hôte sur un dépôt que la cage peut modifier (D25)", () => {
  it("core.fsmonitor écrit dans .git/config n'est jamais exécuté par getRepoDiff, getRepoHead ni ensureRepoExists", async () => {
    const slug = "test-fsmonitor";
    const repoPath = await ensureRepoExists(slug);
    execFileSync("sh", ["-c", `echo a > '${repoPath}/f.txt' && cd '${repoPath}' && git add f.txt && git commit -q -m f`]);
    const marker = join(TMP_PROJECTS, "fsmonitor-ran");
    execFileSync("git", ["config", "core.fsmonitor", `touch '${marker}' #`], { cwd: repoPath });
    execFileSync("sh", ["-c", `echo b > '${repoPath}/f.txt'`]);
    await getRepoDiff(repoPath);
    await getRepoHead(repoPath);
    await ensureRepoExists(slug);
    assert.equal(existsSync(marker), false, "la commande du projet a tourné sur la machine");
  });
});

describe("getRepoDiff (read-only)", () => {
  it("diff vide après init", async () => {
    const slug = "test-diff-empty";
    const repoPath = await ensureRepoExists(slug);
    const diff = await getRepoDiff(repoPath);
    assert.equal(diff, "");
  });

  it("diff non vide après modif du working tree", async () => {
    const slug = "test-diff-mod";
    const repoPath = await ensureRepoExists(slug);
    // Premier commit non vide pour avoir un fichier à modifier
    execFileSync("sh", ["-c", `echo 'hello\n' > '${repoPath}/README.md' && cd '${repoPath}' && git add README.md && git commit -q -m 'add readme'`]);
    // Modifier le fichier
    execFileSync("sh", ["-c", `echo 'modified\n' > '${repoPath}/README.md'`]);
    const diff = await getRepoDiff(repoPath);
    assert.ok(diff.includes("README.md"));
    assert.ok(diff.includes("-hello"));
    assert.ok(diff.includes("+modified"));
  });
});
