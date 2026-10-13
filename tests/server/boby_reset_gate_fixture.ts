// Fixtures communes des contrats reset ; uniquement des outils simulés.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after } from "node:test";
import { libexecCoverageEnv } from "./libexec-coverage.ts";

const HELPER = resolve(process.cwd(), "deploy/libexec/reset-gate.mjs");

const APP_ID = "a".repeat(32);

const DOCKER_ID = "d".repeat(32);

const NEW_DOCKER_ID = "c".repeat(32);

const ENGINE_ID = "boby-docker-engine-fixture-0001";

const RESET_ID = "e".repeat(32);

const BOOT_ID = "11111111-2222-4333-8444-555555555555";

const scratch: string[] = [];

after(() => {
  for (const path of scratch) rmSync(path, { recursive: true, force: true });
});

interface State {
  app: { InvocationID: string; ActiveState: string; Result: string };
  docker: { InvocationID: string; ActiveState: string; Result: string };
  reset?: { InvocationID: string; ActiveState: string; Result: string };
}

interface Fixture {
  root: string;
  gateRoot: string;
  stateFile: string;
  epochFile: string;
  socketFile: string;
  dataRoot: string;
  uptimeFile: string;
  receiptRoot: string;
  failureReceiptRoot: string;
  bootRoot: string;
  env: NodeJS.ProcessEnv;
}

function writeState(value: Fixture, state: State): void {
  writeFileSync(value.stateFile, `${JSON.stringify({
    ...state,
    reset: state.reset ?? {
      InvocationID: RESET_ID,
      ActiveState: "inactive",
      Result: "success",
    },
  })}\n`, { mode: 0o600 });
}

function baseState(): State {
  return {
    app: { InvocationID: APP_ID, ActiveState: "active", Result: "success" },
    docker: { InvocationID: DOCKER_ID, ActiveState: "active", Result: "success" },
  };
}

function fixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "boby-reset-gate-"));
  scratch.push(root);
  const gateRoot = join(root, "state");
  const stateFile = join(root, "systemd-state.json");
  const epochFile = join(root, "epoch.ready");
  const socketFile = join(root, "boby-docker", "docker.sock");
  const dataRoot = join(root, "docker-data");
  const bootIdFile = join(root, "boot-id");
  const uptimeFile = join(root, "uptime");
  const receiptRoot = join(root, "receipts");
  const failureReceiptRoot = join(root, "failure-receipts");
  const bootRoot = join(root, "boot-admission");
  mkdirSync(failureReceiptRoot, { mode: 0o700 });
  const systemctl = join(root, "systemctl-fixture.mjs");
  writeFileSync(systemctl, [
    // Interpréteur = le node courant : les helpers sont exercés sans PATH, et
    // `/usr/bin/env node` n'y trouve node que sous Linux (/usr/bin/node).
    `#!${process.execPath}`,
    'import { readFileSync, writeFileSync } from "node:fs";',
    `const state = JSON.parse(readFileSync(${JSON.stringify(stateFile)}, "utf8"));`,
    'if (process.argv[2] === "start") process.exit(0);',
    'const unit = process.argv[3];',
    'const key = unit === "fixture-reset.service" ? "reset" : unit === "fixture-docker.service" ? "docker" : unit === "fixture-app.service" ? "app" : null;',
    'if (key === null) process.exit(4);',
    'if (process.argv[2] === "stop") { state[key].ActiveState = "inactive"; writeFileSync(' + JSON.stringify(stateFile) + ', `${JSON.stringify(state)}\\n`); process.exit(0); }',
    'if (process.argv[2] !== "show") process.exit(2);',
    'const properties = process.argv.filter((arg) => arg.startsWith("--property=")).map((arg) => arg.slice(11));',
    'const group = state[key];',
    'if (properties.length === 0 || properties.some((property) => typeof group[property] !== "string")) process.exit(3);',
    'if (process.argv.includes("--value")) process.stdout.write(`${group[properties[0]]}\\n`);',
    'else process.stdout.write(properties.map((property) => `${property}=${group[property]}`).join("\\n") + "\\n");',
    "",
  ].join("\n"), { mode: 0o700 });
  chmodSync(systemctl, 0o700);
  const curl = join(root, "curl-fixture.sh");
  writeFileSync(
    curl,
    "#!/bin/sh\nprintf '%s\\n' '{\"ok\":true,\"degraded\":false,\"releaseId\":\"release-fixture-0001\",\"instanceId\":\"instance-fixture-0001\"}'\n",
    { mode: 0o700 },
  );
  chmodSync(curl, 0o700);
  writeFileSync(epochFile, `${JSON.stringify(epochPayload(socketFile, dataRoot, DOCKER_ID))}\n`, { mode: 0o640 });
  writeFileSync(bootIdFile, `${BOOT_ID}\n`, { mode: 0o600 });
  writeFileSync(uptimeFile, "100.000 10.000\n", { mode: 0o600 });
  const value: Fixture = {
    root,
    gateRoot,
    stateFile,
    epochFile,
    socketFile,
    dataRoot,
    uptimeFile,
    receiptRoot,
    failureReceiptRoot,
    bootRoot,
    env: libexecCoverageEnv({
      PATH: process.env.PATH,
      ...(process.env.NODE_V8_COVERAGE ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE } : {}),
      BOBY_RESET_GATE_TEST: "1",
      BOBY_RESET_GATE_ROOT: gateRoot,
      BOBY_RESET_RECEIPT_ROOT: receiptRoot,
      BOBY_RESET_FAILURE_RECEIPT_ROOT: failureReceiptRoot,
      BOBY_RESET_BOOT_ROOT: bootRoot,
      BOBY_RESET_APP_UNIT: "fixture-app.service",
      BOBY_RESET_DOCKER_UNIT: "fixture-docker.service",
      BOBY_RESET_UNIT: "fixture-reset.service",
      BOBY_RESET_DOCKER_SCOPE: "system",
      BOBY_RESET_EPOCH_FILE: epochFile,
      BOBY_RESET_SOCKET_FILE: socketFile,
      BOBY_RESET_DATA_ROOT: dataRoot,
      BOBY_RESET_BOOT_ID_FILE: bootIdFile,
      BOBY_RESET_UPTIME_FILE: uptimeFile,
      BOBY_RESET_SYSTEMCTL_BIN: systemctl,
      BOBY_RESET_CURL_BIN: curl,
      BOBY_RESET_HEALTH_URL: "http://fixture.invalid/api/health",
      BOBY_RESET_HEALTH_DWELL_MS: "0",
    }),
  };
  writeState(value, baseState());
  return value;
}

function epochPayload(socketFile: string, dataRoot: string, invocationId: string) {
  return {
    version: 1,
    invocation_id: invocationId,
    engine_id: ENGINE_ID,
    docker_root_dir: dataRoot,
    endpoint_sha256: createHash("sha256").update(`unix://${socketFile}`).digest("hex"),
  };
}

function writeEpoch(value: Fixture, invocationId: string, mode = 0o640): void {
  writeFileSync(
    value.epochFile,
    `${JSON.stringify(epochPayload(value.socketFile, value.dataRoot, invocationId))}\n`,
    { mode },
  );
  chmodSync(value.epochFile, mode);
}

function writeFailureReceipt(value: Fixture): void {
  const observerId = "f".repeat(32);
  const observed = (invocationId: string, activeState: string, result: string, mainPid: string) => ({
    status: "observed",
    invocation_id: invocationId,
    active_state: activeState,
    sub_state: activeState === "active" ? "running" : "failed",
    result,
    main_pid: mainPid,
  });
  const receipt = {
    version: 1,
    purpose: "boby-failure-observation",
    observer_invocation_id: observerId,
    boot_id: BOOT_ID,
    observed_at: "2026-08-24T00:00:00.000Z",
    monitor: {
      unit: "fixture-app.service",
      invocation_id: APP_ID,
      service_result: "signal",
      exit_code: "killed",
      exit_status: "TERM",
    },
    app: observed(APP_ID, "failed", "signal", "0"),
    docker: observed(DOCKER_ID, "active", "success", "1234"),
    epoch: { status: "observed", invocation_id: DOCKER_ID },
  };
  writeFileSync(
    join(value.failureReceiptRoot, `${APP_ID}-${observerId}.json`),
    `${JSON.stringify(receipt)}\n`,
    { mode: 0o600 },
  );
}

function run(value: Fixture, args: string[], extra: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, ["--experimental-test-module-mocks", HELPER, ...args], {
    cwd: value.root,
    env: { ...value.env, ...extra },
    encoding: "utf8",
    timeout: 5_000,
  });
}

function markAppFailed(value: Fixture, dockerId = DOCKER_ID): void {
  writeState(value, {
    app: { InvocationID: APP_ID, ActiveState: "failed", Result: "signal" },
    docker: { InvocationID: dockerId, ActiveState: "active", Result: "success" },
  });
}

function preparedReset() {
  const value = fixture();
  assert.equal(run(value, ["authorize-next"]).status, 0);
  markAppFailed(value);
  assert.equal(run(value, ["consume"], { INVOCATION_ID: RESET_ID }).status, 0);
  const started = run(value, ["record-started", `--boby-invocation=${APP_ID}`,
    `--docker-invocation=${DOCKER_ID}`, `--published-epoch=${DOCKER_ID}`], { INVOCATION_ID: RESET_ID });
  assert.equal(started.status, 0, started.stderr);
  return value;
}

function userManager(value: Fixture): void {
  value.env.BOBY_RESET_DOCKER_SCOPE = "user";
  value.env.NODE_OPTIONS = `${value.env.NODE_OPTIONS ?? ""} --import=${new URL("./reset-user-manager-loader.mjs", import.meta.url).href}`;
}

export { HELPER, APP_ID, DOCKER_ID, NEW_DOCKER_ID, RESET_ID, writeState, baseState, fixture, epochPayload, writeEpoch, writeFailureReceipt, run, markAppFailed, preparedReset, userManager };
