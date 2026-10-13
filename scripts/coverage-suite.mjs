#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function parseCoverageSuiteArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!value || ![
      "--ui-report",
      "--supplemental-report",
      "--python-report",
      "--shell-report",
      "--home",
    ].includes(key)) {
      throw new Error(
        "usage: coverage-suite --ui-report <json> --supplemental-report <json> " +
          "--python-report <json> --shell-report <json> --home <dir>",
      );
    }
    out[key.slice(2).replace(/-([a-z])/g, (_m, c) => c.toUpperCase())] = value;
  }
  return out;
}

function run(command, args, env, dependencies) {
  const result = dependencies.spawnSync(command, args, {
    cwd: dependencies.cwd,
    env,
    stdio: dependencies.stdio,
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} a échoué (exit=${result.status ?? result.signal})`);
  }
}

export function safeCoverageEnv({ home, uiReport }, sourceEnv) {
  if (sourceEnv === undefined) sourceEnv = process.env;
  const env = {
    PATH: sourceEnv.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: resolve(home),
    NODE_ENV: "test",
    NO_COLOR: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    BOBY_E2E_COVERAGE_FILE: resolve(uiReport),
  };
  for (const key of [
    "NODE_V8_COVERAGE",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "TZ",
    "DOCKER_HOST",
    "BOBY_BUILD_DOCKER_HOST",
    "BOBY_SHELL_COVERAGE_IMAGE",
    "BOBY_SANDBOX_TEST_DOCKER_HOST",
    "BOBY_SANDBOX_TEST_DOCKER_EPOCH_FILE",
    "BOBY_SANDBOX_TEST_DOCKER_DATA_ROOT",
    "BOBY_EXECUTOR_DOCKER_BIN",
    "PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH",
  ]) {
    const value = sourceEnv[key];
    if (typeof value === "string" && value.length > 0) env[key] = value;
  }
  return env;
}

export function runCoverageSuite(options, overrides) {
  if (overrides === undefined) overrides = {};
  const dependencies = {
    spawnSync: overrides.spawnSync ?? spawnSync,
    mkdirSync: overrides.mkdirSync ?? mkdirSync,
    cwd: overrides.cwd ?? process.cwd(),
    stdio: overrides.stdio ?? "inherit",
    sourceEnv: overrides.sourceEnv ?? process.env,
  };
  dependencies.mkdirSync(options.home, { recursive: true, mode: 0o700 });
  dependencies.mkdirSync(dirname(options.uiReport), { recursive: true });
  dependencies.mkdirSync(dirname(options.supplementalReport), { recursive: true });
  dependencies.mkdirSync(dirname(options.pythonReport), { recursive: true });
  dependencies.mkdirSync(dirname(options.shellReport), { recursive: true });
  const env = safeCoverageEnv(options, dependencies.sourceEnv);
  run(process.execPath, ["scripts/build-web-release.mjs", "--repo", "."], env, dependencies);
  run("npm", ["test"], env, dependencies);
  run(process.execPath, ["tests/live/security-index-gate-coverage.mjs"], env, dependencies);
  run("npm", ["run", "test:e2e"], env, dependencies);
  run(process.execPath, [
    "--import",
    "./tests/server/istanbul-process-loader.mjs",
    "tests/server/istanbul-process-runner.mjs",
    "--out",
    options.supplementalReport,
  // Les sources réécrites par ce loader ont leur rapport Istanbul attribué.
  // Leur carte V8 ne doit pas contaminer les mesures natives du même fichier.
  ], { ...env, NODE_V8_COVERAGE: "" }, dependencies);
  run("python3", ["scripts/python-coverage-runner.py", "--out", options.pythonReport], env, dependencies);
  run(process.execPath, ["scripts/shell-coverage-runner.mjs", "--out", options.shellReport], env, dependencies);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    runCoverageSuite(parseCoverageSuiteArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`COVERAGE_SUITE_FAIL ${error.message}`);
    process.exitCode = 1;
  }
}
