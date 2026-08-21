// Verdicts de bout en bout de la gate jamais atteints par
// `diff_coverage_gate.test.ts` : preuve sans jeu de rapports, fichier runtime
// sans couverture, rapport Python/Shell périmé, ligne absente de la table de
// hits, départage de deux fichiers au même score, et codes de sortie du CLI.
//
// Chaque cas construit un dépôt Git jetable et n'appelle que l'API publique du
// coeur. Aucun seuil, base, exclusion ou classifieur n'est modifié.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";
import { createInstrumenter } from "istanbul-lib-instrument";

import {
  DiffCoverageError,
  canonicalSha256,
  prepareCoverageContext,
  runCli,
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

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Dépôt jetable : `before` committé, `after` mis dans l'index (cible INDEX). */
function repo(files: Record<string, [string, string]>) {
  const root = mkdtempSync(join(tmpdir(), "boby-diff-verdict-"));
  scratch.push(root);
  for (const [relative, [before]] of Object.entries(files)) {
    mkdirSync(dirname(join(root, relative)), { recursive: true });
    writeFileSync(join(root, relative), before);
  }
  git(root, ["init", "-q"]);
  git(root, ["config", "user.email", "coverage@example.invalid"]);
  git(root, ["config", "user.name", "Coverage Test"]);
  git(root, ["add", "."]);
  git(root, ["commit", "-qm", "base"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  for (const [relative, [, after]] of Object.entries(files)) {
    writeFileSync(join(root, relative), after);
  }
  git(root, ["add", "."]);
  return { root, base };
}

function artifacts(): string {
  const path = mkdtempSync(join(tmpdir(), "boby-diff-verdict-art-"));
  scratch.push(path);
  return path;
}

function istanbulItem(path: string, hits = 1) {
  const source = readFileSync(path, "utf8");
  const instrumenter = createInstrumenter({
    esModules: true,
    compact: false,
    parserPlugins: ["typescript", "jsx", "decorators-legacy"],
  });
  instrumenter.instrumentSync(source, path);
  const item = instrumenter.lastFileCoverage();
  (item as typeof item & { _boby_source_sha256: string })._boby_source_sha256 = sha256(source);
  for (const id of Object.keys(item.s)) item.s[id] = hits;
  for (const id of Object.keys(item.f)) item.f[id] = hits;
  for (const id of Object.keys(item.b)) item.b[id] = item.b[id].map(() => hits);
  return item;
}

const JS_BEFORE = "export function value() {\n  return 1;\n}\n";
const JS_AFTER = "export function value(flag: boolean) {\n  if (flag) {\n    return 2;\n  }\n  return 1;\n}\n";

test("une preuve sans jeu de rapports est refusée comme périmée", () => {
  const { root, base } = repo({ "src/value.ts": [JS_BEFORE, JS_AFTER] });
  const art = artifacts();
  const context = prepareCoverageContext({ root, base, target: "INDEX" });
  const contextPath = join(art, "context.json");
  const jsPath = join(art, "js.json");
  const proofPath = join(art, "proof.json");
  writeCoverageContext(contextPath, context);
  writeJson(jsPath, { [join(root, "src/value.ts")]: istanbulItem(join(root, "src/value.ts")) });
  // Preuve liée au bon contexte mais sans clé `reports` : le jeu de rapports
  // constaté ne peut pas correspondre, la gate doit refuser.
  writeJson(proofPath, { version: 2, context_sha256: canonicalSha256(context) });

  assert.throws(() => verifyDiffCoverage({
    root, base, target: "INDEX", contextPath, proofPath,
    istanbulPaths: [jsPath], threshold: 99,
  }), (error: DiffCoverageError) => error.code === "STALE_PROOF" &&
    error.message === "jeu de rapports différent de la preuve");
});

test("un fichier runtime sans aucun rapport fait échouer la gate avec son nom", () => {
  const { root, base } = repo({
    "src/value.ts": [JS_BEFORE, JS_AFTER],
    "src/orphan.ts": ["export const a = 1;\n", "export const a = 1;\nexport const b = 2;\n"],
  });
  const art = artifacts();
  const context = prepareCoverageContext({ root, base, target: "INDEX" });
  const contextPath = join(art, "context.json");
  const jsPath = join(art, "js.json");
  const proofPath = join(art, "proof.json");
  writeCoverageContext(contextPath, context);
  // Le rapport ne couvre que `src/value.ts` : `src/orphan.ts` reste orphelin.
  writeJson(jsPath, { [join(root, "src/value.ts")]: istanbulItem(join(root, "src/value.ts")) });
  writeRunProof(proofPath, context, [{ path: jsPath, kind: "istanbul" }]);

  assert.throws(() => verifyDiffCoverage({
    root, base, target: "INDEX", contextPath, proofPath,
    istanbulPaths: [jsPath], threshold: 99,
  }), (error: DiffCoverageError & { result?: { missingCoverageFiles: string[] } }) =>
    error.code === "MISSING_COVERAGE_FILE" &&
    error.message === "1 fichier(s) runtime sans couverture" &&
    error.result?.missingCoverageFiles.join() === "src/orphan.ts");
});

test("un rapport Python ou Shell périmé est nommé par son runtime", () => {
  for (const runtime of ["Python", "Shell"] as const) {
    const isPython = runtime === "Python";
    const path = isPython ? "classroom/scripts/value.py" : "scripts/value.sh";
    const { root, base } = repo({
      "src/value.ts": [JS_BEFORE, JS_AFTER],
      [path]: isPython
        ? ["def value():\n    return 1\n", "def value(flag):\n    if flag:\n        return 2\n    return 1\n"]
        : ["#!/bin/sh\necho one\n", "#!/bin/sh\necho two\necho three\n"],
    });
    const art = artifacts();
    const context = prepareCoverageContext({ root, base, target: "INDEX" });
    const contextPath = join(art, "context.json");
    const jsPath = join(art, "js.json");
    const linePath = join(art, "lines.json");
    const proofPath = join(art, "proof.json");
    writeCoverageContext(contextPath, context);
    writeJson(jsPath, { [join(root, "src/value.ts")]: istanbulItem(join(root, "src/value.ts")) });
    // Empreinte de source volontairement fausse : le rapport ne décrit pas la
    // cible mesurée, la gate doit refuser au lieu de créditer.
    writeJson(linePath, {
      version: 1,
      files: { [path]: { source_sha256: sha256("autre source"), hits: { "2": 1 } } },
    });
    writeRunProof(proofPath, context, [
      { path: jsPath, kind: "istanbul" },
      { path: linePath, kind: isPython ? "python" : "shell" },
    ]);

    assert.throws(() => verifyDiffCoverage({
      root, base, target: "INDEX", contextPath, proofPath,
      istanbulPaths: [jsPath],
      pythonPath: isPython ? linePath : null,
      shellPath: isPython ? null : linePath,
      threshold: 99,
    }), (error: DiffCoverageError) => error.code === "STALE_REPORT" &&
      error.message === `rapport ${runtime} périmé: ${path}`);
  }
});

test("une ligne absente de la table de hits n'est pas créditée", () => {
  const { root, base } = repo({
    "src/value.ts": [JS_BEFORE, JS_AFTER],
    "scripts/value.sh": ["#!/bin/sh\necho one\n", "#!/bin/sh\necho one\necho two\n"],
  });
  const art = artifacts();
  const context = prepareCoverageContext({ root, base, target: "INDEX" });
  const contextPath = join(art, "context.json");
  const jsPath = join(art, "js.json");
  const shellPath = join(art, "shell.json");
  const proofPath = join(art, "proof.json");
  writeCoverageContext(contextPath, context);
  writeJson(jsPath, { [join(root, "src/value.ts")]: istanbulItem(join(root, "src/value.ts")) });
  // Le fichier est bien présent dans le rapport, mais sa ligne 3 n'a aucun
  // compteur : absence de compteur ≠ compteur positif.
  writeJson(shellPath, {
    version: 1,
    files: {
      "scripts/value.sh": {
        source_sha256: sha256(readFileSync(join(root, "scripts/value.sh"))),
        hits: {},
      },
    },
  });
  writeRunProof(proofPath, context, [
    { path: jsPath, kind: "istanbul" },
    { path: shellPath, kind: "shell" },
  ]);

  assert.throws(() => verifyDiffCoverage({
    root, base, target: "INDEX", contextPath, proofPath,
    istanbulPaths: [jsPath], shellPath, threshold: 99,
  }), (error: DiffCoverageError & { result?: { files: { file: string; missed: number[] }[] } }) => {
    if (error.code !== "THRESHOLD_NOT_MET") return false;
    const shell = error.result?.files.find((item) => item.file === "scripts/value.sh");
    return shell?.missed.includes(3) === true;
  });
});

test("deux fichiers au même score sont départagés par leur chemin", () => {
  const { root, base } = repo({
    "src/beta.ts": ["export const a = 1;\n", "export const a = 1;\nexport const b = 2;\n"],
    "src/alpha.ts": ["export const c = 1;\n", "export const c = 1;\nexport const d = 2;\n"],
  });
  const art = artifacts();
  const context = prepareCoverageContext({ root, base, target: "INDEX" });
  const contextPath = join(art, "context.json");
  const jsPath = join(art, "js.json");
  const proofPath = join(art, "proof.json");
  writeCoverageContext(contextPath, context);
  writeJson(jsPath, {
    [join(root, "src/beta.ts")]: istanbulItem(join(root, "src/beta.ts")),
    [join(root, "src/alpha.ts")]: istanbulItem(join(root, "src/alpha.ts")),
  });
  writeRunProof(proofPath, context, [{ path: jsPath, kind: "istanbul" }]);

  const result = verifyDiffCoverage({
    root, base, target: "INDEX", contextPath, proofPath,
    istanbulPaths: [jsPath], threshold: 100,
  });
  assert.equal(result.pct, 100);
  const scores = result.files.map((item) => [item.pct, item.total]);
  assert.deepEqual(scores[0], scores[1], "les deux fichiers ont le même score");
  assert.deepEqual(result.files.map((item) => item.file), ["src/alpha.ts", "src/beta.ts"]);
});

test("le CLI distingue une erreur d'usage (2) d'un refus de mesure (1)", () => {
  const errors: string[] = [];
  const originalError = console.error;
  const originalLog = console.log;
  console.error = (message: string) => { errors.push(String(message)); };
  console.log = () => {};
  try {
    assert.equal(runCli([]), 2);
    assert.equal(
      runCli([
        "--base", "HEAD", "--target", "INDEX", "--context", "c.json",
        "--proof", "p.json", "--istanbul", "i.json", "--threshold", "50",
      ]),
      1,
    );
  } finally {
    console.error = originalError;
    console.log = originalLog;
  }
  assert.match(errors[0]!, /^DIFF_COVERAGE_FAIL \[USAGE\] usage: coverage:diff/);
  assert.equal(errors[1], "DIFF_COVERAGE_FAIL [INVALID_THRESHOLD] seuil invalide");
});
