// Gardes d'entrée du coeur de couverture : intervalle de fonction absent,
// chemin relatif dans un rapport, genre de rapport par défaut, absence totale
// de candidat, et arguments obligatoires de la gate.
//
// Aucun seuil, base, exclusion, classifieur ni dénominateur n'est modifié.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, test } from "node:test";

import {
  DiffCoverageError,
  canonicalJavaScriptRegions,
  hitForJavaScriptLine,
  loadIstanbulReports,
  validateIstanbulItem,
  verifyDiffCoverage,
} from "../../scripts/diff-coverage-core.mjs";

const scratch: string[] = [];
afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "boby-diff-guards-"));
  scratch.push(root);
  return root;
}

function writeReport(root: string, value: unknown): string {
  const path = join(root, "report.json");
  writeFileSync(path, `${JSON.stringify(value)}\n`);
  return path;
}

const ITEM = {
  statementMap: { "0": { start: { line: 1, column: 0 }, end: { line: 1, column: 12 } } },
  s: { "0": 3 },
};

test("une entrée fnMap sans intervalle est refusée avant tout calcul", () => {
  assert.throws(
    () => validateIstanbulItem({ statementMap: {}, s: {}, fnMap: { "0": {} }, f: { "0": 1 } }, "rapport"),
    (error: DiffCoverageError) => error.code === "INVALID_COVERAGE_MAP" &&
      error.message === "rapport.fnMap.0.loc: intervalle invalide",
  );
});

test("un chemin relatif de rapport est résolu depuis la racine mesurée", () => {
  const root = tempRoot();
  const path = writeReport(root, {
    "src/value.ts": ITEM,
    [join(root, "src/value.ts")]: ITEM,
    "../hors-perimetre.ts": ITEM,
  });
  const loaded = loadIstanbulReports(root, [path], new Map([[resolve(path), "c8"]]));
  // Clé relative et clé absolue désignent le même fichier mesuré : deux
  // candidats pour ce fichier, et rien hors de la racine.
  assert.deepEqual([...loaded.keys()], ["src/value.ts"]);
  assert.equal(loaded.get("src/value.ts")!.length, 2);
});

test("le genre d'un rapport non déclaré retombe sur istanbul, pas sur c8", () => {
  const root = tempRoot();
  const path = writeReport(root, { "src/value.ts": ITEM });
  assert.equal(loadIstanbulReports(root, [path], new Map()).get("src/value.ts")![0].kind, "istanbul");
  assert.equal(
    loadIstanbulReports(root, [path], new Map([[resolve(path), "c8"]])).get("src/value.ts")![0].kind,
    "c8",
  );
});

test("sans aucun candidat, une ligne exécutable reste non prouvée", () => {
  const source = "export const value = 1;\n";
  const regions = canonicalJavaScriptRegions(source, "src/value.mjs");
  assert.equal(hitForJavaScriptLine(1, regions), 0);
  assert.equal(hitForJavaScriptLine(1, regions, []), 0);
});

test("la gate exige contexte, preuve et au moins un rapport Istanbul", () => {
  const isMissing = (error: DiffCoverageError) => error.code === "MISSING_REPORT" &&
    error.message === "--context, --proof et au moins un --istanbul sont obligatoires";
  assert.throws(() => verifyDiffCoverage({
    base: "HEAD", target: "INDEX", proofPath: "p.json", istanbulPaths: ["i.json"],
  }), isMissing);
  assert.throws(() => verifyDiffCoverage({
    base: "HEAD", target: "INDEX", contextPath: "c.json", istanbulPaths: ["i.json"],
  }), isMissing);
  assert.throws(() => verifyDiffCoverage({
    base: "HEAD", target: "INDEX", contextPath: "c.json", proofPath: "p.json",
  }), isMissing);
});
