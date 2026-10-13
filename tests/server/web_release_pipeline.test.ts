// Chemins de refus du pipeline `runWebRelease` de scripts/build-web-release.mjs.
//
// Le chemin nominal est déjà exercé (scripts/coverage-suite.mjs lance
// `build-web-release.mjs --repo .`). Ce fichier éprouve les REFUS : toolchain
// non fiable, inventaires npm illisibles/divergents/incomplets, builds en
// échec, non-déterminisme, et mutation du sujet pendant la build.
//
// Rien n'est simulé : chaque test construit un dépôt Git réel sous /tmp, avec
// un `node_modules` réel dont `vite/bin/vite.js` est le seul point d'injection
// (la commande de build de la cage fait `await import(.../vite/bin/vite.js)`),
// puis appelle le vrai `runWebRelease`, qui lance de vrais `bwrap`, `npm ls` et
// `node`. Les leviers utilisés sont mesurés, pas devinés :
//   - un user namespace non privilégié fait apparaître les fichiers root en
//     uid 65534, ce qui suffit à rendre la toolchain non fiable ;
//   - `npm ls` sort 1 dès qu'un problème n'est pas préfixé `extraneous:` ;
//   - dépasser le `maxBuffer` de 64 Mio de spawnSync rend
//     `{status: null, signal: "SIGTERM", error: ENOBUFS}` ;
//   - `/proc/self/mountinfo` expose, dans la cage, le chemin SOURCE du bind de
//     sortie sur l'hôte : c'est un discriminant première/seconde build
//     totalement déterministe (`web-dist` vs `web-dist-second`), sans horloge
//     ni aléatoire.

import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

import { runWebRelease, WebReleaseError } from "../../scripts/build-web-release.mjs";
import { linuxOnly } from "../../src/server/test_helpers/linux_only.ts";
const LINUX_BWRAP_RELEASE = linuxOnly("bwrap(1) bubblewrap — la release web s'exécute dans une cage /usr/bin/bwrap");

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = realpathSync.native(join(MODULE_DIR, "..", ".."));
const RELEASE_SCRIPT = join(REPO_ROOT, "scripts", "build-web-release.mjs");
const GIT_BIN = "/usr/bin/git";

const scratchRoots: string[] = [];

function scratch(prefix: string): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  scratchRoots.push(root);
  return root;
}

after(() => {
  for (const root of scratchRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type CodedError = Error & { code?: string; artifact_dir?: string };

interface FixtureOptions {
  /** Corps de `node_modules/vite/bin/vite.js` : le seul code exécuté dans la cage. */
  viteStub?: string;
  /** `vite` déclare fsevents en dépendance obligatoire (sinon : optionnelle `^2.3.2`). */
  viteFseventsRequired?: boolean;
  /** Dépendances déclarées par `node_modules/vite/node_modules/fsevents`. */
  nestedFseventsDeps?: Record<string, string> | null;
  /** Mutation du `node_modules` réel, après installation et après le commit. */
  mutate?: (paths: { repo: string; out: string; nm: string }) => void;
}

/**
 * Instantané de sortie nominal : un unique `index.html`, écrit par le stub sous
 * l'umask 0o077 imposé par la commande de build, donc accepté par
 * `validateReleaseOutput`.
 */
const NOMINAL_STUB =
  'import { mkdirSync, writeFileSync } from "node:fs";\n' +
  'const out = process.env.BOBY_RELEASE_WEB_DIST;\n' +
  'mkdirSync(out, { recursive: true });\n' +
  'writeFileSync(out + "/index.html", "<!doctype html><html><body>ok</body></html>\\n");\n';

/**
 * Préambule de stub qui lit dans `/proc/self/mountinfo` le chemin hôte lié sur
 * le répertoire de sortie. `source` vaut `<runRoot>/web-dist` à la première
 * build et `<runRoot>/web-dist-second` à la seconde.
 */
const MOUNTINFO_STUB_PREFIX =
  'import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";\n' +
  'const out = process.env.BOBY_RELEASE_WEB_DIST;\n' +
  'const line = readFileSync("/proc/self/mountinfo", "utf8").split("\\n")' +
  '.find((entry) => entry.includes(" " + out + " "));\n' +
  'if (!line) throw new Error("bind de sortie introuvable dans mountinfo");\n' +
  'const source = line.split(" ")[3];\n' +
  'mkdirSync(out, { recursive: true });\n';

/** Intégrité npm déterministe et conforme au format exigé par `validateNodeLock`. */
function integrity(seed: string): string {
  return `sha512-${createHash("sha512").update(seed).digest("base64")}`;
}

function lockEntry(name: string, version: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version,
    resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
    integrity: integrity(`${name}@${version}`),
    ...extra,
  };
}

function git(repo: string, args: string[]): string {
  return execFileSync(GIT_BIN, args, {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "boby-fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "boby-fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
    },
  });
}

/**
 * Dépôt-fixture minimal accepté de bout en bout par `runWebRelease`.
 *
 * Contraintes dures du gate, toutes vérifiées ici :
 *   - l'INDEX doit contenir `security/index-gate/{policy.json,gitleaks.toml,
 *     semgrep.yml}` OCTET POUR OCTET identiques aux ancres externes chargées
 *     depuis la racine du module, plus `package.json` et `package-lock.json` ;
 *   - le `.gitignore` est obligatoire : sans lui `git add -A` indexerait
 *     `node_modules`, le snapshot le matérialiserait et le `mkdirSync` du
 *     snapshot casserait sur EEXIST ;
 *   - l'inventaire `hasInstallScript` du lock doit être exactement
 *     `policy.npm_install_scripts` ;
 *   - `node_modules` reste dans l'arbre de travail, non suivi.
 */
function makeFixture(options: FixtureOptions = {}): { repo: string; out: string; nm: string } {
  const viteStub = options.viteStub ?? NOMINAL_STUB;
  const nestedFseventsDeps = options.nestedFseventsDeps ?? null;
  const repo = scratch("boby-wrp-repo-");
  const out = scratch("boby-wrp-out-");

  const rootDependencies = { fsevents: "2.3.2", "node-pty": "1.1.0", vite: "5.4.0" };
  const pkg = {
    name: "boby-web-release-fixture",
    version: "1.0.0",
    private: true,
    dependencies: rootDependencies,
  };
  const viteDependencies = options.viteFseventsRequired === true
    ? { dependencies: { fsevents: "2.3.3" } }
    : { optionalDependencies: { fsevents: "^2.3.2" } };
  const nested = nestedFseventsDeps ? { dependencies: nestedFseventsDeps } : {};

  const packages: Record<string, unknown> = {
    "": { name: pkg.name, version: pkg.version, dependencies: rootDependencies },
    "node_modules/fsevents": lockEntry("fsevents", "2.3.2", { hasInstallScript: true, os: ["darwin"] }),
    "node_modules/node-pty": lockEntry("node-pty", "1.1.0", { hasInstallScript: true }),
    "node_modules/vite": lockEntry("vite", "5.4.0", viteDependencies),
    "node_modules/vite/node_modules/fsevents": lockEntry("fsevents", "2.3.3", {
      hasInstallScript: true,
      os: ["darwin"],
      ...nested,
    }),
  };
  for (const name of Object.keys(nestedFseventsDeps ?? {})) {
    packages[`node_modules/${name}`] = lockEntry(name, "1.0.0");
  }
  const lock = { name: pkg.name, version: pkg.version, lockfileVersion: 3, requires: true, packages };

  mkdirSync(join(repo, "security", "index-gate"), { recursive: true, mode: 0o755 });
  for (const asset of ["policy.json", "gitleaks.toml", "semgrep.yml"]) {
    const target = join(repo, "security", "index-gate", asset);
    copyFileSync(join(REPO_ROOT, "security", "index-gate", asset), target);
    chmodSync(target, 0o644);
  }
  writeFileSync(join(repo, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`, { mode: 0o644 });
  writeFileSync(join(repo, "package-lock.json"), `${JSON.stringify(lock, null, 2)}\n`, { mode: 0o644 });
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n", { mode: 0o644 });

  const nm = join(repo, "node_modules");
  const install = (relative: string, manifest: Record<string, unknown>, files: Record<string, string> = {}): void => {
    const directory = join(nm, ...relative.split("/"));
    mkdirSync(directory, { recursive: true, mode: 0o755 });
    writeFileSync(join(directory, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 });
    for (const [name, body] of Object.entries(files)) {
      const target = join(directory, ...name.split("/"));
      mkdirSync(dirname(target), { recursive: true, mode: 0o755 });
      writeFileSync(target, body, { mode: 0o644 });
    }
  };
  install("fsevents", { name: "fsevents", version: "2.3.2", os: ["darwin"] });
  install("node-pty", { name: "node-pty", version: "1.1.0" });
  install("vite", { name: "vite", version: "5.4.0", bin: { vite: "bin/vite.js" }, ...viteDependencies },
    { "bin/vite.js": viteStub });
  install("vite/node_modules/fsevents", { name: "fsevents", version: "2.3.3", os: ["darwin"], ...nested });
  for (const name of Object.keys(nestedFseventsDeps ?? {})) install(name, { name, version: "1.0.0" });

  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "fixture"]);

  options.mutate?.({ repo, out, nm });
  return { repo, out, nm };
}

/** Exécute `runWebRelease` et rend l'erreur observée, qui doit exister. */
function releaseFailure(fixture: { repo: string; out: string }): CodedError {
  let caught: CodedError | null = null;
  try {
    runWebRelease({ repo: fixture.repo, out: fixture.out });
  } catch (error) {
    caught = error as CodedError;
  }
  assert.ok(caught, "runWebRelease devait refuser cette fixture");
  return caught;
}

/** `result.json` scellé dans le répertoire d'artefacts du run en échec. */
function sealedResult(error: CodedError): Record<string, unknown> {
  assert.ok(error.artifact_dir, "un run en échec doit exposer son répertoire d'artefacts");
  return JSON.parse(readFileSync(join(error.artifact_dir as string, "result.json"), "utf8"));
}

function artifactText(error: CodedError, name: string): string {
  return readFileSync(join(error.artifact_dir as string, name), "utf8");
}

/**
 * Journal d'une build noyée : le flot du stub (70 Mio de « Z ») a été coupé au
 * maxBuffer de 64 Mio de spawnSync. On vérifie les deux bornes plutôt qu'une
 * taille exacte : le point de coupure dépend de la taille des lectures, mais
 * l'encadrement, lui, est une conséquence stricte du tampon.
 */
function assertTruncatedFlood(log: string): void {
  assert.ok(log.length >= 64 * 1024 * 1024, `journal trop court: ${log.length}`);
  assert.ok(log.length < 70 * 1024 * 1024, `journal non tronqué: ${log.length}`);
  const padding = "Z".repeat(4096);
  assert.ok(log.startsWith(padding) && log.endsWith(padding), "le journal doit être le flot du stub");
}

/** Paquet extraneous dont le sous-`node_modules` est un alias du vrai `vite/node_modules`. */
function plantAliasedExtraneous({ nm }: { nm: string }): void {
  mkdirSync(join(nm, "xx"), { recursive: true, mode: 0o755 });
  writeFileSync(join(nm, "xx", "package.json"), `${JSON.stringify({ name: "xx", version: "1.0.0" })}\n`,
    { mode: 0o644 });
  symlinkSync("../vite/node_modules", join(nm, "xx", "node_modules"));
}

test("toolchain: dans un user namespace, bwrap n'appartient plus à root et la build est refusée", LINUX_BWRAP_RELEASE, () => {
  // `bwrap --dev-bind / /` crée un user namespace : /usr/bin/bwrap, qui
  // appartient à root sur l'hôte, y apparaît en uid 65534 (non mappé), donc
  // `trustedExecutable` le déclare non fiable. Aucun binaire n'est falsifié.
  const scripts = scratch("boby-wrp-scripts-");
  const child = join(scripts, "release-child.mjs");
  writeFileSync(child,
    'const [script, repo, out] = process.argv.slice(2);\n' +
    'const { runWebRelease } = await import(script);\n' +
    'try {\n' +
    '  const result = runWebRelease({ repo, out });\n' +
    '  process.stdout.write(JSON.stringify({ verdict: result.verdict, sha256: result.output.sha256 }) + "\\n");\n' +
    '} catch (error) {\n' +
    '  process.stdout.write(JSON.stringify({ code: error.code, message: error.message }) + "\\n");\n' +
    '}\n', { mode: 0o600 });

  const caged = makeFixture();
  const inNamespace = spawnSync("/usr/bin/bwrap",
    ["--dev-bind", "/", "/", "--chdir", "/tmp", process.execPath, child, RELEASE_SCRIPT, caged.repo, caged.out],
    { encoding: "utf8", env: process.env });
  assert.equal(inNamespace.status, 0, inNamespace.stderr);
  assert.deepEqual(JSON.parse(inNamespace.stdout), {
    code: "TOOLCHAIN_MISMATCH",
    message: "outil de build non fiable: /usr/bin/bwrap",
  });

  // Contre-épreuve : le MÊME script enfant, sur une fixture identique, hors du
  // namespace, mène la release à son terme. Le namespace est le seul écart.
  const plain = makeFixture();
  const onHost = spawnSync(process.execPath, [child, RELEASE_SCRIPT, plain.repo, plain.out],
    { encoding: "utf8", env: process.env });
  assert.equal(onHost.status, 0, onHost.stderr);
  const passed = JSON.parse(onHost.stdout);
  assert.equal(passed.verdict, "PASS");
  assert.match(passed.sha256, /^[a-f0-9]{64}$/);
});

test("inventaire npm initial: le code 1 est toléré mais un écart non extraneous est refusé", LINUX_BWRAP_RELEASE, () => {
  // `npm ls --all --json` sort 1 quand un problème n'est pas préfixé
  // `extraneous:` : la garde ligne 454 doit donc évaluer `status !== 1`,
  // `signal` puis `error` avant de laisser passer l'inventaire.
  const fixture = makeFixture({
    mutate: ({ nm }) => rmSync(join(nm, "node-pty"), { recursive: true, force: true }),
  });
  const error = releaseFailure(fixture);
  assert.ok(error instanceof WebReleaseError);
  assert.equal(error.code, "INVALID_DEPENDENCY_TREE");
  // Le message prouve que l'inventaire a bien été LU (status 1 toléré) puis
  // rejeté par l'assainisseur, et non écarté comme « illisible ».
  assert.equal(
    error.message,
    "écart npm non extraneous: missing: node-pty@1.1.0, required by boby-web-release-fixture@1.0.0",
  );
  assert.deepEqual(sealedResult(error), {
    schema_version: "boby.web-release.v1",
    verdict: "FAIL",
    release_eligible: false,
    code: "INVALID_DEPENDENCY_TREE",
    error: "écart npm non extraneous: missing: node-pty@1.1.0, required by boby-web-release-fixture@1.0.0",
  });
});

test("inventaire npm initial illisible (ENOBUFS) : ni status ni sortie exploitables", LINUX_BWRAP_RELEASE, () => {
  // Un paquet extraneous au champ `version` démesuré : npm recopie le pkgid
  // environ trois fois dans sa sortie JSON, donc 23 Mio de version dépassent
  // le maxBuffer de 64 Mio de spawnSync => {status: null, signal: SIGTERM}.
  const fixture = makeFixture({
    mutate: ({ nm }) => {
      mkdirSync(join(nm, "boom"), { recursive: true, mode: 0o755 });
      writeFileSync(join(nm, "boom", "package.json"),
        JSON.stringify({ name: "boom", version: `1.0.0+${"Z".repeat(23 * 1024 * 1024)}` }), { mode: 0o644 });
    },
  });
  const error = releaseFailure(fixture);
  assert.equal(error.code, "INVALID_DEPENDENCY_TREE");
  assert.equal(error.message, "inventaire npm initial illisible");
  assert.equal(sealedResult(error).error, "inventaire npm initial illisible");
});

test("assainissement npm: un alias symlinké fait supprimer un paquet requis et l'inventaire final diverge", LINUX_BWRAP_RELEASE, () => {
  // `removeExtraneousDependencies` reconstruit le chemin signalé par npm et
  // appelle `rmSync` : celui-ci ne suit pas un symlink FINAL mais suit un
  // composant PARENT symlinké. Le paquet extraneous `xx`, dont le
  // sous-`node_modules` pointe sur `../vite/node_modules`, fait donc détruire
  // le vrai `vite/node_modules/fsevents`, requis par vite. Le second `npm ls`
  // sort alors 1 (`missing:`) : c'est un défaut réel de l'assainisseur.
  const fixture = makeFixture({ viteFseventsRequired: true, mutate: plantAliasedExtraneous });
  const error = releaseFailure(fixture);
  assert.equal(error.code, "INVALID_DEPENDENCY_TREE");
  assert.equal(error.message, "inventaire npm installé divergent");
  // Preuve du dégât collatéral : le premier inventaire n'avait signalé que
  // `xx` et l'entrée vue à travers l'alias, jamais le paquet réellement requis.
  assert.deepEqual(JSON.parse(artifactText(error, "npm-extraneous.json")), {
    packages: ["xx", "xx/node_modules/fsevents"],
    dangling_links: [],
  });
  assert.equal(sealedResult(error).error, "inventaire npm installé divergent");
});

test("assainissement npm: un paquet devenu extraneous entre les deux inventaires est refusé", LINUX_BWRAP_RELEASE, () => {
  // Même dégât collatéral, mais fsevents est optionnel en `^2.3.2` : après la
  // suppression du fsevents imbriqué, l'arête retombe sur
  // `node_modules/fsevents@2.3.2`, donc ni `missing:` ni `invalid:`. `npm ls`
  // sort 0 en signalant que `k`, seul dépendant du fsevents imbriqué, est
  // devenu extraneous : la garde ligne 479 doit évaluer `problems.length`.
  const fixture = makeFixture({ nestedFseventsDeps: { k: "^1.0.0" }, mutate: plantAliasedExtraneous });
  const error = releaseFailure(fixture);
  assert.equal(error.code, "INVALID_DEPENDENCY_TREE");
  assert.equal(error.message, "inventaire npm installé incomplet");
  assert.deepEqual(JSON.parse(artifactText(error, "npm-extraneous.json")), {
    packages: ["xx", "xx/node_modules/fsevents"],
    dangling_links: [],
  });
  assert.equal(sealedResult(error).error, "inventaire npm installé incomplet");
});

test("première build: une sortie qui noie le tampon est refusée et le signal est rapporté", LINUX_BWRAP_RELEASE, () => {
  // 70 Mio sur stdout dépassent le maxBuffer de 64 Mio : spawnSync rend
  // status null et signal SIGTERM. Le message doit donc rapporter le SIGNAL,
  // ce qu'un échec banal (status 1) ne prouverait pas.
  const fixture = makeFixture({ viteStub: 'process.stdout.write("Z".repeat(70 * 1024 * 1024));\n' });
  const error = releaseFailure(fixture);
  assert.equal(error.code, "BUILD_FAILED");
  assert.equal(error.message, "première build échouée (SIGTERM)");
  // Le journal scellé contient la sortie TRONQUÉE : au moins le tampon de
  // 64 Mio, strictement moins que les 70 Mio écrits par le stub. La build a
  // donc bien produit son flot avant d'être tuée.
  const firstLog = artifactText(error, "build-first.log");
  assertTruncatedFlood(firstLog);
  assert.equal(sealedResult(error).code, "BUILD_FAILED");
});

test("seconde build: seule la rebuild échoue, la première sortie ayant déjà été validée", LINUX_BWRAP_RELEASE, () => {
  // Les deux builds sont rigoureusement identiques (mêmes montages, même env,
  // /tmp neuf) : le seul discriminant est le chemin hôte du bind de sortie,
  // lisible dans /proc/self/mountinfo. Le stub ne noie sa sortie que pour
  // `web-dist-second`.
  const fixture = makeFixture({
    viteStub: MOUNTINFO_STUB_PREFIX +
      'writeFileSync(out + "/index.html", "<!doctype html><html><body>ok</body></html>\\n");\n' +
      'if (source.endsWith("web-dist-second")) process.stdout.write("Z".repeat(70 * 1024 * 1024));\n',
  });
  const error = releaseFailure(fixture);
  assert.equal(error.code, "BUILD_FAILED");
  assert.equal(error.message, "seconde build échouée (SIGTERM)");
  // La première build a réussi silencieusement — donc `validateReleaseOutput`
  // avait accepté sa sortie — et seule la seconde a noyé le tampon.
  assert.equal(artifactText(error, "build-first.log"), "");
  assertTruncatedFlood(artifactText(error, "build-second.log"));
  assert.equal(sealedResult(error).error, "seconde build échouée (SIGTERM)");
});

test("déterminisme: une sortie qui dépend du chemin de build est refusée", LINUX_BWRAP_RELEASE, () => {
  // Deux sorties valides mais différentes : le stub recopie dans index.html le
  // nom du répertoire de sortie lu dans mountinfo. Aucune horloge, aucun
  // aléatoire : l'écart est reproductible à l'identique.
  const varying = makeFixture({
    viteStub: MOUNTINFO_STUB_PREFIX +
      'writeFileSync(out + "/index.html",\n' +
      '  "<!doctype html><html><body>" + source.split("/").pop() + "</body></html>\\n");\n',
  });
  const error = releaseFailure(varying);
  assert.ok(error instanceof WebReleaseError);
  assert.equal(error.code, "NONDETERMINISTIC_BUILD");
  assert.equal(error.message, "build web non déterministe");
  assert.equal(sealedResult(error).code, "NONDETERMINISTIC_BUILD");

  // Contre-épreuve : le MÊME stub, lisant mountinfo de la même façon, mais
  // écrivant un contenu constant, mène la release à son terme. C'est bien la
  // différence de contenu, et non la lecture de mountinfo, qui fait échouer.
  const constant = makeFixture({
    viteStub: MOUNTINFO_STUB_PREFIX +
      'if (!source.endsWith("web-dist") && !source.endsWith("web-dist-second")) throw new Error(source);\n' +
      'writeFileSync(out + "/index.html", "<!doctype html><html><body>ok</body></html>\\n");\n',
  });
  const passed = runWebRelease({ repo: constant.repo, out: constant.out });
  assert.equal(passed.verdict, "PASS");
  assert.equal(passed.output.deterministic_rebuild, true);
  assert.deepEqual(passed.output.files.map((file: { path: string }) => file.path), ["index.html"]);
});

test("sujet: une mutation de HEAD pendant la build est détectée après coup", LINUX_BWRAP_RELEASE, () => {
  // Vrai TOCTOU : le sujet est instantané AVANT la build et relu APRÈS. La
  // fenêtre existe donc réellement ; pour l'éprouver sans délai arbitraire, la
  // mutation est synchronisée par rendez-vous à travers le répertoire de
  // sortie, seul point d'échange lecture-écriture entre la cage et l'hôte.
  const scripts = scratch("boby-wrp-rdv-");
  const helper = join(scripts, "mutate-head.mjs");
  writeFileSync(helper,
    'import { execFileSync } from "node:child_process";\n' +
    'import { existsSync, readdirSync, writeFileSync } from "node:fs";\n' +
    'import { join } from "node:path";\n' +
    'const [repo, outParent] = process.argv.slice(2);\n' +
    'const deadline = Date.now() + 60_000;\n' +
    'const poll = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);\n' +
    'for (;;) {\n' +
    '  if (Date.now() > deadline) { console.error("rendez-vous jamais atteint"); process.exit(1); }\n' +
    '  let ready = null;\n' +
    '  for (const name of readdirSync(outParent)) {\n' +
    '    const candidate = join(outParent, name, "web-dist-second");\n' +
    '    if (existsSync(join(candidate, ".rdv-ready"))) { ready = candidate; break; }\n' +
    '  }\n' +
    '  if (!ready) { poll(); continue; }\n' +
    '  execFileSync("/usr/bin/git", ["commit", "-q", "--allow-empty", "-m", "mutation"], {\n' +
    '    cwd: repo,\n' +
    '    env: { ...process.env, GIT_AUTHOR_NAME: "tiers", GIT_AUTHOR_EMAIL: "tiers@example.invalid",\n' +
    '      GIT_COMMITTER_NAME: "tiers", GIT_COMMITTER_EMAIL: "tiers@example.invalid",\n' +
    '      GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },\n' +
    '  });\n' +
    '  writeFileSync(join(ready, ".rdv-go"), "");\n' +
    '  process.exit(0);\n' +
    '}\n', { mode: 0o600 });

  const fixture = makeFixture({
    viteStub: MOUNTINFO_STUB_PREFIX +
      'if (source.endsWith("web-dist-second")) {\n' +
      '  writeFileSync(out + "/.rdv-ready", "");\n' +
      '  const deadline = Date.now() + 60_000;\n' +
      '  while (!existsSync(out + "/.rdv-go")) {\n' +
      '    if (Date.now() > deadline) throw new Error("rendez-vous non honoré");\n' +
      '    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);\n' +
      '  }\n' +
      '  unlinkSync(out + "/.rdv-go");\n' +
      '  unlinkSync(out + "/.rdv-ready");\n' +
      '}\n' +
      'writeFileSync(out + "/index.html", "<!doctype html><html><body>ok</body></html>\\n");\n',
  });
  const headBefore = git(fixture.repo, ["rev-parse", "HEAD"]).trim();
  const mutator = spawn(process.execPath, [helper, fixture.repo, fixture.out], { stdio: "ignore" });
  try {
    const error = releaseFailure(fixture);
    assert.equal(error.code, "SUBJECT_CHANGED");
    assert.equal(error.message, "INDEX/HEAD modifié pendant la build");
    // La mutation a réellement eu lieu, et elle n'a touché que HEAD : l'INDEX
    // est resté identique, donc c'est bien la comparaison des HEAD qui tranche.
    const headAfter = git(fixture.repo, ["rev-parse", "HEAD"]).trim();
    assert.notEqual(headAfter, headBefore);
    // Exactement une injection : le rendez-vous n'a été honoré qu'une fois.
    assert.equal(git(fixture.repo, ["rev-list", "--count", "HEAD"]).trim(), "2");
    assert.equal(git(fixture.repo, ["status", "--porcelain"]).trim(), "");
    assert.equal(sealedResult(error).code, "SUBJECT_CHANGED");
  } finally {
    mutator.kill("SIGKILL");
  }
});
