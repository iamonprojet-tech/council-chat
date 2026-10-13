// Frontière PASS/FAIL de la gate de couverture différentielle.
//
// `verifyDiffCoverage` décide de tout sur UNE comparaison :
//   if (pct + Number.EPSILON < threshold) throw THRESHOLD_NOT_MET
// Aucun test n'exerçait cette frontière : un desserrage (`pct + 1`, `pct + 5`)
// laissait passer une couverture très inférieure au seuil sans qu'aucune suite
// n'échoue — donc sans que le chiffre publié cesse d'être annoncé comme
// « >= seuil ». Ce fichier fixe les quatre points qui comptent : juste sous le
// seuil, à l'égalité exacte, au-dessus, et très en dessous.
//
// Le ratio couvert/total est construit EXACTEMENT : le fixture est un fichier
// neuf de N instructions d'une ligne chacune (ni fonction, ni branche), et le
// rapport Istanbul est produit par le vrai instrumenteur puis marqué ligne par
// ligne. `total` et `covered` sont donc vérifiés, pas supposés.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";
import { createInstrumenter } from "istanbul-lib-instrument";

import {
  DiffCoverageError,
  prepareCoverageContext,
  sha256,
  verifyDiffCoverage,
  writeCoverageContext,
} from "../../scripts/diff-coverage-core.mjs";
import { writeRunProof } from "../../scripts/run-diff-coverage.mjs";

const scratch: string[] = [];

afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});

function git(root: string, args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

/**
 * Dépôt jetable dont le seul changement est un fichier neuf de `total`
 * instructions exécutables, dont les `covered` premières sont marquées vues.
 * Renvoie de quoi appeler `verifyDiffCoverage` sur ce ratio exact.
 */
function ratioFixture(total: number, covered: number) {
  assert.ok(covered <= total, "fixture incohérent");
  const root = mkdtempSync(join(tmpdir(), "boby-gate-boundary-"));
  scratch.push(root);
  mkdirSync(join(root, "src"), { recursive: true });
  const relative = "src/ratio.ts";
  const absolute = join(root, relative);

  // Base : fichier absent. Le diff porte donc sur les `total` lignes ajoutées.
  writeFileSync(join(root, "README.md"), "base\n");
  git(root, ["init", "-q"]);
  git(root, ["config", "user.email", "coverage@example.invalid"]);
  git(root, ["config", "user.name", "Coverage Boundary"]);
  git(root, ["add", "."]);
  git(root, ["commit", "-qm", "base"]);
  const base = git(root, ["rev-parse", "HEAD"]);

  // Une instruction par ligne, sans fonction ni branche : une ligne changée
  // exécutable = une région Istanbul « statement », et rien d'autre.
  const lines: string[] = [];
  for (let i = 0; i < total; i += 1) lines.push(`globalThis.__ratio${i} = ${i};`);
  const source = `${lines.join("\n")}\n`;
  writeFileSync(absolute, source);
  git(root, ["add", "."]);

  // Rapport Istanbul réel : instrumenteur du dépôt, puis marquage ligne à ligne.
  const instrumenter = createInstrumenter({
    esModules: true,
    compact: false,
    parserPlugins: ["typescript", "jsx", "decorators-legacy"],
  });
  instrumenter.instrumentSync(source, absolute);
  const item = instrumenter.lastFileCoverage();
  (item as typeof item & { _boby_source_sha256: string })._boby_source_sha256 = sha256(source);
  assert.equal(Object.keys(item.f).length, 0, "le fixture ne doit contenir aucune fonction");
  assert.equal(Object.keys(item.b).length, 0, "le fixture ne doit contenir aucune branche");
  assert.equal(Object.keys(item.s).length, total, "une instruction attendue par ligne");
  for (const id of Object.keys(item.s)) {
    // Les `covered` premières lignes sont vues, les suivantes jamais.
    item.s[id] = item.statementMap[id]!.start.line <= covered ? 1 : 0;
  }

  const artifacts = mkdtempSync(join(tmpdir(), "boby-gate-boundary-artifacts-"));
  scratch.push(artifacts);
  const contextPath = join(artifacts, "context.json");
  const jsPath = join(artifacts, "js.json");
  const proofPath = join(artifacts, "proof.json");
  const context = prepareCoverageContext({ root, base, target: "INDEX" });
  writeCoverageContext(contextPath, context);
  mkdirSync(dirname(jsPath), { recursive: true });
  writeFileSync(jsPath, `${JSON.stringify({ [absolute]: item }, null, 2)}\n`);
  writeRunProof(proofPath, context, [{ path: jsPath, kind: "istanbul" }]);

  return {
    run: (threshold: number) => verifyDiffCoverage({
      root, base, target: "INDEX", contextPath, proofPath,
      istanbulPaths: [jsPath], threshold,
    }),
  };
}

test("le fixture de ratio produit bien le couvert/total demandé", () => {
  const result = ratioFixture(100, 100).run(100);
  assert.equal(result.total, 100);
  assert.equal(result.covered, 100);
  assert.equal(result.pct, 100);
});

test("la gate PASSE à l'égalité exacte avec le seuil", () => {
  // 99/100 = 99,0000 % pour un seuil de 99 % : l'égalité doit passer, sinon la
  // gate serait strictement supérieure au seuil qu'elle annonce.
  const result = ratioFixture(100, 99).run(99);
  assert.equal(result.total, 100);
  assert.equal(result.covered, 99);
  assert.equal(result.pct, 99);
  assert.equal(result.threshold, 99);
});

test("la gate PASSE au-dessus du seuil", () => {
  const result = ratioFixture(100, 100).run(99);
  assert.equal(result.pct, 100);
});

test("la gate n'accorde AUCUNE tolérance : un millième de point manquant refuse", () => {
  // Même ratio exact (99,0000 %) que le cas d'égalité ci-dessus, mais un seuil
  // relevé de 0,001 point. C'est le cas qui interdit d'ajouter la moindre
  // marge à la comparaison : toute tolérance >= 0,001 rendrait ce refus muet.
  // (Note mesurée : `Number.EPSILON` est inerte à cette magnitude —
  // `99 + Number.EPSILON === 99` — la comparaison vaut donc bien `pct < seuil`.)
  assert.throws(
    () => ratioFixture(100, 99).run(99.001),
    (error: DiffCoverageError & { result?: { pct: number; threshold: number } }) => {
      assert.equal(error.code, "THRESHOLD_NOT_MET");
      assert.equal(error.result?.pct, 99);
      assert.equal(error.result?.threshold, 99.001);
      assert.equal(error.message, "99.0000% < 99.001%");
      return true;
    },
  );
});

test("la gate ÉCHOUE juste sous le seuil, à un dixième de point", () => {
  // 999/1000 = 99,9000 % pour un seuil de 100 % : l'écart est de 0,1 point.
  // Toute tolérance ajoutée à la comparaison (`pct + 0,1` ou plus) rendrait ce
  // refus muet — c'est précisément ce que ce cas interdit.
  assert.throws(
    () => ratioFixture(1000, 999).run(100),
    (error: DiffCoverageError & { result?: { pct: number; covered: number; total: number } }) => {
      assert.equal(error.code, "THRESHOLD_NOT_MET");
      assert.equal(error.result?.total, 1000);
      assert.equal(error.result?.covered, 999);
      assert.equal(error.result?.pct, 99.9);
      assert.equal(error.message, "99.9000% < 100%");
      return true;
    },
  );
});

test("la gate ÉCHOUE à un point sous le seuil", () => {
  // 98/100 = 98 % pour un seuil de 99 %. Une tolérance d'un point entier
  // (`pct + 1 < threshold`) transformerait ce refus en acceptation silencieuse.
  assert.throws(
    () => ratioFixture(100, 98).run(99),
    (error: DiffCoverageError & { result?: { pct: number } }) => {
      assert.equal(error.code, "THRESHOLD_NOT_MET");
      assert.equal(error.result?.pct, 98);
      assert.equal(error.message, "98.0000% < 99%");
      return true;
    },
  );
});

test("la gate ÉCHOUE très en dessous du seuil sans rien arrondir", () => {
  // 50/100 : le verdict doit rester un refus explicite, et le rapport joint à
  // l'erreur doit porter le vrai ratio — c'est lui qui sera publié.
  assert.throws(
    () => ratioFixture(100, 50).run(99),
    (error: DiffCoverageError & { result?: { pct: number; covered: number; total: number } }) => {
      assert.equal(error.code, "THRESHOLD_NOT_MET");
      assert.equal(error.result?.covered, 50);
      assert.equal(error.result?.total, 100);
      assert.equal(error.result?.pct, 50);
      return true;
    },
  );
});
