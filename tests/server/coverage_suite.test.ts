import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseCoverageSuiteArgs,
  runCoverageSuite,
  safeCoverageEnv,
} from "../../scripts/coverage-suite.mjs";

type SpawnCall = { command: string; args: string[]; env: Record<string, string> };

function stubSuite(results: Array<{ status: number | null; signal?: string | null }>) {
  const calls: SpawnCall[] = [];
  const made: string[] = [];
  let index = 0;
  const overrides = {
    spawnSync: (command: string, args: string[], options: { env: Record<string, string> }) => {
      calls.push({ command, args, env: options.env });
      return results[Math.min(index++, results.length - 1)];
    },
    mkdirSync: (path: string) => {
      made.push(path);
      return undefined;
    },
    cwd: "/tmp/boby-coverage-suite-cwd",
    stdio: "ignore",
    sourceEnv: {
      PATH: "/usr/bin:/bin",
      NODE_V8_COVERAGE: "/tmp/lab/native-v8",
      TMPDIR: "/tmp/hôte",
      DOCKER_HOST: "unix:///run/user/1000/boby-build-test/nonce/docker.sock",
      BOBY_SHELL_COVERAGE_IMAGE: "sha256:" + "3".repeat(64),
      PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: "/opt/chromium/chrome",
      OPENAI_API_KEY: "sk-interdit",
      LC_ALL: "",
    },
  };
  return { calls, made, overrides };
}

const OPTIONS = {
  home: "/tmp/lab/home",
  uiReport: "/tmp/lab/reports/ui.json",
  supplementalReport: "/tmp/lab/reports/supplemental.json",
  pythonReport: "/tmp/lab/reports/python.json",
  shellReport: "/tmp/lab/reports/shell.json",
};

test("parseCoverageSuiteArgs n'accepte que les cinq sorties attendues", () => {
  assert.deepEqual(
    parseCoverageSuiteArgs([
      "--ui-report", "/tmp/ui.json",
      "--supplemental-report", "/tmp/supplemental.json",
      "--python-report", "/tmp/py.json",
      "--shell-report", "/tmp/sh.json",
      "--home", "/tmp/home",
    ]),
    {
      uiReport: "/tmp/ui.json",
      supplementalReport: "/tmp/supplemental.json",
      pythonReport: "/tmp/py.json",
      shellReport: "/tmp/sh.json",
      home: "/tmp/home",
    },
  );
  assert.deepEqual(parseCoverageSuiteArgs([]), {});
  assert.throws(() => parseCoverageSuiteArgs(["--ui-report"]), /usage: coverage-suite/);
  assert.throws(() => parseCoverageSuiteArgs(["--inconnu", "/tmp/x"]), /usage: coverage-suite/);
});

test("safeCoverageEnv reconstruit un environnement minimal sans secret hôte", () => {
  const env = safeCoverageEnv({ home: "/tmp/lab/./home", uiReport: "/tmp/lab/reports/../ui.json" }, {
    PATH: "/usr/bin:/bin",
    TMPDIR: "/tmp/hôte",
    TZ: "Europe/Paris",
    LANG: "",
    BOBY_EXECUTOR_DOCKER_BIN: "/usr/bin/docker",
    ANTHROPIC_API_KEY: "sk-ant-interdit",
    HOME: "/home/ubuntu",
  });
  assert.equal(env.HOME, "/tmp/lab/home");
  assert.equal(env.BOBY_E2E_COVERAGE_FILE, "/tmp/lab/ui.json");
  assert.equal(env.NODE_ENV, "test");
  assert.equal(env.PYTHONDONTWRITEBYTECODE, "1");
  assert.equal(env.TMPDIR, "/tmp/hôte");
  assert.equal(env.TZ, "Europe/Paris");
  assert.equal(env.BOBY_EXECUTOR_DOCKER_BIN, "/usr/bin/docker");
  // Variable vide non propagée, secret jamais recopié.
  assert.equal("LANG" in env, false);
  assert.equal("ANTHROPIC_API_KEY" in env, false);
  assert.equal(safeCoverageEnv({ home: "/tmp/h", uiReport: "/tmp/u.json" }, {}).PATH,
    "/usr/local/bin:/usr/bin:/bin");
});

test("runCoverageSuite enchaîne les sept campagnes dans un environnement assaini", () => {
  const { calls, made, overrides } = stubSuite([{ status: 0 }]);
  runCoverageSuite(OPTIONS, overrides);
  assert.deepEqual(calls.map((call) => [call.command, call.args[0]]), [
    [process.execPath, "scripts/build-web-release.mjs"],
    ["npm", "test"],
    [process.execPath, "tests/live/security-index-gate-coverage.mjs"],
    ["npm", "run"],
    [process.execPath, "--import"],
    ["python3", "scripts/python-coverage-runner.py"],
    [process.execPath, "scripts/shell-coverage-runner.mjs"],
  ]);
  assert.deepEqual(calls[4].args, [
    "--import",
    "./tests/server/istanbul-process-loader.mjs",
    "tests/server/istanbul-process-runner.mjs",
    "--out",
    OPTIONS.supplementalReport,
  ]);
  assert.deepEqual(calls[5].args, ["scripts/python-coverage-runner.py", "--out", OPTIONS.pythonReport]);
  assert.deepEqual(calls[6].args, ["scripts/shell-coverage-runner.mjs", "--out", OPTIONS.shellReport]);
  assert.equal(calls[4].env.NODE_V8_COVERAGE, "", "le loader instrumenté ne doit pas écrire dans le c8 natif");
  assert.equal(calls[1].env.NODE_V8_COVERAGE, "/tmp/lab/native-v8");
  assert.equal(calls[3].env.NODE_V8_COVERAGE, "/tmp/lab/native-v8");
  for (const call of calls) {
    assert.equal(call.env.BOBY_E2E_COVERAGE_FILE, OPTIONS.uiReport);
    assert.equal(call.env.HOME, OPTIONS.home);
    assert.equal(call.env.BOBY_SHELL_COVERAGE_IMAGE, "sha256:" + "3".repeat(64));
    assert.equal("OPENAI_API_KEY" in call.env, false);
  }
  assert.deepEqual(made, [
    OPTIONS.home,
    "/tmp/lab/reports",
    "/tmp/lab/reports",
    "/tmp/lab/reports",
    "/tmp/lab/reports",
  ]);
});

test("runCoverageSuite arrête la campagne au premier échec, code ou signal", () => {
  const failed = stubSuite([{ status: 0 }, { status: 2 }]);
  assert.throws(
    () => runCoverageSuite(OPTIONS, failed.overrides),
    /^Error: npm test a échoué \(exit=2\)$/,
  );
  assert.equal(failed.calls.length, 2);

  // Tué par signal : `status` est null, la preuve d'échec doit rester lisible.
  const killed = stubSuite([{ status: null, signal: "SIGKILL" }]);
  assert.throws(
    () => runCoverageSuite(OPTIONS, killed.overrides),
    /^Error: .*build-web-release\.mjs --repo \. a échoué \(exit=SIGKILL\)$/,
  );
  assert.equal(killed.calls.length, 1);
});
