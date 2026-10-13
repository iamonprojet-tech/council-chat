import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildBubblewrapArgs,
  parseWebReleaseArgs,
  removeDanglingInternalSymlinks,
  removeExtraneousDependencies,
  runWebRelease,
  snapshotDependencyTree,
  validateReleaseOutput,
  WebReleaseError,
} from "../../scripts/build-web-release.mjs";

const RELEASE_SCRIPT = fileURLToPath(
  new URL("../../scripts/build-web-release.mjs", import.meta.url),
);
const MODULE_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const GATE_ASSETS = [
  "security/index-gate/policy.json",
  "security/index-gate/gitleaks.toml",
  "security/index-gate/semgrep.yml",
];

const scratchRoots: string[] = [];

function scratch(prefix: string): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  scratchRoots.push(root);
  return root;
}

afterEach(() => {
  for (const root of scratchRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "boby",
      GIT_AUTHOR_EMAIL: "boby@example.invalid",
      GIT_COMMITTER_NAME: "boby",
      GIT_COMMITTER_EMAIL: "boby@example.invalid",
    },
  });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
}

test("WebReleaseError porte le code générique quand l'appelant n'en fournit aucun", () => {
  const generic = new WebReleaseError("échec sans code");
  assert.equal(generic.code, "WEB_RELEASE_FAILED");
  assert.equal(generic.name, "WebReleaseError");
  assert.equal(generic.message, "échec sans code");
  assert.ok(generic instanceof Error);
  assert.equal(new WebReleaseError("ciblé", "BUILD_FAILED").code, "BUILD_FAILED");
});

test("validateReleaseOutput refuse une racine de sortie inscriptible par un tiers", () => {
  const root = scratch("boby-release-wide-");
  const output = join(root, "web-dist");
  mkdirSync(output, { mode: 0o700 });
  writeFileSync(join(output, "index.html"), "<html></html>\n", { mode: 0o600 });
  chmodSync(output, 0o777);
  assert.equal(lstatSync(output).mode & 0o022, 0o022);
  assert.throws(
    () => validateReleaseOutput(output),
    (error: unknown) => error instanceof WebReleaseError &&
      error.code === "INVALID_BUILD_TREE" &&
      /racine d'arbre inscriptible par un tiers/.test(error.message),
  );
  chmodSync(output, 0o700);
  assert.equal(validateReleaseOutput(output).files.length, 1);
});

test("validateReleaseOutput borne la taille de l'artefact avant toute lecture", () => {
  const root = scratch("boby-release-bytes-");
  const output = join(root, "web-dist");
  mkdirSync(output, { mode: 0o700 });
  writeFileSync(join(output, "index.html"), "<html></html>\n", { mode: 0o600 });
  // Fichier creux : la limite doit être décidée sur la taille annoncée par
  // lstat, sans jamais charger l'octet en mémoire.
  const huge = join(output, "huge.bin");
  const fd = openSync(huge, "w", 0o600);
  try {
    ftruncateSync(fd, 512 * 1024 * 1024 + 1);
  } finally {
    closeSync(fd);
  }
  assert.equal(lstatSync(huge).size, 512 * 1024 * 1024 + 1);
  assert.throws(
    () => validateReleaseOutput(output),
    (error: unknown) => error instanceof WebReleaseError &&
      error.code === "BUILD_TREE_LIMIT" &&
      /arbre trop volumineux/.test(error.message),
  );
});

test("sans process.getuid la garde d'arbre retombe sur les seuls modes", () => {
  const root = scratch("boby-release-nouid-");
  const output = join(root, "web-dist");
  mkdirSync(output, { mode: 0o700 });
  writeFileSync(join(output, "index.html"), "<html></html>\n", { mode: 0o600 });
  const original = process.getuid;
  Reflect.deleteProperty(process, "getuid");
  try {
    assert.equal(typeof process.getuid, "undefined");
    assert.equal(validateReleaseOutput(output).files.length, 1);
    chmodSync(output, 0o777);
    assert.throws(
      () => validateReleaseOutput(output),
      /racine d'arbre inscriptible par un tiers/,
    );
    chmodSync(output, 0o700);
    chmodSync(join(output, "index.html"), 0o666);
    assert.throws(
      () => validateReleaseOutput(output),
      /entrée inscriptible par un tiers: index\.html/,
    );
  } finally {
    Reflect.defineProperty(process, "getuid", {
      value: original,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  assert.equal(typeof process.getuid, "function");
});

test("snapshotDependencyTree refuse un symlink pendant et une entrée non régulière", async () => {
  const dangling = scratch("boby-release-dangling-scan-");
  mkdirSync(join(dangling, ".bin"), { mode: 0o700 });
  symlinkSync("../pkg/absent", join(dangling, ".bin", "broken"));
  assert.throws(
    () => snapshotDependencyTree(dangling),
    (error: unknown) => error instanceof WebReleaseError &&
      error.code === "INVALID_BUILD_TREE" &&
      /symlink pendant: \.bin\/broken/.test(error.message),
  );

  const special = scratch("boby-release-special-");
  const socketPath = join(special, "daemon.sock");
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  try {
    assert.equal(lstatSync(socketPath).isSocket(), true);
    assert.throws(
      () => snapshotDependencyTree(special),
      (error: unknown) => error instanceof WebReleaseError &&
        error.code === "INVALID_BUILD_TREE" &&
        /entrée interdite: daemon\.sock/.test(error.message),
    );
  } finally {
    server.close();
  }
});

test("removeExtraneousDependencies ordonne les chemins de longueur égale de façon stable", () => {
  const root = scratch("boby-release-extraneous-order-");
  for (const name of ["bravo", "alpha"]) {
    mkdirSync(join(root, name), { mode: 0o700 });
    writeFileSync(join(root, name, "package.json"), "{}\n", { mode: 0o600 });
  }
  // Longueurs identiques : le tri doit retomber sur l'ordre lexicographique,
  // sinon la suppression n'est pas déterministe d'une build à l'autre.
  assert.deepEqual(
    removeExtraneousDependencies(root, [
      "extraneous: bravo@1.0.0 /tmp/workspace/node_modules/bravo",
      "extraneous: alpha@1.0.0 /tmp/workspace/node_modules/alpha",
    ]),
    ["alpha", "bravo"],
  );
  assert.equal(existsSync(join(root, "alpha")), false);
  assert.equal(existsSync(join(root, "bravo")), false);
  // Un chemin déjà absent n'est pas rapporté comme supprimé.
  assert.deepEqual(
    removeExtraneousDependencies(root, [
      "extraneous: alpha@1.0.0 /tmp/workspace/node_modules/alpha",
    ]),
    [],
  );
});

test("removeExtraneousDependencies refuse un chemin npm qui désigne la racine du snapshot", () => {
  const root = scratch("boby-release-extraneous-root-");
  mkdirSync(join(root, "pkg"), { mode: 0o700 });
  assert.throws(
    () => removeExtraneousDependencies(root, [
      "extraneous: pkg@1.0.0 /tmp/workspace/node_modules/.",
    ]),
    (error: unknown) => error instanceof WebReleaseError &&
      error.code === "INVALID_DEPENDENCY_TREE" &&
      /hors snapshot/.test(error.message),
  );
  assert.equal(lstatSync(join(root, "pkg")).isDirectory(), true);
});

test("removeDanglingInternalSymlinks refuse un lien lexicalement interne qui sort par un parent redirigé", () => {
  const root = scratch("boby-release-escape-");
  const outside = scratch("boby-release-outside-");
  writeFileSync(join(outside, "secret"), "secret\n", { mode: 0o600 });
  mkdirSync(join(root, "d"), { mode: 0o700 });
  // `d/up` vise `../out` (lexicalement interne) mais `out` redirige hors racine.
  symlinkSync("../out", join(root, "d", "up"));
  symlinkSync(outside, join(root, "out"), "dir");
  assert.throws(
    () => removeDanglingInternalSymlinks(root),
    (error: unknown) => error instanceof WebReleaseError &&
      error.code === "INVALID_BUILD_TREE" &&
      /symlink dépendance externe: d\/up/.test(error.message),
  );
});

test("buildBubblewrapArgs monte les dépendances en lecture seule par défaut", () => {
  const args = buildBubblewrapArgs({
    source: "/safe/source",
    dependencies: "/safe/deps",
    output: "/safe/out",
  });
  const dependencyAt = args.indexOf("/safe/deps");
  assert.equal(args[dependencyAt - 1], "--ro-bind");
  assert.equal(args[dependencyAt + 1], "/tmp/workspace/node_modules");
  assert.equal(args.includes("--bind"), true);
  assert.equal(args.filter((value) => value === "--bind").length, 1);
});

test("runWebRelease refuse une racine d'artefact hors tmp ou non répertoire", () => {
  const repo = scratch("boby-release-repo-");
  assert.throws(
    () => runWebRelease({ repo, out: repo }),
    (error: unknown) => error instanceof WebReleaseError &&
      error.code === "INVALID_ARGUMENTS" &&
      /racine d'artefact release interdite/.test(error.message),
  );

  const parent = scratch("boby-release-parent-");
  const file = join(parent, "not-a-dir");
  writeFileSync(file, "", { mode: 0o600 });
  assert.throws(
    () => runWebRelease({ repo, out: file }),
    (error: unknown) => error instanceof WebReleaseError &&
      error.code === "INVALID_ARGUMENTS" &&
      /racine d'artefact release non fiable/.test(error.message),
  );
});

test("runWebRelease scelle un result.json FAIL et nettoie ses racines temporaires", () => {
  const repo = scratch("boby-release-nogit-");
  const out = scratch("boby-release-out-");
  writeFileSync(join(repo, "package.json"), "{}\n", { mode: 0o600 });
  let captured: unknown;
  assert.throws(() => runWebRelease({ repo, out }), (error: unknown) => {
    captured = error;
    return error instanceof Error;
  });
  const artifactDir = (captured as { artifact_dir?: string }).artifact_dir;
  assert.equal(typeof artifactDir, "string");
  const result = JSON.parse(readFileSync(join(artifactDir!, "result.json"), "utf8"));
  assert.equal(result.schema_version, "boby.web-release.v1");
  assert.equal(result.verdict, "FAIL");
  assert.equal(result.release_eligible, false);
  assert.equal(typeof result.code, "string");
  assert.equal(result.error, (captured as Error).message);
  assert.equal(lstatSync(join(artifactDir!, "result.json")).mode & 0o777, 0o600);
  // Les racines de travail (sujet, dépendances, seconde sortie) sont détruites
  // même en échec ; seule la preuve reste.
  for (const leftover of ["subject", "after", "dependencies", "web-dist-second"]) {
    assert.equal(
      spawnSync("test", ["-e", join(artifactDir!, leftover)]).status,
      1,
      `${leftover} non nettoyé`,
    );
  }
});

test("le CLI build-web-release rend un échec lisible et le code de sortie 1", () => {
  const repo = scratch("boby-release-cli-");
  const out = scratch("boby-release-cli-out-");
  const usage = spawnSync(process.execPath, [RELEASE_SCRIPT, "--repo"], {
    encoding: "utf8",
    env: { ...process.env },
  });
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /WEB_RELEASE_FAIL usage: build-web-release/);

  const failed = spawnSync(process.execPath, [RELEASE_SCRIPT, "--repo", repo, "--out", out], {
    encoding: "utf8",
    env: { ...process.env },
  });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /WEB_RELEASE_FAIL /);
  assert.match(failed.stderr, /WEB_RELEASE_ARTIFACT_DIR /);
  assert.equal(failed.stdout, "");
  assert.deepEqual(parseWebReleaseArgs(["--repo", repo, "--out", out]), { repo, out });
});

// `validateNodeLock` lit package-lock.json avec un `JSON.parse` non enveloppé :
// un verrou corrompu remonte donc une SyntaxError brute, sans propriété `code`.
// C'est le seul chemin réel qui exerce le repli `?? "WEB_RELEASE_FAILED"` du
// scellement d'échec ; sans lui la preuve FAIL porterait `code: undefined`.
test("runWebRelease scelle WEB_RELEASE_FAILED quand l'erreur sous-jacente n'a pas de code", () => {
  const repo = scratch("boby-release-lock-");
  const out = scratch("boby-release-lock-out-");
  git(repo, "init", "-q", "-b", "main", ".");
  mkdirSync(join(repo, "security", "index-gate"), { recursive: true });
  for (const asset of GATE_ASSETS) copyFileSync(join(MODULE_ROOT, asset), join(repo, asset));
  writeFileSync(join(repo, "package.json"), "{\"name\":\"x\",\"version\":\"1.0.0\"}\n");
  writeFileSync(join(repo, "package-lock.json"), "{ verrou corrompu\n");
  mkdirSync(join(repo, "node_modules"), { mode: 0o700 });
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "fixture verrou corrompu");

  let captured: unknown;
  assert.throws(() => runWebRelease({ repo, out }), (error: unknown) => {
    captured = error;
    return error instanceof SyntaxError;
  });
  // L'erreur réelle ne porte aucun code : c'est la condition du repli.
  assert.equal((captured as { code?: unknown }).code, undefined);

  const artifactDir = (captured as { artifact_dir?: string }).artifact_dir;
  assert.equal(typeof artifactDir, "string");
  const result = JSON.parse(readFileSync(join(artifactDir!, "result.json"), "utf8"));
  assert.equal(result.verdict, "FAIL");
  assert.equal(result.release_eligible, false);
  assert.equal(result.code, "WEB_RELEASE_FAILED");
  assert.equal(result.error, (captured as Error).message);
});
