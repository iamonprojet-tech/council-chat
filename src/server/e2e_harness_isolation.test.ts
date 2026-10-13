// Preuves d'isolation E2E : source + allowlist. Ne démarre ni le harnais ni Playwright.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  linkSync,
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
import { test } from "node:test";

import { labSpawnEnv } from "./e2e_lab_env.ts";
import {
  resolvedE2eOutDirGuard,
  validateE2eWebDist,
  validateReleaseWebDist,
} from "../../vite.config.ts";
import {
  snapshotTreeSha256,
  validatePrivateTemporaryArtifact,
} from "../../tests/e2e/artifact-safety.mjs";

const REPO = join(import.meta.dirname, "../..");
const HARNESS = join(REPO, "tests/e2e/harness.mjs");
const LAUNCHER = join(REPO, "tests/e2e/lab-server.mjs");
const LAB_ENV = join(import.meta.dirname, "e2e_lab_env.ts");

const FORBIDDEN_HARNESS = [
  /\bHOME\b/,
  /process\.env\.HOME/,
  /\.\.\.\s*process\.env/,
  /src\/server\/index\.ts/,
  /\.config\/council-chat/,
  /~\/\.config/,
  /\/root/,
  /dist\/web/,
];

test("harness.mjs : pas de HOME, coffre réel, index.ts ni ...process.env", () => {
  const src = readFileSync(HARNESS, "utf8");
  for (const pattern of FORBIDDEN_HARNESS) {
    assert.doesNotMatch(src, pattern, String(pattern));
  }
  assert.match(src, /lab-server\.mjs/);
  assert.match(src, /labSpawnEnv/);
  assert.match(src, /BOBY_KEYCHAIN_FILE/);
  assert.match(src, /vite\.js/);
  assert.match(src, /BOBY_E2E_WEB_DIST:\s*outDir/);
  assert.match(src, /\/api\/auth\/login/);
  assert.match(src, /readFileSync\(\s*keychainFile/);
  assert.match(src, /server\.kill\("SIGKILL"\)/);
  assert.match(src, /launchChromium/);
  assert.match(src, /snapshotTreeSha256/);
  assert.match(src, /validatePrivateTemporaryArtifact/);
});

test("artefacts E2E : racine temporaire privée obligatoire, dépôt et liens refusés", () => {
  const scratchDir = realpathSync.native(mkdtempSync(join(tmpdir(), "boby-e2e-artifacts-")));
  const report = join(scratchDir, "ui.json");
  const raw = join(scratchDir, "v8");
  mkdirSync(raw, { mode: 0o755 });
  assert.equal(
    validatePrivateTemporaryArtifact(report, { repoRoot: REPO, kind: "file" }),
    report,
  );
  assert.equal(
    validatePrivateTemporaryArtifact(raw, { repoRoot: REPO, kind: "directory" }),
    raw,
  );
  assert.throws(
    () => validatePrivateTemporaryArtifact(join(REPO, "dist", "coverage.json"), {
      repoRoot: REPO,
      kind: "file",
    }),
    /racine temporaire|interdit dans le dépôt/,
  );

  const publicRoot = realpathSync.native(mkdtempSync(join(tmpdir(), "boby-e2e-public-")));
  chmodSync(publicRoot, 0o755);
  assert.throws(
    () => validatePrivateTemporaryArtifact(join(publicRoot, "report.json"), {
      repoRoot: REPO,
      kind: "file",
    }),
    /ancêtre privé/,
  );

  const redirected = join(scratchDir, "redirected");
  symlinkSync(raw, redirected, "dir");
  assert.throws(
    () => validatePrivateTemporaryArtifact(redirected, { repoRoot: REPO, kind: "directory" }),
    /symlink|non fiable/,
  );

  writeFileSync(report, "{}\n", { mode: 0o600 });
  const hardlink = join(scratchDir, "hardlink.json");
  linkSync(report, hardlink);
  assert.throws(
    () => validatePrivateTemporaryArtifact(report, { repoRoot: REPO, kind: "file" }),
    /fichier d'artefact E2E non fiable/,
  );
  rmSync(scratchDir, { recursive: true, force: true });
  rmSync(publicRoot, { recursive: true, force: true });
});

test("empreinte déployable : contenu et chemins liés sans suivre les symlinks", () => {
  const scratchDir = realpathSync.native(mkdtempSync(join(tmpdir(), "boby-dist-digest-")));
  const tree = join(scratchDir, "tree");
  const outside = join(scratchDir, "outside.txt");
  mkdirSync(tree, { mode: 0o700 });
  writeFileSync(join(tree, "index.html"), "v1\n");
  writeFileSync(outside, "outside-v1\n");
  symlinkSync(outside, join(tree, "linked"));
  const first = snapshotTreeSha256(tree);
  writeFileSync(outside, "outside-v2\n");
  assert.equal(snapshotTreeSha256(tree), first);
  writeFileSync(join(tree, "index.html"), "v2\n");
  assert.notEqual(snapshotTreeSha256(tree), first);
  rmSync(scratchDir, { recursive: true, force: true });
});

test("lab-server.mjs : buildApp dynamique, sans .env / MCP / Telegram / mémoire / pipeline", () => {
  const src = readFileSync(LAUNCHER, "utf8");
  assert.match(src, /await import\([^)]*app\.ts/);
  assert.doesNotMatch(src, /loadEnvFile/);
  assert.doesNotMatch(src, /src\/server\/index\.ts/);
  assert.doesNotMatch(src, /bootstrapMCPServers/);
  assert.doesNotMatch(src, /initTelegram/);
  assert.doesNotMatch(src, /createPipeline/);
  assert.doesNotMatch(src, /memory_v2\/indexer/);
  assert.doesNotMatch(src, /\.\.\.\s*process\.env/);
  assert.doesNotMatch(src, /process\.env\.HOME/);
  assert.doesNotMatch(src, /(?:process\.env\.)?HOME\s*=/);
  assert.doesNotMatch(src, /ensureAuthToken/);
  assert.match(src, /labIsolated:\s*true/);
  assert.match(src, /staticRoot:\s*process\.env\.BOBY_WEB_DIST_DIR/);
  assert.match(src, /app\.close/);
  assert.match(src, /SIGTERM/);
  const importAt = src.search(/await import\(/);
  const listenAt = src.search(/\.listen\(/);
  assert.ok(importAt >= 0 && listenAt > importAt, "listen après import dynamique");
});

test("buildApp réserve la racine statique alternative au laboratoire absolu", async () => {
  const scratchDir = mkdtempSync(join(tmpdir(), "boby-build-app-options-"));
  const script = [
    "const { buildApp } = await import('./src/server/app.ts');",
    "await buildApp({ labIsolated: true, staticRoot: 'relative' }).then(() => { throw new Error('accepté'); }, e => { if (!/staticRoot absolu/.test(e.message)) throw e; });",
    "await buildApp({ staticRoot: '/tmp/boby-static-forbidden' }).then(() => { throw new Error('accepté'); }, e => { if (!/réservé au laboratoire/.test(e.message)) throw e; });",
  ].join("\n");
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    NODE_ENV: "test",
    BOBY_DB_PATH: join(scratchDir, "test.sqlite"),
    // BOBY-AUDIT-0009 : ce sous-processus monte l'app complète. Sans racine de
    // données, il créait `<cwd>/data/{logs,media,workflows}` dans le DÉPÔT.
    BOBY_DATA_ROOT: scratchDir,
    BOBY_KEYCHAIN_FILE: join(scratchDir, "keychain.json"),
  };
  if (process.env.NODE_V8_COVERAGE) env.NODE_V8_COVERAGE = process.env.NODE_V8_COVERAGE;
  const result = spawnSync(process.execPath, [
    "--experimental-strip-types", "--input-type=module", "-e", script,
  ], { cwd: REPO, encoding: "utf8", env });
  assert.equal(result.status, 0, result.stderr);
  rmSync(scratchDir, { recursive: true, force: true });
});

test("vite coverage refuse toute sortie non jetable ou redirigée", () => {
  const scratchDir = realpathSync.native(mkdtempSync(join(tmpdir(), "boby-e2e-vite-contract-")));
  const valid = join(scratchDir, "web-dist");
  mkdirSync(valid, { mode: 0o700 });
  assert.equal(validateE2eWebDist(valid), valid);
  assert.throws(() => validateE2eWebDist(tmpdir()), /laboratoire jetable/);

  const openRoot = realpathSync.native(mkdtempSync(join(tmpdir(), "boby-e2e-open-")));
  const openDist = join(openRoot, "web-dist");
  mkdirSync(openDist, { mode: 0o700 });
  chmodSync(openDist, 0o755);
  assert.throws(() => validateE2eWebDist(openDist), /répertoire réel privé/);

  const linkRoot = realpathSync.native(mkdtempSync(join(tmpdir(), "boby-e2e-link-")));
  const linkTarget = join(linkRoot, "target");
  const redirected = join(linkRoot, "web-dist");
  mkdirSync(linkTarget, { mode: 0o700 });
  symlinkSync(linkTarget, redirected, "dir");
  assert.throws(() => validateE2eWebDist(redirected), /répertoire réel privé/);

  const guard = resolvedE2eOutDirGuard(valid);
  assert.equal(typeof guard.configResolved, "function");
  const configResolved = guard.configResolved as Function;
  assert.doesNotThrow(() => configResolved({ root: REPO, build: { outDir: valid } }));
  assert.throws(
    () => configResolved({ root: REPO, build: { outDir: join(tmpdir(), "override") } }),
    /sortie Vite finale diverge/,
  );
  const probe = (extraEnv: Record<string, string>) => spawnSync(process.execPath, [
    "--experimental-strip-types", "-e", "import('./vite.config.ts')",
  ], {
    cwd: REPO,
    encoding: "utf8",
    // macOS : tmpdir() dépend de TMPDIR ; sans lui l'enfant comparerait à /tmp.
    env: { PATH: "/usr/bin:/bin", NODE_ENV: "test", ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}), ...extraEnv },
  });
  assert.notEqual(probe({ VITE_COVERAGE: "true" }).status, 0);
  assert.notEqual(probe({ VITE_COVERAGE: "true", BOBY_E2E_WEB_DIST: "relative" }).status, 0);
  assert.notEqual(probe({ VITE_COVERAGE: "true", BOBY_E2E_WEB_DIST: redirected }).status, 0);
  assert.equal(probe({ VITE_COVERAGE: "true", BOBY_E2E_WEB_DIST: valid }).status, 0);
  rmSync(scratchDir, { recursive: true, force: true });
  rmSync(openRoot, { recursive: true, force: true });
  rmSync(linkRoot, { recursive: true, force: true });
});

test("vite release exige une sortie jetable privée et verrouille l'outDir final", () => {
  const releaseRoot = realpathSync.native(mkdtempSync(join(tmpdir(), "boby-release-vite-")));
  const releaseDist = join(releaseRoot, "web-dist");
  mkdirSync(releaseDist, { mode: 0o700 });
  assert.equal(validateReleaseWebDist(releaseDist), releaseDist);
  assert.throws(() => validateReleaseWebDist(tmpdir()), /build release jetable/);

  const guard = resolvedE2eOutDirGuard(releaseDist);
  const configResolved = guard.configResolved as Function;
  assert.doesNotThrow(() => configResolved({ root: REPO, build: { outDir: releaseDist } }));
  assert.throws(
    () => configResolved({ root: REPO, build: { outDir: join(tmpdir(), "override") } }),
    /sortie Vite finale diverge/,
  );
  const probe = (extraEnv: Record<string, string>) => spawnSync(process.execPath, [
    "--experimental-strip-types", "-e", "import('./vite.config.ts')",
  ], {
    cwd: REPO,
    encoding: "utf8",
    // macOS : tmpdir() dépend de TMPDIR ; sans lui l'enfant comparerait à /tmp.
    env: { PATH: "/usr/bin:/bin", NODE_ENV: "test", ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}), ...extraEnv },
  });
  assert.equal(probe({ BOBY_RELEASE_WEB_DIST: releaseDist }).status, 0);
  assert.notEqual(probe({
    VITE_COVERAGE: "true",
    BOBY_RELEASE_WEB_DIST: releaseDist,
  }).status, 0);
  assert.notEqual(probe({
    BOBY_E2E_WEB_DIST: releaseDist,
    BOBY_RELEASE_WEB_DIST: releaseDist,
  }).status, 0);
  rmSync(releaseRoot, { recursive: true, force: true });
});

test("labSpawnEnv : allowlist close, chemins absolus, zéro secret parent", () => {
  const env = labSpawnEnv({
    port: 8791,
    dbPath: "/tmp/boby-e2e-lab/e2e.sqlite",
    keychainFile: "/tmp/boby-e2e-lab/keychain/secrets.json",
    editorRoot: "/tmp/boby-e2e-lab/editor",
    logDir: "/tmp/boby-e2e-lab/logs",
    auditPath: "/tmp/boby-e2e-lab/audit.jsonl",
    workflowsDir: "/tmp/boby-e2e-lab/workflows",
    mediaDir: "/tmp/boby-e2e-lab/media",
    projectsRoot: "/tmp/boby-e2e-lab/projects",
    webDistDir: "/tmp/boby-e2e-lab/web-dist",
  });
  assert.equal(env.HOME, "/tmp/boby-e2e-lab/home");
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", "import { homedir } from 'node:os'; process.stdout.write(homedir());"], { env: { ...env }, encoding: "utf8" });
  assert.equal(child.status, 0);
  assert.equal(child.stdout, env.HOME, "le sous-processus ne revient pas au domicile réel");
  assert.equal("TELEGRAM_BOT_TOKEN" in env, false);
  assert.equal("OPENROUTER_API_KEY" in env, false);
  assert.equal(env.NODE_ENV === "production", false);
  assert.equal(env.BOBY_KEYCHAIN_FILE.endsWith("secrets.json"), true);
  assert.deepEqual(Object.keys(env).sort(), [
    "BOBY_AUDIT_JSONL_PATH",
    "BOBY_DATA_ROOT",
    "BOBY_DB_PATH",
    "BOBY_EDITOR_ROOT",
    "BOBY_EVAL_MODE",
    "BOBY_KEYCHAIN_FILE",
    "BOBY_LOG_DIR",
    "BOBY_MEDIA_DIR",
    "BOBY_MEMORY_V2_BOOT_INDEX",
    "BOBY_PROJECTS_ROOT",
    "BOBY_WEB_DIST_DIR",
    "BOBY_WORKFLOWS_DIR",
    "COUNCIL_COOKIE_SECURE",
    "COUNCIL_PORT",
    "HOME",
    "NODE_ENV",
    "PATH",
  ]);
  assert.throws(
    () => labSpawnEnv({
      port: 8791,
      dbPath: "relative.sqlite",
      keychainFile: "/tmp/k.json",
      editorRoot: "/tmp/e",
      logDir: "/tmp/l",
      auditPath: "/tmp/a.jsonl",
      workflowsDir: "/tmp/w",
      mediaDir: "/tmp/m",
      projectsRoot: "/tmp/p",
      webDistDir: "/tmp/web",
    }),
    /absolu/,
  );
  assert.equal(readFileSync(LAB_ENV, "utf8").includes("...process.env"), false);
});

test("labSpawnEnv transmet seulement le dossier V8 explicite et absolu", () => {
  const base = {
    port: 8791,
    dbPath: "/tmp/boby-e2e-v8/e2e.sqlite",
    keychainFile: "/tmp/boby-e2e-v8/keychain/secrets.json",
    editorRoot: "/tmp/boby-e2e-v8/editor",
    logDir: "/tmp/boby-e2e-v8/logs",
    auditPath: "/tmp/boby-e2e-v8/audit.jsonl",
    workflowsDir: "/tmp/boby-e2e-v8/workflows",
    mediaDir: "/tmp/boby-e2e-v8/media",
    projectsRoot: "/tmp/boby-e2e-v8/projects",
    webDistDir: "/tmp/boby-e2e-v8/web-dist",
  };
  assert.equal(labSpawnEnv({ ...base, nodeV8Coverage: "/tmp/boby-e2e-v8/raw" }).NODE_V8_COVERAGE,
    "/tmp/boby-e2e-v8/raw");
  assert.throws(() => labSpawnEnv({ ...base, nodeV8Coverage: "relative-v8" }), /absolu/);
});
