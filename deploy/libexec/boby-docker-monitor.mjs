#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const TEST_MODE = process.env.BOBY_DOCKER_MONITOR_TEST === "1";
const ID_RE = /^[a-f0-9]{32}$/;
const DOCKER_PATH = "/usr/local/libexec/boby-docker:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
const CONFIG = Object.freeze({
  unit: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_UNIT
    ? process.env.BOBY_DOCKER_MONITOR_UNIT
    : "boby-docker.service",
  systemctlBin: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_SYSTEMCTL_BIN
    ? resolve(process.env.BOBY_DOCKER_MONITOR_SYSTEMCTL_BIN)
    : "/usr/bin/systemctl",
  nodeBin: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_NODE_BIN
    ? resolve(process.env.BOBY_DOCKER_MONITOR_NODE_BIN)
    : "/usr/bin/node",
  readyHelper: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_READY_HELPER
    ? resolve(process.env.BOBY_DOCKER_MONITOR_READY_HELPER)
    : "/usr/local/libexec/boby/boby-docker-ready.mjs",
  notifyBin: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_NOTIFY_BIN
    ? resolve(process.env.BOBY_DOCKER_MONITOR_NOTIFY_BIN)
    : "/usr/bin/systemd-notify",
  intervalMs: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_INTERVAL_MS
    ? Number(process.env.BOBY_DOCKER_MONITOR_INTERVAL_MS)
    : 5_000,
  fullVerifyEvery: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_FULL_VERIFY_EVERY
    ? Number(process.env.BOBY_DOCKER_MONITOR_FULL_VERIFY_EVERY)
    : 6,
  maxCycles: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_MAX_CYCLES
    ? Number(process.env.BOBY_DOCKER_MONITOR_MAX_CYCLES)
    : Number.POSITIVE_INFINITY,
});

function fail(reason) {
  const error = new Error(reason);
  error.reason = reason;
  throw error;
}

for (const [value, minimum, maximum] of [
  [CONFIG.intervalMs, 1, TEST_MODE ? 10_000 : 5_000],
  [CONFIG.fullVerifyEvery, 1, 10_000],
]) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    fail("monitor_configuration_invalid");
  }
}
if (TEST_MODE && (!Number.isSafeInteger(CONFIG.maxCycles) || CONFIG.maxCycles < 1 ||
    CONFIG.maxCycles > 100_000)) fail("monitor_configuration_invalid");

function childEnv() {
  return TEST_MODE
    ? { ...process.env, PATH: process.env.PATH ?? "/usr/bin:/bin" }
    : { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LANG: "C.UTF-8", LC_ALL: "C.UTF-8" };
}

function fullVerify() {
  const result = spawnSync(CONFIG.nodeBin, ["--jitless", CONFIG.readyHelper, "verify"], {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 16_384,
    env: childEnv(),
  });
  if (result.status !== 0 || result.signal || result.error) fail("full_readiness_verify_failed");
  let parsed;
  try {
    parsed = JSON.parse(result.stdout.trim());
  } catch {
    fail("full_readiness_output_invalid");
  }
  if (Object.keys(parsed ?? {}).length !== 3 || parsed.component !== "boby-docker-ready" ||
      parsed.operation !== "verify" || !ID_RE.test(parsed.result ?? "")) {
    fail("full_readiness_output_invalid");
  }
  return parsed.result;
}

function notify(args) {
  const env = childEnv();
  if (!TEST_MODE) {
    for (const key of ["NOTIFY_SOCKET", "WATCHDOG_USEC", "WATCHDOG_PID"]) {
      const value = process.env[key];
      if (typeof value === "string" && value.length > 0 && value.length <= 4096) env[key] = value;
    }
    if (typeof env.NOTIFY_SOCKET !== "string") fail("systemd_notify_environment_invalid");
  }
  const result = spawnSync(CONFIG.notifyBin, args, {
    encoding: "utf8",
    timeout: TEST_MODE ? 5_000 : 1_000,
    maxBuffer: 4096,
    env,
  });
  if (result.status !== 0 || result.signal || result.error) fail("systemd_notify_failed");
}

function lightweightProperties() {
  const show = [
    "show", CONFIG.unit,
    "--property=InvocationID", "--property=ActiveState", "--property=SubState",
    "--property=MainPID",
  ];
  const command = TEST_MODE ? CONFIG.systemctlBin : "/usr/bin/setpriv";
  const args = TEST_MODE ? show : [
    "--reuid=2001", "--regid=2001", "--init-groups", "/usr/bin/env",
    "HOME=/var/lib/boby-docker-home",
    "XDG_RUNTIME_DIR=/run/user/2001",
    "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/2001/bus",
    `PATH=${DOCKER_PATH}`,
    CONFIG.systemctlBin,
    "--user",
    ...show,
  ];
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: 3_000,
    maxBuffer: 4096,
    env: childEnv(),
  });
  if (result.status !== 0 || result.signal || result.error) fail("docker_monitor_query_failed");
  const parsed = Object.create(null);
  const allowed = ["InvocationID", "ActiveState", "SubState", "MainPID"];
  for (const line of result.stdout.trimEnd().split("\n")) {
    const separator = line.indexOf("=");
    if (separator <= 0) fail("docker_monitor_output_invalid");
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1);
    if (!allowed.includes(key) || Object.hasOwn(parsed, key) || value.length > 128) {
      fail("docker_monitor_output_invalid");
    }
    parsed[key] = value;
  }
  if (Object.keys(parsed).length !== allowed.length) fail("docker_monitor_output_invalid");
  return parsed;
}

const sleeper = new Int32Array(new SharedArrayBuffer(4));
let stopping = false;
// SIGTERM reste volontairement au comportement Unix par défaut : systemd doit
// pouvoir tuer immédiatement le Node et tous ses enfants même si spawnSync est
// en cours. SIGINT n'est utilisé que par le harnais interactif.
process.on("SIGINT", () => { stopping = true; });

function run() {
  if (!TEST_MODE && typeof process.getuid === "function" && process.getuid() !== 0) {
    fail("root_required");
  }
  const expectedInvocation = fullVerify();
  notify(["--ready", `--status=attested docker invocation ${expectedInvocation}`, "WATCHDOG=1"]);
  let cycle = 0;
  while (!stopping && cycle < CONFIG.maxCycles) {
    const current = lightweightProperties();
    if (current.ActiveState !== "active" || current.SubState !== "running" ||
        current.InvocationID !== expectedInvocation || !/^[1-9]\d*$/.test(current.MainPID)) {
      fail("docker_monitor_runtime_drift");
    }
    cycle += 1;
    if (cycle % CONFIG.fullVerifyEvery === 0) {
      notify(["WATCHDOG=1"]);
      if (fullVerify() !== expectedInvocation) fail("docker_monitor_attestation_drift");
      notify(["WATCHDOG=1", `STATUS=attested docker invocation ${expectedInvocation}`]);
    } else if (cycle % (TEST_MODE ? Math.min(10, CONFIG.fullVerifyEvery) : 2) === 0) {
      notify(["WATCHDOG=1"]);
    }
    if (!stopping && cycle < CONFIG.maxCycles) Atomics.wait(sleeper, 0, 0, CONFIG.intervalMs);
  }
  return expectedInvocation;
}

try {
  if (process.argv[2] !== "run" || process.argv.length !== 3) fail("arguments_invalid");
  const result = run();
  process.stdout.write(`${JSON.stringify({ component: "boby-docker-monitor", result })}\n`);
} catch (error) {
  process.stderr.write(`${JSON.stringify({
    level: "error",
    component: "boby-docker-monitor",
    reason: typeof error?.reason === "string" ? error.reason : "internal_error",
  })}\n`);
  process.exitCode = 1;
}
