import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, test } from "node:test";

import {
  canonicalJavaScriptRegions,
  canonicalShellLines,
  createCanonicalJavaScriptInstrumenter,
  DiffCoverageError,
  hitForJavaScriptLine,
  isMainModule,
  linesForRegions,
  loadIstanbulReports,
  prepareCoverageContext,
  runCli,
  runtimeKindForPath,
  validateIstanbulItem,
  verifyDiffCoverage,
} from "../../scripts/diff-coverage-core.mjs";
import {
  buildBubblewrapArgs,
  copyDependencySnapshot,
  parseWebReleaseArgs,
  runWebRelease,
  snapshotDependencyTree,
  WebReleaseError,
} from "../../scripts/build-web-release.mjs";
import {
  assertExternalVerifier,
  bwrapRun,
  canonicalSha256 as canonicalSecuritySha256,
  hashTrustedTree,
  parseIndexEntries,
  parseSecurityGateArgs,
  SecurityGateError,
  sha256 as securitySha256,
  validateContainerPins,
  validateNodeLock,
  verifyToolchain,
} from "../../scripts/security-index-gate.mjs";

const scratchRoots: string[] = [];

function scratch(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), prefix));
  scratchRoots.push(path);
  return path;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Boby Coverage",
      GIT_AUTHOR_EMAIL: "coverage@example.invalid",
      GIT_COMMITTER_NAME: "Boby Coverage",
      GIT_COMMITTER_EMAIL: "coverage@example.invalid",
    },
  }).trim();
}

afterEach(() => {
  for (const path of scratchRoots.splice(0)) rmSync(path, { recursive: true, force: true });
});

test("frontière diff coverage — entrées publiques, Git index/commit et modèle runtime composite", () => {
  const generic = new DiffCoverageError("frontière");
  assert.equal(generic.name, "DiffCoverageError");
  assert.equal(generic.code, "DIFF_COVERAGE_INVALID");

  assert.equal(runtimeKindForPath("outil", "#!/usr/bin/env -S bash -eu\necho ok\n"), "shell");
  assert.equal(runtimeKindForPath("outil", "#!/usr/bin/python3.12\nprint('ok')\n"), "python");
  assert.equal(runtimeKindForPath("src/tool.rs"), "unsupported");
  assert.equal(runtimeKindForPath("README"), null);

  assert.throws(
    () => prepareCoverageContext({ root: join(scratch("boby-diff-bad-root-"), "absent"), base: "HEAD", target: "INDEX" }),
    (error: unknown) => error instanceof DiffCoverageError && error.code === "GIT_STATE_INVALID",
  );

  const repo = scratch("boby-diff-frontier-");
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "value.ts"), "export const value = 1;\n");
  git(repo, "init", "-q");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  const base = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "src", "value.ts"), "export const value = 2;\n");
  git(repo, "add", ".");
  const indexContext = prepareCoverageContext({ root: repo, base, target: "INDEX" });
  assert.equal(indexContext.targetKind, "index");
  assert.deepEqual(indexContext.files.map((file) => file.path), ["src/value.ts"]);
  git(repo, "commit", "-qm", "target");
  const target = git(repo, "rev-parse", "HEAD");
  const commitContext = prepareCoverageContext({ root: repo, base, target });
  assert.equal(commitContext.targetKind, "commit");
  assert.equal(commitContext.targetOid, target);

  const item = {
    statementMap: { "0": { start: { line: 1, column: 0 }, end: { line: 1, column: 23 } } },
    s: { "0": 2 },
    branchMap: {}, b: {}, fnMap: {}, f: {},
  };
  assert.equal(validateIstanbulItem(item).length, 1);
  const reportPath = join(repo, "coverage.json");
  writeFileSync(reportPath, `${JSON.stringify({ [join(repo, "src", "value.ts")]: item })}\n`);
  const loaded = loadIstanbulReports(repo, [reportPath]);
  assert.equal(loaded.get("src/value.ts")?.[0]?.kind, "istanbul");

  const source = [
    "'use strict';",
    "import './side-effect.js';",
    "import { type Shape, marker as key } from './mixed.js';",
    "export * from './all.js';",
    "export { key };",
    "@sealed",
    "class Composite implements Shape {",
    "  field = 1;",
    "  constructor(public value = key, { a: renamed, ...rest }: any = { a: 1 }) {}",
    "  *generate([first, ...tail]: any[] = []) { yield first ?? tail?.[0]; }",
    "  method(input: any = { a: 1 }) { return input && input.a ? this.field : 0; }",
    "}",
    "const fn = ({ [key]: value, ...rest }: any, [left, right]: any[] = []) => value || rest || left || right;",
    "export { Composite, fn };",
    "",
  ].join("\n");
  const instrumenter = createCanonicalJavaScriptInstrumenter("src/composite.ts", { produceSourceMap: false });
  assert.match(instrumenter.instrumentSync("export const x = 1;", "src/composite.ts"), /cov_/);
  const regions = canonicalJavaScriptRegions(source, "src/composite.ts");
  const executable = linesForRegions(
    Array.from({ length: source.split("\n").length }, (_value, index) => index + 1),
    regions,
    source,
    "src/composite.ts",
  );
  assert.ok(executable.includes(9));
  assert.ok(executable.includes(10));
  assert.ok(executable.includes(13));
  assert.equal(hitForJavaScriptLine(1, regions, []), 0);

  assert.deepEqual(canonicalShellLines("#!/bin/bash\nprintf '%s\\n' ok\n", "ok.sh"), [2]);
  assert.throws(
    () => canonicalShellLines("#!/bin/bash\nif then\n", "broken.sh"),
    (error: unknown) => error instanceof DiffCoverageError && error.code === "INSTRUMENTATION_ERROR",
  );
  assert.throws(
    () => verifyDiffCoverage({ threshold: 98 }),
    (error: unknown) => error instanceof DiffCoverageError && error.code === "INVALID_THRESHOLD",
  );
  assert.equal(runCli([]), 2);
  assert.equal(isMainModule("file:///tmp/frontier.mjs", "/tmp/frontier.mjs"), true);
  assert.equal(isMainModule("file:///tmp/frontier.mjs", undefined), false);
});

test("frontière build web — copie régulière, symlinks pendants/externes, entrée spéciale et échec borné", async () => {
  const generic = new WebReleaseError("frontière");
  assert.equal(generic.name, "WebReleaseError");
  assert.equal(generic.code, "WEB_RELEASE_FAILED");

  const root = scratch("boby-web-frontier-");
  const source = join(root, "source");
  const destination = join(root, "destination");
  mkdirSync(join(source, "pkg"), { recursive: true, mode: 0o700 });
  writeFileSync(join(source, "pkg", "index.js"), "export const ok = true;\n", { mode: 0o600 });
  assert.equal(snapshotDependencyTree(source).entryCount, 2);
  assert.equal(copyDependencySnapshot(source, destination).entryCount, 2);

  const dangling = join(root, "dangling");
  mkdirSync(dangling, { mode: 0o700 });
  symlinkSync("missing", join(dangling, "broken"));
  assert.throws(() => copyDependencySnapshot(dangling, join(root, "dangling-copy")), /symlink pendant/);

  const external = join(root, "external");
  mkdirSync(external, { mode: 0o700 });
  writeFileSync(join(root, "outside"), "outside\n");
  symlinkSync("../outside", join(external, "escape"));
  assert.throws(() => copyDependencySnapshot(external, join(root, "external-copy")), /symlink externe/);

  const special = join(root, "special");
  mkdirSync(special, { mode: 0o700 });
  const socketPath = join(special, "daemon.sock");
  const server = createServer();
  await new Promise<void>((resolvePromise) => server.listen(socketPath, resolvePromise));
  try {
    assert.throws(() => copyDependencySnapshot(special, join(root, "special-copy")), /entrée interdite/);
  } finally {
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  }

  const args = buildBubblewrapArgs({ source, dependencies: destination, output: join(root, "out") });
  assert.ok(args.includes("--ro-bind"));
  assert.deepEqual(parseWebReleaseArgs(["--repo", root]), { repo: root });
  assert.throws(
    () => runWebRelease({ repo: join(root, "absent"), out: join(root, "gate-out") }),
    /ENOENT|no such file/i,
  );
});

test("frontière security index — arbre, index SHA-1, toolchain injectée, lock et images", () => {
  const generic = new SecurityGateError("frontière");
  assert.equal(generic.name, "SecurityGateError");
  assert.equal(generic.code, "SECURITY_GATE_ERROR");
  assert.equal(generic.details, null);
  assert.equal(canonicalSecuritySha256({ b: 2, a: 1 }), canonicalSecuritySha256({ a: 1, b: 2 }));

  const root = scratch("boby-security-frontier-");
  const tree = join(root, "tree");
  mkdirSync(join(tree, "bin"), { recursive: true, mode: 0o700 });
  const tool = join(tree, "bin", "demo");
  writeFileSync(tool, "#!/bin/sh\nprintf 'demo 1.0\\n'\n", { mode: 0o700 });
  chmodSync(tool, 0o700);
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  const gid = typeof process.getgid === "function" ? process.getgid() : 0;
  const treeHash = hashTrustedTree(tree, { expectedUid: uid, expectedGid: gid });
  assert.equal(treeHash.entry_count, 3);

  const oid = "a".repeat(40);
  const parsed = parseIndexEntries(Buffer.from(`100644 ${oid} 0\talpha.txt\0`));
  assert.deepEqual(parsed, [{ mode: "100644", oid, path: "alpha.txt" }]);

  const policy = {
    tools: {
      demo: { path: tool, sha256: securitySha256(writeAndRead(tool)), version: "1.0" },
    },
  };
  const verified = verifyToolchain(policy, root, {
    toolVersion: () => "demo 1.0",
    hashTrustedTree: () => treeHash,
  });
  assert.equal(verified.demo.version, "demo 1.0");

  let invocation: { command?: string; args?: string[]; accepted?: number[] } = {};
  const wrapped = bwrapRun({
    snapshot: tree,
    trusted: { root: tree },
    repoRoot: root,
    policy: { tools: { bubblewrap: { path: tool } }, limits: { scanner_timeout_ms: 1234 } },
  }, tool, ["--version"], { reports: root }, [0, 7], {
    run: (command: string, runArgs: string[], _options: unknown, accepted: number[]) => {
      invocation = { command, args: runArgs, accepted };
      return { status: 0, stdout: "ok", stderr: "" };
    },
  });
  assert.equal(wrapped.status, 0);
  assert.equal(invocation.command, tool);
  assert.deepEqual(invocation.accepted, [0, 7]);
  assert.ok(invocation.args?.includes("--unshare-net"));

  const snapshot = join(root, "snapshot");
  mkdirSync(snapshot, { mode: 0o700 });
  const integrity = `sha512-${"A".repeat(86)}==`;
  const packageJson = { dependencies: { alpha: "1.0.0", zeta: "1.0.0" } };
  const packages = {
    "": { dependencies: packageJson.dependencies },
    "node_modules/zeta": {
      version: "1.0.0", resolved: "https://registry.npmjs.org/zeta/-/zeta-1.0.0.tgz", integrity, hasInstallScript: true,
    },
    "node_modules/alpha": {
      version: "1.0.0", resolved: "https://registry.npmjs.org/alpha/-/alpha-1.0.0.tgz", integrity, hasInstallScript: true,
    },
  };
  writeFileSync(join(snapshot, "package.json"), `${JSON.stringify(packageJson)}\n`);
  writeFileSync(join(snapshot, "package-lock.json"), `${JSON.stringify({ lockfileVersion: 3, packages })}\n`);
  assert.deepEqual(validateNodeLock(snapshot, {
    npm_install_scripts: [
      { path: "node_modules/alpha", version: "1.0.0" },
      { path: "node_modules/zeta", version: "1.0.0" },
    ],
  }), {
    package_count: 2,
    install_scripts: [
      { path: "node_modules/alpha", version: "1.0.0" },
      { path: "node_modules/zeta", version: "1.0.0" },
    ],
  });

  writeFileSync(join(snapshot, "Dockerfile.frontier"), "FROM ubuntu:latest AS base\nFROM base AS final\n");
  mkdirSync(join(snapshot, "deploy"));
  writeFileSync(join(snapshot, "deploy", "compose.yml"), "services:\n  app:\n    image: demo:latest\n");
  const legacy = [
    { path: "Dockerfile.frontier", reference: "ubuntu:latest" },
    { path: "deploy/compose.yml", reference: "demo:latest" },
  ];
  assert.deepEqual(validateContainerPins(snapshot, { legacy_unpinned_images: legacy }).legacy_waived, legacy);

  assert.deepEqual(parseSecurityGateArgs(["--repo", root, "--out", snapshot]), { repo: resolve(root), out: resolve(snapshot) });
  assert.throws(() => assertExternalVerifier(root, root), /vérificateur doit être externe/);
  const verifier = scratch("boby-security-verifier-");
  assert.deepEqual(assertExternalVerifier(root, verifier), { subject: resolve(root), verifier: resolve(verifier) });
});

function writeAndRead(path: string): Buffer {
  return Buffer.from(execFileSync("/bin/cat", [path]));
}
