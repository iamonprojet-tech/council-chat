#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { accessSync, constants, lstatSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import {
  canonicalSha256,
  prepareCoverageContext,
  sealIstanbulReportSources,
  sha256,
  verifyDiffCoverage,
  writeCoverageContext,
} from "./diff-coverage-core.mjs";

export function parseCoverageGateArgs(argv) {
  const out = { threshold: 99 };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!["--base", "--target", "--threshold", "--out"].includes(key) || !value) {
      throw new Error("usage: coverage:gate -- --base <commit> --target INDEX|<commit> [--threshold 99] [--out <dir>]");
    }
    i += 1;
    if (key === "--threshold") out.threshold = Number(value);
    else out[key.slice(2)] = value;
  }
  if (!out.base || !out.target) throw new Error("--base et --target sont obligatoires");
  if (out.threshold !== 99) throw new Error("le seuil release obligatoire est exactement 99");
  return out;
}

export function validatedChromiumExecutable(sourceEnv) {
  if (sourceEnv === undefined) sourceEnv = process.env;
  const candidate = sourceEnv.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || chromium.executablePath();
  if (typeof candidate !== "string" || !isAbsolute(candidate)) {
    throw new Error("binaire Chromium Playwright absolu introuvable");
  }
  const lexical = resolve(candidate);
  const info = lstatSync(lexical);
  if (!info.isFile() || info.isSymbolicLink() || realpathSync.native(lexical) !== lexical) {
    throw new Error("binaire Chromium Playwright non fiable");
  }
  accessSync(lexical, constants.R_OK | constants.X_OK);
  return lexical;
}

export function sanitizedCoverageGateEnv(home, sourceEnv, chromiumExecutable) {
  if (sourceEnv === undefined) sourceEnv = process.env;
  const env = {
    PATH: sourceEnv.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    NODE_ENV: "test",
    NO_COLOR: "1",
    PYTHONDONTWRITEBYTECODE: "1",
  };
  for (const key of [
    "TMPDIR", "LANG", "LC_ALL", "TZ", "DOCKER_HOST", "BOBY_BUILD_DOCKER_HOST",
    // Référence d'image publique (tag ou digest) nécessaire à la couverture
    // shell. Le runner aval valide ensuite strictement sa syntaxe.
    "BOBY_SHELL_COVERAGE_IMAGE",
    // Frontière du daemon de build/test LIVE : le runner ne la branche qu'aux
    // dossiers allowlistés après preuve runtime (cf scripts/test-runner-env.mjs).
    "BOBY_SANDBOX_TEST_DOCKER_HOST", "BOBY_SANDBOX_TEST_DOCKER_EPOCH_FILE",
    "BOBY_SANDBOX_TEST_DOCKER_DATA_ROOT", "BOBY_EXECUTOR_DOCKER_BIN",
  ]) {
    const value = sourceEnv[key];
    if (typeof value === "string" && value.length > 0) env[key] = value;
  }
  if (chromiumExecutable) env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = chromiumExecutable;
  return env;
}

export function writeRunProof(path, context, reports) {
  const hashes = {};
  for (const report of reports) {
    const descriptor = typeof report === "string" ? { path: report, kind: "istanbul" } : report;
    hashes[resolve(descriptor.path)] = {
      sha256: sha256(readFileSync(descriptor.path)),
      kind: descriptor.kind,
    };
  }
  writeFileSync(path, `${JSON.stringify({
    version: 2,
    context_sha256: canonicalSha256(context),
    reports: hashes,
  }, null, 2)}\n`, { mode: 0o600 });
}

function persistRunFailure(paths, runRoot, error) {
  let failureCode = error?.code;
  if (failureCode === undefined || failureCode === null) failureCode = "COVERAGE_RUN_FAILED";
  let failureMessage = error?.message;
  if (failureMessage === undefined || failureMessage === null) failureMessage = String(error);
  let failureResult = error?.result;
  if (failureResult === undefined || failureResult === null) failureResult = null;
  const payload = {
    ok: false,
    artifact_dir: runRoot,
    code: failureCode,
    error: failureMessage,
    result: failureResult,
  };
  writeFileSync(paths.result, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  if (error && typeof error === "object") error.artifact_dir = runRoot;
  return error;
}

export function runExactDiffCoverage(options, overrides) {
  if (overrides === undefined) overrides = {};
  const root = resolve(options.root ?? overrides.cwd ?? process.cwd());
  const runSpawn = overrides.spawnSync ?? spawnSync;
  const sourceEnv = overrides.sourceEnv ?? process.env;
  let runRoot;
  if (options.out) {
    const parent = resolve(options.out);
    mkdirSync(parent, { recursive: true });
    runRoot = mkdtempSync(join(parent, "run-"));
  } else {
    runRoot = mkdtempSync(join(tmpdir(), "boby-coverage-gate-"));
  }
  const paths = {
    context: join(runRoot, "context.json"),
    proof: join(runRoot, "proof.json"),
    backendDir: join(runRoot, "backend"),
    backend: join(runRoot, "backend", "coverage-final.json"),
    ui: join(runRoot, "ui-coverage-final.json"),
    supplemental: join(runRoot, "supplemental-coverage-final.json"),
    python: join(runRoot, "python-coverage.json"),
    shell: join(runRoot, "shell-coverage.json"),
    home: join(runRoot, "home"),
    rawV8: join(runRoot, "v8"),
    result: join(runRoot, "result.json"),
    stdout: join(runRoot, "stdout.log"),
    stderr: join(runRoot, "stderr.log"),
  };
  mkdirSync(paths.backendDir, { recursive: true });
  mkdirSync(paths.home, { recursive: true, mode: 0o700 });

  let chromiumExecutable;
  try {
    chromiumExecutable = overrides.chromiumExecutable ?? validatedChromiumExecutable(sourceEnv);
  } catch (error) {
    throw persistRunFailure(paths, runRoot, error);
  }

  let before;
  try {
    before = prepareCoverageContext({ root, base: options.base, target: options.target });
  } catch (error) {
    throw persistRunFailure(paths, runRoot, error);
  }
  writeCoverageContext(paths.context, before);

  const c8Bin = resolve(root, "node_modules/c8/bin/c8.js");
  const suite = resolve(root, "scripts/coverage-suite.mjs");
  const result = runSpawn(process.execPath, [
    c8Bin,
    "--all",
    "--clean=true",
    "--reporter=json",
    `--temp-directory=${paths.rawV8}`,
    `--reports-dir=${paths.backendDir}`,
    "--include=src/**/*.{js,mjs,cjs,ts,tsx,jsx}",
    "--include=scripts/**/*.{js,mjs,cjs,ts}",
    "--include=deploy/**/*.{js,mjs,cjs}",
    "--include=vite.config.ts",
    "--exclude=**/*.test.*",
    "--exclude=tests/**",
    "--exclude=**/test_helpers/**",
    process.execPath,
    suite,
    "--ui-report",
    paths.ui,
    "--supplemental-report",
    paths.supplemental,
    "--python-report",
    paths.python,
    "--shell-report",
    paths.shell,
    "--home",
    paths.home,
  ], {
    cwd: root,
    env: sanitizedCoverageGateEnv(paths.home, sourceEnv, chromiumExecutable),
    stdio: overrides.stdio ?? ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
  writeFileSync(paths.stdout, result.stdout ?? "", { mode: 0o600 });
  writeFileSync(paths.stderr, result.stderr ?? "", { mode: 0o600 });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) {
    throw persistRunFailure(
      paths,
      runRoot,
      new Error(`campagne de couverture échouée (exit=${result.status ?? result.signal}); artefacts: ${runRoot}`),
    );
  }

  let after;
  try {
    after = prepareCoverageContext({ root, base: options.base, target: options.target });
  } catch (error) {
    throw persistRunFailure(paths, runRoot, error);
  }
  if (canonicalSha256(before) !== canonicalSha256(after)) {
    throw persistRunFailure(
      paths,
      runRoot,
      new Error(`diff/source modifié pendant la campagne; artefacts: ${runRoot}`),
    );
  }
  try {
    // Le scellement est produit immédiatement après la campagne, avant la
    // preuve. Un vieux report ne peut plus être rehaché contre un autre source.
    sealIstanbulReportSources(root, paths.backend, after);
    sealIstanbulReportSources(root, paths.ui, after);
    sealIstanbulReportSources(root, paths.supplemental, after);
    writeRunProof(paths.proof, after, [
      { path: paths.backend, kind: "c8" },
      { path: paths.ui, kind: "istanbul" },
      { path: paths.supplemental, kind: "istanbul" },
      { path: paths.python, kind: "python" },
      { path: paths.shell, kind: "shell" },
    ]);
  } catch (error) {
    throw persistRunFailure(paths, runRoot, error);
  }
  let verified;
  try {
    verified = verifyDiffCoverage({
      root,
      base: options.base,
      target: options.target,
      contextPath: paths.context,
      proofPath: paths.proof,
      istanbulPaths: [paths.backend, paths.ui, paths.supplemental],
      pythonPath: paths.python,
      shellPath: paths.shell,
      threshold: options.threshold ?? 99,
    });
  } catch (error) {
    throw persistRunFailure(paths, runRoot, error);
  }
  writeFileSync(paths.result, `${JSON.stringify(verified, null, 2)}\n`, { mode: 0o600 });
  return { ...verified, artifact_dir: runRoot };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = runExactDiffCoverage(parseCoverageGateArgs(process.argv.slice(2)));
    console.log(JSON.stringify(result, null, 2));
    console.log(`DIFF_COVERAGE_PASS ${result.pct.toFixed(2)}% >= ${result.threshold}%`);
    console.log(`COVERAGE_ARTIFACT_DIR ${result.artifact_dir}`);
  } catch (error) {
    if (error?.result) console.log(JSON.stringify(error.result, null, 2));
    console.error(`DIFF_COVERAGE_FAIL ${error.message}`);
    if (error?.artifact_dir) console.error(`COVERAGE_ARTIFACT_DIR ${error.artifact_dir}`);
    process.exitCode = 1;
  }
}
