// Contrats des helpers installés : fixtures temporaires, aucune commande systemd/Docker réelle.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { libexecCoverageEnv } from "./libexec-coverage.ts";

const MONITOR = resolve(process.cwd(), "deploy/libexec/boby-docker-monitor.mjs");
const INVOCATION = "a".repeat(32);

function fixture(options: {
  failQueryAt?: number;
  driftVerifyAt?: number;
  invalidVerifyAt?: number;
  missingVerifyResult?: boolean;
  nullVerifyResult?: boolean;
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "boby-docker-monitor-"));
  const queryCount = join(root, "query-count");
  const verifyCount = join(root, "verify-count");
  const systemctl = join(root, "systemctl.mjs");
  const helper = join(root, "ready.mjs");
  const notify = join(root, "systemd-notify.mjs");
  const notifyLog = join(root, "notify.log");
  writeFileSync(queryCount, "0\n");
  writeFileSync(verifyCount, "0\n");
  writeFileSync(systemctl, [
    `#!${process.execPath}`,
    'import { readFileSync, writeFileSync } from "node:fs";',
    `const path = ${JSON.stringify(queryCount)};`,
    "const count = Number(readFileSync(path, 'utf8').trim()) + 1;",
    "writeFileSync(path, `${count}\\n`);",
    `const failed = count >= ${options.failQueryAt ?? Number.MAX_SAFE_INTEGER};`,
    `process.stdout.write("InvocationID=${INVOCATION}\\nActiveState=" + (failed ? "failed" : "active") + "\\nSubState=" + (failed ? "failed" : "running") + "\\nMainPID=4242\\n");`,
    "",
  ].join("\n"), { mode: 0o700 });
  writeFileSync(helper, [
    `#!${process.execPath}`,
    'import { readFileSync, writeFileSync } from "node:fs";',
    `const path = ${JSON.stringify(verifyCount)};`,
    "const count = Number(readFileSync(path, 'utf8').trim()) + 1;",
    "writeFileSync(path, `${count}\\n`);",
    `if (count >= ${options.invalidVerifyAt ?? Number.MAX_SAFE_INTEGER}) { process.stdout.write("{}\\n"); process.exit(0); }`,
    `const id = count >= ${options.driftVerifyAt ?? Number.MAX_SAFE_INTEGER} ? ${JSON.stringify("b".repeat(32))} : ${JSON.stringify(INVOCATION)};`,
    `process.stdout.write(JSON.stringify({ component: 'boby-docker-ready', operation: 'verify', result: ${options.missingVerifyResult ? "undefined" : options.nullVerifyResult ? "null" : "id"} }) + '\\n');`,
    "",
  ].join("\n"), { mode: 0o700 });
  writeFileSync(notify, [
    `#!${process.execPath}`,
    'import { appendFileSync } from "node:fs";',
    `appendFileSync(${JSON.stringify(notifyLog)}, JSON.stringify(process.argv.slice(2)) + "\\n");`,
    "",
  ].join("\n"), { mode: 0o700 });
  chmodSync(systemctl, 0o700);
  chmodSync(helper, 0o700);
  chmodSync(notify, 0o700);
  const env = libexecCoverageEnv({
    PATH: process.env.PATH,
    ...(process.env.NODE_V8_COVERAGE ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE } : {}),
    BOBY_DOCKER_MONITOR_TEST: "1",
    BOBY_DOCKER_MONITOR_UNIT: "fixture-docker.service",
    BOBY_DOCKER_MONITOR_SYSTEMCTL_BIN: systemctl,
    BOBY_DOCKER_MONITOR_NODE_BIN: process.execPath,
    BOBY_DOCKER_MONITOR_READY_HELPER: helper,
    BOBY_DOCKER_MONITOR_NOTIFY_BIN: notify,
    BOBY_DOCKER_MONITOR_INTERVAL_MS: "1",
    BOBY_DOCKER_MONITOR_FULL_VERIFY_EVERY: "2",
    BOBY_DOCKER_MONITOR_MAX_CYCLES: "3",
  });
  return { root, queryCount, verifyCount, notifyLog, env };
}

test("le moniteur reste lié au même InvocationID et revalide périodiquement", () => {
  const value = fixture();
  try {
    delete value.env.PATH;
    const result = spawnSync(process.execPath, [MONITOR, "run"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(INVOCATION));
    assert.equal(readFileSync(value.queryCount, "utf8").trim(), "3");
    assert.equal(readFileSync(value.verifyCount, "utf8").trim(), "2");
    const notifications = readFileSync(value.notifyLog, "utf8")
      .trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(notifications[0].includes("--ready"), true);
    assert.equal(notifications.flat().includes("WATCHDOG=1"), true);
  } finally {
    rmSync(value.root, { recursive: true, force: true });
  }
});

test("un reçu verify sans résultat ne peut jamais annoncer READY", () => {
  for (const options of [{ missingVerifyResult: true }, { nullVerifyResult: true }]) {
  const value = fixture(options);
  try {
    const result = spawnSync(process.execPath, [MONITOR, "run"], { env: value.env, encoding: "utf8", timeout: 5_000 });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /full_readiness_output_invalid/);
    assert.throws(() => readFileSync(value.notifyLog));
  } finally { rmSync(value.root, { recursive: true, force: true }); }
  }
});

test("une cadence invalide refuse toute interrogation et notification", () => {
  for (const [key, values] of Object.entries({
    BOBY_DOCKER_MONITOR_INTERVAL_MS: ["0", "10001", "1.5", "invalid"],
    BOBY_DOCKER_MONITOR_FULL_VERIFY_EVERY: ["0", "10001"],
    BOBY_DOCKER_MONITOR_MAX_CYCLES: ["-1", "100001", "1.5"],
  })) {
    for (const setting of values) {
      const value = fixture();
      try {
        const result = spawnSync(process.execPath, [MONITOR, "run"], {
          env: { ...value.env, [key]: setting }, encoding: "utf8", timeout: 5_000,
        });
        assert.equal(result.status, 1, `${key}=${setting}: ${result.stdout}`);
        assert.match(result.stderr, /monitor_configuration_invalid/);
        assert.equal(readFileSync(value.queryCount, "utf8").trim(), "0");
        assert.equal(readFileSync(value.verifyCount, "utf8").trim(), "0");
        assert.throws(() => readFileSync(value.notifyLog));
      } finally {
        rmSync(value.root, { recursive: true, force: true });
      }
    }
  }
});

test("le moniteur ne signale jamais READY si l'attestation initiale échoue", () => {
  const value = fixture({ invalidVerifyAt: 1 });
  try {
    const result = spawnSync(process.execPath, [MONITOR, "run"], {
      env: value.env,
      encoding: "utf8",
      timeout: 5_000,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /full_readiness_output_invalid/);
    assert.equal(readFileSync(value.queryCount, "utf8").trim(), "0");
    assert.throws(() => readFileSync(value.notifyLog, "utf8"));
  } finally {
    rmSync(value.root, { recursive: true, force: true });
  }
});

test("le moniteur échoue fermé si le daemon tombe ou si l'attestation tourne", () => {
  for (const options of [{ failQueryAt: 2 }, { driftVerifyAt: 2 }]) {
    const value = fixture(options);
    try {
      const result = spawnSync(process.execPath, [MONITOR, "run"], {
        env: value.env,
        encoding: "utf8",
        timeout: 5_000,
      });
      assert.equal(result.status, 1, result.stdout);
      assert.match(
        result.stderr,
        /docker_monitor_runtime_drift|docker_monitor_attestation_drift/,
      );
    } finally {
      rmSync(value.root, { recursive: true, force: true });
    }
  }
});
