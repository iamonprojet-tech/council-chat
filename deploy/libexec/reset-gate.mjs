#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import {
  closeSync,
  chmodSync,
  constants,
  existsSync,
  fsyncSync,
  fstatSync,
  lstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";

const MAX_TTL_MS = 60_000;
const MAX_GATE_BYTES = 4_096;
const ID_RE = /^[a-f0-9]{32}$/;
const BOOT_ID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const TEST_MODE = process.env.BOBY_RESET_GATE_TEST === "1";
const EXPECTED_UID = TEST_MODE && typeof process.getuid === "function" ? process.getuid() : 0;
const EXPECTED_GID = TEST_MODE && typeof process.getgid === "function" ? process.getgid() : 0;

const CONFIG = Object.freeze({
  root: TEST_MODE && process.env.BOBY_RESET_GATE_ROOT
    ? resolve(process.env.BOBY_RESET_GATE_ROOT)
    : "/run/boby-reset",
  receiptRoot: TEST_MODE && process.env.BOBY_RESET_RECEIPT_ROOT
    ? resolve(process.env.BOBY_RESET_RECEIPT_ROOT)
    : "/var/lib/boby-reset-receipts",
  failureReceiptRoot: TEST_MODE && process.env.BOBY_RESET_FAILURE_RECEIPT_ROOT
    ? resolve(process.env.BOBY_RESET_FAILURE_RECEIPT_ROOT)
    : "/var/lib/boby-failure-receipts",
  bootRoot: TEST_MODE && process.env.BOBY_RESET_BOOT_ROOT
    ? resolve(process.env.BOBY_RESET_BOOT_ROOT)
    : "/run/boby-reset-boot",
  appUnit: TEST_MODE && process.env.BOBY_RESET_APP_UNIT
    ? process.env.BOBY_RESET_APP_UNIT
    : "boby.service",
  dockerUnit: TEST_MODE && process.env.BOBY_RESET_DOCKER_UNIT
    ? process.env.BOBY_RESET_DOCKER_UNIT
    : "boby-docker.service",
  resetUnit: TEST_MODE && process.env.BOBY_RESET_UNIT
    ? process.env.BOBY_RESET_UNIT
    : "boby-docker-reset.service",
  epochFile: TEST_MODE && process.env.BOBY_RESET_EPOCH_FILE
    ? resolve(process.env.BOBY_RESET_EPOCH_FILE)
    : "/run/boby-docker/epoch.ready",
  socketFile: TEST_MODE && process.env.BOBY_RESET_SOCKET_FILE
    ? resolve(process.env.BOBY_RESET_SOCKET_FILE)
    : "/run/boby-docker/docker.sock",
  dataRoot: TEST_MODE && process.env.BOBY_RESET_DATA_ROOT
    ? resolve(process.env.BOBY_RESET_DATA_ROOT)
    : "/var/lib/boby-docker-data",
  bootIdFile: TEST_MODE && process.env.BOBY_RESET_BOOT_ID_FILE
    ? resolve(process.env.BOBY_RESET_BOOT_ID_FILE)
    : "/proc/sys/kernel/random/boot_id",
  uptimeFile: TEST_MODE && process.env.BOBY_RESET_UPTIME_FILE
    ? resolve(process.env.BOBY_RESET_UPTIME_FILE)
    : "/proc/uptime",
  systemctlBin: TEST_MODE && process.env.BOBY_RESET_SYSTEMCTL_BIN
    ? resolve(process.env.BOBY_RESET_SYSTEMCTL_BIN)
    : "/usr/bin/systemctl",
  curlBin: TEST_MODE && process.env.BOBY_RESET_CURL_BIN
    ? resolve(process.env.BOBY_RESET_CURL_BIN)
    : "/usr/bin/curl",
  healthUrl: TEST_MODE && process.env.BOBY_RESET_HEALTH_URL
    ? process.env.BOBY_RESET_HEALTH_URL
    : "http://127.0.0.1:8787/api/health",
  healthDwellMs: TEST_MODE && process.env.BOBY_RESET_HEALTH_DWELL_MS !== undefined
    ? Number(process.env.BOBY_RESET_HEALTH_DWELL_MS)
    : 5_000,
  dockerScope: TEST_MODE && process.env.BOBY_RESET_DOCKER_SCOPE === "system"
    ? "system"
    : "user",
  epochUid: TEST_MODE && process.env.BOBY_RESET_EPOCH_UID !== undefined
    ? Number(process.env.BOBY_RESET_EPOCH_UID)
    : (TEST_MODE ? EXPECTED_UID : 2001),
  epochGid: TEST_MODE && process.env.BOBY_RESET_EPOCH_GID !== undefined
    ? Number(process.env.BOBY_RESET_EPOCH_GID)
    : (TEST_MODE ? EXPECTED_GID : 2001),
});

const AUTHORIZED = join(CONFIG.root, "authorized");
const CONSUMED = join(CONFIG.root, "consumed");
const SPENT = join(CONFIG.root, "spent");
const CLAIMS = join(CONFIG.receiptRoot, "claims-v1");

class GateError extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

function fail(reason) {
  throw new GateError(reason);
}

function modeOf(stat) {
  return stat.mode & 0o777;
}

function hasExactKeys(value, expected) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const actual = Object.keys(value).toSorted();
  return actual.length === expected.length &&
    actual.every((key, index) => key === expected.toSorted()[index]);
}

function assertRootDirectory(path, mode = 0o700) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    fail("directory_missing");
  }
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== EXPECTED_UID ||
      stat.gid !== EXPECTED_GID || modeOf(stat) !== mode) {
    fail("directory_policy_invalid");
  }
}

function ensureStateRoot() {
  if (!existsSync(CONFIG.root)) mkdirSync(CONFIG.root, { mode: 0o700 });
  assertRootDirectory(CONFIG.root);
  for (const path of [CONSUMED, SPENT]) {
    if (!existsSync(path)) mkdirSync(path, { mode: 0o700 });
    assertRootDirectory(path);
  }
  if (!existsSync(CONFIG.receiptRoot)) mkdirSync(CONFIG.receiptRoot, { mode: 0o700 });
  assertRootDirectory(CONFIG.receiptRoot);
  if (!existsSync(CLAIMS)) mkdirSync(CLAIMS, { mode: 0o700 });
  assertRootDirectory(CLAIMS);
}

function fsyncDirectory(path) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function readDurableBytes(path) {
  let fd;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_CLOEXEC | constants.O_NONBLOCK,
    );
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== EXPECTED_UID || stat.gid !== EXPECTED_GID ||
        modeOf(stat) !== 0o600 || stat.nlink < 1 || stat.nlink > 2 ||
        stat.size <= 0 || stat.size > 65_536) {
      fail("durable_receipt_file_policy_invalid");
    }
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (count <= 0) fail("durable_receipt_read_incomplete");
      offset += count;
    }
    return { buffer, stat };
  } catch (error) {
    if (error instanceof GateError) throw error;
    fail("durable_receipt_unreadable");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function cleanupPendingReceipt(path) {
  try {
    unlinkSync(path);
    fsyncDirectory(CONFIG.receiptRoot);
  } catch (error) {
    if (error?.code !== "ENOENT") fail("durable_receipt_pending_cleanup_failed");
  }
}

function writeDurableReceipt(filename, body, { keepPending = false } = {}) {
  const destination = join(CONFIG.receiptRoot, filename);
  const pending = join(CONFIG.receiptRoot, `.pending-${filename}`);
  let expected = Buffer.from(body, "utf8");
  if (!existsSync(pending)) {
    const staging = join(
      CONFIG.receiptRoot,
      `.staging-${filename}-${process.pid}-${randomBytes(16).toString("hex")}`,
    );
    let fd;
    try {
      fd = openSync(
        staging,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
          constants.O_NOFOLLOW | constants.O_CLOEXEC,
        0o600,
      );
      if (writeSync(fd, expected, 0, expected.length, null) !== expected.length) {
        fail("durable_receipt_write_incomplete");
      }
      fsyncSync(fd);
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
    try {
      // Le nom pending n'apparaît qu'après écriture complète+fsync du staging.
      linkSync(staging, pending);
      fsyncDirectory(CONFIG.receiptRoot);
    } catch (error) {
      if (error?.code !== "EEXIST") fail("durable_receipt_pending_publish_failed");
    } finally {
      try { unlinkSync(staging); } catch { /* un staging orphelin est non autoritatif */ }
      fsyncDirectory(CONFIG.receiptRoot);
    }
  }
  let pendingFile = readDurableBytes(pending);
  if (pendingFile.stat.nlink === 2 && !existsSync(destination)) {
    const matchingStaging = readdirSync(CONFIG.receiptRoot).filter((name) => {
      if (!name.startsWith(`.staging-${filename}-`)) return false;
      try {
        const candidate = lstatSync(join(CONFIG.receiptRoot, name));
        return candidate.isFile() && candidate.dev === pendingFile.stat.dev &&
          candidate.ino === pendingFile.stat.ino;
      } catch {
        return false;
      }
    });
    if (matchingStaging.length !== 1) fail("durable_receipt_staging_ambiguous");
    unlinkSync(join(CONFIG.receiptRoot, matchingStaging[0]));
    fsyncDirectory(CONFIG.receiptRoot);
    pendingFile = readDurableBytes(pending);
  }
  expected = pendingFile.buffer;
  try {
    // Le pending déterministe survit aux crashs. Le nom final est publié sans
    // remplacement, puis comparé octet pour octet lors de toute reprise.
    linkSync(pending, destination);
    fsyncDirectory(CONFIG.receiptRoot);
    if (TEST_MODE && process.env.BOBY_RESET_FAIL_AFTER_HARDLINK === "1") {
      process.exit(91);
    }
  } catch (error) {
    if (error?.code !== "EEXIST") fail("durable_receipt_publish_failed");
    const existing = readDurableBytes(destination).buffer;
    if (!existing.equals(expected)) fail("durable_receipt_existing_mismatch");
  }
  if (!keepPending) cleanupPendingReceipt(pending);
  return { path: destination, pending, raw: expected.toString("utf8") };
}

/*
 * Ancien schéma volontairement absent : écrire directement le pending pouvait
 * laisser un fichier partiel autoritatif après power-cut. Le staging aléatoire
 * ci-dessus n'est jamais lu comme preuve tant que son hardlink fsyncé n'existe pas.
 */

function validIsoTimestamp(value) {
  return typeof value === "string" && value.length <= 32 &&
    !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
}

function sha256(raw) {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function validateDurableReceipt(
  path,
  token,
  resetId,
  expectedPurpose,
  { cleanupLinkedPending = true } = {},
) {
  let parsed;
  let raw;
  let stat;
  try {
    const durable = readDurableBytes(path);
    stat = durable.stat;
    raw = new TextDecoder("utf-8", { fatal: true }).decode(durable.buffer);
    parsed = JSON.parse(raw);
  } catch (error) {
    if (error instanceof GateError) throw error;
    fail("durable_receipt_unreadable");
  }
  if (parsed?.version !== 1 || parsed?.purpose !== expectedPurpose ||
      parsed?.reset_invocation_id !== resetId || !ID_RE.test(resetId) ||
      !hasExactKeys(parsed.authorization, TOKEN_KEYS)) {
    fail("durable_receipt_identity_invalid");
  }
  validateTokenShape(parsed.authorization, canonicalToken(parsed.authorization));
  if (canonicalToken(parsed.authorization) !== canonicalToken(token)) {
    fail("durable_receipt_identity_invalid");
  }
  if (expectedPurpose === "boby-docker-reset-intent") {
    if (!hasExactKeys(parsed, [
      "version", "purpose", "reset_invocation_id", "authorization",
      "recorded_boot_id", "recorded_boottime_ms", "recorded_at", "pre_identity",
    ]) || parsed.recorded_boot_id !== token.boot_id ||
        !Number.isSafeInteger(parsed.recorded_boottime_ms) || parsed.recorded_boottime_ms < 0 ||
        !validIsoTimestamp(parsed.recorded_at) ||
        !hasExactKeys(parsed.pre_identity, [
          "status", "boby_invocation_id", "docker_invocation_id", "published_epoch_id",
        ]) || parsed.pre_identity.status !== "authorized" ||
        parsed.pre_identity.boby_invocation_id !== token.boby_invocation_id ||
        parsed.pre_identity.docker_invocation_id !== token.docker_invocation_id ||
        parsed.pre_identity.published_epoch_id !== token.published_epoch_id ||
        parsed.recorded_boottime_ms < token.issued_boottime_ms ||
        parsed.recorded_boottime_ms >= token.expires_boottime_ms) {
      fail("durable_receipt_schema_invalid");
    }
  } else if (expectedPurpose === "boby-docker-reset-started") {
    if (!hasExactKeys(parsed, [
      "version", "purpose", "reset_invocation_id", "authorization", "intent_sha256",
      "recorded_boot_id", "recorded_boottime_ms", "recorded_at", "observed_identity",
    ]) || !SHA256_RE.test(parsed.intent_sha256) || parsed.recorded_boot_id !== token.boot_id ||
        !Number.isSafeInteger(parsed.recorded_boottime_ms) || parsed.recorded_boottime_ms < 0 ||
        !validIsoTimestamp(parsed.recorded_at) ||
        !hasExactKeys(parsed.observed_identity, [
          "boby_invocation_id", "docker_invocation_id", "published_epoch_id",
        ]) || parsed.observed_identity.boby_invocation_id !== token.boby_invocation_id ||
        parsed.observed_identity.docker_invocation_id !== token.docker_invocation_id ||
        parsed.observed_identity.published_epoch_id !== token.published_epoch_id ||
        parsed.recorded_boottime_ms < token.issued_boottime_ms) {
      fail("durable_receipt_schema_invalid");
    }
  } else if (expectedPurpose === "boby-docker-reset-health") {
    if (!hasExactKeys(parsed, [
      "version", "purpose", "reset_invocation_id", "authorization", "started_sha256",
      "observed_boot_id", "observed_boottime_ms", "observed_at", "boby_invocation_id",
      "release_id", "instance_id", "probes", "dwell_ms",
    ]) || !SHA256_RE.test(parsed.started_sha256) || parsed.observed_boot_id !== token.boot_id ||
        !Number.isSafeInteger(parsed.observed_boottime_ms) || parsed.observed_boottime_ms < 0 ||
        !validIsoTimestamp(parsed.observed_at) || !ID_RE.test(parsed.boby_invocation_id) ||
        parsed.boby_invocation_id === token.boby_invocation_id ||
        typeof parsed.release_id !== "string" || parsed.release_id.length < 8 ||
        parsed.release_id.length > 128 ||
        typeof parsed.instance_id !== "string" || parsed.instance_id.length < 8 ||
        parsed.instance_id.length > 128 || parsed.probes !== 2 ||
        !Number.isSafeInteger(parsed.dwell_ms) || parsed.dwell_ms < 0 || parsed.dwell_ms > 10_000) {
      fail("durable_receipt_schema_invalid");
    }
  } else if (expectedPurpose === "boby-docker-reset-outcome") {
    const serviceField = (value) => typeof value === "string" &&
      /^[A-Za-z0-9_-]{1,64}$/.test(value);
    const post = parsed.post_identity;
    const validUnavailable = hasExactKeys(post, ["status"]) && post.status === "unavailable";
    const validObserved = hasExactKeys(post, [
      "status", "boby_invocation_id", "boby_active_state",
      "docker_invocation_id", "published_epoch_id",
    ]) && post.status === "observed" && ID_RE.test(post.boby_invocation_id) &&
      typeof post.boby_active_state === "string" && post.boby_active_state.length <= 32 &&
      ID_RE.test(post.docker_invocation_id) && ID_RE.test(post.published_epoch_id) &&
      post.docker_invocation_id === post.published_epoch_id;
    if (!hasExactKeys(parsed, [
      "version", "purpose", "reset_invocation_id", "authorization", "intent_status",
      "started_status", "intent_sha256", "started_sha256", "health_sha256",
      "service_result", "exit_code", "exit_status", "finalized_boot_id",
      "finalized_boottime_ms", "finalized_at", "post_identity",
    ]) || !["recorded", "absent"].includes(parsed.intent_status) ||
        !["recorded", "absent"].includes(parsed.started_status) ||
        !((parsed.intent_status === "recorded" && SHA256_RE.test(parsed.intent_sha256)) ||
          (parsed.intent_status === "absent" && parsed.intent_sha256 === null)) ||
        !((parsed.started_status === "recorded" && SHA256_RE.test(parsed.started_sha256)) ||
          (parsed.started_status === "absent" && parsed.started_sha256 === null)) ||
        !(parsed.health_sha256 === null || SHA256_RE.test(parsed.health_sha256)) ||
        !serviceField(parsed.service_result) || !serviceField(parsed.exit_code) ||
        !serviceField(parsed.exit_status) || !BOOT_ID_RE.test(parsed.finalized_boot_id) ||
        !Number.isSafeInteger(parsed.finalized_boottime_ms) || parsed.finalized_boottime_ms < 0 ||
        !validIsoTimestamp(parsed.finalized_at) || (!validUnavailable && !validObserved)) {
      fail("durable_receipt_schema_invalid");
    }
  } else {
    fail("durable_receipt_purpose_invalid");
  }
  const canonicalAuthorization = JSON.parse(canonicalToken(parsed.authorization));
  let canonical;
  if (expectedPurpose === "boby-docker-reset-intent") {
    canonical = {
        version: 1,
        purpose: "boby-docker-reset-intent",
        reset_invocation_id: parsed.reset_invocation_id,
        authorization: canonicalAuthorization,
        recorded_boot_id: parsed.recorded_boot_id,
        recorded_boottime_ms: parsed.recorded_boottime_ms,
        recorded_at: parsed.recorded_at,
        pre_identity: {
          status: parsed.pre_identity.status,
          boby_invocation_id: parsed.pre_identity.boby_invocation_id,
          docker_invocation_id: parsed.pre_identity.docker_invocation_id,
          published_epoch_id: parsed.pre_identity.published_epoch_id,
        },
      };
  } else if (expectedPurpose === "boby-docker-reset-started") {
    canonical = {
      version: 1,
      purpose: "boby-docker-reset-started",
      reset_invocation_id: parsed.reset_invocation_id,
      authorization: canonicalAuthorization,
      intent_sha256: parsed.intent_sha256,
      recorded_boot_id: parsed.recorded_boot_id,
      recorded_boottime_ms: parsed.recorded_boottime_ms,
      recorded_at: parsed.recorded_at,
      observed_identity: {
        boby_invocation_id: parsed.observed_identity.boby_invocation_id,
        docker_invocation_id: parsed.observed_identity.docker_invocation_id,
        published_epoch_id: parsed.observed_identity.published_epoch_id,
      },
    };
  } else if (expectedPurpose === "boby-docker-reset-health") {
    canonical = {
      version: 1,
      purpose: "boby-docker-reset-health",
      reset_invocation_id: parsed.reset_invocation_id,
      authorization: canonicalAuthorization,
      started_sha256: parsed.started_sha256,
      observed_boot_id: parsed.observed_boot_id,
      observed_boottime_ms: parsed.observed_boottime_ms,
      observed_at: parsed.observed_at,
      boby_invocation_id: parsed.boby_invocation_id,
      release_id: parsed.release_id,
      instance_id: parsed.instance_id,
      probes: parsed.probes,
      dwell_ms: parsed.dwell_ms,
    };
  } else {
    canonical = {
        version: 1,
        purpose: "boby-docker-reset-outcome",
        reset_invocation_id: parsed.reset_invocation_id,
        authorization: canonicalAuthorization,
        intent_status: parsed.intent_status,
        started_status: parsed.started_status,
        intent_sha256: parsed.intent_sha256,
        started_sha256: parsed.started_sha256,
        health_sha256: parsed.health_sha256,
        service_result: parsed.service_result,
        exit_code: parsed.exit_code,
        exit_status: parsed.exit_status,
        finalized_boot_id: parsed.finalized_boot_id,
        finalized_boottime_ms: parsed.finalized_boottime_ms,
        finalized_at: parsed.finalized_at,
        post_identity: parsed.post_identity.status === "observed"
          ? {
              status: "observed",
              boby_invocation_id: parsed.post_identity.boby_invocation_id,
              boby_active_state: parsed.post_identity.boby_active_state,
              docker_invocation_id: parsed.post_identity.docker_invocation_id,
              published_epoch_id: parsed.post_identity.published_epoch_id,
            }
          : { status: "unavailable" },
      };
  }
  if (`${JSON.stringify(canonical)}\n` !== raw) fail("durable_receipt_not_canonical");
  if (stat.nlink === 2) {
    const matchingTemporaries = readdirSync(CONFIG.receiptRoot).filter((name) => {
      if (!name.startsWith(".pending-")) return false;
      try {
        const candidate = lstatSync(join(CONFIG.receiptRoot, name));
        return candidate.isFile() && candidate.dev === stat.dev && candidate.ino === stat.ino;
      } catch {
        return false;
      }
    });
    if (matchingTemporaries.length !== 1) fail("durable_receipt_hardlink_ambiguous");
    if (cleanupLinkedPending) {
      unlinkSync(join(CONFIG.receiptRoot, matchingTemporaries[0]));
      fsyncDirectory(CONFIG.receiptRoot);
    }
  }
  return { parsed, stat, raw };
}

function systemctlArgs(scope, unit, property) {
  const show = [CONFIG.systemctlBin, "show", unit, `--property=${property}`, "--value"];
  if (scope === "system") return { command: show[0], args: show.slice(1) };
  return {
    command: "/usr/sbin/runuser",
    args: [
      "-u", "boby-docker", "--", "/usr/bin/env",
      "HOME=/var/lib/boby-docker-home",
      "XDG_RUNTIME_DIR=/run/user/2001",
      "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/2001/bus",
      "PATH=/usr/local/libexec/boby-docker:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      show[0], "--user", ...show.slice(1),
    ],
  };
}

function systemdProperty(scope, unit, property) {
  const invocation = systemctlArgs(scope, unit, property);
  const result = spawnSync(invocation.command, invocation.args, {
    encoding: "utf8",
    timeout: 5_000,
    maxBuffer: 16_384,
    env: {
      PATH: TEST_MODE ? (process.env.PATH ?? "/usr/bin:/bin") : "/usr/sbin:/usr/bin:/sbin:/bin",
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
    },
  });
  if (result.status !== 0 || result.signal || result.error) fail("systemd_query_failed");
  const value = result.stdout.trim();
  if (!value || value.includes("\n") || value.length > 256) fail("systemd_property_invalid");
  return value;
}

function systemdProperties(scope, unit, properties) {
  const show = [
    CONFIG.systemctlBin,
    "show",
    unit,
    ...properties.map((property) => `--property=${property}`),
  ];
  const invocation = scope === "system"
    ? { command: show[0], args: show.slice(1) }
    : {
        command: "/usr/sbin/runuser",
        args: [
          "-u", "boby-docker", "--", "/usr/bin/env",
          "HOME=/var/lib/boby-docker-home",
          "XDG_RUNTIME_DIR=/run/user/2001",
          "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/2001/bus",
          "PATH=/usr/local/libexec/boby-docker:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
          show[0], "--user", ...show.slice(1),
        ],
      };
  const result = spawnSync(invocation.command, invocation.args, {
    encoding: "utf8",
    timeout: 5_000,
    maxBuffer: 16_384,
    env: {
      PATH: TEST_MODE ? (process.env.PATH ?? "/usr/bin:/bin") : "/usr/sbin:/usr/bin:/sbin:/bin",
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
    },
  });
  if (result.status !== 0 || result.signal || result.error) fail("systemd_query_failed");
  const parsed = Object.create(null);
  for (const line of result.stdout.trimEnd().split("\n")) {
    const separator = line.indexOf("=");
    if (separator <= 0) fail("systemd_property_invalid");
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1);
    if (!properties.includes(key) || Object.hasOwn(parsed, key) || !value || value.length > 256) {
      fail("systemd_property_invalid");
    }
    parsed[key] = value;
  }
  if (Object.keys(parsed).length !== properties.length) fail("systemd_property_invalid");
  return parsed;
}

function readBootId() {
  const value = readFileSync(CONFIG.bootIdFile, "utf8").trim().toLowerCase();
  if (!BOOT_ID_RE.test(value)) fail("boot_id_invalid");
  return value;
}

function readBoottimeMs() {
  const raw = readFileSync(CONFIG.uptimeFile, "utf8").split(/\s+/, 1)[0];
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) fail("boottime_invalid");
  return Math.floor(seconds * 1_000);
}

function readPublishedEpoch() {
  let parsed;
  let fd;
  try {
    fd = openSync(
      CONFIG.epochFile,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_CLOEXEC | constants.O_NONBLOCK,
    );
    const stat = fstatSync(fd);
    if (!Number.isSafeInteger(CONFIG.epochUid) || CONFIG.epochUid < 0 ||
        !Number.isSafeInteger(CONFIG.epochGid) || CONFIG.epochGid < 0 ||
        !stat.isFile() || stat.uid !== CONFIG.epochUid || stat.gid !== CONFIG.epochGid ||
        modeOf(stat) !== 0o640 || stat.nlink !== 1 || stat.size <= 0 ||
        stat.size > MAX_GATE_BYTES) fail("published_epoch_file_policy_invalid");
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (count <= 0) fail("published_epoch_read_incomplete");
      offset += count;
    }
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer));
  } catch {
    fail("published_epoch_unreadable");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const value = parsed?.invocation_id;
  const expectedEndpoint = createHash("sha256")
    .update(`unix://${CONFIG.socketFile}`)
    .digest("hex");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed) ||
      !hasExactKeys(parsed, [
        "version", "invocation_id", "engine_id", "docker_root_dir", "endpoint_sha256",
      ]) || parsed.version !== 1 || typeof value !== "string" || !ID_RE.test(value) ||
      !/^[a-zA-Z0-9:_.-]{8,128}$/.test(parsed.engine_id ?? "") ||
      parsed.docker_root_dir !== CONFIG.dataRoot ||
      parsed.endpoint_sha256 !== expectedEndpoint) {
    fail("published_epoch_invalid");
  }
  return value;
}

function identities() {
  const boby = systemdProperties("system", CONFIG.appUnit, ["InvocationID", "ActiveState", "Result"]);
  const bobyInvocationId = boby.InvocationID;
  const bobyActiveState = boby.ActiveState;
  const bobyResult = boby.Result;
  const dockerInvocationId = systemdProperty(CONFIG.dockerScope, CONFIG.dockerUnit, "InvocationID");
  const publishedEpochId = readPublishedEpoch();
  if (!ID_RE.test(bobyInvocationId) || !ID_RE.test(dockerInvocationId)) {
    fail("invocation_id_invalid");
  }
  if (dockerInvocationId !== publishedEpochId) fail("docker_epoch_mismatch");
  return {
    bobyInvocationId,
    bobyActiveState,
    bobyResult,
    dockerInvocationId,
    publishedEpochId,
  };
}

function canonicalToken(token) {
  return `${JSON.stringify({
    version: token.version,
    purpose: token.purpose,
    mode: token.mode,
    authorization_id: token.authorization_id,
    boot_id: token.boot_id,
    boby_invocation_id: token.boby_invocation_id,
    boby_result_snapshot: token.boby_result_snapshot,
    failure_receipt_sha256: token.failure_receipt_sha256,
    docker_invocation_id: token.docker_invocation_id,
    published_epoch_id: token.published_epoch_id,
    issued_boottime_ms: token.issued_boottime_ms,
    expires_boottime_ms: token.expires_boottime_ms,
  })}\n`;
}

const TOKEN_KEYS = Object.freeze([
  "version",
  "purpose",
  "mode",
  "authorization_id",
  "boot_id",
  "boby_invocation_id",
  "boby_result_snapshot",
  "failure_receipt_sha256",
  "docker_invocation_id",
  "published_epoch_id",
  "issued_boottime_ms",
  "expires_boottime_ms",
]);

function validateTokenShape(token, raw) {
  if (token === null || typeof token !== "object" || Array.isArray(token) ||
      !hasExactKeys(token, TOKEN_KEYS) || canonicalToken(token) !== raw) {
    fail("gate_schema_invalid");
  }
  if (token.version !== 1 || token.purpose !== "boby-docker-reset" ||
      !["next_failure", "recover_failed"].includes(token.mode) ||
      typeof token.authorization_id !== "string" || !ID_RE.test(token.authorization_id) ||
      typeof token.boot_id !== "string" || !BOOT_ID_RE.test(token.boot_id) ||
      typeof token.boby_invocation_id !== "string" || !ID_RE.test(token.boby_invocation_id) ||
      typeof token.boby_result_snapshot !== "string" || token.boby_result_snapshot.length > 64 ||
      !((token.mode === "recover_failed" && SHA256_RE.test(token.failure_receipt_sha256)) ||
        (token.mode === "next_failure" && token.failure_receipt_sha256 === null)) ||
      typeof token.docker_invocation_id !== "string" || !ID_RE.test(token.docker_invocation_id) ||
      typeof token.published_epoch_id !== "string" || !ID_RE.test(token.published_epoch_id) ||
      !Number.isSafeInteger(token.issued_boottime_ms) ||
      !Number.isSafeInteger(token.expires_boottime_ms)) {
    fail("gate_schema_invalid");
  }
  if (token.docker_invocation_id !== token.published_epoch_id ||
      token.expires_boottime_ms <= token.issued_boottime_ms ||
      token.expires_boottime_ms - token.issued_boottime_ms > MAX_TTL_MS) {
    fail("gate_causality_invalid");
  }
  return token;
}

function validateFailureObservation(current, expectedHash = null) {
  assertRootDirectory(CONFIG.failureReceiptRoot);
  const prefix = `${current.bobyInvocationId}-`;
  const names = readdirSync(CONFIG.failureReceiptRoot).filter((name) =>
    name.startsWith(prefix) && name.endsWith(".json") &&
    ID_RE.test(name.slice(prefix.length, -".json".length))
  );
  if (names.length !== 1) fail("failure_receipt_missing_or_ambiguous");
  const observerId = names[0].slice(prefix.length, -".json".length);
  const durable = readDurableBytes(join(CONFIG.failureReceiptRoot, names[0]));
  let raw;
  let parsed;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(durable.buffer);
    parsed = JSON.parse(raw);
  } catch {
    fail("failure_receipt_unreadable");
  }
  const observedKeys = [
    "status", "invocation_id", "active_state", "sub_state", "result", "main_pid",
  ];
  if (!hasExactKeys(parsed, [
    "version", "purpose", "observer_invocation_id", "boot_id", "observed_at",
    "monitor", "app", "docker", "epoch",
  ]) || parsed.version !== 1 || parsed.purpose !== "boby-failure-observation" ||
      parsed.observer_invocation_id !== observerId || !ID_RE.test(observerId) ||
      parsed.boot_id !== current.bootId || !validIsoTimestamp(parsed.observed_at) ||
      !hasExactKeys(parsed.monitor, [
        "unit", "invocation_id", "service_result", "exit_code", "exit_status",
      ]) || parsed.monitor.unit !== CONFIG.appUnit ||
      parsed.monitor.invocation_id !== current.bobyInvocationId ||
      parsed.monitor.service_result !== current.bobyResult ||
      !/^[A-Za-z0-9_+.-]{1,64}$/.test(parsed.monitor.exit_code) ||
      !/^[A-Za-z0-9_+.-]{1,64}$/.test(parsed.monitor.exit_status) ||
      !hasExactKeys(parsed.app, observedKeys) || parsed.app.status !== "observed" ||
      parsed.app.invocation_id !== current.bobyInvocationId ||
      parsed.app.active_state !== "failed" || parsed.app.result !== current.bobyResult ||
      !hasExactKeys(parsed.docker, observedKeys) || parsed.docker.status !== "observed" ||
      parsed.docker.invocation_id !== current.dockerInvocationId ||
      parsed.docker.active_state !== "active" ||
      !hasExactKeys(parsed.epoch, ["status", "invocation_id"]) ||
      parsed.epoch.status !== "observed" ||
      parsed.epoch.invocation_id !== current.publishedEpochId) {
    fail("failure_receipt_invalid");
  }
  const canonical = `${JSON.stringify({
    version: 1,
    purpose: "boby-failure-observation",
    observer_invocation_id: observerId,
    boot_id: parsed.boot_id,
    observed_at: parsed.observed_at,
    monitor: {
      unit: parsed.monitor.unit,
      invocation_id: parsed.monitor.invocation_id,
      service_result: parsed.monitor.service_result,
      exit_code: parsed.monitor.exit_code,
      exit_status: parsed.monitor.exit_status,
    },
    app: parsed.app,
    docker: parsed.docker,
    epoch: parsed.epoch,
  })}\n`;
  if (raw !== canonical) fail("failure_receipt_not_canonical");
  const hash = sha256(raw);
  if (expectedHash !== null && hash !== expectedHash) fail("failure_receipt_hash_mismatch");
  return hash;
}

function canonicalClaim(token, operation, resetId) {
  return `${JSON.stringify({
    version: 1,
    purpose: "boby-reset-authorization-claim",
    operation,
    reset_invocation_id: resetId,
    authorization: JSON.parse(canonicalToken(token)),
    claimed_boot_id: token.boot_id,
  })}\n`;
}

function publishClaim(token, operation, resetId = null) {
  if (!['reset', 'revoke'].includes(operation) ||
      (operation === 'reset' ? !ID_RE.test(resetId ?? '') : resetId !== null)) {
    fail("claim_arguments_invalid");
  }
  const destination = join(CLAIMS, token.authorization_id);
  if (existsSync(destination)) fail("authorization_already_claimed");
  const temporary = join(
    CLAIMS,
    `.claim-${token.authorization_id}-${process.pid}-${randomBytes(16).toString("hex")}`,
  );
  mkdirSync(temporary, { mode: 0o700 });
  assertRootDirectory(temporary);
  const claimPath = join(temporary, "claim.json");
  const raw = canonicalClaim(token, operation, resetId);
  const bytes = Buffer.from(raw, "utf8");
  const fd = openSync(
    claimPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
      constants.O_NOFOLLOW | constants.O_CLOEXEC,
    0o600,
  );
  try {
    if (writeSync(fd, bytes, 0, bytes.length, null) !== bytes.length) {
      fail("claim_write_incomplete");
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  fsyncDirectory(temporary);
  try {
    renameSync(temporary, destination);
    fsyncDirectory(CLAIMS);
  } catch (error) {
    try { unlinkSync(claimPath); } catch { /* temp root-only */ }
    try { rmdirSync(temporary); } catch { /* temp root-only */ }
    if (["EEXIST", "ENOTEMPTY"].includes(error?.code)) {
      fail("authorization_already_claimed");
    }
    fail("claim_publish_failed");
  }
  return destination;
}

function validateClaim(token, operation, resetId = null) {
  const directory = join(CLAIMS, token.authorization_id);
  assertRootDirectory(directory);
  let raw;
  try {
    const fd = openSync(
      join(directory, "claim.json"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_CLOEXEC | constants.O_NONBLOCK,
    );
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.uid !== EXPECTED_UID || stat.gid !== EXPECTED_GID ||
          modeOf(stat) !== 0o600 || stat.nlink !== 1 || stat.size <= 0 ||
          stat.size > MAX_GATE_BYTES) fail("claim_file_policy_invalid");
      const buffer = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < buffer.length) {
        const count = readSync(fd, buffer, offset, buffer.length - offset, null);
        if (count <= 0) fail("claim_read_incomplete");
        offset += count;
      }
      raw = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (error instanceof GateError) throw error;
    fail("claim_unreadable");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail("claim_unreadable");
  }
  if (!hasExactKeys(parsed, [
    "version", "purpose", "operation", "reset_invocation_id", "authorization",
    "claimed_boot_id",
  ]) || parsed.version !== 1 || parsed.purpose !== "boby-reset-authorization-claim" ||
      parsed.operation !== operation || parsed.reset_invocation_id !== resetId ||
      parsed.claimed_boot_id !== token.boot_id ||
      !hasExactKeys(parsed.authorization, TOKEN_KEYS) ||
      canonicalToken(parsed.authorization) !== canonicalToken(token) ||
      raw !== canonicalClaim(token, operation, resetId)) {
    fail("claim_identity_invalid");
  }
  return parsed;
}

function readClaim(authorizationId) {
  if (!ID_RE.test(authorizationId)) fail("claim_identity_invalid");
  const directory = join(CLAIMS, authorizationId);
  assertRootDirectory(directory);
  const durable = readDurableBytes(join(directory, "claim.json"));
  let raw;
  let parsed;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(durable.buffer);
    parsed = JSON.parse(raw);
  } catch {
    fail("claim_unreadable");
  }
  if (!hasExactKeys(parsed, [
    "version", "purpose", "operation", "reset_invocation_id", "authorization",
    "claimed_boot_id",
  ]) || parsed.version !== 1 || parsed.purpose !== "boby-reset-authorization-claim" ||
      !["reset", "revoke"].includes(parsed.operation) ||
      !hasExactKeys(parsed.authorization, TOKEN_KEYS)) {
    fail("claim_identity_invalid");
  }
  const tokenRaw = canonicalToken(parsed.authorization);
  validateTokenShape(parsed.authorization, tokenRaw);
  if (parsed.authorization.authorization_id !== authorizationId ||
      parsed.claimed_boot_id !== parsed.authorization.boot_id ||
      (parsed.operation === "reset"
        ? !ID_RE.test(parsed.reset_invocation_id ?? "")
        : parsed.reset_invocation_id !== null) ||
      raw !== canonicalClaim(parsed.authorization, parsed.operation, parsed.reset_invocation_id)) {
    fail("claim_identity_invalid");
  }
  validateClaim(parsed.authorization, parsed.operation, parsed.reset_invocation_id);
  return {
    token: parsed.authorization,
    operation: parsed.operation,
    resetId: parsed.reset_invocation_id,
    raw,
  };
}

function validateRevocation(token) {
  validateClaim(token, "revoke", null);
  const path = join(CONFIG.receiptRoot, `revoked-${token.authorization_id}.json`);
  if (!existsSync(path)) fail("revocation_receipt_missing");
  const durable = readDurableBytes(path);
  let raw;
  let parsed;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(durable.buffer);
    parsed = JSON.parse(raw);
  } catch {
    fail("revocation_receipt_unreadable");
  }
  const canonical = `${JSON.stringify({
    version: 1,
    purpose: "boby-docker-reset-revocation",
    authorization: JSON.parse(canonicalToken(token)),
    revoked_boot_id: parsed?.revoked_boot_id,
    revoked_boottime_ms: parsed?.revoked_boottime_ms,
    revoked_at: parsed?.revoked_at,
  })}\n`;
  if (!hasExactKeys(parsed, [
    "version", "purpose", "authorization", "revoked_boot_id",
    "revoked_boottime_ms", "revoked_at",
  ]) || parsed.version !== 1 || parsed.purpose !== "boby-docker-reset-revocation" ||
      !hasExactKeys(parsed.authorization, TOKEN_KEYS) ||
      canonicalToken(parsed.authorization) !== canonicalToken(token) ||
      parsed.revoked_boot_id !== token.boot_id ||
      !Number.isSafeInteger(parsed.revoked_boottime_ms) ||
      parsed.revoked_boottime_ms < token.issued_boottime_ms ||
      !validIsoTimestamp(parsed.revoked_at) || raw !== canonical) {
    fail("revocation_receipt_invalid");
  }
  return { parsed, raw };
}

function readGate(gatePath) {
  const fd = openSync(gatePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_CLOEXEC);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== EXPECTED_UID || stat.gid !== EXPECTED_GID ||
        modeOf(stat) !== 0o600 || stat.nlink !== 1 || stat.size <= 0 ||
        stat.size > MAX_GATE_BYTES) fail("gate_file_policy_invalid");
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (count <= 0) fail("gate_read_incomplete");
      offset += count;
    }
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    return validateTokenShape(JSON.parse(raw), raw);
  } catch (error) {
    if (error instanceof GateError) throw error;
    fail("gate_unreadable");
  } finally {
    closeSync(fd);
  }
}

function validateCurrentToken(token) {
  const now = readBoottimeMs();
  if (token.boot_id !== readBootId() || now < token.issued_boottime_ms ||
      now >= token.expires_boottime_ms) fail("gate_expired_or_wrong_boot");
  const current = identities();
  if (current.bobyInvocationId !== token.boby_invocation_id ||
      current.dockerInvocationId !== token.docker_invocation_id ||
      current.publishedEpochId !== token.published_epoch_id) {
    fail("gate_identity_mismatch");
  }
  if (current.bobyActiveState !== "failed") fail("boby_not_failed");
  if (token.mode === "recover_failed") {
    validateFailureObservation({ ...current, bootId: token.boot_id }, token.failure_receipt_sha256);
  }
  return token;
}

function parseTtl(argv) {
  const option = argv.find((arg) => arg.startsWith("--ttl-ms="));
  if (argv.some((arg) => !arg.startsWith("--ttl-ms=")) ||
      argv.filter((arg) => arg.startsWith("--ttl-ms=")).length > 1) fail("arguments_invalid");
  const ttl = option ? Number(option.slice("--ttl-ms=".length)) : 30_000;
  if (!Number.isSafeInteger(ttl) || ttl < 100 || ttl > MAX_TTL_MS) fail("ttl_invalid");
  return ttl;
}

function publish(mode, ttlMs) {
  if (!TEST_MODE && typeof process.getuid === "function" && process.getuid() !== 0) {
    fail("root_required");
  }
  ensureStateRoot();
  assertNoUnresolvedClaims();
  if (existsSync(AUTHORIZED)) fail("authorization_already_exists");
  const current = identities();
  if ((mode === "next_failure" && current.bobyActiveState !== "active") ||
      (mode === "recover_failed" && current.bobyActiveState !== "failed")) {
    fail("boby_state_invalid_for_mode");
  }
  const issued = readBoottimeMs();
  const failureReceiptHash = mode === "recover_failed"
    ? validateFailureObservation({ ...current, bootId: readBootId() })
    : null;
  const token = {
    version: 1,
    purpose: "boby-docker-reset",
    mode,
    authorization_id: randomBytes(16).toString("hex"),
    boot_id: readBootId(),
    boby_invocation_id: current.bobyInvocationId,
    boby_result_snapshot: current.bobyResult,
    failure_receipt_sha256: failureReceiptHash,
    docker_invocation_id: current.dockerInvocationId,
    published_epoch_id: current.publishedEpochId,
    issued_boottime_ms: issued,
    expires_boottime_ms: issued + ttlMs,
  };
  const temporaryDirectory = join(CONFIG.root, `.authorized-${process.pid}-${token.authorization_id}`);
  mkdirSync(temporaryDirectory, { mode: 0o700 });
  assertRootDirectory(temporaryDirectory);
  const gatePath = join(temporaryDirectory, "gate.json");
  const fd = openSync(
    gatePath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
      constants.O_NOFOLLOW | constants.O_CLOEXEC,
    0o600,
  );
  try {
    const bytes = Buffer.from(canonicalToken(token), "utf8");
    if (writeSync(fd, bytes, 0, bytes.length, null) !== bytes.length) fail("gate_write_incomplete");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  fsyncDirectory(temporaryDirectory);
  // Le seul nom reconnu par ConditionPathExists apparaît en une opération,
  // une fois le répertoire et le gate complètement fsyncés.
  renameSync(temporaryDirectory, AUTHORIZED);
  fsyncDirectory(CONFIG.root);
  return token.authorization_id;
}

function resetInvocationId() {
  const value = process.env.INVOCATION_ID ?? "";
  if (!ID_RE.test(value)) fail("reset_invocation_missing");
  return value;
}

function consume() {
  ensureStateRoot();
  const resetId = resetInvocationId();
  const destination = join(CONSUMED, resetId);
  if (existsSync(destination)) fail("reset_invocation_already_consumed");
  if (!existsSync(AUTHORIZED)) fail("authorization_missing");
  assertRootDirectory(AUTHORIZED);
  const authorizedToken = validateCurrentToken(readGate(join(AUTHORIZED, "gate.json")));
  // Le claim durable choisit atomiquement le gagnant avant toute mutation. Un
  // crash après ce point bloque la capacité pour réconciliation, sans action.
  publishClaim(authorizedToken, "reset", resetId);
  try {
    renameSync(AUTHORIZED, destination);
  } catch {
    fail("authorization_consume_failed");
  }
  fsyncDirectory(CONSUMED);
  fsyncDirectory(CONFIG.root);
  assertRootDirectory(destination);
  const token = validateCurrentToken(readGate(join(destination, "gate.json")));
  if (canonicalToken(token) !== canonicalToken(authorizedToken)) {
    fail("authorization_token_changed");
  }
  validateClaim(token, "reset", resetId);
  const intentBody = `${JSON.stringify({
    version: 1,
    purpose: "boby-docker-reset-intent",
    reset_invocation_id: resetId,
    authorization: token,
    recorded_boot_id: readBootId(),
    recorded_boottime_ms: readBoottimeMs(),
    recorded_at: new Date().toISOString(),
    pre_identity: {
      status: "authorized",
      boby_invocation_id: token.boby_invocation_id,
      docker_invocation_id: token.docker_invocation_id,
      published_epoch_id: token.published_epoch_id,
    },
  })}\n`;
  const intentReceipt = writeDurableReceipt(
    `${token.authorization_id}-${resetId}.intent.json`,
    intentBody,
  );
  validateDurableReceipt(
    intentReceipt.path,
    token,
    resetId,
    "boby-docker-reset-intent",
  );
  return token.authorization_id;
}

function requireIntent(token, resetId) {
  validateClaim(token, "reset", resetId);
  const path = join(
    CONFIG.receiptRoot,
    `${token.authorization_id}-${resetId}.intent.json`,
  );
  if (!existsSync(path)) fail("durable_intent_missing");
  return validateDurableReceipt(path, token, resetId, "boby-docker-reset-intent");
}

function validateConsumed(expected) {
  ensureStateRoot();
  const resetId = resetInvocationId();
  const receipt = join(CONSUMED, resetId);
  assertRootDirectory(receipt);
  const token = validateCurrentToken(readGate(join(receipt, "gate.json")));
  requireIntent(token, resetId);
  if (expected.bobyInvocationId !== token.boby_invocation_id ||
      expected.dockerInvocationId !== token.docker_invocation_id ||
      expected.publishedEpochId !== token.published_epoch_id) {
    fail("observed_identity_mismatch");
  }
  return token.authorization_id;
}

function recordStarted(expected) {
  ensureStateRoot();
  const resetId = resetInvocationId();
  const receipt = join(CONSUMED, resetId);
  assertRootDirectory(receipt);
  const token = validateCurrentToken(readGate(join(receipt, "gate.json")));
  const intent = requireIntent(token, resetId);
  if (expected.bobyInvocationId !== token.boby_invocation_id ||
      expected.dockerInvocationId !== token.docker_invocation_id ||
      expected.publishedEpochId !== token.published_epoch_id) {
    fail("observed_identity_mismatch");
  }
  const body = `${JSON.stringify({
    version: 1,
    purpose: "boby-docker-reset-started",
    reset_invocation_id: resetId,
    authorization: token,
    intent_sha256: sha256(intent.raw),
    recorded_boot_id: readBootId(),
    recorded_boottime_ms: readBoottimeMs(),
    recorded_at: new Date().toISOString(),
    observed_identity: {
      boby_invocation_id: expected.bobyInvocationId,
      docker_invocation_id: expected.dockerInvocationId,
      published_epoch_id: expected.publishedEpochId,
    },
  })}\n`;
  const started = writeDurableReceipt(
    `${token.authorization_id}-${resetId}.started.json`,
    body,
  );
  const validated = validateDurableReceipt(
    started.path,
    token,
    resetId,
    "boby-docker-reset-started",
  );
  if (validated.parsed.intent_sha256 !== sha256(intent.raw)) {
    fail("durable_receipt_causality_invalid");
  }
  return token.authorization_id;
}

function requireStarted(token, resetId) {
  const intent = requireIntent(token, resetId);
  const path = join(
    CONFIG.receiptRoot,
    `${token.authorization_id}-${resetId}.started.json`,
  );
  if (!existsSync(path)) fail("durable_started_missing");
  const started = validateDurableReceipt(
    path,
    token,
    resetId,
    "boby-docker-reset-started",
  );
  if (started.parsed.intent_sha256 !== sha256(intent.raw) ||
      started.parsed.recorded_boottime_ms < intent.parsed.recorded_boottime_ms) {
    fail("durable_receipt_causality_invalid");
  }
  return started;
}

function requireHealth(token, resetId) {
  const started = requireStarted(token, resetId);
  const path = join(
    CONFIG.receiptRoot,
    `${token.authorization_id}-${resetId}.health.json`,
  );
  if (!existsSync(path)) fail("durable_health_missing");
  const health = validateDurableReceipt(
    path,
    token,
    resetId,
    "boby-docker-reset-health",
  );
  if (health.parsed.started_sha256 !== sha256(started.raw) ||
      health.parsed.observed_boottime_ms < started.parsed.recorded_boottime_ms) {
    fail("durable_receipt_causality_invalid");
  }
  return health;
}

function validateOutcomeChain(
  token,
  resetId,
  { cleanupLinkedPending = true, requireSuccess = false } = {},
) {
  validateClaim(token, "reset", resetId);
  const intentPath = join(
    CONFIG.receiptRoot,
    `${token.authorization_id}-${resetId}.intent.json`,
  );
  const intentStatus = existsSync(intentPath) ? "recorded" : "absent";
  const intentReceipt = intentStatus === "recorded"
    ? validateDurableReceipt(
        intentPath,
        token,
        resetId,
        "boby-docker-reset-intent",
      )
    : null;
  const startedPath = join(
    CONFIG.receiptRoot,
    `${token.authorization_id}-${resetId}.started.json`,
  );
  const startedStatus = existsSync(startedPath) ? "recorded" : "absent";
  const startedReceipt = startedStatus === "recorded"
    ? requireStarted(token, resetId)
    : null;
  const outcomePath = join(
    CONFIG.receiptRoot,
    `${token.authorization_id}-${resetId}.outcome.json`,
  );
  if (!existsSync(outcomePath)) fail("durable_outcome_missing");
  const healthPath = join(
    CONFIG.receiptRoot,
    `${token.authorization_id}-${resetId}.health.json`,
  );
  const healthReceipt = existsSync(healthPath) ? requireHealth(token, resetId) : null;
  const outcome = validateDurableReceipt(
    outcomePath,
    token,
    resetId,
    "boby-docker-reset-outcome",
    { cleanupLinkedPending },
  ).parsed;
  const success = outcome.service_result === "success" &&
    outcome.exit_code === "exited" && outcome.exit_status === "0";
  if (outcome.intent_status !== intentStatus || outcome.started_status !== startedStatus ||
      outcome.intent_sha256 !== (intentReceipt ? sha256(intentReceipt.raw) : null) ||
      outcome.started_sha256 !== (startedReceipt ? sha256(startedReceipt.raw) : null) ||
      outcome.health_sha256 !== (healthReceipt ? sha256(healthReceipt.raw) : null) ||
      (success && (
        intentStatus !== "recorded" || startedStatus !== "recorded" || !healthReceipt ||
        outcome.post_identity.status !== "observed" ||
        outcome.post_identity.boby_active_state !== "active" ||
        outcome.post_identity.boby_invocation_id === token.boby_invocation_id ||
        outcome.post_identity.docker_invocation_id === token.docker_invocation_id ||
        outcome.post_identity.docker_invocation_id !==
          outcome.post_identity.published_epoch_id
      )) ||
      (requireSuccess && !success) ||
      (intentReceipt && (
        outcome.finalized_boot_id !== token.boot_id ||
        outcome.finalized_boottime_ms < intentReceipt.parsed.recorded_boottime_ms
      )) || (startedReceipt &&
        outcome.finalized_boottime_ms < startedReceipt.parsed.recorded_boottime_ms) ||
      (healthReceipt &&
        outcome.finalized_boottime_ms < healthReceipt.parsed.observed_boottime_ms)) {
    fail("durable_receipt_causality_invalid");
  }
  return outcome;
}

function consumedToken({ requireStartedReceipt = false } = {}) {
  ensureStateRoot();
  const resetId = resetInvocationId();
  const receipt = join(CONSUMED, resetId);
  assertRootDirectory(receipt);
  const token = readGate(join(receipt, "gate.json"));
  requireIntent(token, resetId);
  if (requireStartedReceipt) requireStarted(token, resetId);
  return token;
}

function parseSingleIdentity(argv, prefix) {
  if (argv.length !== 1 || !argv[0].startsWith(prefix)) fail("arguments_invalid");
  const value = argv[0].slice(prefix.length);
  if (!ID_RE.test(value)) fail("arguments_invalid");
  return value;
}

function healthProbe() {
  if (CONFIG.healthUrl !== "http://127.0.0.1:8787/api/health" && !TEST_MODE) {
    fail("health_url_invalid");
  }
  const result = spawnSync(CONFIG.curlBin, [
    "--fail", "--silent", "--show-error", "--max-time", "2",
    "--connect-timeout", "1", CONFIG.healthUrl,
  ], {
    encoding: "utf8",
    timeout: 3_000,
    maxBuffer: 16_384,
    env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
  });
  if (result.status !== 0 || result.signal || result.error ||
      typeof result.stdout !== "string" || Buffer.byteLength(result.stdout) > 16_384) {
    fail("app_health_unavailable");
  }
  let parsed;
  try { parsed = JSON.parse(result.stdout); } catch { fail("app_health_invalid"); }
  if (!hasExactKeys(parsed, ["ok", "degraded", "releaseId", "instanceId"]) ||
      parsed.ok !== true || parsed.degraded !== false ||
      typeof parsed.releaseId !== "string" ||
      !/^[A-Za-z0-9._:-]{8,128}$/.test(parsed.releaseId) ||
      typeof parsed.instanceId !== "string" ||
      !/^[A-Za-z0-9._:-]{8,128}$/.test(parsed.instanceId)) {
    fail("app_health_invalid");
  }
  return parsed;
}

function recordHealth(expectedBobyInvocation) {
  if (!Number.isSafeInteger(CONFIG.healthDwellMs) || CONFIG.healthDwellMs < 0 ||
      CONFIG.healthDwellMs > 10_000) fail("health_dwell_invalid");
  const token = consumedToken({ requireStartedReceipt: true });
  const resetId = resetInvocationId();
  if (expectedBobyInvocation === token.boby_invocation_id) fail("app_invocation_not_rotated");
  const before = systemdProperties("system", CONFIG.appUnit, ["InvocationID", "ActiveState"]);
  if (before.InvocationID !== expectedBobyInvocation || before.ActiveState !== "active") {
    fail("app_identity_unhealthy");
  }
  const first = healthProbe();
  if (CONFIG.healthDwellMs > 0) {
    const waited = spawnSync("/usr/bin/sleep", [String(CONFIG.healthDwellMs / 1_000)], {
      timeout: CONFIG.healthDwellMs + 1_000,
    });
    if (waited.status !== 0 || waited.signal || waited.error) fail("health_dwell_failed");
  }
  const second = healthProbe();
  const after = systemdProperties("system", CONFIG.appUnit, ["InvocationID", "ActiveState"]);
  if (after.InvocationID !== expectedBobyInvocation || after.ActiveState !== "active" ||
      second.releaseId !== first.releaseId || second.instanceId !== first.instanceId) {
    fail("app_health_drift");
  }
  const started = requireStarted(token, resetId);
  const body = `${JSON.stringify({
    version: 1,
    purpose: "boby-docker-reset-health",
    reset_invocation_id: resetId,
    authorization: token,
    started_sha256: sha256(started.raw),
    observed_boot_id: readBootId(),
    observed_boottime_ms: readBoottimeMs(),
    observed_at: new Date().toISOString(),
    boby_invocation_id: expectedBobyInvocation,
    release_id: first.releaseId,
    instance_id: first.instanceId,
    probes: 2,
    dwell_ms: CONFIG.healthDwellMs,
  })}\n`;
  const receipt = writeDurableReceipt(
    `${token.authorization_id}-${resetId}.health.json`,
    body,
  );
  requireHealth(token, resetId);
  return receipt.path;
}

function validateDockerEpoch(expected, requireNew) {
  const token = consumedToken({ requireStartedReceipt: true });
  const currentDocker = systemdProperty(CONFIG.dockerScope, CONFIG.dockerUnit, "InvocationID");
  const published = readPublishedEpoch();
  if (currentDocker !== expected || published !== expected) fail("docker_epoch_changed");
  if (requireNew ? expected === token.docker_invocation_id : expected !== token.docker_invocation_id) {
    fail("docker_epoch_relation_invalid");
  }
  return token.authorization_id;
}

function quarantineAppAfterResetFailure() {
  ensureBootRoot();
  try { unlinkSync(join(CONFIG.bootRoot, "clean.json")); } catch (error) {
    if (error?.code !== "ENOENT") fail("boot_marker_clear_failed");
  }
  fsyncDirectory(CONFIG.bootRoot);
  const stopped = spawnSync(CONFIG.systemctlBin, ["stop", CONFIG.appUnit], {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 16_384,
    env: {
      PATH: TEST_MODE ? (process.env.PATH ?? "/usr/bin:/bin") :
        "/usr/sbin:/usr/bin:/sbin:/bin",
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
    },
  });
  if (stopped.status !== 0 || stopped.signal || stopped.error) {
    fail("app_quarantine_failed");
  }
  const quarantined = systemdProperties("system", CONFIG.appUnit, ["ActiveState"]);
  if (!["inactive", "failed"].includes(quarantined.ActiveState)) {
    fail("app_quarantine_failed");
  }
}

function quarantineAfterResetUnitFailure() {
  if (!TEST_MODE && typeof process.getuid === "function" && process.getuid() !== 0) {
    fail("root_required");
  }
  const reset = systemdProperties("system", CONFIG.resetUnit, [
    "InvocationID", "ActiveState", "Result",
  ]);
  const monitoredUnit = process.env.MONITOR_UNIT ?? "";
  const monitoredInvocation = process.env.MONITOR_INVOCATION_ID ?? "";
  const monitoredResult = process.env.MONITOR_SERVICE_RESULT ?? "";
  if (monitoredUnit !== CONFIG.resetUnit || !ID_RE.test(monitoredInvocation) ||
      monitoredInvocation !== reset.InvocationID || !/^[A-Za-z0-9_-]{1,64}$/.test(monitoredResult) ||
      monitoredResult === "success" || !ID_RE.test(reset.InvocationID) ||
      reset.ActiveState !== "failed" ||
      reset.Result === "success") {
    fail("reset_failure_not_observed");
  }

  // Cette opération est appelée par une unité OnFailure distincte. Elle reste
  // donc exécutable même si ExecStopPost/finalize a été tué par SIGKILL ou par
  // son propre timeout. La quarantaine précède volontairement toute écriture
  // de preuve : un crash du receipt writer ne peut pas réactiver Boby.
  quarantineAppAfterResetFailure();
  ensureStateRoot();
  const quarantineId = process.env.INVOCATION_ID ?? "";
  if (!ID_RE.test(quarantineId) || quarantineId === reset.InvocationID) {
    fail("quarantine_invocation_id_invalid");
  }
  const app = systemdProperties("system", CONFIG.appUnit, ["ActiveState"]);
  if (!["inactive", "failed"].includes(app.ActiveState)) fail("app_quarantine_failed");
  const body = `${JSON.stringify({
    version: 1,
    purpose: "boby-reset-failure-quarantine",
    reset_invocation_id: reset.InvocationID,
    quarantine_invocation_id: quarantineId,
    reset_result: reset.Result,
    monitor_service_result: monitoredResult,
    boot_id: readBootId(),
    quarantined_at: new Date().toISOString(),
    app_active_state: app.ActiveState,
  })}\n`;
  return writeDurableReceipt(
    `quarantine-${reset.InvocationID}-${quarantineId}.json`,
    body,
  ).path;
}

function validateStoppedDocker(expected) {
  const token = consumedToken({ requireStartedReceipt: true });
  const docker = systemdProperties(CONFIG.dockerScope, CONFIG.dockerUnit, [
    "InvocationID",
    "ActiveState",
  ]);
  if (expected !== token.docker_invocation_id || docker.InvocationID !== expected ||
      docker.ActiveState !== "inactive") {
    fail("stopped_docker_identity_invalid");
  }
  try {
    lstatSync(CONFIG.epochFile);
    fail("stopped_epoch_still_present");
  } catch (error) {
    if (error instanceof GateError) throw error;
    if (error?.code !== "ENOENT") fail("stopped_epoch_state_unknown");
  }
  return token.authorization_id;
}

function parseExpectedIdentities(argv) {
  const prefixes = {
    "--boby-invocation=": "bobyInvocationId",
    "--docker-invocation=": "dockerInvocationId",
    "--published-epoch=": "publishedEpochId",
  };
  const parsed = {};
  for (const argument of argv) {
    const entry = Object.entries(prefixes).find(([prefix]) => argument.startsWith(prefix));
    if (!entry) fail("arguments_invalid");
    const [prefix, key] = entry;
    if (Object.hasOwn(parsed, key)) fail("arguments_invalid");
    const value = argument.slice(prefix.length);
    if (!ID_RE.test(value)) fail("arguments_invalid");
    parsed[key] = value;
  }
  if (Object.keys(parsed).length !== 3) fail("arguments_invalid");
  return parsed;
}

function serviceOutcome() {
  const safe = (name) => {
    const value = process.env[name] ?? "unknown";
    return /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : "invalid";
  };
  const serviceResult = safe("SERVICE_RESULT");
  const exitCode = safe("EXIT_CODE");
  const exitStatus = safe("EXIT_STATUS");
  return {
    serviceResult,
    exitCode,
    exitStatus,
    succeeded: serviceResult === "success" && exitCode === "exited" && exitStatus === "0",
  };
}

function validateSuccessfulOutcomeStillLive(token, resetId, outcome) {
  if (!successfulOutcome(outcome)) return;
  const health = requireHealth(token, resetId).parsed;
  const boby = systemdProperties("system", CONFIG.appUnit, ["InvocationID", "ActiveState"]);
  const docker = systemdProperties(CONFIG.dockerScope, CONFIG.dockerUnit, [
    "InvocationID", "ActiveState",
  ]);
  const epoch = readPublishedEpoch();
  const probe = healthProbe();
  if (boby.InvocationID !== outcome.post_identity.boby_invocation_id ||
      boby.ActiveState !== "active" || docker.ActiveState !== "active" ||
      docker.InvocationID !== outcome.post_identity.docker_invocation_id ||
      epoch !== docker.InvocationID || probe.releaseId !== health.release_id ||
      probe.instanceId !== health.instance_id) {
    fail("completed_reset_runtime_drift");
  }
}

function finalize() {
  ensureStateRoot();
  const resetId = resetInvocationId();
  const source = join(CONSUMED, resetId);
  const destination = join(SPENT, resetId);
  const sourceExists = existsSync(source);
  const destinationExists = existsSync(destination);
  if (sourceExists === destinationExists) fail("reset_receipt_state_invalid");
  const stateDirectory = sourceExists ? source : destination;
  assertRootDirectory(stateDirectory);
  const token = readGate(join(stateDirectory, "gate.json"));
  validateClaim(token, "reset", resetId);
  const intentPath = join(CONFIG.receiptRoot, `${token.authorization_id}-${resetId}.intent.json`);
  const intentStatus = existsSync(intentPath) ? "recorded" : "absent";
  let intentReceipt = null;
  if (intentStatus === "recorded") {
    intentReceipt = validateDurableReceipt(
      intentPath,
      token,
      resetId,
      "boby-docker-reset-intent",
    );
  }
  const startedPath = join(
    CONFIG.receiptRoot,
    `${token.authorization_id}-${resetId}.started.json`,
  );
  const startedStatus = existsSync(startedPath) ? "recorded" : "absent";
  let startedReceipt = null;
  if (startedStatus === "recorded") {
    startedReceipt = requireStarted(token, resetId);
  }
  const outcomePath = join(CONFIG.receiptRoot, `${token.authorization_id}-${resetId}.outcome.json`);
  const outcomeStatus = serviceOutcome();
  if (destinationExists) {
    if (!outcomeStatus.succeeded) quarantineAppAfterResetFailure();
    const outcome = validateOutcomeChain(token, resetId, { cleanupLinkedPending: true });
    if (outcomeStatus.succeeded) validateSuccessfulOutcomeStillLive(token, resetId, outcome);
    fsyncDirectory(CONSUMED);
    fsyncDirectory(SPENT);
    fsyncDirectory(CONFIG.root);
    return "already_spent";
  }
  if (!outcomeStatus.succeeded) {
    // Un SIGKILL du script ExecStart ne déclenche pas son trap EXIT. Le
    // finalizer root est donc la dernière barrière qui garantit qu'un reset
    // incomplet ne laisse jamais Boby actif sous un marqueur d'admission
    // historique.
    quarantineAppAfterResetFailure();
  }
  let postIdentity;
  try {
    const boby = systemdProperties("system", CONFIG.appUnit, ["InvocationID", "ActiveState"]);
    postIdentity = {
      status: "observed",
      boby_invocation_id: boby.InvocationID,
      boby_active_state: boby.ActiveState,
      docker_invocation_id: systemdProperty(CONFIG.dockerScope, CONFIG.dockerUnit, "InvocationID"),
      published_epoch_id: readPublishedEpoch(),
    };
  } catch {
    postIdentity = { status: "unavailable" };
  }
  const durableBody = `${JSON.stringify({
    version: 1,
    purpose: "boby-docker-reset-outcome",
    reset_invocation_id: resetId,
    authorization: token,
    intent_status: intentStatus,
    started_status: startedStatus,
    intent_sha256: intentReceipt ? sha256(intentReceipt.raw) : null,
    started_sha256: startedReceipt ? sha256(startedReceipt.raw) : null,
    health_sha256: (() => {
      const path = join(CONFIG.receiptRoot, `${token.authorization_id}-${resetId}.health.json`);
      return existsSync(path) ? sha256(requireHealth(token, resetId).raw) : null;
    })(),
    service_result: outcomeStatus.serviceResult,
    exit_code: outcomeStatus.exitCode,
    exit_status: outcomeStatus.exitStatus,
    finalized_boot_id: readBootId(),
    finalized_boottime_ms: readBoottimeMs(),
    finalized_at: new Date().toISOString(),
    post_identity: postIdentity,
  })}\n`;
  const durableReceipt = writeDurableReceipt(
    `${token.authorization_id}-${resetId}.outcome.json`,
    durableBody,
    { keepPending: true },
  );
  const outcome = validateOutcomeChain(token, resetId, { cleanupLinkedPending: false });
  if (outcomeStatus.succeeded) validateSuccessfulOutcomeStillLive(token, resetId, outcome);
  if (TEST_MODE && process.env.BOBY_RESET_FAIL_AFTER_RECEIPT === "1") {
    fail("test_after_receipt");
  }
  renameSync(source, destination);
  fsyncDirectory(CONSUMED);
  fsyncDirectory(SPENT);
  fsyncDirectory(CONFIG.root);
  cleanupPendingReceipt(durableReceipt.pending);
  return "spent";
}

function validateCompletedRecovery(authorizationId, expectedMode = null) {
  if (!ID_RE.test(authorizationId)) fail("arguments_invalid");
  ensureStateRoot();
  const prefix = `${authorizationId}-`;
  const matches = readdirSync(CONFIG.receiptRoot).filter((name) =>
    name.startsWith(prefix) && name.endsWith(".outcome.json")
  );
  if (matches.length !== 1) fail("recovery_receipt_missing");
  const resetId = matches[0].slice(prefix.length, -".outcome.json".length);
  if (!ID_RE.test(resetId) ||
      existsSync(join(CONSUMED, resetId)) || !existsSync(join(SPENT, resetId))) {
    fail("recovery_state_invalid");
  }
  const spent = join(SPENT, resetId);
  assertRootDirectory(spent);
  const token = readGate(join(spent, "gate.json"));
  if (token.authorization_id !== authorizationId ||
      (expectedMode !== null && token.mode !== expectedMode)) {
    fail("recovery_identity_invalid");
  }
  validateOutcomeChain(token, resetId, { requireSuccess: true });
  return resetId;
}

function successfulOutcome(outcome) {
  return outcome.service_result === "success" && outcome.exit_code === "exited" &&
    outcome.exit_status === "0" && outcome.post_identity?.status === "observed" &&
    outcome.post_identity.boby_active_state === "active";
}

function reconciliationPath(token) {
  return join(CONFIG.receiptRoot, `reconciled-${token.authorization_id}.json`);
}

function validateBootReconciliation(token, claim, classification, sourceHashes) {
  const path = reconciliationPath(token);
  if (!existsSync(path)) return null;
  const durable = readDurableBytes(path);
  let raw;
  let parsed;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(durable.buffer);
    parsed = JSON.parse(raw);
  } catch {
    fail("boot_reconciliation_unreadable");
  }
  const canonical = `${JSON.stringify({
    version: 1,
    purpose: "boby-reset-boot-reconciliation",
    authorization: JSON.parse(canonicalToken(token)),
    claim_operation: claim.operation,
    reset_invocation_id: claim.resetId,
    classification: parsed?.classification,
    source_hashes: parsed?.source_hashes,
    authorized_by: parsed?.authorized_by,
    reconciled_from_boot_id: token.boot_id,
    reconciled_by_boot_id: parsed?.reconciled_by_boot_id,
    reconciled_at: parsed?.reconciled_at,
  })}\n`;
  if (!hasExactKeys(parsed, [
    "version", "purpose", "authorization", "claim_operation", "reset_invocation_id",
    "classification", "source_hashes", "reconciled_from_boot_id",
    "authorized_by", "reconciled_by_boot_id", "reconciled_at",
  ]) || parsed.version !== 1 || parsed.purpose !== "boby-reset-boot-reconciliation" ||
      !hasExactKeys(parsed.authorization, TOKEN_KEYS) ||
      canonicalToken(parsed.authorization) !== canonicalToken(token) ||
      parsed.claim_operation !== claim.operation || parsed.reset_invocation_id !== claim.resetId ||
      parsed.classification !== classification ||
      !hasExactKeys(parsed.source_hashes, ["intent", "started", "outcome"]) ||
      parsed.source_hashes.intent !== sourceHashes.intent ||
      parsed.source_hashes.started !== sourceHashes.started ||
      parsed.source_hashes.outcome !== sourceHashes.outcome ||
      parsed.authorized_by !== "root-explicit" ||
      parsed.reconciled_from_boot_id !== token.boot_id ||
      !BOOT_ID_RE.test(parsed.reconciled_by_boot_id ?? "") ||
      !validIsoTimestamp(parsed.reconciled_at) || raw !== canonical) {
    fail("boot_reconciliation_invalid");
  }
  return { raw, path };
}

function publishBootReconciliation(token, claim, classification, sourceHashes, currentBoot) {
  const existing = validateBootReconciliation(token, claim, classification, sourceHashes);
  if (existing) return existing;
  const body = `${JSON.stringify({
    version: 1,
    purpose: "boby-reset-boot-reconciliation",
    authorization: JSON.parse(canonicalToken(token)),
    claim_operation: claim.operation,
    reset_invocation_id: claim.resetId,
    classification,
    source_hashes: sourceHashes,
    authorized_by: "root-explicit",
    reconciled_from_boot_id: token.boot_id,
    reconciled_by_boot_id: currentBoot,
    reconciled_at: new Date().toISOString(),
  })}\n`;
  const written = writeDurableReceipt(`reconciled-${token.authorization_id}.json`, body);
  return { raw: written.raw, path: written.path };
}

function claimSourceState(claim) {
  const { token, resetId } = claim;
  if (claim.operation === "revoke") {
    try {
      const receipt = validateRevocation(token);
      return {
        classification: "revoked",
        sourceHashes: { intent: null, started: null, outcome: sha256(receipt.raw) },
        resolved: true,
      };
    } catch (error) {
      if (!(error instanceof GateError) || error.reason !== "revocation_receipt_missing") throw error;
      return {
        classification: "revocation_interrupted_by_reboot",
        sourceHashes: { intent: null, started: null, outcome: null },
        resolved: false,
      };
    }
  }
  const intentPath = join(CONFIG.receiptRoot, `${token.authorization_id}-${resetId}.intent.json`);
  const startedPath = join(CONFIG.receiptRoot, `${token.authorization_id}-${resetId}.started.json`);
  const outcomePath = join(CONFIG.receiptRoot, `${token.authorization_id}-${resetId}.outcome.json`);
  const intent = existsSync(intentPath)
    ? validateDurableReceipt(intentPath, token, resetId, "boby-docker-reset-intent")
    : null;
  const started = existsSync(startedPath) ? requireStarted(token, resetId) : null;
  if (started && !intent) fail("durable_receipt_causality_invalid");
  if (existsSync(outcomePath)) {
    const outcome = validateOutcomeChain(token, resetId);
    return {
      classification: successfulOutcome(outcome)
        ? "completed_success"
        : "failed_reset_fenced_by_reboot",
      sourceHashes: {
        intent: intent ? sha256(intent.raw) : null,
        started: started ? sha256(started.raw) : null,
        outcome: sha256(readDurableBytes(outcomePath).buffer.toString("utf8")),
      },
      resolved: successfulOutcome(outcome),
    };
  }
  return {
    classification: started ? "interrupted_after_started" : "aborted_before_started",
    sourceHashes: {
      intent: intent ? sha256(intent.raw) : null,
      started: started ? sha256(started.raw) : null,
      outcome: null,
    },
    resolved: false,
  };
}

function resolveClaimForAdmission(claim, currentBoot) {
  const state = claimSourceState(claim);
  if (state.resolved) return { claim, state, reconciliation: null };
  const existing = validateBootReconciliation(
    claim.token,
    claim,
    state.classification,
    state.sourceHashes,
  );
  if (existing) return { claim, state, reconciliation: existing };
  if (claim.operation === "reset" &&
      state.classification === "interrupted_after_started" &&
      currentBoot === claim.token.boot_id) {
    const reset = systemdProperties("system", CONFIG.resetUnit, [
      "InvocationID", "ActiveState",
    ]);
    const app = systemdProperties("system", CONFIG.appUnit, [
      "InvocationID", "ActiveState",
    ]);
    const docker = systemdProperties(CONFIG.dockerScope, CONFIG.dockerUnit, [
      "InvocationID", "ActiveState",
    ]);
    const epoch = readPublishedEpoch();
    if (reset.InvocationID === claim.resetId &&
        ["active", "activating"].includes(reset.ActiveState) &&
        ["inactive", "failed"].includes(app.ActiveState) &&
        docker.ActiveState === "active" &&
        ID_RE.test(docker.InvocationID) &&
        docker.InvocationID !== claim.token.docker_invocation_id &&
        epoch === docker.InvocationID) {
      const evidence = `${JSON.stringify({
        reset_invocation_id: reset.InvocationID,
        reset_active_state: reset.ActiveState,
        app_invocation_id: app.InvocationID,
        app_active_state: app.ActiveState,
        docker_invocation_id: docker.InvocationID,
        docker_active_state: docker.ActiveState,
        published_epoch_id: epoch,
      })}\n`;
      return { claim, state, reconciliation: null, controlledInflight: evidence };
    }
  }
  fail(currentBoot === claim.token.boot_id
    ? "reset_transaction_unresolved_current_boot"
    : "reset_transaction_unresolved_previous_boot");
}

function allClaims() {
  ensureStateRoot();
  return readdirSync(CLAIMS).filter((name) => !name.startsWith(".")).toSorted().map(readClaim);
}

function assertNoUnresolvedClaims() {
  const currentBoot = readBootId();
  for (const claim of allClaims()) resolveClaimForAdmission(claim, currentBoot);
}

function ensureBootRoot() {
  if (!existsSync(CONFIG.bootRoot)) mkdirSync(CONFIG.bootRoot, { mode: 0o755 });
  assertRootDirectory(CONFIG.bootRoot, 0o755);
}

function publishBootMarker(currentBoot, resolved) {
  ensureBootRoot();
  const marker = join(CONFIG.bootRoot, "clean.json");
  try { unlinkSync(marker); } catch (error) {
    if (error?.code !== "ENOENT") fail("boot_marker_clear_failed");
  }
  const claimsSha256 = createHash("sha256");
  for (const item of resolved) {
    claimsSha256.update(item.claim.raw, "utf8");
    if (item.reconciliation) claimsSha256.update(item.reconciliation.raw, "utf8");
    if (item.controlledInflight) claimsSha256.update(item.controlledInflight, "utf8");
  }
  const temporary = join(CONFIG.bootRoot, `.clean-${process.pid}-${randomBytes(16).toString("hex")}`);
  const body = Buffer.from(`${JSON.stringify({
    version: 1,
    purpose: "boby-reset-boot-admission",
    boot_id: currentBoot,
    claims_count: resolved.length,
    controlled_inflight_count: resolved.filter((item) => item.controlledInflight).length,
    claims_sha256: claimsSha256.digest("hex"),
    admitted_at: new Date().toISOString(),
  })}\n`);
  const fd = openSync(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
      constants.O_NOFOLLOW | constants.O_CLOEXEC,
    0o444,
  );
  try {
    if (writeSync(fd, body, 0, body.length, null) !== body.length) fail("boot_marker_write_incomplete");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  chmodSync(temporary, 0o444);
  renameSync(temporary, marker);
  fsyncDirectory(CONFIG.bootRoot);
  return resolved.length;
}

function reconcileBoot() {
  if (!TEST_MODE && typeof process.getuid === "function" && process.getuid() !== 0) {
    fail("root_required");
  }
  ensureStateRoot();
  ensureBootRoot();
  try { unlinkSync(join(CONFIG.bootRoot, "clean.json")); } catch (error) {
    if (error?.code !== "ENOENT") fail("boot_marker_clear_failed");
  }
  fsyncDirectory(CONFIG.bootRoot);
  if (existsSync(AUTHORIZED)) fail("authorization_present_during_boot_reconcile");
  const currentBoot = readBootId();
  const resolved = allClaims().map((claim) =>
    resolveClaimForAdmission(claim, currentBoot)
  );
  return publishBootMarker(currentBoot, resolved);
}

function resolveInterrupted(authorizationId, acknowledgement) {
  if (!TEST_MODE && typeof process.getuid === "function" && process.getuid() !== 0) {
    fail("root_required");
  }
  if (acknowledgement !== "--acknowledge-quarantine") fail("arguments_invalid");
  ensureStateRoot();
  const claim = readClaim(authorizationId);
  const state = claimSourceState(claim);
  if (state.resolved) fail("reset_transaction_already_resolved");
  const currentBoot = readBootId();
  const reset = systemdProperties("system", CONFIG.resetUnit, ["InvocationID", "ActiveState"]);
  if (reset.InvocationID === claim.resetId && ["active", "activating"].includes(reset.ActiveState)) {
    fail("reset_transaction_still_running");
  }
  const app = systemdProperties("system", CONFIG.appUnit, ["InvocationID", "ActiveState"]);
  if (!["inactive", "failed"].includes(app.ActiveState)) fail("app_not_quarantined");
  return publishBootReconciliation(
    claim.token,
    claim,
    state.classification,
    state.sourceHashes,
    currentBoot,
  ).path;
}

function revoke(expectedAuthorizationId = null) {
  if (!TEST_MODE && typeof process.getuid === "function" && process.getuid() !== 0) {
    fail("root_required");
  }
  ensureStateRoot();
  if (!existsSync(AUTHORIZED)) fail("authorization_missing");
  const token = readGate(join(AUTHORIZED, "gate.json"));
  if (expectedAuthorizationId !== null && token.authorization_id !== expectedAuthorizationId) {
    fail("authorization_id_mismatch");
  }
  publishClaim(token, "revoke", null);
  const destination = join(SPENT, `revoked-${token.authorization_id}`);
  renameSync(AUTHORIZED, destination);
  fsyncDirectory(SPENT);
  fsyncDirectory(CONFIG.root);
  writeDurableReceipt(`revoked-${token.authorization_id}.json`, `${JSON.stringify({
      version: 1,
      purpose: "boby-docker-reset-revocation",
      authorization: token,
      revoked_boot_id: readBootId(),
      revoked_boottime_ms: readBoottimeMs(),
      revoked_at: new Date().toISOString(),
    })}\n`);
  return "revoked";
}

function startRecoveryUnit(authorizationId) {
  const result = spawnSync(CONFIG.systemctlBin, ["start", CONFIG.resetUnit], {
    encoding: "utf8",
    timeout: 310_000,
    maxBuffer: 16_384,
    env: {
      PATH: TEST_MODE ? (process.env.PATH ?? "/usr/bin:/bin") : "/usr/sbin:/usr/bin:/sbin:/bin",
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
    },
  });
  if (result.status !== 0 || result.signal || result.error) {
    if (existsSync(AUTHORIZED)) {
      try { revoke(authorizationId); } catch { /* le gate reste fail-closed et visible */ }
    }
    fail("reset_unit_failed");
  }
  if (existsSync(AUTHORIZED)) {
    revoke(authorizationId);
    fail("reset_not_consumed");
  }
  validateCompletedRecovery(authorizationId, "recover_failed");
}

export function runCli(argv = process.argv.slice(2)) {
  const [operation, ...rest] = argv;
  let result;
  if (operation === "authorize-next" && TEST_MODE) {
    result = publish("next_failure", parseTtl(rest));
  } else if (operation === "recover") {
    result = publish("recover_failed", parseTtl(rest));
    startRecoveryUnit(result);
  } else if (operation === "consume" && rest.length === 0) {
    result = consume();
  } else if (operation === "validate-consumed") {
    result = validateConsumed(parseExpectedIdentities(rest));
  } else if (operation === "record-started") {
    result = recordStarted(parseExpectedIdentities(rest));
  } else if (operation === "validate-docker-epoch") {
    result = validateDockerEpoch(parseSingleIdentity(rest, "--docker-invocation="), false);
  } else if (operation === "validate-new-epoch") {
    result = validateDockerEpoch(parseSingleIdentity(rest, "--docker-invocation="), true);
  } else if (operation === "validate-stopped-docker") {
    result = validateStoppedDocker(parseSingleIdentity(rest, "--docker-invocation="));
  } else if (operation === "validate-app-health") {
    result = recordHealth(parseSingleIdentity(rest, "--boby-invocation="));
  } else if (operation === "finalize" && rest.length === 0) {
    try {
      result = finalize();
    } catch (error) {
      quarantineAppAfterResetFailure();
      throw error;
    }
  } else if (operation === "quarantine-after-failure" && rest.length === 0) {
    result = quarantineAfterResetUnitFailure();
  } else if (operation === "validate-completed") {
    result = validateCompletedRecovery(
      parseSingleIdentity(rest, "--authorization-id="),
    );
  } else if (operation === "reconcile-boot" && rest.length === 0) {
    result = reconcileBoot();
  } else if (operation === "resolve-interrupted" && rest.length === 2) {
    const authorization = rest.find((value) => value.startsWith("--authorization-id="));
    const acknowledgement = rest.find((value) => value === "--acknowledge-quarantine");
    if (!authorization || !acknowledgement) fail("arguments_invalid");
    result = resolveInterrupted(
      parseSingleIdentity([authorization], "--authorization-id="),
      acknowledgement,
    );
  } else if (operation === "revoke" && rest.length === 0) {
    result = revoke();
  } else {
    fail("arguments_invalid");
  }
  process.stdout.write(`${JSON.stringify({ component: "boby-reset-gate", operation, result })}\n`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    runCli();
  } catch (error) {
    const reason = error instanceof GateError ? error.reason : "internal_error";
    process.stderr.write(`${JSON.stringify({
      level: "error",
      component: "boby-reset-gate",
      reason,
    })}\n`);
    process.exitCode = 1;
  }
}
