// Branches défensives du modèle de couverture jamais exercées par
// `diff_coverage_gate.test.ts` : entrées Git malformées, cartes Istanbul
// incohérentes, scellement d'un rapport illisible, environnement de campagne
// complet, et gardes précoces du runner shell.
//
// Aucun paramètre de mesure (seuil, dénominateur, exclusions, classifieur,
// attribution) n'est touché : ces tests n'appellent que des fonctions pures
// ou des gardes qui lèvent avant tout effet.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, test } from "node:test";

import {
  DiffCoverageError,
  parseNameStatusZ,
  prepareCoverageContext,
  sealIstanbulReportSources,
  validateIstanbulItem,
} from "../../scripts/diff-coverage-core.mjs";
import { safeCoverageEnv } from "../../scripts/coverage-suite.mjs";
import {
  buildShellReport,
  expandContinuationHits,
  parseShellTrace,
  runShellCoverage,
} from "../../scripts/shell-coverage-runner.mjs";

const scratch: string[] = [];
afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(root);
  return root;
}

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");

test("parseNameStatusZ refuse un statut vide ou un chemin manquant", () => {
  const isParseError = (error: DiffCoverageError) => error.code === "DIFF_PARSE_ERROR";
  // Statut vide : l'enregistrement ne porte aucune information exploitable.
  assert.throws(() => parseNameStatusZ("\0"), isParseError);
  // Statut valide mais chemin absent (troncature du flux -z).
  assert.throws(() => parseNameStatusZ("M\0"), isParseError);
  // Rename tronqué : la destination manque.
  assert.throws(() => parseNameStatusZ("R100\0src/old.ts\0"), isParseError);
});

test("validateIstanbulItem refuse une carte dont les identifiants ne se recoupent pas", () => {
  const isInvalidMap = (error: DiffCoverageError) => error.code === "INVALID_COVERAGE_MAP";

  // Fin de span avant son début sur la MÊME ligne (colonnes inversées).
  assert.throws(() => validateIstanbulItem({
    statementMap: { "0": { start: { line: 1, column: 5 }, end: { line: 1, column: 2 } } },
    s: { "0": 1 },
  }), isInvalidMap);

  // branchMap déclare "0" mais les compteurs portent "1".
  assert.throws(() => validateIstanbulItem({
    statementMap: {}, s: {},
    branchMap: { "0": { locations: [{ start: { line: 1, column: 0 }, end: { line: 1, column: 1 } }] } },
    b: { "1": [1] },
  }), isInvalidMap);

  // fnMap déclare "0" mais les compteurs portent "1".
  assert.throws(() => validateIstanbulItem({
    statementMap: {}, s: {}, branchMap: {}, b: {},
    fnMap: { "0": { loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 1 } } } },
    f: { "1": 1 },
  }), isInvalidMap);
});

test("sealIstanbulReportSources refuse un rapport illisible, vide ou à item invalide", () => {
  const root = tempRoot("boby-seal-");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/value.ts"), "export const value = 1;\n");
  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "coverage@example.invalid");
  git("config", "user.name", "Coverage Test");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(root, "src/value.ts"), "export const value = 2;\n");
  git("add", ".");
  const context = prepareCoverageContext({ root, base, target: "INDEX" });

  const unreadable = join(root, "unreadable.json");
  writeFileSync(unreadable, "ceci n'est pas du json\n");
  assert.throws(
    () => sealIstanbulReportSources(root, unreadable, context),
    (error: DiffCoverageError) => error.code === "INVALID_REPORT",
  );

  const empty = join(root, "empty.json");
  writeFileSync(empty, "{}\n");
  assert.throws(
    () => sealIstanbulReportSources(root, empty, context),
    (error: DiffCoverageError) => error.code === "EMPTY_REPORT",
  );

  const badItem = join(root, "bad-item.json");
  writeFileSync(badItem, `${JSON.stringify({ [join(root, "src/value.ts")]: [] })}\n`);
  assert.throws(
    () => sealIstanbulReportSources(root, badItem, context),
    (error: DiffCoverageError) => error.code === "INVALID_REPORT",
  );
});

test("safeCoverageEnv propage exactement les variables autorisées de la campagne", () => {
  const allowed = {
    NODE_V8_COVERAGE: "/tmp/v8",
    TMPDIR: "/tmp/campagne",
    LANG: "C",
    LC_ALL: "C",
    TZ: "UTC",
    DOCKER_HOST: "unix:///run/user/1000/docker.sock",
    BOBY_BUILD_DOCKER_HOST: "unix:///run/user/1000/boby-build-test/gate/docker.sock",
    PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: "/opt/chromium",
  };
  const env = safeCoverageEnv(
    { home: "/tmp/home", uiReport: "/tmp/ui.json" },
    { ...allowed, SECRET_FOURNISSEUR: "sk-ne-doit-pas-fuiter" },
  );
  for (const [key, value] of Object.entries(allowed)) {
    assert.equal(env[key], value, key);
  }
  // Aucune variable hors liste ne traverse la frontière de campagne.
  assert.equal("SECRET_FOURNISSEUR" in env, false);

  // Sans valeur source, les mêmes clés sont simplement absentes.
  const bare = safeCoverageEnv({ home: "/tmp/home", uiReport: "/tmp/ui.json" }, {});
  for (const key of Object.keys(allowed)) assert.equal(key in bare, false, key);
});

test("parseShellTrace exige un jeton xtrace canonique", () => {
  for (const token of [undefined, "", "trop-court", "A".repeat(32), "a".repeat(31)]) {
    assert.throws(
      () => parseShellTrace("+++boby:1:", new Map(), token as string),
      /token xtrace invalide/,
      String(token),
    );
  }
});

test("expandContinuationHits crédite le délimiteur d'un bloc de contrôle exécuté", () => {
  const source = Buffer.from([
    "#!/bin/bash",
    "while read -r ligne; do",
    "  echo \"$ligne\"",
    "done < entree.txt",
    "",
  ].join("\n"));
  // Bash ne trace jamais `done` : c'est le header exécuté qui en est la preuve.
  const expanded = expandContinuationHits(source, new Map([[2, 3]]), "boucle.sh");
  assert.equal(expanded.get(4), 3);
  // Sans hit sur le header, aucun crédit n'est inventé pour le délimiteur.
  assert.equal(expandContinuationHits(source, new Map(), "boucle.sh").get(4), undefined);
});

test("buildShellReport sans aucun hit rend un rapport complet et strictement vide", () => {
  const report = buildShellReport(REPO_ROOT, new Map());
  assert.equal(report.version, 1);
  assert.equal(report.adapter, "boby-bash-xtrace-v2");
  assert.equal(report.engine, null);
  const files = Object.values(report.files) as Array<{ hits: Record<string, number> }>;
  assert.ok(files.length > 0, "le rapport doit couvrir tous les scripts mesurés");
  for (const file of files) assert.deepEqual(file.hits, {});
});

test("runShellCoverage refuse le daemon runtime Boby et une image non canonique", () => {
  // Garde 1 : le socket runtime Boby est interdit à toute opération de build.
  assert.throws(
    () => runShellCoverage({ out: join(tmpdir(), "jamais-ecrit.json") }, {
      root: REPO_ROOT,
      sourceEnv: { BOBY_BUILD_DOCKER_HOST: "unix:///run/user/1000/boby-docker/docker.sock" },
    }),
    /daemon runtime Boby interdit/,
  );
  // Garde 2 : l'image est validée avant toute résolution de binaire Docker.
  assert.throws(
    () => runShellCoverage({ out: join(tmpdir(), "jamais-ecrit.json") }, {
      root: REPO_ROOT,
      sourceEnv: { BOBY_BUILD_DOCKER_HOST: "unix:///run/user/1000/boby-build-test/x/docker.sock" },
      image: "image invalide avec espaces",
    }),
    /image shell coverage invalide/,
  );
});

test("le CLI de la gate publie le dossier d'artefacts même quand le préflight échoue", () => {
  // Hors dépôt Git : l'échec survient APRÈS la création du dossier d'artefacts,
  // ce qui est précisément le chemin qui doit publier COVERAGE_ARTIFACT_DIR.
  const outside = tempRoot("boby-gate-hors-git-");
  const result = spawnSync(process.execPath, [
    resolve(REPO_ROOT, "scripts/run-diff-coverage.mjs"),
    "--base", "HEAD", "--target", "INDEX",
  ], { cwd: outside, encoding: "utf8", env: { ...process.env, NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE ?? "" } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /DIFF_COVERAGE_FAIL/);
  assert.match(result.stderr, /COVERAGE_ARTIFACT_DIR /);
});


test("le rapport Bash inclut le lanceur de revues sans inventer de hit", () => {
  const report = buildShellReport(REPO_ROOT, new Map());
  assert.ok(report.files["scripts/cross-review.sh"], "script de revue absent du rapport Bash");
  assert.deepEqual(report.files["scripts/cross-review.sh"].hits, {});
});
