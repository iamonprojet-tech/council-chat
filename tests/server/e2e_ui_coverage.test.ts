import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  mergeIstanbulCoverage,
  persistIstanbulCoverage,
} from "../../tests/e2e/coverage.mjs";

const scratch = mkdtempSync(join(tmpdir(), "boby-ui-coverage-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function sample(statementHits: number, branchHits: [number, number]) {
  return {
    "/repo/src/web/App.tsx": {
      path: "/repo/src/web/App.tsx",
      statementMap: { "0": { start: { line: 1, column: 0 }, end: { line: 1, column: 1 } } },
      s: { "0": statementHits },
      fnMap: { "0": { name: "f", decl: { start: { line: 1, column: 0 }, end: { line: 1, column: 1 } }, loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 1 } }, line: 1 } },
      f: { "0": statementHits },
      branchMap: { "0": { type: "if", line: 1, locations: [{ start: { line: 1, column: 0 }, end: { line: 1, column: 1 } }, { start: { line: 1, column: 0 }, end: { line: 1, column: 1 } }] } },
      b: { "0": branchHits },
    },
  };
}

test("mergeIstanbulCoverage additionne les compteurs de plusieurs pages", () => {
  const merged = mergeIstanbulCoverage(sample(1, [1, 0]), sample(2, [0, 3]));
  assert.equal(merged["/repo/src/web/App.tsx"].s["0"], 3);
  assert.equal(merged["/repo/src/web/App.tsx"].f["0"], 3);
  assert.deepEqual(merged["/repo/src/web/App.tsx"].b["0"], [1, 3]);
});

test("persistIstanbulCoverage fusionne atomiquement les campagnes successives", () => {
  const destination = join(scratch, "nested", "coverage-final.json");
  persistIstanbulCoverage(destination, sample(1, [1, 0]));
  persistIstanbulCoverage(destination, sample(4, [0, 2]));
  const stored = JSON.parse(readFileSync(destination, "utf8"));
  assert.equal(stored["/repo/src/web/App.tsx"].s["0"], 5);
  assert.deepEqual(stored["/repo/src/web/App.tsx"].b["0"], [1, 2]);
});

test("mergeIstanbulCoverage refuse des cartes incompatibles pour un même fichier", () => {
  const incompatible = sample(1, [1, 0]);
  incompatible["/repo/src/web/App.tsx"].statementMap["0"].end.column = 9;
  assert.throws(
    () => mergeIstanbulCoverage(sample(1, [1, 0]), incompatible),
    /cartes de couverture incompatibles/,
  );
});
