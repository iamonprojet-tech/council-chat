#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join, resolve } from "node:path";

const TEST_MODE = process.env.BOBY_DOCKER_MONITOR_FAILURE_TEST === "1";
const ID_RE = /^[a-f0-9]{32}$/;
const BOOT_ID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SAFE_RESULT_RE = /^[A-Za-z0-9_+.-]{1,64}$/;
const CONFIG = Object.freeze({
  root: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_FAILURE_ROOT
    ? resolve(process.env.BOBY_DOCKER_MONITOR_FAILURE_ROOT)
    : "/var/lib/boby-docker-monitor-failures",
  monitorUnit: "boby-docker-monitor.service",
  appUnit: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_FAILURE_APP_UNIT
    ? process.env.BOBY_DOCKER_MONITOR_FAILURE_APP_UNIT
    : "boby.service",
  dockerUnit: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_FAILURE_DOCKER_UNIT
    ? process.env.BOBY_DOCKER_MONITOR_FAILURE_DOCKER_UNIT
    : "boby-docker.service",
  systemctlBin: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_FAILURE_SYSTEMCTL_BIN
    ? resolve(process.env.BOBY_DOCKER_MONITOR_FAILURE_SYSTEMCTL_BIN)
    : "/usr/bin/systemctl",
  bootIdFile: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_FAILURE_BOOT_ID_FILE
    ? resolve(process.env.BOBY_DOCKER_MONITOR_FAILURE_BOOT_ID_FILE)
    : "/proc/sys/kernel/random/boot_id",
  epochFile: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_FAILURE_EPOCH_FILE
    ? resolve(process.env.BOBY_DOCKER_MONITOR_FAILURE_EPOCH_FILE)
    : "/run/boby-docker/epoch.ready",
  attestationFile: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_FAILURE_ATTESTATION_FILE
    ? resolve(process.env.BOBY_DOCKER_MONITOR_FAILURE_ATTESTATION_FILE)
    : "/run/boby-docker-ready/attestation.json",
  runtimeUid: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_FAILURE_RUNTIME_UID !== undefined
    ? Number(process.env.BOBY_DOCKER_MONITOR_FAILURE_RUNTIME_UID)
    : 2001,
  runtimeGid: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_FAILURE_RUNTIME_GID !== undefined
    ? Number(process.env.BOBY_DOCKER_MONITOR_FAILURE_RUNTIME_GID)
    : 2001,
  controlUid: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_FAILURE_CONTROL_UID !== undefined
    ? Number(process.env.BOBY_DOCKER_MONITOR_FAILURE_CONTROL_UID)
    : 0,
  controlGid: TEST_MODE && process.env.BOBY_DOCKER_MONITOR_FAILURE_CONTROL_GID !== undefined
    ? Number(process.env.BOBY_DOCKER_MONITOR_FAILURE_CONTROL_GID)
    : 0,
});

function fail(reason) {
  const error = new Error(reason);
  error.reason = reason;
  throw error;
}

function modeOf(stat) {
  return stat.mode & 0o777;
}

function fsyncDirectory(path) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function ensureRoot() {
  if (!existsSync(CONFIG.root)) mkdirSync(CONFIG.root, { mode: 0o700 });
  const stat = lstatSync(CONFIG.root);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== CONFIG.controlUid ||
      stat.gid !== CONFIG.controlGid || modeOf(stat) !== 0o700) fail("receipt_root_policy_invalid");
}

const SYSTEM_PROPERTIES = Object.freeze([
  "InvocationID", "ActiveState", "SubState", "Result", "ExecMainCode",
  "ExecMainStatus", "MainPID", "NRestarts",
]);

function query(scope, unit) {
  const show = ["show", unit, ...SYSTEM_PROPERTIES.map((name) => `--property=${name}`)];
  const command = !TEST_MODE && scope === "user" ? "/usr/bin/setpriv" : CONFIG.systemctlBin;
  const args = !TEST_MODE && scope === "user" ? [
    "--reuid=2001", "--regid=2001", "--init-groups", "/usr/bin/env",
    "HOME=/var/lib/boby-docker-home",
    "XDG_RUNTIME_DIR=/run/user/2001",
    "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/2001/bus",
    "PATH=/usr/local/libexec/boby-docker:/usr/bin:/bin",
    CONFIG.systemctlBin, "--user", ...show,
  ] : show;
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: 5_000,
    maxBuffer: 16_384,
    env: { PATH: TEST_MODE ? (process.env.PATH ?? "/usr/bin:/bin") : "/usr/sbin:/usr/bin:/sbin:/bin" },
  });
  if (result.status !== 0 || result.signal || result.error) fail("systemd_query_failed");
  const value = Object.create(null);
  for (const line of result.stdout.trimEnd().split("\n")) {
    const separator = line.indexOf("=");
    if (separator <= 0) fail("systemd_output_invalid");
    const key = line.slice(0, separator);
    const field = line.slice(separator + 1);
    if (!SYSTEM_PROPERTIES.includes(key) || Object.hasOwn(value, key) || field.length > 256) {
      fail("systemd_output_invalid");
    }
    value[key] = field;
  }
  if (Object.keys(value).length !== SYSTEM_PROPERTIES.length) fail("systemd_output_invalid");
  return {
    invocation_id: ID_RE.test(value.InvocationID) ? value.InvocationID : "none",
    active_state: value.ActiveState || "unknown",
    sub_state: value.SubState || "unknown",
    result: value.Result || "unknown",
    exec_main_code: value.ExecMainCode || "unknown",
    exec_main_status: value.ExecMainStatus || "unknown",
    main_pid: /^\d+$/.test(value.MainPID) ? value.MainPID : "invalid",
    restarts: /^\d+$/.test(value.NRestarts) ? value.NRestarts : "invalid",
  };
}

function readBoundedFile(path, ownerUid, ownerGid, mode, maximum, reason) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_CLOEXEC);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== ownerUid || stat.gid !== ownerGid ||
        modeOf(stat) !== mode || stat.nlink !== 1 || stat.size <= 0 || stat.size > maximum) {
      fail(reason);
    }
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (count <= 0) fail(reason);
      offset += count;
    }
    return buffer;
  } catch (error) {
    if (typeof error?.reason === "string") throw error;
    fail(reason);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function epochObservation() {
  if (!existsSync(CONFIG.epochFile)) return { status: "absent" };
  try {
    const raw = readBoundedFile(
      CONFIG.epochFile, CONFIG.runtimeUid, CONFIG.runtimeGid, 0o640, 4096, "epoch_invalid",
    );
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    if (value?.version !== 1 || !ID_RE.test(value?.invocation_id ?? "")) fail("epoch_invalid");
    return { status: "observed", invocation_id: value.invocation_id };
  } catch {
    return { status: "invalid" };
  }
}

function attestationObservation() {
  if (!existsSync(CONFIG.attestationFile)) return { status: "absent" };
  try {
    const raw = readBoundedFile(
      CONFIG.attestationFile, CONFIG.controlUid, CONFIG.controlGid, 0o644, 16_384,
      "attestation_invalid",
    );
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    if (value?.version !== 4 || !ID_RE.test(value?.docker_invocation_id ?? "")) {
      fail("attestation_invalid");
    }
    return {
      status: "observed",
      docker_invocation_id: value.docker_invocation_id,
      sha256: createHash("sha256").update(raw).digest("hex"),
    };
  } catch {
    return { status: "invalid" };
  }
}

function monitorContext() {
  const value = {
    unit: process.env.MONITOR_UNIT ?? "",
    invocation_id: process.env.MONITOR_INVOCATION_ID ?? "",
    service_result: process.env.MONITOR_SERVICE_RESULT ?? "",
    exit_code: process.env.MONITOR_EXIT_CODE ?? "",
    exit_status: process.env.MONITOR_EXIT_STATUS ?? "",
  };
  if (value.unit !== CONFIG.monitorUnit || !ID_RE.test(value.invocation_id) ||
      !SAFE_RESULT_RE.test(value.service_result) || !SAFE_RESULT_RE.test(value.exit_code) ||
      !SAFE_RESULT_RE.test(value.exit_status)) fail("monitor_context_invalid");
  return value;
}

function publish(filename, body) {
  const destination = join(CONFIG.root, filename);
  const temporary = join(CONFIG.root, `.pending-${process.pid}-${randomBytes(16).toString("hex")}`);
  const bytes = Buffer.from(body, "utf8");
  const fd = openSync(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW |
      constants.O_CLOEXEC,
    0o600,
  );
  try {
    if (writeSync(fd, bytes, 0, bytes.length, null) !== bytes.length) fail("receipt_write_failed");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    linkSync(temporary, destination);
    fsyncDirectory(CONFIG.root);
  } catch (error) {
    if (error?.code !== "EEXIST") fail("receipt_publish_failed");
    if (!readFileSync(destination).equals(bytes)) fail("receipt_existing_mismatch");
  } finally {
    try { unlinkSync(temporary); } catch { /* le lien final reste l'autorité */ }
    fsyncDirectory(CONFIG.root);
  }
}

function main() {
  if (!TEST_MODE && typeof process.getuid === "function" && process.getuid() !== 0) fail("root_required");
  ensureRoot();
  const observerInvocation = process.env.INVOCATION_ID ?? "";
  if (!ID_RE.test(observerInvocation)) fail("observer_invocation_missing");
  const context = monitorContext();
  const monitor = query("system", CONFIG.monitorUnit);
  if (monitor.invocation_id !== context.invocation_id || monitor.active_state !== "failed" ||
      monitor.result !== context.service_result) fail("monitor_observation_mismatch");
  const bootId = readFileSync(CONFIG.bootIdFile, "utf8").trim().toLowerCase();
  if (!BOOT_ID_RE.test(bootId)) fail("boot_id_invalid");
  const receipt = {
    version: 1,
    purpose: "boby-docker-monitor-failure",
    observer_invocation_id: observerInvocation,
    boot_id: bootId,
    observed_at: new Date().toISOString(),
    monitor_context: context,
    monitor,
    boby: query("system", CONFIG.appUnit),
    docker: query("user", CONFIG.dockerUnit),
    epoch: epochObservation(),
    readiness_attestation: attestationObservation(),
  };
  const body = `${JSON.stringify(receipt)}\n`;
  const filename = `${bootId}-${context.invocation_id}.json`;
  publish(filename, body);
  return createHash("sha256").update(body).digest("hex");
}

try {
  if (process.argv.length !== 2) fail("arguments_invalid");
  const result = main();
  process.stdout.write(`${JSON.stringify({ component: "boby-docker-monitor-failure", result })}\n`);
} catch (error) {
  process.stderr.write(`${JSON.stringify({
    level: "error",
    component: "boby-docker-monitor-failure",
    reason: typeof error?.reason === "string" ? error.reason : "internal_error",
  })}\n`);
  process.exitCode = 1;
}
