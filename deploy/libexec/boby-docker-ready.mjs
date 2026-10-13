#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  readSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { join, resolve } from "node:path";

const TEST_MODE = process.env.BOBY_DOCKER_READY_TEST === "1";
const ID_RE = /^[a-f0-9]{32}$/;
const BOOT_ID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const ENGINE_ID_RE = /^[a-zA-Z0-9:_.-]{8,128}$/;
const CONTROL_GROUP_RE = /^\/[a-zA-Z0-9_.@:-]+(?:\/[a-zA-Z0-9_.@:-]+)*$/;
const CONTROL_UID = TEST_MODE && process.env.BOBY_DOCKER_READY_CONTROL_UID !== undefined
  ? Number(process.env.BOBY_DOCKER_READY_CONTROL_UID)
  : (TEST_MODE && typeof process.getuid === "function" ? process.getuid() : 0);
const CONTROL_GID = TEST_MODE && process.env.BOBY_DOCKER_READY_CONTROL_GID !== undefined
  ? Number(process.env.BOBY_DOCKER_READY_CONTROL_GID)
  : (TEST_MODE && typeof process.getgid === "function" ? process.getgid() : 0);
const CONFIG = Object.freeze({
  runtimeRoot: TEST_MODE && process.env.BOBY_DOCKER_READY_ROOT
    ? resolve(process.env.BOBY_DOCKER_READY_ROOT)
    : "/run/boby-docker-ready",
  unit: TEST_MODE && process.env.BOBY_DOCKER_READY_UNIT
    ? process.env.BOBY_DOCKER_READY_UNIT
    : "boby-docker.service",
  systemctlBin: TEST_MODE && process.env.BOBY_DOCKER_READY_SYSTEMCTL_BIN
    ? resolve(process.env.BOBY_DOCKER_READY_SYSTEMCTL_BIN)
    : "/usr/bin/systemctl",
  epochFile: TEST_MODE && process.env.BOBY_DOCKER_READY_EPOCH_FILE
    ? resolve(process.env.BOBY_DOCKER_READY_EPOCH_FILE)
    : "/run/boby-docker/epoch.ready",
  socketFile: TEST_MODE && process.env.BOBY_DOCKER_READY_SOCKET_FILE
    ? resolve(process.env.BOBY_DOCKER_READY_SOCKET_FILE)
    : "/run/boby-docker/docker.sock",
  dataRoot: TEST_MODE && process.env.BOBY_DOCKER_READY_DATA_ROOT
    ? resolve(process.env.BOBY_DOCKER_READY_DATA_ROOT)
    : "/var/lib/boby-docker-data",
  bootIdFile: TEST_MODE && process.env.BOBY_DOCKER_READY_BOOT_ID_FILE
    ? resolve(process.env.BOBY_DOCKER_READY_BOOT_ID_FILE)
    : "/proc/sys/kernel/random/boot_id",
  unitFragment: TEST_MODE && process.env.BOBY_DOCKER_READY_FRAGMENT_PATH
    ? resolve(process.env.BOBY_DOCKER_READY_FRAGMENT_PATH)
    : "/etc/systemd/user/boby-docker.service",
  runtimeUid: TEST_MODE && process.env.BOBY_DOCKER_READY_RUNTIME_UID !== undefined
    ? Number(process.env.BOBY_DOCKER_READY_RUNTIME_UID)
    : 2001,
  runtimeGid: TEST_MODE && process.env.BOBY_DOCKER_READY_RUNTIME_GID !== undefined
    ? Number(process.env.BOBY_DOCKER_READY_RUNTIME_GID)
    : 2001,
  appUid: TEST_MODE && process.env.BOBY_DOCKER_READY_APP_UID !== undefined
    ? Number(process.env.BOBY_DOCKER_READY_APP_UID)
    : 1000,
  dockerBin: TEST_MODE && process.env.BOBY_DOCKER_READY_DOCKER_BIN
    ? resolve(process.env.BOBY_DOCKER_READY_DOCKER_BIN)
    : "/usr/local/libexec/boby-docker/docker",
  procNetUnix: TEST_MODE && process.env.BOBY_DOCKER_READY_PROC_NET_UNIX
    ? resolve(process.env.BOBY_DOCKER_READY_PROC_NET_UNIX)
    : "/proc/net/unix",
  procRoot: TEST_MODE && process.env.BOBY_DOCKER_READY_PROC_ROOT
    ? resolve(process.env.BOBY_DOCKER_READY_PROC_ROOT)
    : "/proc",
  rootlesskitBin: TEST_MODE && process.env.BOBY_DOCKER_READY_ROOTLESSKIT_BIN
    ? resolve(process.env.BOBY_DOCKER_READY_ROOTLESSKIT_BIN)
    : "/usr/local/libexec/boby-docker/rootlesskit",
  readinessTimeoutMs: TEST_MODE && process.env.BOBY_DOCKER_READY_TIMEOUT_MS
    ? Number(process.env.BOBY_DOCKER_READY_TIMEOUT_MS)
    : 30_000,
  cgroupRoot: TEST_MODE && process.env.BOBY_DOCKER_READY_CGROUP_ROOT
    ? resolve(process.env.BOBY_DOCKER_READY_CGROUP_ROOT)
    : "/sys/fs/cgroup",
});
const ATTESTATION = join(CONFIG.runtimeRoot, "attestation.json");
if (!Number.isSafeInteger(CONFIG.readinessTimeoutMs) || CONFIG.readinessTimeoutMs < 100 ||
    CONFIG.readinessTimeoutMs > 60_000) fail("readiness_timeout_invalid");
const DOCKER_PATH = "/usr/local/libexec/boby-docker:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
const EXPECTED_ENVIRONMENT = Object.freeze([
  "HOME=/var/lib/boby-docker-home",
  "XDG_RUNTIME_DIR=/run/user/2001",
  "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/2001/bus",
  `PATH=${DOCKER_PATH}`,
  `DOCKER_HOST=unix://${CONFIG.socketFile}`,
  `BOBY_DOCKER_SOCKET_PATH=${CONFIG.socketFile}`,
  `BOBY_DOCKER_DATA_ROOT=${CONFIG.dataRoot}`,
  `BOBY_DOCKER_EPOCH_FILE=${CONFIG.epochFile}`,
  "BOBY_DOCKER_BIN=/usr/local/libexec/boby-docker/docker",
  "BOBY_DOCKER_PUBLISH_RETRY_MS=30000",
  "BOBY_DOCKER_ENFORCE_SOCKET=1",
  "DOCKERD_ROOTLESS_ROOTLESSKIT_STATE_DIR=/run/user/2001/boby-docker-private/rootlesskit",
].sort());
const PROPERTY_NAMES = Object.freeze([
  "InvocationID", "ActiveState", "SubState", "MainPID", "ControlGroup",
  "FragmentPath", "DropInPaths", "NeedDaemonReload", "User", "Group", "Slice",
  "Type", "NotifyAccess", "ExecStart", "ExecStartPost", "Environment", "NoNewPrivileges",
  "PrivateUsers", "RestrictSUIDSGID", "ProtectSystem", "ProtectHome", "PrivateTmp",
  "Delegate", "KillMode", "UMask", "LimitCORE", "LimitNPROC", "TasksMax",
  "RuntimeDirectoryPreserve", "ReadWritePaths", "InaccessiblePaths", "LockPersonality",
  "SystemCallFilter", "SystemCallLog", "SystemCallArchitectures", "RestrictNamespaces",
  "RestrictAddressFamilies", "RestrictRealtime", "MemoryDenyWriteExecute", "PrivateDevices",
  "ProtectClock", "ProtectHostname", "ProtectKernelTunables", "ProtectKernelModules",
  "ProtectKernelLogs",
]);

function fail(reason, diagnostic) {
  const error = new Error(reason);
  error.reason = reason;
  if (diagnostic !== undefined) error.diagnostic = diagnostic;
  throw error;
}

function commandDiagnostic(result) {
  return {
    status: Number.isInteger(result.status) ? result.status : null,
    signal: typeof result.signal === "string" ? result.signal : null,
    error_code: typeof result.error?.code === "string" ? result.error.code : null,
    stderr: typeof result.stderr === "string"
      ? result.stderr.replace(/[\r\n\t]+/g, " ").trim().slice(0, 512)
      : "",
  };
}

function modeOf(stat) {
  return stat.mode & 0o777;
}

function bootId() {
  const value = readFileSync(CONFIG.bootIdFile, "utf8").trim().toLowerCase();
  if (!BOOT_ID_RE.test(value)) fail("boot_id_invalid");
  return value;
}

function fsyncDirectory(path) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function ensureRuntimeRoot() {
  if (!existsSync(CONFIG.runtimeRoot)) mkdirSync(CONFIG.runtimeRoot, { mode: 0o755 });
  const stat = lstatSync(CONFIG.runtimeRoot);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== CONTROL_UID ||
      stat.gid !== CONTROL_GID ||
      modeOf(stat) !== 0o755) fail("runtime_root_policy_invalid");
}

function systemctl(args) {
  const command = TEST_MODE ? CONFIG.systemctlBin : "/usr/bin/setpriv";
  const argv = TEST_MODE ? args : [
    "--reuid=2001", "--regid=2001", "--init-groups", "/usr/bin/env",
    "HOME=/var/lib/boby-docker-home",
    "XDG_RUNTIME_DIR=/run/user/2001",
    "DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/2001/bus",
    `PATH=${DOCKER_PATH}`,
    CONFIG.systemctlBin,
    "--user",
    ...args,
  ];
  return spawnSync(command, argv, {
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 16_384,
    env: {
      PATH: TEST_MODE ? (process.env.PATH ?? "/usr/bin:/bin") : "/usr/sbin:/usr/bin:/sbin:/bin",
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
    },
  });
}

function properties() {
  const result = systemctl([
    "show", CONFIG.unit,
    ...PROPERTY_NAMES.map((name) => `--property=${name}`),
  ]);
  if (result.status !== 0 || result.signal || result.error) fail("systemd_query_failed");
  const parsed = Object.create(null);
  for (const line of result.stdout.trimEnd().split("\n")) {
    const separator = line.indexOf("=");
    if (separator <= 0) fail("systemd_output_invalid");
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1);
    if (!PROPERTY_NAMES.includes(key) || Object.hasOwn(parsed, key) || value.length > 4096) {
      fail("systemd_output_invalid");
    }
    parsed[key] = value;
  }
  if (Object.keys(parsed).length !== PROPERTY_NAMES.length) fail("systemd_output_invalid");
  return parsed;
}

function validateEffectiveConfiguration(systemd) {
  const environment = systemd.Environment === ""
    ? []
    : systemd.Environment.split(" ").sort();
  const exact = {
    NeedDaemonReload: "no",
    User: "",
    Group: "",
    Slice: "boby-docker.slice",
    Type: "notify",
    NotifyAccess: "all",
    NoNewPrivileges: "no",
    PrivateUsers: "no",
    RestrictSUIDSGID: "no",
    ProtectSystem: "no",
    ProtectHome: "no",
    PrivateTmp: "no",
    Delegate: "yes",
    KillMode: "control-group",
    UMask: "0027",
    LimitCORE: "0",
    LimitNPROC: "infinity",
    TasksMax: "infinity",
    RuntimeDirectoryPreserve: "no",
    ReadWritePaths: "",
    InaccessiblePaths: "",
    LockPersonality: "no",
    SystemCallFilter: "~",
    SystemCallLog: "~",
    SystemCallArchitectures: "",
    RestrictNamespaces: "no",
    RestrictAddressFamilies: "~",
    RestrictRealtime: "no",
    MemoryDenyWriteExecute: "no",
    PrivateDevices: "no",
    ProtectClock: "no",
    ProtectHostname: "no",
    ProtectKernelTunables: "no",
    ProtectKernelModules: "no",
    ProtectKernelLogs: "no",
  };
  for (const [key, value] of Object.entries(exact)) {
    if (systemd[key] !== value) fail("docker_effective_configuration_invalid");
  }
  if (JSON.stringify(environment) !== JSON.stringify(EXPECTED_ENVIRONMENT) ||
      !/^\{ path=\/usr\/local\/libexec\/boby-docker\/dockerd-rootless\.sh ; argv\[\]=\/usr\/local\/libexec\/boby-docker\/dockerd-rootless\.sh --config-file=\/etc\/boby\/boby-docker-daemon\.json ; ignore_errors=no ;/.test(systemd.ExecStart) ||
      !/^\{ path=\/usr\/bin\/node ; argv\[\]=\/usr\/bin\/node \/usr\/local\/libexec\/boby\/publish-docker-epoch\.mjs ; ignore_errors=no ;/.test(systemd.ExecStartPost)) {
    fail("docker_effective_configuration_invalid");
  }
  const normalized = Object.fromEntries([
    ...Object.entries(exact),
    ["Environment", environment],
    ["ExecStartPath", "/usr/local/libexec/boby-docker/dockerd-rootless.sh"],
    ["ExecStartArgv", "/usr/local/libexec/boby-docker/dockerd-rootless.sh --config-file=/etc/boby/boby-docker-daemon.json"],
    ["ExecStartPostPath", "/usr/bin/node"],
    ["ExecStartPostArgv", "/usr/bin/node /usr/local/libexec/boby/publish-docker-epoch.mjs"],
  ]);
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

function unitFragmentSha256() {
  let fd;
  try {
    fd = openSync(
      CONFIG.unitFragment,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_CLOEXEC | constants.O_NONBLOCK,
    );
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== CONTROL_UID || stat.gid !== CONTROL_GID ||
        modeOf(stat) !== 0o644 || stat.nlink !== 1 || stat.size <= 0 || stat.size > 65_536) {
      fail("unit_fragment_policy_invalid");
    }
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (count <= 0) fail("unit_fragment_read_incomplete");
      offset += count;
    }
    return createHash("sha256").update(buffer).digest("hex");
  } catch (error) {
    if (typeof error?.reason === "string") throw error;
    fail("unit_fragment_unreadable");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function sameUnitFragment(path) {
  if (typeof path !== "string" || !path.startsWith("/") || path.length > 4096) return false;
  try {
    return realpathSync(path) === realpathSync(CONFIG.unitFragment);
  } catch {
    return false;
  }
}

function readEpoch() {
  let fd;
  try {
    fd = openSync(
      CONFIG.epochFile,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_CLOEXEC | constants.O_NONBLOCK,
    );
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== CONFIG.runtimeUid || stat.gid !== CONFIG.runtimeGid ||
        modeOf(stat) !== 0o640 || stat.nlink !== 1 || stat.size <= 0 || stat.size > 4096) {
      fail("epoch_policy_invalid");
    }
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (count <= 0) fail("epoch_read_incomplete");
      offset += count;
    }
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    const parsed = JSON.parse(raw);
    const expectedEndpoint = createHash("sha256")
      .update(`unix://${CONFIG.socketFile}`)
      .digest("hex");
    const canonical = `${JSON.stringify({
      version: parsed?.version,
      invocation_id: parsed?.invocation_id,
      engine_id: parsed?.engine_id,
      docker_root_dir: parsed?.docker_root_dir,
      endpoint_sha256: parsed?.endpoint_sha256,
    })}\n`;
    if (Object.keys(parsed ?? {}).length !== 5 || raw !== canonical ||
        parsed?.version !== 1 || !ID_RE.test(parsed?.invocation_id ?? "") ||
        !ENGINE_ID_RE.test(parsed?.engine_id ?? "") ||
        parsed?.docker_root_dir !== CONFIG.dataRoot ||
        parsed?.endpoint_sha256 !== expectedEndpoint) {
      fail("epoch_schema_invalid");
    }
    return parsed;
  } catch (error) {
    if (typeof error?.reason === "string") throw error;
    fail("epoch_unreadable");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function socketIdentity() {
  const stat = lstatSync(CONFIG.socketFile);
  if (!stat.isSocket() || stat.isSymbolicLink() || stat.uid !== CONFIG.runtimeUid ||
      stat.gid !== CONFIG.runtimeGid || stat.nlink !== 1 || modeOf(stat) !== 0o660) {
    fail("socket_policy_invalid");
  }
  return { dev: String(stat.dev), ino: String(stat.ino) };
}

function boundedText(path, maximum, reason) {
  const value = readFileSync(path, "utf8");
  if (Buffer.byteLength(value) > maximum) fail(reason);
  return value;
}

function mainProcessIdentity(mainPid, controlGroup) {
  const processRoot = join(CONFIG.procRoot, mainPid);
  const statusText = boundedText(join(processRoot, "status"), 65_536, "docker_main_status_invalid");
  const wanted = new Set([
    "Name", "TracerPid", "Uid", "Gid", "CapInh", "CapPrm", "CapEff", "CapAmb",
    "NoNewPrivs", "Seccomp", "Seccomp_filters",
  ]);
  const status = Object.create(null);
  for (const line of statusText.split("\n")) {
    const separator = line.indexOf(":");
    if (separator <= 0) continue;
    const key = line.slice(0, separator);
    if (!wanted.has(key)) continue;
    if (Object.hasOwn(status, key)) fail("docker_main_status_invalid");
    status[key] = line.slice(separator + 1).trim();
  }
  if (Object.keys(status).length !== wanted.size || status.Name !== "rootlesskit" ||
      status.TracerPid !== "0" || status.Uid !== `${CONFIG.runtimeUid}\t${CONFIG.runtimeUid}\t${CONFIG.runtimeUid}\t${CONFIG.runtimeUid}` ||
      status.Gid !== `${CONFIG.runtimeGid}\t${CONFIG.runtimeGid}\t${CONFIG.runtimeGid}\t${CONFIG.runtimeGid}` ||
      !["CapInh", "CapPrm", "CapEff", "CapAmb"].every((key) => /^0+$/.test(status[key])) ||
      status.NoNewPrivs !== "0" || status.Seccomp !== "0" || status.Seccomp_filters !== "0") {
    fail("docker_main_status_invalid", {
      observed: status,
      expected_uid: CONFIG.runtimeUid,
      expected_gid: CONFIG.runtimeGid,
    });
  }

  let executable;
  try {
    executable = readlinkSync(join(processRoot, "exe"));
  } catch {
    fail("docker_main_executable_invalid");
  }
  if (executable !== CONFIG.rootlesskitBin) fail("docker_main_executable_invalid");

  const apparmor = boundedText(
    join(processRoot, "attr", "current"),
    4096,
    "docker_main_apparmor_invalid",
  ).trimEnd();
  if (apparmor !== `${CONFIG.rootlesskitBin} (unconfined)`) {
    fail("docker_main_apparmor_invalid");
  }
  const cgroup = boundedText(join(processRoot, "cgroup"), 4096, "docker_main_cgroup_invalid").trimEnd();
  if (cgroup !== `0::${controlGroup}`) fail("docker_main_cgroup_invalid");

  const canonical = {
    name: status.Name,
    uid: status.Uid,
    gid: status.Gid,
    tracer_pid: status.TracerPid,
    cap_inheritable: status.CapInh,
    cap_permitted: status.CapPrm,
    cap_effective: status.CapEff,
    cap_ambient: status.CapAmb,
    no_new_privileges: status.NoNewPrivs,
    seccomp: status.Seccomp,
    seccomp_filters: status.Seccomp_filters,
    executable,
    apparmor,
    cgroup,
  };
  return {
    executable,
    apparmor,
    sha256: createHash("sha256").update(JSON.stringify(canonical)).digest("hex"),
  };
}

function socketKernelInode() {
  const matches = new Set();
  for (const line of boundedText(CONFIG.procNetUnix, 8 * 1024 * 1024, "proc_net_unix_oversized")
    .split("\n").slice(1)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 8 || fields.slice(7).join(" ") !== CONFIG.socketFile) continue;
    const flags = Number.parseInt(fields[3], 16);
    // Les sockets acceptés par dockerd conservent le même chemin dans
    // /proc/net/unix, mais sont CONNECTED (St=03, sans SO_ACCEPTCON). Ils ne
    // doivent ni remplacer ni invalider l'unique socket LISTEN recherché.
    if (fields[4] !== "0001" || fields[5] !== "01" ||
        !Number.isSafeInteger(flags) || (flags & 0x10000) === 0) continue;
    if (!/^\d+$/.test(fields[6])) fail("socket_not_listening");
    matches.add(fields[6]);
  }
  if (matches.size === 0) fail("socket_not_listening");
  if (matches.size !== 1) fail("socket_listener_ambiguous");
  return [...matches][0];
}

function cgroupMembers(controlGroup) {
  const initial = join(CONFIG.cgroupRoot, controlGroup);
  const queue = [initial];
  const processes = new Set();
  const threads = new Set();
  let directories = 0;
  while (queue.length > 0) {
    const current = queue.shift();
    directories += 1;
    if (directories > 4096) fail("docker_cgroup_oversized");
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      fail("docker_cgroup_unreadable");
    }
    for (const entry of entries) {
      if ((entry.name === "cgroup.procs" || entry.name === "cgroup.threads") && entry.isFile()) {
        const raw = boundedText(join(current, entry.name), 1024 * 1024, "docker_cgroup_oversized");
        for (const pid of raw.trim().split("\n")) {
          if (pid === "") continue;
          if (!/^[1-9]\d*$/.test(pid)) fail("docker_cgroup_invalid");
          (entry.name === "cgroup.procs" ? processes : threads).add(pid);
        }
      } else if (entry.isDirectory()) {
        queue.push(join(current, entry.name));
      }
    }
  }
  if (processes.size === 0 || threads.size === 0 ||
      processes.size > 65_536 || threads.size > 1_000_000) fail("docker_cgroup_invalid");
  return { processes, threads };
}

function processStartTime(pid) {
  const raw = boundedText(
    join(CONFIG.procRoot, pid, "stat"),
    65_536,
    "docker_process_stat_invalid",
  ).trimEnd();
  if (!raw.startsWith(`${pid} (`)) fail("docker_process_stat_invalid");
  const commEnd = raw.lastIndexOf(") ");
  if (commEnd <= pid.length + 1) fail("docker_process_stat_invalid");
  const fields = raw.slice(commEnd + 2).split(" ");
  const startTime = fields[19];
  if (fields.length < 20 || !/^[1-9]\d*$/.test(startTime ?? "")) {
    fail("docker_process_stat_invalid");
  }
  return startTime;
}

function processUidTuple(pid) {
  let raw;
  try {
    raw = readFileSync(join(CONFIG.procRoot, pid, "status"), "utf8");
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ESRCH") return undefined;
    fail("process_identity_inventory_unreadable");
  }
  if (Buffer.byteLength(raw) > 65_536) fail("process_identity_inventory_oversized");
  const uidLines = raw.split("\n").filter((line) => line.startsWith("Uid:"));
  if (uidLines.length !== 1) fail("process_identity_inventory_invalid");
  const match = uidLines[0].match(/^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*$/);
  if (!match) fail("process_identity_inventory_invalid");
  return match.slice(1);
}

function socketHolderTasks(kernelIno) {
  let entries;
  try {
    entries = readdirSync(CONFIG.procRoot, { withFileTypes: true });
  } catch {
    fail("process_fd_inventory_unreadable");
  }
  const processEntries = entries.filter((entry) => entry.isDirectory() && /^[1-9]\d*$/.test(entry.name));
  if (processEntries.length > 1_000_000) fail("process_fd_inventory_oversized");
  const sensitiveUids = new Set([String(CONFIG.runtimeUid), String(CONFIG.appUid)]);
  const holders = new Map();
  for (const entry of processEntries) {
    const uids = processUidTuple(entry.name);
    if (uids === undefined) continue;
    if (!uids.some((uid) => sensitiveUids.has(uid))) continue;
    let tasks;
    try {
      tasks = readdirSync(join(CONFIG.procRoot, entry.name, "task"), { withFileTypes: true });
    } catch (error) {
      // Un processus peut disparaître pendant le scan. Toute autre
      // impossibilité de lire /proc échoue fermée : l'exclusivité ne serait
      // alors pas démontrée.
      if (error?.code === "ENOENT" || error?.code === "ESRCH") continue;
      fail("process_fd_inventory_unreadable");
    }
    const taskEntries = tasks.filter((task) => task.isDirectory() && /^[1-9]\d*$/.test(task.name));
    if (taskEntries.length > 1_000_000) fail("process_fd_inventory_oversized");
    for (const task of taskEntries) {
      let fds;
      try {
        fds = readdirSync(join(CONFIG.procRoot, entry.name, "task", task.name, "fd"));
      } catch (error) {
        if (error?.code === "ENOENT" || error?.code === "ESRCH") continue;
        fail("process_fd_inventory_unreadable");
      }
      if (fds.length > 1_000_000) fail("process_fd_inventory_oversized");
      for (const fd of fds) {
        if (!/^\d+$/.test(fd)) continue;
        try {
          if (readlinkSync(join(CONFIG.procRoot, entry.name, "task", task.name, "fd", fd)) ===
              `socket:[${kernelIno}]`) {
            if (!holders.has(entry.name)) holders.set(entry.name, new Set());
            holders.get(entry.name).add(task.name);
          }
        } catch (error) {
          if (error?.code === "ENOENT" || error?.code === "ESRCH") continue;
          fail("process_fd_inventory_unreadable");
        }
      }
    }
  }
  return [...holders.entries()]
    .sort(([left], [right]) => Number(left) - Number(right))
    .map(([processPid, taskPids]) => ({
      processPid,
      taskPids: [...taskPids].sort((left, right) => Number(left) - Number(right)),
    }));
}

function listenerSample(controlGroup, mainPid) {
  const socket = socketIdentity();
  const kernelIno = socketKernelInode();
  const members = cgroupMembers(controlGroup);
  if (!members.processes.has(mainPid)) fail("docker_main_pid_outside_cgroup");
  const holders = socketHolderTasks(kernelIno);
  if (holders.length === 0) fail("socket_listener_unowned");
  if (holders.some(({ processPid, taskPids }) =>
    !members.processes.has(processPid) || taskPids.some((tid) => !members.threads.has(tid)))) {
    fail("socket_listener_outside_docker_cgroup");
  }
  if (holders.length !== 1) fail("socket_listener_ownership_ambiguous");
  const listenerPid = holders[0].processPid;
  return {
    ...socket,
    kernelIno,
    listenerPid,
    mainStartTime: processStartTime(mainPid),
    listenerStartTime: processStartTime(listenerPid),
  };
}

function proveListenerOwnership(controlGroup, mainPid) {
  const before = listenerSample(controlGroup, mainPid);
  const after = listenerSample(controlGroup, mainPid);
  if (JSON.stringify(after) !== JSON.stringify(before)) {
    fail("socket_listener_changed_during_attestation");
  }
  return after;
}

function parseDockerInfo(stdout) {
  const fields = stdout.trim().split("|");
  if (fields.length !== 3) fail("docker_client_output_invalid");
  let engineId;
  let dockerRootDir;
  let securityOptions;
  try {
    engineId = JSON.parse(fields[0]);
    dockerRootDir = JSON.parse(fields[1]);
    securityOptions = JSON.parse(fields[2]);
  } catch {
    fail("docker_client_output_invalid");
  }
  if (!ENGINE_ID_RE.test(engineId ?? "") || dockerRootDir !== CONFIG.dataRoot ||
      !Array.isArray(securityOptions) || !securityOptions.includes("name=rootless")) {
    fail("docker_client_identity_invalid");
  }
  return { engineId, dockerRootDir };
}

function dockerClientInfo(asAppUser) {
  const format = "{{json .ID}}|{{json .DockerRootDir}}|{{json .SecurityOptions}}";
  const dockerArgs = ["info", "--format", format];
  const baseEnv = {
    PATH: TEST_MODE ? (process.env.PATH ?? "/usr/bin:/bin") : DOCKER_PATH,
    HOME: TEST_MODE ? (process.env.HOME ?? "/tmp") : "/home/ubuntu",
    DOCKER_HOST: `unix://${CONFIG.socketFile}`,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
  };
  const command = !TEST_MODE && asAppUser ? "/usr/bin/setpriv" : CONFIG.dockerBin;
  const args = !TEST_MODE && asAppUser
    ? ["--reuid=1000", "--regid=1000", "--init-groups", "/usr/bin/env", `HOME=${baseEnv.HOME}`,
      `PATH=${baseEnv.PATH}`, `DOCKER_HOST=${baseEnv.DOCKER_HOST}`,
      "LANG=C.UTF-8", "LC_ALL=C.UTF-8", CONFIG.dockerBin, ...dockerArgs]
    : dockerArgs;
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: 15_000,
    maxBuffer: 16_384,
    env: baseEnv,
  });
  if (result.status !== 0 || result.signal || result.error) fail("docker_client_smoke_failed");
  return parseDockerInfo(result.stdout);
}

function observeReady() {
  const systemd = properties();
  if (systemd.ActiveState !== "active" || systemd.SubState !== "running" ||
      !ID_RE.test(systemd.InvocationID) || !/^[1-9]\d*$/.test(systemd.MainPID) ||
      !CONTROL_GROUP_RE.test(systemd.ControlGroup) ||
      !systemd.ControlGroup.endsWith(`/${CONFIG.unit}`) ||
      !sameUnitFragment(systemd.FragmentPath) || systemd.DropInPaths !== "") {
    fail("docker_unit_identity_invalid");
  }
  const effectiveConfigurationSha256 = validateEffectiveConfiguration(systemd);
  const epoch = readEpoch();
  if (epoch.invocation_id !== systemd.InvocationID) fail("docker_epoch_mismatch");
  const listener = proveListenerOwnership(systemd.ControlGroup, systemd.MainPID);
  const runtimeIdentity = mainProcessIdentity(systemd.MainPID, systemd.ControlGroup);
  const unitFragmentHash = unitFragmentSha256();
  const client = dockerClientInfo(true);
  if (client.engineId !== epoch.engine_id || client.dockerRootDir !== epoch.docker_root_dir) {
    fail("docker_client_epoch_mismatch");
  }
  const stableListener = proveListenerOwnership(systemd.ControlGroup, systemd.MainPID);
  const stableRuntimeIdentity = mainProcessIdentity(systemd.MainPID, systemd.ControlGroup);
  const stableEpoch = readEpoch();
  const stableSystemd = properties();
  if (JSON.stringify(stableSystemd) !== JSON.stringify(systemd)) {
    fail("docker_unit_changed_during_attestation");
  }
  if (JSON.stringify(stableListener) !== JSON.stringify(listener) ||
      JSON.stringify(stableRuntimeIdentity) !== JSON.stringify(runtimeIdentity) ||
      JSON.stringify(stableEpoch) !== JSON.stringify(epoch) ||
      unitFragmentSha256() !== unitFragmentHash) {
    fail("docker_runtime_changed_during_attestation");
  }
  return {
    invocationId: systemd.InvocationID,
    mainPid: systemd.MainPID,
    controlGroup: systemd.ControlGroup,
    effectiveConfigurationSha256,
    unitFragmentSha256: unitFragmentHash,
    epoch,
    socket: listener,
    runtimeIdentity,
  };
}

function writeAttestation(observed) {
  ensureRuntimeRoot();
  const temporary = join(
    CONFIG.runtimeRoot,
    `.attestation-${process.pid}-${randomBytes(16).toString("hex")}`,
  );
  const body = Buffer.from(`${JSON.stringify({
    version: 4,
    purpose: "boby-docker-startup-attestation",
    boot_id: bootId(),
    docker_invocation_id: observed.invocationId,
    published_epoch_id: observed.epoch.invocation_id,
    engine_id: observed.epoch.engine_id,
    docker_root_dir: observed.epoch.docker_root_dir,
    endpoint_sha256: observed.epoch.endpoint_sha256,
    main_pid: observed.mainPid,
    main_start_time: observed.socket.mainStartTime,
    listener_pid: observed.socket.listenerPid,
    listener_start_time: observed.socket.listenerStartTime,
    control_group: observed.controlGroup,
    effective_configuration_sha256: observed.effectiveConfigurationSha256,
    unit_fragment_path: CONFIG.unitFragment,
    unit_fragment_sha256: observed.unitFragmentSha256,
    runtime_identity_sha256: observed.runtimeIdentity.sha256,
    rootlesskit_executable: observed.runtimeIdentity.executable,
    rootlesskit_apparmor: observed.runtimeIdentity.apparmor,
    socket_dev: observed.socket.dev,
    socket_ino: observed.socket.ino,
    socket_kernel_ino: observed.socket.kernelIno,
    client_verified_as: `uid:${CONFIG.appUid}`,
    attested_at: new Date().toISOString(),
  })}\n`);
  const fd = openSync(
    temporary,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
      constants.O_NOFOLLOW | constants.O_CLOEXEC,
    0o644,
  );
  try {
    if (writeSync(fd, body, 0, body.length, null) !== body.length) fail("attestation_write_incomplete");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, ATTESTATION);
  fsyncDirectory(CONFIG.runtimeRoot);
}

function readAttestation() {
  let fd;
  try {
    fd = openSync(
      ATTESTATION,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_CLOEXEC | constants.O_NONBLOCK,
    );
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== CONTROL_UID || stat.gid !== CONTROL_GID ||
        modeOf(stat) !== 0o644 ||
        stat.nlink !== 1 || stat.size <= 0 || stat.size > 8192) fail("attestation_policy_invalid");
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (count <= 0) fail("attestation_read_incomplete");
      offset += count;
    }
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    const value = JSON.parse(raw);
    const canonical = `${JSON.stringify({
      version: value.version,
      purpose: value.purpose,
      boot_id: value.boot_id,
      docker_invocation_id: value.docker_invocation_id,
      published_epoch_id: value.published_epoch_id,
      engine_id: value.engine_id,
      docker_root_dir: value.docker_root_dir,
      endpoint_sha256: value.endpoint_sha256,
      main_pid: value.main_pid,
      main_start_time: value.main_start_time,
      listener_pid: value.listener_pid,
      listener_start_time: value.listener_start_time,
      control_group: value.control_group,
      effective_configuration_sha256: value.effective_configuration_sha256,
      unit_fragment_path: value.unit_fragment_path,
      unit_fragment_sha256: value.unit_fragment_sha256,
      runtime_identity_sha256: value.runtime_identity_sha256,
      rootlesskit_executable: value.rootlesskit_executable,
      rootlesskit_apparmor: value.rootlesskit_apparmor,
      socket_dev: value.socket_dev,
      socket_ino: value.socket_ino,
      socket_kernel_ino: value.socket_kernel_ino,
      client_verified_as: value.client_verified_as,
      attested_at: value.attested_at,
    })}\n`;
    if (Object.keys(value).length !== 24 || raw !== canonical || value.version !== 4 ||
        value.purpose !== "boby-docker-startup-attestation" || !BOOT_ID_RE.test(value.boot_id) ||
        !ID_RE.test(value.docker_invocation_id) ||
        value.published_epoch_id !== value.docker_invocation_id ||
        !ENGINE_ID_RE.test(value.engine_id ?? "") ||
        value.docker_root_dir !== CONFIG.dataRoot ||
        value.endpoint_sha256 !== createHash("sha256")
          .update(`unix://${CONFIG.socketFile}`).digest("hex") ||
        !/^[1-9]\d*$/.test(value.main_pid ?? "") ||
        !/^[1-9]\d*$/.test(value.main_start_time ?? "") ||
        !/^[1-9]\d*$/.test(value.listener_pid ?? "") ||
        !/^[1-9]\d*$/.test(value.listener_start_time ?? "") ||
        !CONTROL_GROUP_RE.test(value.control_group ?? "") ||
        !/^[a-f0-9]{64}$/.test(value.effective_configuration_sha256 ?? "") ||
        value.unit_fragment_path !== CONFIG.unitFragment ||
        !/^[a-f0-9]{64}$/.test(value.unit_fragment_sha256 ?? "") ||
        !/^[a-f0-9]{64}$/.test(value.runtime_identity_sha256 ?? "") ||
        value.rootlesskit_executable !== CONFIG.rootlesskitBin ||
        value.rootlesskit_apparmor !== `${CONFIG.rootlesskitBin} (unconfined)` ||
        !/^\d+$/.test(value.socket_dev) || !/^\d+$/.test(value.socket_ino) ||
        !/^\d+$/.test(value.socket_kernel_ino) ||
        value.client_verified_as !== `uid:${CONFIG.appUid}` ||
        Number.isNaN(Date.parse(value.attested_at))) fail("attestation_schema_invalid");
    return value;
  } catch (error) {
    if (typeof error?.reason === "string") throw error;
    fail("attestation_unreadable");
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function start() {
  if (!TEST_MODE && typeof process.getuid === "function" && process.getuid() !== 0) {
    fail("root_required");
  }
  ensureRuntimeRoot();
  try { unlinkSync(ATTESTATION); } catch (error) {
    if (error?.code !== "ENOENT") fail("attestation_clear_failed");
  }
  const result = systemctl(["start", CONFIG.unit]);
  if (result.status !== 0 || result.signal || result.error) {
    fail("docker_start_failed", commandDiagnostic(result));
  }
  const deadline = Date.now() + CONFIG.readinessTimeoutMs;
  let observed;
  let lastReason = "unavailable";
  let lastDiagnostic;
  while (Date.now() < deadline) {
    try {
      observed = observeReady();
      break;
    } catch (error) {
      lastReason = typeof error?.reason === "string" ? error.reason : "internal_error";
      lastDiagnostic = error?.diagnostic;
      spawnSync("/usr/bin/sleep", ["0.1"], { timeout: 1_000 });
    }
  }
  if (!observed) {
    fail("docker_readiness_timeout", {
      last_reason: lastReason,
      ...(lastDiagnostic === undefined ? {} : { last_diagnostic: lastDiagnostic }),
    });
  }
  writeAttestation(observed);
  return observed.invocationId;
}

function verify() {
  if (!TEST_MODE && typeof process.getuid === "function" && process.getuid() !== 0) {
    fail("root_required");
  }
  const attestation = readAttestation();
  if (attestation.boot_id !== bootId()) fail("attestation_wrong_boot");
  // Une attestation n'est jamais un latch historique : chaque démarrage Boby
  // relit aussi le manager systemd courant, puis l'epoch et la socket.
  const observed = observeReady();
  if (observed.invocationId !== attestation.docker_invocation_id ||
      observed.epoch.invocation_id !== attestation.published_epoch_id ||
      observed.epoch.engine_id !== attestation.engine_id ||
      observed.epoch.docker_root_dir !== attestation.docker_root_dir ||
      observed.epoch.endpoint_sha256 !== attestation.endpoint_sha256 ||
      observed.mainPid !== attestation.main_pid ||
      observed.socket.mainStartTime !== attestation.main_start_time ||
      observed.socket.listenerPid !== attestation.listener_pid ||
      observed.socket.listenerStartTime !== attestation.listener_start_time ||
      observed.controlGroup !== attestation.control_group ||
      observed.effectiveConfigurationSha256 !== attestation.effective_configuration_sha256 ||
      observed.unitFragmentSha256 !== attestation.unit_fragment_sha256 ||
      observed.runtimeIdentity.sha256 !== attestation.runtime_identity_sha256 ||
      observed.runtimeIdentity.executable !== attestation.rootlesskit_executable ||
      observed.runtimeIdentity.apparmor !== attestation.rootlesskit_apparmor ||
      observed.socket.dev !== attestation.socket_dev ||
      observed.socket.ino !== attestation.socket_ino ||
      observed.socket.kernelIno !== attestation.socket_kernel_ino) {
    fail("attestation_runtime_drift");
  }
  return attestation.docker_invocation_id;
}

function verifyLocal() {
  if (!TEST_MODE && typeof process.getuid === "function" && process.getuid() !== CONFIG.appUid) {
    fail("app_uid_required");
  }
  const attestation = readAttestation();
  if (attestation.boot_id !== bootId()) fail("attestation_wrong_boot");
  const epoch = readEpoch();
  const socket = socketIdentity();
  const currentUnitHash = unitFragmentSha256();
  const client = dockerClientInfo(false);
  if (epoch.invocation_id !== attestation.published_epoch_id ||
      epoch.engine_id !== attestation.engine_id ||
      epoch.docker_root_dir !== attestation.docker_root_dir ||
      epoch.endpoint_sha256 !== attestation.endpoint_sha256 ||
      client.engineId !== epoch.engine_id || client.dockerRootDir !== epoch.docker_root_dir ||
      currentUnitHash !== attestation.unit_fragment_sha256 ||
      socket.dev !== attestation.socket_dev || socket.ino !== attestation.socket_ino) {
    fail("attestation_runtime_drift");
  }
  return attestation.docker_invocation_id;
}

try {
  const operation = process.argv[2];
  const result = operation === "start" ? start()
    : operation === "verify" ? verify()
    : operation === "verify-local" ? verifyLocal()
    : fail("arguments_invalid");
  process.stdout.write(`${JSON.stringify({ component: "boby-docker-ready", operation, result })}\n`);
} catch (error) {
  const failure = {
    level: "error",
    component: "boby-docker-ready",
    reason: typeof error?.reason === "string" ? error.reason : "internal_error",
  };
  if (error?.diagnostic !== undefined) failure.diagnostic = error.diagnostic;
  process.stderr.write(`${JSON.stringify(failure)}\n`);
  process.exitCode = 1;
}
