// CI allégée (2026-10-14) : la campagne découpée en morceaux exécute
// EXACTEMENT les mêmes fichiers que la campagne unique, et seule une PR de
// documentation pure saute les tests.

import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { citedByCode, isDocsOnly } from "../../scripts/ci-docs-only.mjs";
import { ciMatrix, selectShard, TEST_SHARDS } from "../../scripts/test-shards.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const runner = readFileSync(join(REPO, "scripts/test-all.mjs"), "utf8");
const ci = readFileSync(join(REPO, ".github/workflows/ci.yml"), "utf8");

// Dossiers exigeant la cage, tels que déclarés par scripts/test-all.mjs.
const CAGE = [
  "src/server/continuity",
  "src/server/covenant",
  "src/server/jobs/live",
  "src/server/live",
  "src/server/projects/live",
];

// Même découverte que scripts/test-all.mjs, sur l'arborescence réelle.
function discover(): Array<[string, string[]]> {
  const byDir = new Map<string, string[]>();
  for (const e of readdirSync(join(REPO, "src"), { recursive: true, withFileTypes: true })) {
    if (!e.isFile() || !e.name.endsWith(".test.ts")) continue;
    const dir = `src/${e.parentPath.slice(join(REPO, "src").length + 1)}`.replace(/\/$/, "");
    byDir.set(dir, [...(byDir.get(dir) ?? []), `${dir}/${e.name}`]);
  }
  byDir.set("tests/server", readdirSync(join(REPO, "tests/server"), { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".test.ts"))
    .map((e) => `tests/server/${e.name}`));
  return [...byDir.entries()];
}

test("les morceaux partitionnent exactement la campagne", () => {
  for (const prefix of CAGE) assert.ok(runner.includes(`"${prefix}"`), `cage absente du runner : ${prefix}`);
  assert.match(runner, /selectShard\(dirs, SHARD, \[\.\.\.DIRS_EXIGEANT_CAGE_DOCKER, \.\.\.DOCKER_TEST_DIRS\]\)/);

  const dirs = discover();
  const seen = new Map<string, string>();
  for (const { name } of TEST_SHARDS) {
    const selected = selectShard(dirs, name, CAGE);
    assert.ok(selected.length > 0, `morceau vide : ${name}`);
    for (const [dir, files] of selected) {
      assert.equal(CAGE.some((p) => dir.startsWith(p)), name === "cage-docker", `${dir} dans ${name}`);
      for (const file of files) {
        assert.equal(seen.get(file), undefined, `${file} exécuté deux fois`);
        seen.set(file, name);
      }
    }
  }
  const all = dirs.flatMap(([, files]) => files);
  assert.equal(seen.size, all.length);
  for (const file of all) assert.ok(seen.has(file), `${file} n'est exécuté par aucun morceau`);
});

test("la répartition de tests/server ne dépend pas de l'ordre de readdir", () => {
  const files = ["tests/server/c.test.ts", "tests/server/a.test.ts", "tests/server/b.test.ts"];
  const one = selectShard([["tests/server", files]], "tests-server-1", CAGE);
  const reversed = selectShard([["tests/server", [...files].reverse()]], "tests-server-1", CAGE);
  assert.deepEqual(one, reversed);
  assert.deepEqual(one, [["tests/server", ["tests/server/a.test.ts", "tests/server/c.test.ts"]]]);
});

test("un morceau inconnu échoue au lieu de ne rien exécuter", () => {
  assert.throws(() => selectShard(discover(), "tests-serveur-1", CAGE), /morceau inconnu/);
});

test("la matrice de la CI est générée depuis TEST_SHARDS", () => {
  assert.deepEqual(ciMatrix().include.map((m) => m.shard), TEST_SHARDS.map((s) => s.name));
  assert.deepEqual(ciMatrix().include.filter((m) => m.cage).map((m) => m.shard), ["cage-docker"]);
  assert.match(ci, /node scripts\/test-shards\.mjs --matrix/);
  assert.match(ci, /--shard="\$1"/);
  assert.match(ci, /name: Tests \(node:test\)/);
});

test("seules les PR de documentation pure sautent les tests", () => {
  const never = () => false;
  assert.equal(isDocsOnly(["docs/a.md", "README.md"], never), true);
  assert.equal(isDocsOnly([], never), false);
  assert.equal(isDocsOnly(["docs/catalog/tools.json"], never), false);
  assert.equal(isDocsOnly(["src/server/skills/library/general/teach/SKILL.md"], never), false);
  assert.equal(isDocsOnly(["docs/a.md", "src/server/x.ts"], never), false);
  assert.equal(isDocsOnly(["docs/a.md"], () => true), false);

  // Lu par un test : campagne complète. Cité seulement en commentaire : non.
  assert.equal(citedByCode("docs/INSTALL.md", REPO), true);
  assert.equal(citedByCode(["docs", "CDC_BOBY.md"].join("/"), REPO), false);
  assert.equal(citedByCode(["docs", "zz-absent-ci-allegee.md"].join("/"), REPO), false);
});
