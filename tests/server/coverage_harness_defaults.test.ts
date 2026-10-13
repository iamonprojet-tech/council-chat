// Contrats des valeurs par défaut des harnais de mesure. Chaque appel omet
// volontairement un argument optionnel et vérifie le comportement réellement
// produit par la valeur par défaut (code d'erreur, libellé, structure de
// sortie). Aucune fonction de calcul du score n'est appelée avec un paramètre
// de mesure modifié : seuil, dénominateur, base, exclusions et attribution
// restent ceux du dépôt.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, test } from "node:test";

import {
  DiffCoverageError,
  createCanonicalJavaScriptInstrumenter,
  hitForJavaScriptLine,
  isMainModule,
  loadIstanbulReports,
  prepareCoverageContext,
  runtimeKindForPath,
  validateIstanbulItem,
  verifyDiffCoverage,
} from "../../scripts/diff-coverage-core.mjs";
import {
  SecurityGateError,
  assertExternalVerifier,
  hashTrustedTree,
  loadTrustedAssets,
  parseIndexEntries,
} from "../../scripts/security-index-gate.mjs";
import {
  buildShellReport,
  expandContinuationHits,
  parseShellTrace,
  runShellCoverage,
} from "../../scripts/shell-coverage-runner.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");

const scratch: string[] = [];
afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(root);
  return root;
}

test("DiffCoverageError sans code explicite porte le code générique", () => {
  const error = new DiffCoverageError("mesure impossible");
  assert.ok(error instanceof Error);
  assert.equal(error.message, "mesure impossible");
  assert.equal(error.code, "DIFF_COVERAGE_INVALID");
  // Un code explicite l'emporte : la valeur par défaut ne masque rien.
  assert.equal(new DiffCoverageError("x", "MISSING_REPORT").code, "MISSING_REPORT");
});

test("runtimeKindForPath sans source classe par extension puis renonce", () => {
  // Extensions décidées avant toute lecture de shebang.
  assert.equal(runtimeKindForPath("deploy/sandbox/reset-boby-docker.sh"), "shell");
  assert.equal(runtimeKindForPath("scripts/python-coverage-runner.py"), "python");
  assert.equal(runtimeKindForPath("src/server/app.ts"), "javascript");
  // Les fichiers de test ne sont jamais du code produit mesurable.
  assert.equal(runtimeKindForPath("tests/server/app.test.ts"), null);
  // Sans extension connue ET sans source, la première ligne est vide : aucun
  // shebang exploitable, donc aucun runtime attribué (pas de classement par
  // défaut arbitraire).
  assert.equal(runtimeKindForPath("Makefile"), null);
  assert.equal(runtimeKindForPath("deploy/systemd/boby.service"), null);
  // La source, quand elle est fournie, décide via le shebang.
  assert.equal(runtimeKindForPath("Makefile", "#!/bin/bash\n"), "shell");
});

test("validateIstanbulItem sans libellé préfixe ses erreurs par « coverage »", () => {
  assert.throws(
    () => validateIstanbulItem(null),
    (error: DiffCoverageError) => {
      assert.equal(error.code, "INVALID_COVERAGE_MAP");
      assert.match(error.message, /^coverage: entrée invalide$/);
      return true;
    },
  );
  // Le libellé explicite remplace le défaut : la provenance reste traçable.
  assert.throws(
    () => validateIstanbulItem({ statementMap: {} }, "rapport.json:src/a.ts"),
    (error: DiffCoverageError) => {
      assert.match(error.message, /^rapport\.json:src\/a\.ts: statementMap\/s manquant$/);
      return true;
    },
  );
});

test("loadIstanbulReports sans kinds ni sources attendues fusionne en « istanbul »", () => {
  const root = tempRoot("boby-istanbul-defaults-");
  const relative = "src/a.ts";
  const item = {
    statementMap: { "0": { start: { line: 3, column: 0 }, end: { line: 3, column: 9 } } },
    s: { "0": 2 },
  };
  const first = join(root, "first.json");
  const second = join(root, "second.json");
  // Premier rapport indexé par chemin RELATIF, second par chemin ABSOLU :
  // les deux formes doivent se normaliser vers la même clé.
  writeFileSync(first, JSON.stringify({ [relative]: item }));
  writeFileSync(second, JSON.stringify({ [join(root, relative)]: item }));

  const byFile = loadIstanbulReports(root, [first, second]);
  const candidates = byFile.get(relative);
  assert.ok(candidates, `clé ${relative} absente de ${[...byFile.keys()].join(",")}`);
  // Deux rapports pour un même fichier : la liste s'accumule, elle n'écrase pas.
  assert.equal(candidates.length, 2);
  for (const candidate of candidates) {
    // Sans carte de kinds, chaque rapport est traité comme un rapport Istanbul.
    assert.equal(candidate.kind, "istanbul");
    assert.ok(candidate.regions.length > 0);
  }

  // Un chemin hors racine est ignoré, pas fusionné de force.
  const outside = join(root, "outside.json");
  writeFileSync(outside, JSON.stringify({ "/etc/passwd": item }));
  assert.equal(loadIstanbulReports(root, [outside]).size, 0);
});

test("createCanonicalJavaScriptInstrumenter sans options instrumente en module ES", () => {
  const instrumenter = createCanonicalJavaScriptInstrumenter("src/a.ts");
  // `esModules: true` par défaut : un `export` n'est pas une erreur de syntaxe.
  const output = instrumenter.instrumentSync("export const value: number = 1;\n", "src/a.ts");
  assert.match(output, /cov_/);
  const map = instrumenter.lastFileCoverage();
  assert.equal(map.path, "src/a.ts");
  assert.ok(Object.keys(map.statementMap).length > 0);
});

test("prepareCoverageContext sans racine explicite exige toujours base et target", () => {
  // La racine par défaut (process.cwd()) est évaluée, mais les révisions
  // manquantes sont refusées avant toute commande Git.
  for (const input of [{}, { base: "HEAD" }, { target: "INDEX" }]) {
    assert.throws(
      () => prepareCoverageContext(input),
      (error: DiffCoverageError) => {
        assert.equal(error.code, "MISSING_REVISION");
        return true;
      },
    );
  }
});

test("verifyDiffCoverage sans rapport exige contexte, preuve et au moins un Istanbul", () => {
  // Tous les optionnels prennent leur défaut (aucun rapport Python/Shell,
  // seuil du dépôt) ; la garde d'entrée refuse quand même la vérification.
  assert.throws(
    () => verifyDiffCoverage({}),
    (error: DiffCoverageError) => {
      assert.equal(error.code, "MISSING_REPORT");
      assert.match(error.message, /--context, --proof et au moins un --istanbul/);
      return true;
    },
  );
  // Un contexte et une preuve sans Istanbul restent refusés : le défaut
  // `istanbulPaths = []` ne vaut pas « rien à mesurer ».
  assert.throws(
    () => verifyDiffCoverage({ contextPath: "/nonexistent/context.json", proofPath: "/nonexistent/proof.json" }),
    (error: DiffCoverageError) => error.code === "MISSING_REPORT",
  );
});

test("isMainModule sans argv explicite compare au script courant du processus", () => {
  // Sans argv explicite, la comparaison porte sur process.argv[1] : aucun
  // module étranger ne peut se déclarer point d'entrée.
  assert.equal(isMainModule("file:///nonexistent/other.mjs"), false);
  assert.equal(isMainModule(pathToFileURL(resolve("scripts/diff-coverage.mjs")).href), false);
  // Avec un argv explicite, l'égalité est celle de l'URL résolue du script.
  assert.equal(isMainModule(pathToFileURL(resolve("/tmp/x.mjs")).href, "/tmp/x.mjs"), true);
  assert.equal(isMainModule(pathToFileURL(resolve("/tmp/x.mjs")).href, "/tmp/y.mjs"), false);
  // argv1 non-chaîne : jamais « module principal ».
  assert.equal(isMainModule("file:///tmp/x.mjs", undefined as unknown as string), false);
});

test("SecurityGateError sans code ni détails porte le code générique et des détails nuls", () => {
  const error = new SecurityGateError("index refusé");
  assert.equal(error.name, "SecurityGateError");
  assert.equal(error.code, "SECURITY_GATE_ERROR");
  assert.equal(error.details, null);
  const explicit = new SecurityGateError("x", "INVALID_INDEX", { path: "a" });
  assert.equal(explicit.code, "INVALID_INDEX");
  assert.deepEqual(explicit.details, { path: "a" });
});

test("hashTrustedTree sans options exige un arbre possédé par root", () => {
  const root = tempRoot("boby-toolchain-defaults-");
  // `expectedUid`/`expectedGid` valent 0 par défaut : un répertoire créé par
  // l'utilisateur courant (uid != 0) est refusé, pas haché.
  assert.throws(
    () => hashTrustedTree(root),
    (error: SecurityGateError) => {
      assert.equal(error.code, "TOOLCHAIN_MISMATCH");
      assert.match(error.message, /métadonnée toolchain non fiable/);
      return true;
    },
  );
  // Avec les propriétaires réels attendus, le même arbre est haché.
  const digest = hashTrustedTree(root, { expectedUid: process.getuid!(), expectedGid: process.getgid!() });
  assert.match(digest.sha256, /^[a-f0-9]{64}$/);
});

test("loadTrustedAssets sans racine lit la policy externe du dépôt", () => {
  const assets = loadTrustedAssets();
  assert.match(assets.policy.tools.git.path, /^\//);
  assert.match(assets.policy.tools.git.sha256, /^[a-f0-9]{64}$/);
  // Les configurations de scanners accompagnent la policy dans le même arbre
  // et leurs empreintes sont celles que la policy déclare.
  assert.ok(assets.gitleaksRaw.length > 0);
  assert.ok(assets.semgrepRaw.length > 0);
  assert.match(assets.configHashes.gitleaks, /^[a-f0-9]{64}$/);
  assert.match(assets.configHashes.semgrep, /^[a-f0-9]{64}$/);
});

test("parseIndexEntries sans format ni limites attend du sha1 et trie les chemins", () => {
  const entry = (mode: string, oid: string, path: string) =>
    Buffer.concat([Buffer.from(`${mode} ${oid} 0\t${path}`, "utf8"), Buffer.from([0])]);
  const oidA = "a".repeat(40);
  const oidB = "b".repeat(40);
  // Entrées fournies dans l'ordre inverse : le tri doit les remettre en ordre.
  const raw = Buffer.concat([
    entry("100755", oidB, "scripts/z.mjs"),
    entry("100644", oidA, "src/a.ts"),
    entry("120000", oidA, "link"),
  ]);
  const entries = parseIndexEntries(raw);
  assert.deepEqual(entries.map((item: { path: string }) => item.path), ["link", "scripts/z.mjs", "src/a.ts"]);
  assert.equal(entries[0].mode, "120000");
  assert.equal(entries[1].oid, oidB);

  // sha1 par défaut : un OID de 64 caractères n'est pas accepté en silence.
  assert.throws(
    () => parseIndexEntries(entry("100644", "c".repeat(64), "src/a.ts")),
    (error: SecurityGateError) => {
      assert.equal(error.code, "INVALID_INDEX");
      return true;
    },
  );
  // Limite d'entrées par défaut : un index vide reste refusé.
  assert.throws(
    () => parseIndexEntries(Buffer.alloc(0)),
    (error: SecurityGateError) => error.code === "INVALID_INDEX",
  );
});

test("assertExternalVerifier sans racine de vérificateur refuse de s'auto-vérifier", () => {
  // Le défaut désigne l'arbre qui contient le script : vérifier le dépôt
  // courant avec le vérificateur du dépôt courant est une auto-attestation.
  assert.throws(
    () => assertExternalVerifier(REPO_ROOT),
    (error: SecurityGateError) => {
      assert.equal(error.code, "UNTRUSTED_VERIFIER_LOCATION");
      return true;
    },
  );
  // Un vérificateur réellement externe au sujet est accepté.
  const outside = tempRoot("boby-verifier-outside-");
  const result = assertExternalVerifier(outside, REPO_ROOT);
  assert.equal(result.verifier, REPO_ROOT);
});

test("parseShellTrace sans alias ni token refuse la trace", () => {
  const trace = "+ boby-xtrace:deadbeefdeadbeefdeadbeefdeadbeef:/tmp/x.sh:1:\n";
  // Le token est obligatoire : sans lui, aucune trace n'est convertie en hits
  // (sinon n'importe quelle sortie pourrait créditer des lignes).
  assert.throws(() => parseShellTrace(trace), /token xtrace invalide/);
  assert.throws(() => parseShellTrace(trace, new Map(), "pas-un-token"), /token xtrace invalide/);
});

test("expandContinuationHits sans nom de fichier reste sur les hits exacts", () => {
  const source = Buffer.from([
    "#!/bin/bash",
    "printf '%s' \\",
    "  bonjour",
    "",
  ].join("\n"));
  // Hit xtrace sur l'en-tête de la continuation, sans opérateur de contrôle :
  // la ligne de suite est créditée avec le même compteur.
  const raw = new Map([[2, 1]]);
  const expanded = expandContinuationHits(source, raw);
  assert.equal(expanded.get(2), 1);
  assert.equal(expanded.get(3), 1);
  // Aucune ligne inventée hors du groupe de continuation.
  assert.equal(expanded.has(1), false);
});

test("prepareCoverageContext sans options Git remonte l'échec Git tel quel", () => {
  const root = tempRoot("boby-nogit-");
  // Hors dépôt Git : la première commande échoue et son stderr réel est
  // reporté, jamais remplacé par un contexte vide.
  assert.throws(
    () => prepareCoverageContext({ root, base: "HEAD", target: "INDEX" }),
    (error: DiffCoverageError) => {
      assert.equal(error.code, "GIT_STATE_INVALID");
      assert.match(error.message, /^git rev-parse --show-toplevel a échoué: /);
      assert.match(error.message, /not a git repository/i);
      return true;
    },
  );
});

test("validateIstanbulItem refuse une fonction dont l'intervalle n'est pas un objet", () => {
  // `fnMap[id].loc` absent ou scalaire : aucune région de fonction ne peut être
  // construite, donc l'entrée est refusée au lieu d'être ignorée en silence
  // (une fonction sans intervalle créditerait des lignes arbitraires).
  for (const loc of [undefined, 42, "1:1", null, true]) {
    assert.throws(
      () => validateIstanbulItem({
        statementMap: {},
        s: {},
        fnMap: { "0": loc === undefined ? {} : { loc } },
        f: { "0": 1 },
      }),
      (error: DiffCoverageError) => {
        assert.equal(error.code, "INVALID_COVERAGE_MAP");
        assert.match(error.message, /^coverage\.fnMap\.0\.loc: intervalle invalide$/);
        return true;
      },
    );
  }
  // Une fonction correctement bornée produit bien une région comptabilisée.
  const regions = validateIstanbulItem({
    statementMap: {},
    s: {},
    fnMap: { "0": { loc: { start: { line: 1, column: 0 }, end: { line: 4, column: 1 } } } },
    f: { "0": 3 },
  });
  assert.equal(regions.length, 1);
  assert.equal(regions[0].kind, "function");
  assert.equal(regions[0].hits, 3);
});

test("hitForJavaScriptLine sans candidat ne crédite aucune ligne", () => {
  const regions = [{
    kind: "statement",
    span: { start: { line: 3, column: 0 }, end: { line: 3, column: 9 } },
    hits: 0,
  }];
  // Aucun rapport fourni : la ligne exécutable reste non couverte. Un défaut
  // permissif ici transformerait toute absence de rapport en couverture.
  assert.equal(hitForJavaScriptLine(3, regions), 0);
  // Un rapport qui touche la ligne la crédite.
  assert.ok(hitForJavaScriptLine(3, regions, [[{ ...regions[0], hits: 4 }]]) > 0);
});

test("runShellCoverage sans dépendances lit l'environnement et refuse le daemon runtime", () => {
  const saved = {
    build: process.env.BOBY_BUILD_DOCKER_HOST,
    docker: process.env.DOCKER_HOST,
    image: process.env.BOBY_SHELL_COVERAGE_IMAGE,
  };
  const out = join(tempRoot("boby-shellcov-"), "shell-coverage.json");
  try {
    // Image invalide : la garde d'entrée refuse avant tout appel Docker. Elle
    // sert ici à prouver que l'endpoint retenu vient bien de l'environnement.
    process.env.BOBY_SHELL_COVERAGE_IMAGE = "//image invalide";

    // 1) BOBY_BUILD_DOCKER_HOST prime sur DOCKER_HOST.
    process.env.BOBY_BUILD_DOCKER_HOST = "unix:///run/user/1000/boby-build-test/n/docker.sock";
    process.env.DOCKER_HOST = "unix:///run/user/1000/boby-docker/docker.sock";
    assert.throws(() => runShellCoverage({ out }), /image shell coverage invalide/);

    // 2) Sans BOBY_BUILD_DOCKER_HOST, DOCKER_HOST est retenu — et s'il désigne
    //    le daemon runtime Boby, la mesure est refusée (fail-closed).
    delete process.env.BOBY_BUILD_DOCKER_HOST;
    assert.throws(() => runShellCoverage({ out }), /daemon runtime Boby interdit/);

    // 3) Aucune variable : l'endpoint par défaut est le socket partagé, qui
    //    n'est pas le runtime Boby, donc seule l'image reste refusée.
    delete process.env.DOCKER_HOST;
    assert.throws(() => runShellCoverage({ out }), /image shell coverage invalide/);

    // 4) Un endpoint de build/test qui contient le segment runtime est refusé
    //    même quand il vient de BOBY_BUILD_DOCKER_HOST.
    process.env.BOBY_BUILD_DOCKER_HOST = "unix:///run/user/1000/boby-docker/docker.sock";
    assert.throws(() => runShellCoverage({ out }), /daemon runtime Boby interdit/);
  } finally {
    for (const [key, value] of [
      ["BOBY_BUILD_DOCKER_HOST", saved.build],
      ["DOCKER_HOST", saved.docker],
      ["BOBY_SHELL_COVERAGE_IMAGE", saved.image],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("buildShellReport sans moteur produit un rapport sans identité de moteur", () => {
  const report = buildShellReport(REPO_ROOT, new Map());
  assert.equal(report.version, 1);
  assert.equal(report.adapter, "boby-bash-xtrace-v2");
  // `engine` par défaut à null : un rapport non rattaché à un daemon ne
  // prétend pas l'être.
  assert.equal(report.engine, null);
  const paths = Object.keys(report.files);
  assert.ok(paths.length > 0);
  for (const path of paths) {
    assert.match(report.files[path].source_sha256, /^[a-f0-9]{64}$/);
    // Aucun hit sans trace : la carte vide ne crédite rien.
    assert.deepEqual(report.files[path].hits, {});
  }
});
