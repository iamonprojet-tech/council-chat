import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { deflateSync } from "node:zlib";
import {
  chmodSync,
  copyFileSync,
  existsSync,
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
import { dirname, join, resolve } from "node:path";
import {
  SECURITY_CLAIM,
  SecurityGateError,
  applyExactAllowlist,
  assertExternalVerifier,
  assertSensitivePathSafe,
  assertSubjectStable,
  assertSymlinksSafe,
  bwrapRun,
  canonicalSha256,
  decodeUtf8Strict,
  gitBlobOid,
  hashTrustedTree,
  loadTrustedAssets,
  parseBatchObjects,
  parseIndexEntries,
  parseSecurityGateArgs,
  runSecretAndSastScanners,
  runSecurityIndexGate,
  sha256,
  snapshotIndex,
  validateContainerPins,
  validateNodeLock,
  validatePolicy,
  verifyToolchain,
} from "../../scripts/security-index-gate.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const SCRIPT = join(ROOT, "scripts/security-index-gate.mjs");
const OID = "a".repeat(40);

function scratch(t, prefix = "boby-security-test-") {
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
  assert.throws(fn, (error) => error instanceof SecurityGateError && error.code === code);
}

function git(root, args, accepted = [0]) {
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
  assert.ok(accepted.includes(result.status), `${args.join(" ")} rc=${result.status}: ${result.stderr}`);
  return result.stdout.trim();
}

function installTrustedAssets(repo) {
  for (const rel of [
    "security/index-gate/policy.json",
    "security/index-gate/gitleaks.toml",
    "security/index-gate/semgrep.yml",
  ]) {
    const dest = join(repo, rel);
    mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
    copyFileSync(join(ROOT, rel), dest);
  }
}

function createIndexFixture(t) {
  const root = scratch(t, "boby-security-index-");
  git(root, ["init", "-q"]);
  installTrustedAssets(root);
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

function basePolicy() {
  return structuredClone(loadTrustedAssets().policy);
}

test("hashes canoniques et UTF-8 strict sont déterministes", () => {
  assert.equal(sha256("x"), "2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881");
  assert.equal(canonicalSha256({ b: 2, a: [1] }), canonicalSha256({ a: [1], b: 2 }));
  assert.equal(decodeUtf8Strict(Buffer.from("é"), "texte"), "é");
  expectCode(() => decodeUtf8Strict(Buffer.from([0xff]), "texte"), "INVALID_INDEX_PATH");
});

test("parseIndexEntries accepte uniquement la forme Git sûre", () => {
  const raw = Buffer.from(`100644 ${OID} 0\ta.txt\0`);
  assert.deepEqual(parseIndexEntries(raw), [{ mode: "100644", oid: OID, path: "a.txt" }]);
  expectCode(() => parseIndexEntries(Buffer.from(`160000 ${OID} 0\tx\0`)), "INVALID_INDEX");
  expectCode(() => parseIndexEntries(Buffer.from(`100644 ${OID} 1\tx\0`)), "INVALID_INDEX");
  expectCode(() => parseIndexEntries(Buffer.from(`100644 ${OID} 0\t../x\0`)), "INVALID_INDEX_PATH");
  expectCode(() => parseIndexEntries(Buffer.from(`100644 ${OID} 0\tFoo\x00100644 ${OID} 0\tfoo\x00`)), "INVALID_INDEX_PATH");
  expectCode(() => parseIndexEntries(raw, "md5"), "INVALID_INDEX");
  expectCode(() => parseIndexEntries(raw, "sha1", { max_entries: 0 }), "INVALID_INDEX");
  expectCode(() => parseIndexEntries(Buffer.from(`100644 ${OID} 0\tx`)), "INVALID_INDEX");
});

test("parseBatchObjects vérifie en-tête, taille et fin exacte", () => {
  const raw = Buffer.from("hello");
  const oid = gitBlobOid(raw, "sha1");
  const batch = Buffer.concat([Buffer.from(`${oid} blob 5\n`), raw, Buffer.from("\n")]);
  assert.equal(parseBatchObjects(batch, [oid]).get(oid).toString(), "hello");
  expectCode(() => parseBatchObjects(Buffer.from(`${oid} tree 5\nhello\n`), [oid]), "INVALID_OBJECT");
  expectCode(() => parseBatchObjects(Buffer.concat([batch, Buffer.from("x")]), [oid]), "INVALID_OBJECT");
  expectCode(() => parseBatchObjects(batch.subarray(0, batch.length - 1), [oid]), "INVALID_OBJECT");
  assert.equal(gitBlobOid(raw, "sha256").length, 64);
});

test("chemins sensibles et chaînes de symlinks sont refusés fail-closed", () => {
  for (const path of [".env", "x/.env.local", "id_ed25519", "cert.pem", ".npmrc"]) {
    expectCode(() => assertSensitivePathSafe(path), "SENSITIVE_PATH");
  }
  assert.doesNotThrow(() => assertSensitivePathSafe(".env.example"));
  const file = Buffer.from("ok\n");
  const link = Buffer.from("file.txt");
  const chained = Buffer.from("link");
  const fileOid = gitBlobOid(file, "sha1");
  const linkOid = gitBlobOid(link, "sha1");
  const chainOid = gitBlobOid(chained, "sha1");
  const objects = new Map([[fileOid, file], [linkOid, link], [chainOid, chained]]);
  const safe = [
    { path: "file.txt", mode: "100644", oid: fileOid },
    { path: "link", mode: "120000", oid: linkOid },
    { path: "chain", mode: "120000", oid: chainOid },
  ];
  assert.doesNotThrow(() => assertSymlinksSafe(safe, objects));
  const directory = Buffer.from("dir");
  const directoryOid = gitBlobOid(directory, "sha1");
  assert.doesNotThrow(() => assertSymlinksSafe([
    { path: "dir/file.txt", mode: "100644", oid: fileOid },
    { path: "dir-link", mode: "120000", oid: directoryOid },
  ], new Map([[fileOid, file], [directoryOid, directory]])));
  const outside = Buffer.from("../../outside");
  const outsideOid = gitBlobOid(outside, "sha1");
  expectCode(() => assertSymlinksSafe([{ path: "x/l", mode: "120000", oid: outsideOid }], new Map([[outsideOid, outside]])), "INVALID_SYMLINK");
  const a = Buffer.from("b");
  const b = Buffer.from("a");
  const aOid = gitBlobOid(a, "sha1");
  const bOid = gitBlobOid(b, "sha1");
  expectCode(() => assertSymlinksSafe([
    { path: "a", mode: "120000", oid: aOid },
    { path: "b", mode: "120000", oid: bOid },
  ], new Map([[aOid, a], [bOid, b]])), "INVALID_SYMLINK");
  const absolute = Buffer.from("/tmp/outside");
  const absoluteOid = gitBlobOid(absolute, "sha1");
  expectCode(() => assertSymlinksSafe(
    [{ path: "absolute", mode: "120000", oid: absoluteOid }],
    new Map([[absoluteOid, absolute]]),
  ), "INVALID_SYMLINK");
  const missing = Buffer.from("missing");
  const missingOid = gitBlobOid(missing, "sha1");
  expectCode(() => assertSymlinksSafe(
    [{ path: "dangling", mode: "120000", oid: missingOid }],
    new Map([[missingOid, missing]]),
  ), "INVALID_SYMLINK");
});

test("policy et allowlist exigent une identité exacte et complète", () => {
  const policy = basePolicy();
  assert.doesNotThrow(() => validatePolicy(policy));
  for (const mutate of [
    (p) => { p.schema_version = "v0"; },
    (p) => { p.tools.git.version = ""; },
    (p) => { p.tools.evil = structuredClone(p.tools.git); },
    (p) => { p.tools.semgrep.tree_root = "/tmp/not-the-tool-root"; },
    (p) => { p.config_sha256.semgrep = "x"; },
    (p) => { p.limits.max_entries = 0; },
    (p) => { p.trufflehog_allowlist = {}; },
    (p) => { p.npm_install_scripts = [{}]; },
    (p) => { p.legacy_unpinned_images = [{}]; },
    (p) => { p.trufflehog_allowlist = [{}]; },
  ]) {
    const copy = structuredClone(policy);
    mutate(copy);
    expectCode(() => validatePolicy(copy), "INVALID_POLICY");
  }
  const finding = { detector: "URI", path: "a.ts", line: 4, raw_sha256: "b".repeat(64) };
  assert.deepEqual(applyExactAllowlist([finding], [finding]), []);
  assert.deepEqual(applyExactAllowlist([finding], []), [finding]);
  expectCode(() => applyExactAllowlist([], [finding]), "STALE_ALLOWLIST");
  expectCode(() => applyExactAllowlist([], [finding, finding]), "INVALID_POLICY");
});

test("loadTrustedAssets lie policy et règles externes régulières", (t) => {
  const assets = loadTrustedAssets();
  assert.equal(assets.configHashes.gitleaks, assets.policy.config_sha256.gitleaks);
  const root = realpathSync.native(scratch(t));
  installTrustedAssets(root);
  assert.equal(loadTrustedAssets(root).configHashes.semgrep, assets.configHashes.semgrep);
  write(join(root, "security/index-gate/semgrep.yml"), "rules: []\n");
  expectCode(() => loadTrustedAssets(root), "INVALID_POLICY");
  rmSync(join(root, "security/index-gate/gitleaks.toml"));
  symlinkSync(join(ROOT, "security/index-gate/gitleaks.toml"), join(root, "security/index-gate/gitleaks.toml"));
  expectCode(() => loadTrustedAssets(root), "INVALID_POLICY");
  const invalid = realpathSync.native(scratch(t));
  installTrustedAssets(invalid);
  write(join(invalid, "security/index-gate/policy.json"), "{");
  expectCode(() => loadTrustedAssets(invalid), "INVALID_POLICY");
});

test("snapshotIndex matérialise seulement l'INDEX et revalide les blobs", (t) => {
  const repo = createIndexFixture(t);
  write(join(repo, "src/app.ts"), "UNSTAGED_SECRET\n");
  const firstRoot = scratch(t);
  const first = snapshotIndex(repo, firstRoot);
  assert.equal(readFileSync(join(first.snapshot, "src/app.ts"), "utf8"), "export const safe = true;\n");
  assert.equal(first.entries.length, first.manifest.length);
  assert.equal(first.gitBin, "/usr/bin/git");
  assertSubjectStable(first);
  const second = snapshotIndex(repo, scratch(t));
  assert.equal(first.manifestSha256, second.manifestSha256);
  write(join(repo, "staged.txt"), "x\n");
  git(repo, ["add", "staged.txt"]);
  expectCode(() => assertSubjectStable(first), "SUBJECT_CHANGED");
  git(repo, ["reset", "--hard", "-q", "HEAD"]);
  const beforeHeadChange = snapshotIndex(repo, scratch(t));
  git(repo, ["-c", "user.name=Boby Test", "-c", "user.email=boby@example.invalid", "commit", "--allow-empty", "-qm", "new-head"]);
  expectCode(() => assertSubjectStable(beforeHeadChange), "SUBJECT_CHANGED");
});

test("snapshotIndex rejette un asset de gate altéré et un chemin sensible", (t) => {
  const repo = createIndexFixture(t);
  write(join(repo, "security/index-gate/gitleaks.toml"), "[extend]\nuseDefault=false\n");
  git(repo, ["add", "security/index-gate/gitleaks.toml"]);
  expectCode(() => snapshotIndex(repo, scratch(t)), "INVALID_POLICY");
  git(repo, ["reset", "--hard", "-q", "HEAD"]);
  write(join(repo, ".env"), "SECRET=x\n");
  git(repo, ["add", ".env"]);
  expectCode(() => snapshotIndex(repo, scratch(t)), "SENSITIVE_PATH");
});

test("snapshotIndex refuse split-index et index hardlinké", (t) => {
  const split = createIndexFixture(t);
  git(split, ["update-index", "--split-index"]);
  expectCode(() => snapshotIndex(split, scratch(t)), "INVALID_INDEX");

  const linked = createIndexFixture(t);
  const indexPath = git(linked, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
  linkSync(indexPath, join(linked, "index-hardlink"));
  assert.equal(lstatSync(indexPath).nlink, 2);
  expectCode(() => snapshotIndex(linked, scratch(t)), "INVALID_INDEX");
});

test("snapshotIndex borne et re-hashe chaque blob et exige tous les assets", (t) => {
  const assets = loadTrustedAssets();
  const limited = (limits) => ({
    ...assets,
    policy: { ...structuredClone(assets.policy), limits: { ...assets.policy.limits, ...limits } },
  });

  const blobTooLarge = createIndexFixture(t);
  expectCode(() => snapshotIndex(blobTooLarge, scratch(t), process.env, limited({ max_blob_bytes: 1 })), "INVALID_OBJECT");

  const treeTooLarge = createIndexFixture(t);
  expectCode(() => snapshotIndex(treeTooLarge, scratch(t), process.env, limited({ max_total_blob_bytes: 1 })), "INVALID_OBJECT");

  const corrupted = createIndexFixture(t);
  const oid = git(corrupted, ["rev-parse", ":src/app.ts"]);
  const loose = join(corrupted, ".git/objects", oid.slice(0, 2), oid.slice(2));
  chmodSync(loose, 0o600);
  writeFileSync(loose, deflateSync(Buffer.from("blob 5\0evil\n")));
  chmodSync(loose, 0o400);
  expectCode(() => snapshotIndex(corrupted, scratch(t)), "INVALID_OBJECT");

  const missingAsset = createIndexFixture(t);
  git(missingAsset, ["rm", "--cached", "-q", "package.json"]);
  expectCode(() => snapshotIndex(missingAsset, scratch(t)), "INVALID_POLICY");
});

test("hashTrustedTree lie contenu, modes, propriétaire et symlinks internes", (t) => {
  const workspace = realpathSync.native(scratch(t));
  const root = join(workspace, "tree");
  mkdirSync(root, { mode: 0o700 });
  write(join(root, "bin/tool"), "tool-v1\n", 0o700);
  symlinkSync("bin", join(root, "current"));
  const ownership = { expectedUid: process.getuid(), expectedGid: process.getgid() };
  const first = hashTrustedTree(root, ownership);
  assert.equal(first.sha256, hashTrustedTree(root, ownership).sha256);
  write(join(root, "bin/tool"), "tool-v2\n", 0o700);
  assert.notEqual(first.sha256, hashTrustedTree(root, ownership).sha256);
  rmSync(join(root, "current"));
  symlinkSync("/tmp", join(root, "current"));
  expectCode(() => hashTrustedTree(root, ownership), "TOOLCHAIN_MISMATCH");
  rmSync(join(root, "current"));
  chmodSync(join(root, "bin/tool"), 0o720);
  expectCode(() => hashTrustedTree(root, ownership), "TOOLCHAIN_MISMATCH");
  chmodSync(join(root, "bin/tool"), 0o700);
  symlinkSync(root, join(workspace, "tree-link"));
  expectCode(() => hashTrustedTree(join(workspace, "tree-link"), ownership), "TOOLCHAIN_MISMATCH");
  expectCode(() => hashTrustedTree(root, { ...ownership, expectedUid: process.getuid() + 1 }), "TOOLCHAIN_MISMATCH");
  chmodSync(root, 0o777);
  expectCode(() => hashTrustedTree(root, ownership), "TOOLCHAIN_MISMATCH");
  chmodSync(root, 0o700);
  linkSync(join(root, "bin/tool"), join(root, "bin/tool-hardlink"));
  expectCode(() => hashTrustedTree(root, ownership), "TOOLCHAIN_MISMATCH");
});

test("verifyToolchain exige fichiers immuables, empreintes et versions", (t) => {
  const root = realpathSync.native(scratch(t));
  const tools = {};
  const versions = {
    git: "git version 2.43.0", bubblewrap: "bubblewrap 0.9.0", gitleaks: "8.21.2",
    trufflehog: "trufflehog 3.86.1", semgrep: "1.164.0",
  };
  for (const [name, version] of Object.entries(versions)) {
    const path = join(root, name);
    write(path, `#!/bin/sh\nprintf '%s\\n' '${version}'\n`, 0o700);
    tools[name] = { path, version, sha256: sha256(readFileSync(path)) };
  }
  const directVersion = (_name, path) => spawnSync(path, ["--version"], { encoding: "utf8" }).stdout.trim();
  const observed = verifyToolchain({ tools }, root, { toolVersion: directVersion });
  assert.equal(observed.git.version, versions.git);
  const bad = structuredClone({ tools });
  bad.tools.git.sha256 = "0".repeat(64);
  expectCode(() => verifyToolchain(bad, root, { toolVersion: directVersion }), "TOOLCHAIN_MISMATCH");
  const linked = join(root, "linked-git");
  linkSync(tools.git.path, linked);
  const hardlinked = structuredClone({ tools });
  hardlinked.tools.git.path = linked;
  expectCode(() => verifyToolchain(hardlinked, root, { toolVersion: directVersion }), "TOOLCHAIN_MISMATCH");
  rmSync(linked);
  expectCode(() => verifyToolchain({ tools }, root, { toolVersion: () => "wrong-version" }), "TOOLCHAIN_MISMATCH");

  const withTree = structuredClone({ tools });
  withTree.tools.semgrep.tree_root = root;
  withTree.tools.semgrep.tree_sha256 = "a".repeat(64);
  let treeCalls = 0;
  expectCode(() => verifyToolchain(withTree, root, {
    toolVersion: directVersion,
    hashTrustedTree: () => ({ sha256: treeCalls++ === 0 ? "a".repeat(64) : "b".repeat(64), entry_count: 1 }),
  }), "TOOLCHAIN_MISMATCH");
});

test("bwrapRun construit une cage hors réseau avec montages explicites", (t) => {
  const root = scratch(t);
  const snapshot = join(root, "snapshot");
  const trusted = join(root, "trusted");
  const reports = join(root, "reports");
  for (const path of [snapshot, trusted, reports]) mkdirSync(path);
  let captured;
  const result = bwrapRun({
    repoRoot: root, snapshot, trusted: { root: trusted },
    policy: { tools: { bubblewrap: { path: "/usr/bin/bwrap" } }, limits: { scanner_timeout_ms: 10 } },
  }, "/tool", ["arg"], { reports }, [0], {
    run(command, args, options, accepted) {
      captured = { command, args, options, accepted };
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  assert.equal(result.status, 0);
  assert.equal(captured.command, "/usr/bin/bwrap");
  assert.ok(captured.args.includes("--unshare-net"));
  assert.ok(captured.args.includes("/tmp/workspace"));
  assert.ok(captured.args.includes("/tmp/trusted"));
  assert.ok(captured.args.includes("/tmp/reports"));
  const failing = {
    repoRoot: root, snapshot, trusted: { root: trusted },
    policy: { tools: { bubblewrap: { path: join(root, "missing-bwrap") } }, limits: { scanner_timeout_ms: 10 } },
  };
  expectCode(() => bwrapRun(failing, "/tool", [], { reports }), "COMMAND_FAILED");
});

function scannerSubject(root, policy) {
  const isolatedPolicy = structuredClone(policy ?? basePolicy());
  if (policy === undefined) isolatedPolicy.trufflehog_allowlist = [];
  const snapshot = join(root, "snapshot");
  const trusted = join(root, "trusted");
  mkdirSync(snapshot, { mode: 0o700 });
  mkdirSync(trusted, { mode: 0o700 });
  write(join(snapshot, ".gitleaksignore"), "src/**\n");
  write(join(snapshot, ".semgrepignore"), "src/**\n");
  return { repoRoot: root, snapshot, trusted: { root: trusted }, policy: isolatedPolicy };
}

function scannerStub({ gitleaks = [], truffle = [], semgrep = [] } = {}) {
  return (_subject, tool, _args, options) => {
    if (tool.includes("gitleaks")) {
      write(join(options.reports, "gitleaks.raw.json"), JSON.stringify(gitleaks));
      return { status: gitleaks.length ? 7 : 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
    }
    if (tool.includes("trufflehog")) {
      return { status: truffle.length ? 183 : 0, stdout: Buffer.from(truffle.map((x) => JSON.stringify(x)).join("\n")), stderr: Buffer.alloc(0) };
    }
    return { status: semgrep.length ? 1 : 0, stdout: Buffer.from(JSON.stringify({ results: semgrep, errors: [] })), stderr: Buffer.alloc(0) };
  };
}

test("protocole scanner normalise les rapports sans persister les secrets", (t) => {
  const root = scratch(t);
  const policy = basePolicy();
  const raw = "secret-never-persisted";
  policy.trufflehog_allowlist = [{ detector: "URI", path: "src/a.ts", line: 2, raw_sha256: sha256(raw) }];
  const subject = scannerSubject(root, policy);
  const checks = runSecretAndSastScanners(subject, root, { bwrapRun: scannerStub({
    gitleaks: [
      { RuleID: "z", File: "src/z.ts", StartLine: 9 },
      { RuleID: "a", File: "src/a.ts", StartLine: 1 },
    ],
    truffle: [{ DetectorName: "URI", Raw: raw, SourceMetadata: { Data: { Filesystem: { file: "src/a.ts", line: 2 } } } }],
    semgrep: [{ check_id: "boby-no-eval", path: "src/a.ts", start: { line: 3 }, extra: { severity: "ERROR" } }],
  }) });
  assert.deepEqual(checks.map((x) => x.status), ["FAIL", "PASS", "FAIL"]);
  assert.equal(checks[1].allowlisted_count, 1);
  assert.ok(!JSON.stringify(checks).includes(raw));
  assert.equal(readFileSync(join(subject.snapshot, ".semgrepignore"), "utf8"), "src/**\n");
  assert.equal(existsSync(join(root, "scanner-reports/gitleaks.raw.json")), false);
});

test("protocole scanner refuse rapports incohérents, invalides ou trop grands", (t) => {
  const root = scratch(t);
  const subject = scannerSubject(root);
  const mismatch = (_s, tool, _args, options) => {
    if (tool.includes("gitleaks")) {
      write(join(options.reports, "gitleaks.raw.json"), "[]");
      return { status: 7, stdout: "" };
    }
    return { status: 0, stdout: tool.includes("semgrep") ? '{"results":[],"errors":[]}' : "" };
  };
  expectCode(() => runSecretAndSastScanners(subject, root, { bwrapRun: mismatch }), "INVALID_SCANNER_REPORT");
  rmSync(join(root, "scanner-reports"), { recursive: true, force: true });
  subject.policy.limits.max_findings = 1;
  expectCode(() => runSecretAndSastScanners(subject, root, { bwrapRun: scannerStub({
    semgrep: [
      { check_id: "a", path: "a", start: { line: 1 } },
      { check_id: "b", path: "b", start: { line: 2 } },
    ],
  }) }), "INVALID_SCANNER_REPORT");

  rmSync(join(root, "scanner-reports"), { recursive: true, force: true });
  const semgrepMismatch = (_s, tool, _args, options) => {
    if (tool.includes("gitleaks")) {
      write(join(options.reports, "gitleaks.raw.json"), "[]");
      return { status: 0, stdout: "" };
    }
    if (tool.includes("trufflehog")) return { status: 0, stdout: "" };
    return { status: 1, stdout: '{"results":[],"errors":[]}' };
  };
  expectCode(() => runSecretAndSastScanners(subject, root, { bwrapRun: semgrepMismatch }), "INVALID_SCANNER_REPORT");

  const runCase = (stub) => {
    rmSync(join(root, "scanner-reports"), { recursive: true, force: true });
    expectCode(() => runSecretAndSastScanners(subject, root, { bwrapRun: stub }), "INVALID_SCANNER_REPORT");
  };
  runCase((_s, tool, _args, options) => {
    if (tool.includes("gitleaks")) {
      write(join(options.reports, "gitleaks.raw.json"), "{");
      return { status: 7, stdout: "" };
    }
    return { status: 0, stdout: "" };
  });
  runCase(scannerStub({ gitleaks: [
    { RuleID: "a", File: "a", StartLine: 1 },
    { RuleID: "b", File: "b", StartLine: 2 },
  ] }));
  subject.policy.limits.max_findings = 10;
  runCase(scannerStub({ truffle: [{ DetectorName: "URI", SourceMetadata: { Data: { Filesystem: { file: "a", line: 1 } } } }] }));
  subject.policy.limits.max_findings = 1;
  runCase(scannerStub({ truffle: [
    { DetectorName: "URI", Raw: "a", SourceMetadata: { Data: { Filesystem: { file: "a", line: 1 } } } },
    { DetectorName: "URI", Raw: "b", SourceMetadata: { Data: { Filesystem: { file: "b", line: 2 } } } },
  ] }));
  subject.policy.limits.max_findings = 10;
  runCase((_s, tool, _args, options) => {
    if (tool.includes("gitleaks")) {
      write(join(options.reports, "gitleaks.raw.json"), "[]");
      return { status: 0, stdout: "" };
    }
    if (tool.includes("trufflehog")) {
      return { status: 0, stdout: JSON.stringify({
        DetectorName: "URI", Raw: "a", SourceMetadata: { Data: { Filesystem: { file: "a", line: 1 } } },
      }) };
    }
    return { status: 0, stdout: '{"results":[],"errors":[]}' };
  });
  runCase((_s, tool, _args, options) => {
    if (tool.includes("gitleaks")) {
      write(join(options.reports, "gitleaks.raw.json"), "[]");
      return { status: 0, stdout: "" };
    }
    if (tool.includes("trufflehog")) return { status: 0, stdout: "" };
    return { status: 0, stdout: "{" };
  });
  runCase((_s, tool, _args, options) => {
    if (tool.includes("gitleaks")) {
      write(join(options.reports, "gitleaks.raw.json"), "[]");
      return { status: 0, stdout: "" };
    }
    if (tool.includes("trufflehog")) return { status: 0, stdout: "" };
    return { status: 0, stdout: '{"results":[],"errors":[{"message":"bad"}]}' };
  });
});

test("protocole scanner neutralise les directives ignore du sujet", (t) => {
  const root = scratch(t);
  const subject = scannerSubject(root);
  const calls = [];
  runSecretAndSastScanners(subject, root, {
    bwrapRun(_subject, tool, args, options) {
      calls.push({ tool, args });
      return scannerStub()(_subject, tool, args, options);
    },
  });
  const gitleaks = calls.find((call) => call.tool.includes("gitleaks")).args;
  const semgrep = calls.find((call) => call.tool.includes("semgrep")).args;
  assert.ok(gitleaks.includes("--ignore-gitleaks-allow"));
  assert.equal(gitleaks[gitleaks.indexOf("--gitleaks-ignore-path") + 1], "/tmp/trusted/gitleaksignore");
  assert.ok(semgrep.includes("--disable-nosem"));
  assert.equal(readFileSync(join(subject.snapshot, ".gitleaksignore"), "utf8"), "src/**\n");
  assert.equal(existsSync(join(root, "subject.gitleaksignore")), false);
});

function lockFixture(t) {
  const root = scratch(t);
  const integrity = `sha512-${Buffer.alloc(64, 7).toString("base64")}`;
  write(join(root, "package.json"), `${JSON.stringify({ dependencies: { a: "1.0.0" } })}\n`);
  write(join(root, "package-lock.json"), `${JSON.stringify({
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { a: "1.0.0" } },
      "node_modules/a": { version: "1.0.0", resolved: "https://registry.npmjs.org/a/-/a-1.0.0.tgz", integrity },
    },
  })}\n`);
  return root;
}

test("validateNodeLock ferme divergences, URL, SRI, liens et scripts", (t) => {
  const root = lockFixture(t);
  assert.equal(validateNodeLock(root, { npm_install_scripts: [] }).package_count, 1);
  const lockPath = join(root, "package-lock.json");
  const original = JSON.parse(readFileSync(lockPath, "utf8"));
  for (const mutate of [
    (lock) => { lock.lockfileVersion = 2; },
    (lock) => { lock.packages[""].dependencies.a = "2"; },
    (lock) => { lock.packages["node_modules/a"].integrity = "sha512-A"; },
    (lock) => { lock.packages["node_modules/a"].resolved = "http://registry.npmjs.org/a.tgz"; },
    (lock) => { lock.packages["node_modules/a"].link = true; },
    (lock) => { lock.packages["node_modules/a"].hasInstallScript = true; },
  ]) {
    const copy = structuredClone(original);
    mutate(copy);
    write(lockPath, `${JSON.stringify(copy)}\n`);
    expectCode(() => validateNodeLock(root, { npm_install_scripts: [] }), "INVALID_NODE_LOCK");
  }
  const invalidGraph = structuredClone(original);
  invalidGraph.packages["node_modules/a"].dependencies = [];
  write(lockPath, `${JSON.stringify(invalidGraph)}\n`);
  expectCode(() => validateNodeLock(root, { npm_install_scripts: [] }), "INVALID_NODE_LOCK");
  const missingGraph = structuredClone(original);
  missingGraph.packages["node_modules/a"].dependencies = { missing: "1.0.0" };
  write(lockPath, `${JSON.stringify(missingGraph)}\n`);
  expectCode(() => validateNodeLock(root, { npm_install_scripts: [] }), "INVALID_NODE_LOCK");
});

test("validateContainerPins reconnaît digest exact, casse Docker et espaces YAML", (t) => {
  const root = scratch(t);
  const digest = "a".repeat(64);
  write(join(root, "Dockerfile"), [
    "FROM scratch AS empty",
    `from --platform=linux/amd64 alpine@sha256:${digest} AS base`,
    "FROM base AS final",
    "FROM --platform=linux/amd64 ubuntu:latest",
    "",
  ].join("\n"));
  write(join(root, "compose.yml"), "services:\n  web:\n    - image : nginx:latest\n");
  const expected = [
    { path: "Dockerfile", reference: "ubuntu:latest" },
    { path: "compose.yml", reference: "nginx:latest" },
  ];
  assert.deepEqual(validateContainerPins(root, { legacy_unpinned_images: expected }).legacy_waived, expected);
  expectCode(() => validateContainerPins(root, { legacy_unpinned_images: [] }), "UNPINNED_CONTAINER");
  write(join(root, "Dockerfile"), "FROM alpine@sha256:x\n");
  expectCode(() => validateContainerPins(root, { legacy_unpinned_images: [] }), "UNPINNED_CONTAINER");
});

test("arguments CLI refusent chemins relatifs, doublons et formes incomplètes", (t) => {
  const root = scratch(t);
  assert.deepEqual(parseSecurityGateArgs(["--repo", root, "--out", join(root, "out")]), { repo: root, out: join(root, "out") });
  expectCode(() => parseSecurityGateArgs([]), "USAGE");
  expectCode(() => parseSecurityGateArgs(["--repo", root]), "USAGE");
  expectCode(() => parseSecurityGateArgs(["--repo", root, "--repo", root, "--out", root]), "USAGE");
  expectCode(() => parseSecurityGateArgs(["--bad", root, "--out", root]), "USAGE");
  expectCode(() => parseSecurityGateArgs(["--repo", ".", "--out", root]), "USAGE");
  const cli = spawnSync(process.execPath, [SCRIPT], { cwd: ROOT, encoding: "utf8" });
  assert.equal(cli.status, 2);
  assert.match(cli.stderr, /SECURITY_INDEX_GATE_FAIL \[USAGE\]/);
  expectCode(() => assertExternalVerifier(root, root), "UNTRUSTED_VERIFIER_LOCATION");
  const sibling = realpathSync.native(scratch(t));
  assert.equal(assertExternalVerifier(root, sibling).verifier, sibling);
  const outTarget = join(root, "real-out");
  const outLink = join(root, "linked-out");
  mkdirSync(outTarget);
  symlinkSync(outTarget, outLink);
  expectCode(() => runSecurityIndexGate({ repo: root, out: outLink }), "USAGE");
});
