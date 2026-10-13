import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

function probe(body: string): void {
  const root = mkdtempSync(join(tmpdir(), "boby-loader-contract-"));
  const filename = resolve("src/server/projects/guards.ts");
  const source = `import assert from 'node:assert/strict';
    import {mock} from 'node:test';
    const filename=${JSON.stringify(filename)};
    const url=${JSON.stringify(pathToFileURL(filename).href)};
    ${body}`;
  try {
    const child = spawnSync(process.execPath, [
      "--experimental-test-module-mocks", "--input-type=module",
      "--import", "./tests/server/istanbul-process-loader.mjs", "--eval", source,
    ], {
      cwd: process.cwd(), encoding: "utf8", timeout: 15_000,
      env: {
        PATH: process.env.PATH, HOME: root, NODE_ENV: "test",
        BOBY_DATA_ROOT: root, BOBY_DB_PATH: join(root, "db.sqlite"),
        BOBY_AUDIT_JSONL_PATH: join(root, "audit.jsonl"),
        NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE,
      },
    });
    assert.equal(child.status, 0, child.stdout + child.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

for (const suffix of ["?fresh-loader-contract=1", "#fresh-loader-contract"]) {
  test(`collecteur : instance réelle ${suffix} attribuée à sa source`, () => {
    probe(`
      const loaded = await import(url + ${JSON.stringify(suffix)});
      assert.throws(() => loaded.assertProjectRepoAllowed(null), /aucun projet/);
      const coverage = globalThis.__coverage__[filename];
      assert.ok(coverage);
      const id = Object.keys(coverage.fnMap).find(id => coverage.fnMap[id].name === 'assertProjectRepoAllowed');
      assert.ok(id !== undefined);
      assert.ok(coverage.f[id] > 0, 'fonction réelle exécutée et comptée');
    `);
  });
}

test("collecteur : module simulé préservé sans faux crédit de couverture réelle", () => {
  probe(`
    const original = await import(url);
    mock.module(url, {namedExports: {...original,
      assertProjectRepoAllowed: () => ({repoPathCanonical: 'synthetic-marker'}),
    }});
    const mocked = await import(url);
    const before = JSON.stringify(globalThis.__coverage__[filename]);
    assert.deepEqual(mocked.assertProjectRepoAllowed(null), {repoPathCanonical: 'synthetic-marker'});
    assert.equal(JSON.stringify(globalThis.__coverage__[filename]), before,
      'le faux garde ne couvre aucune ligne du garde réel');
    mock.restoreAll();
  `);
});
