import assert from "node:assert/strict";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
  buildBubblewrapArgs,
  copyDependencySnapshot,
  parseWebReleaseArgs,
  removeDanglingInternalSymlinks,
  removeExtraneousDependencies,
  snapshotDependencyTree,
  validateReleaseOutput,
  WebReleaseError,
} from "../../scripts/build-web-release.mjs";

const scratchRoots: string[] = [];

function scratch(prefix: string): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  scratchRoots.push(root);
  return root;
}

afterEach(() => {
  for (const root of scratchRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("parseWebReleaseArgs impose repo, refuse doublons et options inconnues", () => {
  assert.deepEqual(parseWebReleaseArgs(["--repo", "/repo"]), { repo: "/repo" });
  assert.deepEqual(parseWebReleaseArgs(["--repo", "/repo", "--out", "/tmp/out"]), {
    repo: "/repo",
    out: "/tmp/out",
  });
  assert.throws(() => parseWebReleaseArgs([]), /--repo obligatoire/);
  assert.throws(() => parseWebReleaseArgs(["--repo"]), /usage/);
  assert.throws(() => parseWebReleaseArgs(["--bad", "x"]), /usage/);
  assert.throws(() => parseWebReleaseArgs(["--repo", "a", "--repo", "b"]), /dupliqué/);
});

test("copyDependencySnapshot copie octets, modes et symlinks internes dans une racine privée", () => {
  const root = scratch("boby-release-deps-");
  const source = join(root, "source");
  const destination = join(root, "copy");
  mkdirSync(join(source, "pkg", "bin"), { recursive: true, mode: 0o755 });
  mkdirSync(join(source, ".bin"), { mode: 0o755 });
  writeFileSync(join(source, "pkg", "package.json"), "{\"name\":\"pkg\"}\n");
  writeFileSync(join(source, "pkg", "bin", "cli"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(source, "pkg", "bin", "cli"), 0o755);
  symlinkSync("../pkg/bin/cli", join(source, ".bin", "pkg"));

  const result = copyDependencySnapshot(source, destination);
  assert.equal(result.entryCount, 6);
  assert.equal(readFileSync(join(destination, "pkg", "package.json"), "utf8"), "{\"name\":\"pkg\"}\n");
  assert.equal(lstatSync(join(destination, "pkg", "package.json")).mode & 0o777, 0o600);
  assert.equal(lstatSync(join(destination, "pkg", "bin", "cli")).mode & 0o777, 0o700);
  assert.equal(lstatSync(join(destination, ".bin", "pkg")).isSymbolicLink(), true);
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
});

test("copyDependencySnapshot refuse une redirection de dépendance hors racine", () => {
  const root = scratch("boby-release-deps-link-");
  const source = join(root, "source");
  mkdirSync(source, { mode: 0o755 });
  writeFileSync(join(root, "outside"), "secret\n");
  symlinkSync("../outside", join(source, "escape"));
  assert.throws(
    () => copyDependencySnapshot(source, join(root, "copy")),
    /symlink externe/,
  );
});

test("removeExtraneousDependencies supprime seulement des chemins npm bornés", () => {
  const root = scratch("boby-release-extraneous-");
  mkdirSync(join(root, "extra", "nested"), { recursive: true });
  writeFileSync(join(root, "extra", "package.json"), "{}\n");
  const removed = removeExtraneousDependencies(root, [
    "extraneous: nested@1.0.0 /tmp/workspace/node_modules/extra/nested",
    "extraneous: extra@1.0.0 /tmp/workspace/node_modules/extra",
  ]);
  assert.deepEqual(removed, ["extra", "extra/nested"]);
  assert.equal(lstatSync(root).isDirectory(), true);
  assert.throws(() => removeExtraneousDependencies(root, "bad"), /inventaire npm invalide/);
  assert.throws(() => removeExtraneousDependencies(root, ["missing: pkg"]), /non extraneous/);
  assert.throws(
    () => removeExtraneousDependencies(root, [
      "extraneous: pkg@1.0.0 /tmp/workspace/node_modules/../escape",
    ]),
    /chemin extraneous npm invalide/,
  );
});

test("removeDanglingInternalSymlinks retire les liens cassés mais refuse les liens externes", () => {
  const root = scratch("boby-release-dangling-");
  mkdirSync(join(root, ".bin"), { mode: 0o700 });
  mkdirSync(join(root, "pkg"), { mode: 0o700 });
  writeFileSync(join(root, "pkg", "cli"), "ok\n");
  symlinkSync("../pkg/cli", join(root, ".bin", "live"));
  symlinkSync("../missing/cli", join(root, ".bin", "dangling"));
  assert.deepEqual(removeDanglingInternalSymlinks(root), [".bin/dangling"]);
  assert.equal(lstatSync(join(root, ".bin", "live")).isSymbolicLink(), true);
  symlinkSync("../../outside", join(root, ".bin", "escape"));
  assert.throws(() => removeDanglingInternalSymlinks(root), /symlink dépendance externe/);
});

function validOutput(root: string): void {
  mkdirSync(join(root, "assets"), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, "index.html"), '<script type="module" src="/assets/main.js"></script>\n', { mode: 0o600 });
  writeFileSync(join(root, "assets", "main.js"), 'import("./chunk.js");\n', { mode: 0o600 });
  writeFileSync(join(root, "assets", "chunk.js"), "export const ok = true;\n", { mode: 0o600 });
}

test("validateReleaseOutput prouve fermeture exacte et refuse map, instrumentation, résidu et hardlink", () => {
  const root = scratch("boby-release-output-");
  validOutput(root);
  const good = validateReleaseOutput(root);
  assert.equal(good.files.length, 3);
  assert.match(good.sha256, /^[a-f0-9]{64}$/);

  writeFileSync(join(root, "assets", "stale.js"), "stale\n", { mode: 0o600 });
  assert.throws(() => validateReleaseOutput(root), /asset hors fermeture/);
  rmSync(join(root, "assets", "stale.js"));
  writeFileSync(join(root, "assets", "main.js.map"), "{}\n", { mode: 0o600 });
  assert.throws(() => validateReleaseOutput(root), /sourcemap interdite/);
  rmSync(join(root, "assets", "main.js.map"));
  writeFileSync(join(root, "assets", "chunk.js"), "globalThis.__coverage__ = {};\n", { mode: 0o600 });
  assert.throws(() => validateReleaseOutput(root), /instrumentation interdite/);
  writeFileSync(join(root, "assets", "chunk.js"), "export const ok = true;\n", { mode: 0o600 });
  linkSync(join(root, "assets", "chunk.js"), join(root, "assets", "hardlink.js"));
  assert.throws(() => validateReleaseOutput(root), /hardlink interdit/);
});

test("validateReleaseOutput refuse index absent, UTF-8 invalide et symlink", () => {
  const root = scratch("boby-release-output-bad-");
  mkdirSync(join(root, "assets"), { mode: 0o700 });
  writeFileSync(join(root, "assets", "main.js"), "ok\n", { mode: 0o600 });
  assert.throws(() => validateReleaseOutput(root), /index.html absent/);
  writeFileSync(join(root, "index.html"), Buffer.from([0xff]), { mode: 0o600 });
  assert.throws(() => validateReleaseOutput(root), /non UTF-8/);
  const scriptTag = String.fromCharCode(60) + 'script src="/assets/main.js"' + String.fromCharCode(62) + String.fromCharCode(60) + "/script" + String.fromCharCode(62) + "\n";
  writeFileSync(join(root, "index.html"), scriptTag, { mode: 0o600 });
  symlinkSync("main.js", join(root, "assets", "alias.js"));
  assert.throws(() => validateReleaseOutput(root), /entrée (?:inscriptible|interdite)/);
});

test("snapshotDependencyTree refuse racine symlinkée et compte les entrées internes", () => {
  const root = scratch("boby-release-snapshot-");
  mkdirSync(join(root, "pkg"), { mode: 0o700 });
  writeFileSync(join(root, "pkg", "index.js"), "export const ok = true;\n", { mode: 0o600 });
  const snapshot = snapshotDependencyTree(root);
  assert.equal(snapshot.entryCount, 2);
  assert.match(snapshot.sha256, /^[a-f0-9]{64}$/);
  const alias = join(scratch("boby-release-snapshot-alias-"), "alias");
  symlinkSync(root, alias, "dir");
  assert.throws(
    () => snapshotDependencyTree(alias),
    (error: unknown) => error instanceof WebReleaseError && error.code === "INVALID_BUILD_TREE",
  );
});

test("buildBubblewrapArgs n'expose que système, snapshot, dépendances et sortie sans réseau", () => {
  const args = buildBubblewrapArgs({ source: "/safe/source", dependencies: "/safe/deps", output: "/safe/out" });
  assert.ok(args.includes("--unshare-net"));
  assert.ok(args.includes("--clearenv"));
  assert.ok(args.includes("/safe/source"));
  assert.ok(args.includes("/safe/deps"));
  assert.ok(args.includes("/safe/out"));
  assert.ok(args.includes("BOBY_RELEASE_WEB_DIST"));
  assert.equal(args.some((value, index) => value === "--ro-bind" && args[index + 1] === "/"), false);
  assert.equal(args.includes(process.env.HOME ?? ""), false);
  const writable = buildBubblewrapArgs({
    source: "/safe/source",
    dependencies: "/safe/deps",
    output: "/safe/out",
    dependenciesWritable: true,
  });
  const dependencyAt = writable.indexOf("/safe/deps");
  assert.equal(writable[dependencyAt - 1], "--bind");
});
