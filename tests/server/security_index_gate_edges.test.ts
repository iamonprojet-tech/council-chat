// Bords fail-closed de `security-index-gate.mjs` non couverts par
// `security_index_gate.test.ts` / `security_index_gate_pure.test.ts` :
// environnement Git sans PATH, clauses de policy dont le pin est ABSENT (et
// non seulement mal formé), rapports de scanners dont les champs attendus
// manquent, lock npm sans intégrité, et références conteneur dupliquées.
//
// 100 % hors ligne : aucun scanner réel n'est lancé (double `bwrapRun`).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import {
  SecurityGateError,
  bwrapRun,
  loadTrustedAssets,
  reportSecurityGateFailure,
  runSecretAndSastScanners,
  runSecurityIndexGate,
  sha256,
  snapshotIndex,
  validateContainerPins,
  validateNodeLock,
  validatePolicy,
} from "../../scripts/security-index-gate.mjs";
import { linuxOnly } from "../../src/server/test_helpers/linux_only.ts";
const LINUX_SECURITY_GATE = linuxOnly("procfs (/proc/<pid>/syscall), bubblewrap et PATH_MAX 4096 — gate sécurité Linux");

const ROOT = resolve(import.meta.dirname, "../..");

function scratch(t, prefix = "boby-security-edge-") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(path, value, mode = 0o600) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, value, { mode });
  chmodSync(path, mode);
}

function expectCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof SecurityGateError, `${error} n'est pas une SecurityGateError`);
    assert.equal(error.code, code, `${error.code} !== ${code} (${error.message})`);
    return true;
  });
}

function basePolicy() {
  return structuredClone(loadTrustedAssets().policy);
}

function git(root, args) {
  const result = spawnSync("/usr/bin/git", args, {
    cwd: root,
    env: {
      PATH: "/usr/bin:/bin",
      HOME: join(root, ".home"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
    },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `${args.join(" ")} rc=${result.status}: ${result.stderr}`);
  return result.stdout.trim();
}

function createIndexFixture(t) {
  const root = scratch(t, "boby-security-edge-index-");
  git(root, ["init", "-q"]);
  for (const rel of [
    "security/index-gate/policy.json",
    "security/index-gate/gitleaks.toml",
    "security/index-gate/semgrep.yml",
  ]) {
    const dest = join(root, rel);
    mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
    copyFileSync(join(ROOT, rel), dest);
  }
  write(join(root, "package.json"), `${JSON.stringify({ name: "fixture", private: true })}\n`);
  write(join(root, "package-lock.json"), `${JSON.stringify({
    name: "fixture", lockfileVersion: 3, requires: true,
    packages: { "": { name: "fixture" } },
  })}\n`);
  write(join(root, "src/app.ts"), "export const safe = true;\n");
  git(root, ["add", "-A"]);
  git(root, ["-c", "user.name=Boby Test", "-c", "user.email=boby@example.invalid", "commit", "-qm", "base"]);
  return root;
}

test("snapshotIndex sans PATH dans l'environnement source garde un PATH système", (t) => {
  const repo = createIndexFixture(t);
  // `safeGitEnv` doit fournir un PATH de repli : sans lui, les commandes Git
  // (qui n'héritent d'AUCUNE variable du processus) perdraient leurs auxiliaires.
  // L'environnement source ne porte donc volontairement pas de PATH ici.
  const subject = snapshotIndex(repo, scratch(t), {});
  assert.equal(readFileSync(join(subject.snapshot, "src/app.ts"), "utf8"), "export const safe = true;\n");
  assert.equal(subject.entries.length, subject.manifest.length);
  assert.deepEqual(subject.sourceEnv, {});
});

test("un échec Git binaire est haché tel quel, sans conversion de texte", (t) => {
  const repo = createIndexFixture(t);
  const tools = scratch(t);
  const stderrBytes = Buffer.from([0xff, 0xfe, 0x65, 0x72, 0x72, 0x0a]);
  // Doublure du binaire Git : elle délègue tout au vrai Git sauf `ls-files`,
  // lu en binaire par la gate. Son stderr n'est PAS de l'UTF-8 : si la gate
  // le convertissait en chaîne avant de le hacher, l'empreinte changerait.
  const fakeGit = join(tools, "git-double");
  write(fakeGit, [
    "#!/bin/bash",
    'for argument in "$@"; do',
    '  if [ "$argument" = ls-files ]; then',
    "    printf '\\377\\376err\\n' >&2",
    "    exit 3",
    "  fi",
    "done",
    'exec /usr/bin/git "$@"',
    "",
  ].join("\n"), 0o700);

  const assets = loadTrustedAssets();
  const doubled = {
    ...assets,
    policy: {
      ...structuredClone(assets.policy),
      tools: { ...structuredClone(assets.policy.tools), git: { path: fakeGit } },
    },
  };
  assert.throws(
    () => snapshotIndex(repo, scratch(t), process.env, doubled),
    (error) => {
      assert.equal(error.code, "COMMAND_FAILED");
      assert.equal(error.details.stderr_sha256, sha256(stderrBytes));
      assert.equal(error.details.stdout_sha256, sha256(Buffer.alloc(0)));
      assert.match(error.message, /a échoué \(exit=3\)$/);
      return true;
    },
  );
});

test("un INDEX dont la copie diffère de la lecture vive est refusé", LINUX_SECURITY_GATE, (t) => {
  const repo = createIndexFixture(t);
  const tools = scratch(t);
  // `/proc/<pid>/syscall` est un fichier régulier (nlink 1, non lien) que la
  // gate accepte comme index, mais dont la copie ne rend pas le même contenu
  // que la lecture directe : procfs annonce une taille nulle, donc `copyFileSync`
  // produit un fichier vide là où `readFileSync` a lu la ligne complète. La
  // divergence est STRUCTURELLE, pas temporelle : aucune course à gagner.
  const mutating = `/proc/${process.pid}/syscall`;
  const fakeGit = join(tools, "git-index-double");
  write(fakeGit, [
    "#!/bin/bash",
    'case "$*" in',
    `  *"--git-path index"*) printf '%s\\n' ${JSON.stringify(mutating)}; exit 0;;`,
    "esac",
    'exec /usr/bin/git "$@"',
    "",
  ].join("\n"), 0o700);

  const assets = loadTrustedAssets();
  const doubled = {
    ...assets,
    policy: {
      ...structuredClone(assets.policy),
      tools: { ...structuredClone(assets.policy.tools), git: { path: fakeGit } },
    },
  };
  expectCode(() => snapshotIndex(repo, scratch(t), process.env, doubled), "SUBJECT_CHANGED");
});

test("un scanner qui dépasse son budget est classé SCANNER_TIMEOUT", LINUX_SECURITY_GATE, (t) => {
  const root = scratch(t);
  const snapshot = join(root, "snapshot");
  const trusted = join(root, "trusted");
  const reports = join(root, "reports");
  for (const path of [snapshot, trusted, reports]) mkdirSync(path, { mode: 0o700 });
  // Doublure de bubblewrap qui ne rend jamais la main : seul le budget
  // `scanner_timeout_ms` peut interrompre le scan, et le code d'erreur doit
  // le distinguer d'un échec ordinaire (sinon un scanner bloqué serait
  // indiscernable d'un scanner en panne).
  const slowBwrap = join(root, "bwrap-lent");
  write(slowBwrap, "#!/bin/sh\nexec /usr/bin/sleep 30\n", 0o700);
  const subject = {
    repoRoot: root,
    snapshot,
    trusted: { root: trusted },
    policy: { tools: { bubblewrap: { path: slowBwrap } }, limits: { scanner_timeout_ms: 250 } },
  };
  assert.throws(
    () => bwrapRun(subject, "/tool", [], { reports }),
    (error) => {
      assert.equal(error.code, "SCANNER_TIMEOUT");
      assert.match(error.message, /a échoué \(exit=SIGTERM\)$/);
      return true;
    },
  );
});

test("validatePolicy refuse un pin de bundle ou d'allowlist ABSENT, pas seulement invalide", () => {
  // Racine de bundle absente : le défaut "" n'est pas un chemin absolu.
  const noTreeRoot = basePolicy();
  delete noTreeRoot.tools.semgrep.tree_root;
  expectCode(() => validatePolicy(noTreeRoot), "INVALID_POLICY");

  // Racine et binaire cohérents mais empreinte d'arbre absente : le défaut ""
  // ne satisfait jamais le motif sha256.
  const noTreeSha = basePolicy();
  delete noTreeSha.tools.semgrep.tree_sha256;
  expectCode(() => validatePolicy(noTreeSha), "INVALID_POLICY");

  // Allowlist TruffleHog sans empreinte brute : refusée comme une empreinte
  // malformée (aucune tolérance pour le champ manquant).
  const noRawSha = basePolicy();
  noRawSha.trufflehog_allowlist = [{ detector: "AWS", path: "src/x.ts", line: 3 }];
  expectCode(() => validatePolicy(noRawSha), "INVALID_POLICY");
});

function scannerSubject(root) {
  const policy = basePolicy();
  policy.trufflehog_allowlist = [];
  const snapshot = join(root, "snapshot");
  const trusted = join(root, "trusted");
  mkdirSync(snapshot, { recursive: true, mode: 0o700 });
  mkdirSync(trusted, { recursive: true, mode: 0o700 });
  return { repoRoot: root, snapshot, trusted: { root: trusted }, policy };
}

function stub({ gitleaks, gitleaksStatus, truffle = [], truffleStatus, semgrep = "{\"results\":[],\"errors\":[]}", semgrepStatus = 0 }) {
  return (_subject, tool, _args, options) => {
    if (tool.includes("gitleaks")) {
      if (gitleaks !== undefined) {
        write(join(options.reports, "gitleaks.raw.json"), JSON.stringify(gitleaks));
      }
      return { status: gitleaksStatus, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
    }
    if (tool.includes("trufflehog")) {
      return {
        status: truffleStatus,
        stdout: Buffer.from(truffle.map((item) => JSON.stringify(item)).join("\n")),
        stderr: Buffer.alloc(0),
      };
    }
    return { status: semgrepStatus, stdout: Buffer.from(semgrep), stderr: Buffer.alloc(0) };
  };
}

test("rapport Gitleaks absent ou aux champs manquants reste normalisé et trié", (t) => {
  const root = scratch(t);
  const subject = scannerSubject(root);

  // Gitleaks n'écrit aucun rapport quand il ne trouve rien : l'absence de
  // fichier vaut liste vide, elle ne fait pas échouer la lecture.
  const clean = runSecretAndSastScanners(subject, root, {
    bwrapRun: stub({ gitleaksStatus: 0, truffleStatus: 0 }),
  });
  assert.equal(clean[0].id, "gitleaks");
  assert.equal(clean[0].status, "PASS");
  assert.equal(clean[0].finding_count, 0);
  assert.equal(existsSync(join(root, "scanner-reports/gitleaks.raw.json")), false);

  rmSync(join(root, "scanner-reports"), { recursive: true, force: true });
  // Champs absents dans le rapport : chaque finding est normalisé vers des
  // valeurs neutres au lieu de propager `undefined` dans la preuve. Deux
  // findings strictement identiques doivent rester côte à côte (tri stable
  // exigeant que le comparateur reconnaisse l'égalité).
  const noisy = runSecretAndSastScanners(subject, root, {
    bwrapRun: stub({
      gitleaksStatus: 7,
      truffleStatus: 0,
      gitleaks: [
        { RuleID: "a-rule", File: "src/a.ts", StartLine: 1 },
        {},
        { RuleID: "a-rule", File: "src/a.ts", StartLine: 1 },
        { RuleID: "z-rule", File: "src/z.ts", StartLine: 9 },
      ],
    }),
  });
  assert.equal(noisy[0].status, "FAIL");
  assert.deepEqual(noisy[0].findings, [
    { rule: "", path: "", line: 0 },
    { rule: "a-rule", path: "src/a.ts", line: 1 },
    { rule: "a-rule", path: "src/a.ts", line: 1 },
    { rule: "z-rule", path: "src/z.ts", line: 9 },
  ]);
  assert.equal(noisy[0].exit_code, 7);
});

test("findings TruffleHog acceptent DetectorType et la casse Filesystem, mais pas l'absence de source", (t) => {
  const root = scratch(t);
  const subject = scannerSubject(root);
  const raw = "aws-key-jamais-persistee";
  const checks = runSecretAndSastScanners(subject, root, {
    bwrapRun: stub({
      gitleaksStatus: 0,
      truffleStatus: 183,
      truffle: [
        // Ni DetectorName ni clés Filesystem minuscules : la forme alternative
        // du rapport doit produire exactement le même finding normalisé.
        {
          DetectorType: "AWS",
          RawV2: "",
          Raw: raw,
          SourceMetadata: { Data: { Filesystem: { File: "./src/a.ts", Line: 4 } } },
        },
      ],
    }),
  });
  const trufflehog = checks.find((check) => check.id === "trufflehog");
  assert.deepEqual(trufflehog.findings, [
    { detector: "AWS", path: "src/a.ts", line: 4, raw_sha256: sha256(raw) },
  ]);
  assert.equal(trufflehog.observed_count, 1);
  assert.equal(trufflehog.allowlisted_count, 0);
  assert.ok(!JSON.stringify(checks).includes(raw));

  rmSync(join(root, "scanner-reports"), { recursive: true, force: true });
  // Une source et un secret valides sans aucun identifiant de détecteur restent
  // un rapport externe incomplet : la gate ne leur attribue pas un nom inventé.
  expectCode(() => runSecretAndSastScanners(subject, root, {
    bwrapRun: stub({
      gitleaksStatus: 0,
      truffleStatus: 183,
      truffle: [{
        Raw: raw,
        SourceMetadata: { Data: { Filesystem: { file: "src/a.ts", line: 4 } } },
      }],
    }),
  }), "INVALID_SCANNER_REPORT");

  rmSync(join(root, "scanner-reports"), { recursive: true, force: true });
  // Finding sans métadonnée de source : chemin et ligne inconnus, donc
  // impossible à allowlister exactement — la gate ferme au lieu d'inventer.
  expectCode(() => runSecretAndSastScanners(subject, root, {
    bwrapRun: stub({
      gitleaksStatus: 0,
      truffleStatus: 183,
      truffle: [{ DetectorName: "AWS", Raw: raw }],
    }),
  }), "INVALID_SCANNER_REPORT");
});

test("rapport Semgrep sans clé d'erreurs ni champs de finding reste exploitable", (t) => {
  const root = scratch(t);
  const subject = scannerSubject(root);
  // `errors` absent (et non `[]`) vaut zéro erreur ; un résultat sans
  // `check_id`, `path`, `start` ni `extra` est normalisé, pas ignoré.
  const checks = runSecretAndSastScanners(subject, root, {
    bwrapRun: stub({
      gitleaksStatus: 0,
      truffleStatus: 0,
      semgrep: JSON.stringify({ results: [{}] }),
      semgrepStatus: 1,
    }),
  });
  const semgrep = checks.find((check) => check.id === "semgrep-local");
  assert.equal(semgrep.status, "FAIL");
  assert.deepEqual(semgrep.findings, [{ rule: "", path: "", line: 0, severity: "" }]);
  assert.equal(semgrep.exit_code, 1);
});

test("validateNodeLock refuse une intégrité absente et une dépendance racine hors lock", (t) => {
  const root = scratch(t);
  // `integrity` absent : le défaut "" ne satisfait jamais le motif SRI.
  write(join(root, "package.json"), `${JSON.stringify({})}\n`);
  write(join(root, "package-lock.json"), `${JSON.stringify({
    lockfileVersion: 3,
    packages: {
      "": {},
      "node_modules/left-pad": {
        version: "1.0.0",
        resolved: "https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz",
      },
    },
  })}\n`);
  expectCode(() => validateNodeLock(root, { npm_install_scripts: [] }), "INVALID_NODE_LOCK");

  // Graphe du paquet racine cohérent avec package.json mais dépendance absente
  // du lock : le message doit désigner la racine par "." et nommer la dépendance.
  write(join(root, "package.json"), `${JSON.stringify({ dependencies: { absente: "^1" } })}\n`);
  write(join(root, "package-lock.json"), `${JSON.stringify({
    lockfileVersion: 3,
    packages: { "": { dependencies: { absente: "^1" } } },
  })}\n`);
  assert.throws(
    () => validateNodeLock(root, { npm_install_scripts: [] }),
    (error) => {
      assert.equal(error.code, "INVALID_NODE_LOCK");
      assert.equal(error.message, "dépendance npm absente du lock: . -> absente");
      return true;
    },
  );
});

function imagesFile(lines) {
  return ["services:", ...lines.flatMap((reference, index) => [
    `  s${index}:`,
    `    image: ${reference}`,
  ]), ""].join("\n");
}

test("validateContainerPins ordonne des références dupliquées et tolère une allowlist absente", (t) => {
  const root = scratch(t);
  write(join(root, "a.yml"), imagesFile(["middle:1"]));
  // Même fichier, même référence répétée : seul un comparateur reconnaissant
  // l'égalité totale (chemin ET référence) produit un ordre stable.
  write(join(root, "b.yml"), imagesFile(["zeta:1", "zeta:1", "alpha:1"]));

  // Second arbre : deux références du même fichier dans l'ordre inverse de
  // l'ordre attendu, ce qui force le comparateur secondaire à départager
  // aussi dans le sens décroissant.
  const other = scratch(t);
  write(join(other, "a.yml"), imagesFile(["middle:1", "zeta:1"]));
  write(join(other, "b.yml"), imagesFile(["alpha:1", "alpha:1"]));
  assert.throws(
    () => validateContainerPins(other, { legacy_unpinned_images: [] }),
    (error) => {
      assert.deepEqual(error.details, [
        { path: "a.yml", reference: "middle:1" },
        { path: "a.yml", reference: "zeta:1" },
        { path: "b.yml", reference: "alpha:1" },
        { path: "b.yml", reference: "alpha:1" },
      ]);
      return true;
    },
  );

  // Le parcours descend dans un sous-répertoire avant de lire le fichier
  // voisin, alors que "a-b.yml" précède "a/z.yml" en ordre lexicographique
  // ('-' < '/'). L'ordre rapporté doit donc être celui des chemins, pas celui
  // du parcours : c'est la seule garantie qui rend l'allowlist comparable.
  const nested = scratch(t);
  write(join(nested, "a/z.yml"), imagesFile(["zeta:1"]));
  write(join(nested, "a-b.yml"), imagesFile(["middle:1"]));
  assert.throws(
    () => validateContainerPins(nested, { legacy_unpinned_images: [] }),
    (error) => {
      assert.deepEqual(error.details, [
        { path: "a-b.yml", reference: "middle:1" },
        { path: "a/z.yml", reference: "zeta:1" },
      ]);
      return true;
    },
  );

  // Policy sans clé `legacy_unpinned_images` : le défaut est la liste vide,
  // donc toute référence non pinnée diverge et est rapportée triée.
  assert.throws(
    () => validateContainerPins(root, {}),
    (error) => {
      assert.equal(error.code, "UNPINNED_CONTAINER");
      assert.deepEqual(error.details, [
        { path: "a.yml", reference: "middle:1" },
        { path: "b.yml", reference: "alpha:1" },
        { path: "b.yml", reference: "zeta:1" },
        { path: "b.yml", reference: "zeta:1" },
      ]);
      return true;
    },
  );

  // Le même multiensemble déclaré dans le désordre est accepté : le tri de
  // l'attendu doit aussi départager deux entrées identiques.
  const waived = validateContainerPins(root, {
    legacy_unpinned_images: [
      { path: "a.yml", reference: "middle:1" },
      { path: "b.yml", reference: "zeta:1" },
      { path: "b.yml", reference: "zeta:1" },
      { path: "b.yml", reference: "alpha:1" },
    ],
  });
  assert.equal(waived.legacy_waived.length, 4);

  // Une occurrence de moins que l'observé reste une divergence : les doublons
  // ne sont pas dédupliqués en silence.
  expectCode(() => validateContainerPins(root, {
    legacy_unpinned_images: [
      { path: "a.yml", reference: "middle:1" },
      { path: "b.yml", reference: "alpha:1" },
      { path: "b.yml", reference: "zeta:1" },
    ],
  }), "UNPINNED_CONTAINER");
});

// Longueur maximale d'un chemin Linux (PATH_MAX - 1, l'octet nul exclu) et
// suffixe ajouté par `mkdtempSync(join(out, "run-"))`.
const MAX_PATH = 4095;
const RUN_SUFFIX = "/run-XXXXXX".length;

function deepDirectory(base, length) {
  assert.ok(base.length + 1 < length, `racine temporaire trop longue: ${base.length} >= ${length}`);
  let current = base;
  while (current.length + 1 + 200 < length) {
    current = join(current, "d".repeat(200));
    mkdirSync(current, { recursive: true, mode: 0o700 });
  }
  current = join(current, "d".repeat(length - current.length - 1));
  mkdirSync(current, { recursive: true, mode: 0o700 });
  // Tout le test repose sur une longueur EXACTE : un chemin d'un caractère de
  // moins ne franchirait plus PATH_MAX et le scénario testé n'existerait pas.
  assert.equal(current.length, length);
  return current;
}

test("un artefact sensible impossible à supprimer masque l'erreur d'origine", LINUX_SECURITY_GATE, (t) => {
  // Répertoire de preuve calibré : dans le répertoire de run, "snapshot" et
  // "result.json" tiennent sous PATH_MAX, mais "subject.index" le dépasse.
  // Le rapporteur reçoit l'erreur originale puis prouve que l'échec du
  // nettoyage garde la priorité et le code causal.
  const out = deepDirectory(scratch(t), MAX_PATH - "/subject.index".length + 1 - RUN_SUFFIX);
  const runRoot = mkdtempSync(join(out, "run-"));
  assert.throws(
    () => reportSecurityGateFailure(
      runRoot,
      undefined,
      new SecurityGateError("copie INDEX impossible", "ENAMETOOLONG"),
    ),
    (error) => {
      assert.equal(error.code, "ENAMETOOLONG");
      assert.deepEqual(error.details, { original_code: "ENAMETOOLONG" });
      const proof = JSON.parse(readFileSync(join(error.artifact_dir, "result.json"), "utf8"));
      assert.equal(proof.verdict, "ERROR");
      assert.equal(proof.code, "ENAMETOOLONG");
      assert.equal(proof.release_eligible, false);
      assert.equal(proof.subject, null);
      return true;
    },
  );
});
