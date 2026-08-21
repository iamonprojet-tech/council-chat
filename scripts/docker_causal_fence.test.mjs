#!/usr/bin/env node

import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  readlinkSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SCRIPT), "..");
const DOCKER = "/home/ubuntu/bin/docker";
const DOCKERD_ROOTLESS = "/home/ubuntu/bin/dockerd-rootless.sh";
const SHARED_HOST = "unix:///run/user/1000/docker.sock";
const SAFE_PATH = "/home/ubuntu/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

function fail(message) { throw new Error(message); }

function sync(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8", timeout: options.timeout ?? 60_000, env: options.env,
  });
  if (result.status !== 0 || result.signal || result.error) {
    fail(`${command} ${args.join(" ")} (${result.signal || result.error?.message || result.status}): ${(result.stderr || result.stdout || "").trim()}`);
  }
  return (result.stdout || "").trim();
}

function dockerEnv(host) {
  return { PATH: SAFE_PATH, HOME: "/home/ubuntu", XDG_RUNTIME_DIR: "/run/user/1000", DOCKER_HOST: host };
}

function docker(host, args, timeout = 60_000) {
  return sync(DOCKER, args, { env: dockerEnv(host), timeout });
}

function userSystemdEnv() {
  return {
    PATH: SAFE_PATH,
    HOME: "/home/ubuntu",
    XDG_RUNTIME_DIR: "/run/user/1000",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
  };
}

function systemctl(args) {
  return sync("systemctl", ["--user", ...args], {
    env: userSystemdEnv(), timeout: 60_000,
  });
}

function systemctlValue(unit, property) {
  return systemctl(["show", unit, `--property=${property}`, "--value"]);
}

async function waitFor(predicate, description, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) { lastError = error; }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  fail(`${description} non observé${lastError ? `: ${lastError.message}` : ""}`);
}

function sharedSnapshot() {
  const ids = docker(SHARED_HOST, ["ps", "-q", "--no-trunc"]).split(/\s+/).filter(Boolean).sort();
  const pids = ids.map((id) => docker(SHARED_HOST, ["inspect", "--format", "{{.State.Pid}}", id]));
  const userEnv = {
    PATH: SAFE_PATH, HOME: "/home/ubuntu", XDG_RUNTIME_DIR: "/run/user/1000",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
  };
  const unit = sync("systemctl", ["--user", "show", "docker.service", "--property=InvocationID,MainPID", "--value"], { env: userEnv });
  return {
    engine: docker(SHARED_HOST, ["info", "--format", "{{.ID}}"]),
    containers: ids, container_pids: pids, unit: unit.split(/\s+/).filter(Boolean),
  };
}

function startProxy(realSocket, proxySocket, armFile, acceptedFile, traceFile) {
  rmSync(proxySocket, { force: true });
  const server = net.createServer((client) => {
    const upstream = net.createConnection(realSocket);
    let requestPrefix = Buffer.alloc(0);
    let target = false;
    let responsePrefix = Buffer.alloc(0);
    let withheld = false;
    let traced = false;
    client.on("data", (chunk) => {
      if (requestPrefix.length < 16_384) {
        requestPrefix = Buffer.concat([requestPrefix, chunk]).subarray(0, 16_384);
        const requestText = requestPrefix.toString("latin1");
        const line = requestText.split("\r\n", 1)[0] || "";
        target ||= existsSync(armFile) &&
          /POST \/(?:v[0-9.]+\/)?containers\/create(?:\?| )/.test(requestText);
        if (!traced && requestPrefix.includes(Buffer.from("\r\n"))) {
          traced = true;
          appendFileSync(traceFile, `${existsSync(armFile) ? "armed" : "disarmed"} ${line}\n`, { mode: 0o600 });
        }
      }
      upstream.write(chunk);
    });
    upstream.on("data", (chunk) => {
      if (!target && !withheld) {
        client.write(chunk);
        return;
      }
      withheld = true;
      if (responsePrefix.length < 16_384) responsePrefix = Buffer.concat([responsePrefix, chunk]).subarray(0, 16_384);
      if (/^HTTP\/1\.[01] 201\b/.test(responsePrefix.toString("latin1")) && !existsSync(acceptedFile)) {
        writeFileSync(acceptedFile, "daemon accepted create; response withheld\n", { mode: 0o600 });
      }
    });
    const close = () => { client.destroy(); upstream.destroy(); };
    client.on("error", close);
    upstream.on("error", close);
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
  });
  server.listen(proxySocket, () => chmodSync(proxySocket, 0o600));
  const stop = () => server.close(() => process.exit(0));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

function cgroupPids(controlGroup) {
  const root = join("/sys/fs/cgroup", controlGroup);
  if (!existsSync(root)) return [];
  const out = new Set();
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.name === "cgroup.procs") {
        for (const pid of readFileSync(path, "utf8").split(/\s+/).filter(Boolean)) out.add(pid);
      }
    }
  }
  return [...out].sort((a, b) => Number(a) - Number(b));
}

function removeCanaryRoot(root) {
  if (!root.startsWith(join(tmpdir(), "boby-docker-causal-"))) fail("refus cleanup hors racine canary");
  const relax = (path) => {
    const info = lstatSync(path);
    if (info.isDirectory() && !info.isSymbolicLink()) {
      try { chmodSync(path, 0o700); }
      catch (error) {
        if (error?.code !== "EPERM") throw error;
      }
      for (const entry of readdirSync(path)) relax(join(path, entry));
    }
  };
  if (existsSync(root)) relax(root);
  rmSync(root, { recursive: true, force: true });
}

function unitLaunchArgs(unit, paths) {
  return [
    "--user", `--unit=${unit}`, "--collect", "--service-type=notify",
    `--property=Slice=${paths.sliceUnit}`,
    "--property=KillMode=control-group", "--property=SendSIGKILL=yes",
    "--property=FinalKillSignal=SIGKILL", "--property=TimeoutStopSec=20s",
    "--property=Delegate=yes", "--property=NotifyAccess=all",
    "--setenv=HOME=/home/ubuntu", "--setenv=XDG_RUNTIME_DIR=/run/user/1000",
    "--setenv=DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus",
    `--setenv=PATH=${SAFE_PATH}`,
    `--setenv=DOCKERD_ROOTLESS_ROOTLESSKIT_STATE_DIR=${paths.rootlesskit}`,
    DOCKERD_ROOTLESS,
    `--host=unix://${paths.realSocket}`, `--data-root=${paths.dataRoot}`,
    `--exec-root=${paths.execRoot}`, `--pidfile=${paths.pidFile}`,
    `--cgroup-parent=${paths.sliceUnit}`,
    "--bridge=none", "--iptables=false", "--ip6tables=false", "--ip-masq=false", "--live-restore=false",
  ];
}

async function startDaemon(unit, paths) {
  const show = spawnSync("systemctl", ["--user", "show", unit, "--property=LoadState", "--value"], {
    encoding: "utf8", env: userSystemdEnv(),
  });
  const loadState = show.stdout?.trim();
  if (loadState && loadState !== "not-found") {
    spawnSync("systemctl", ["--user", "reset-failed", unit], { env: userSystemdEnv() });
    systemctl(["start", unit]);
  } else {
    sync("systemd-run", unitLaunchArgs(unit, paths), { env: userSystemdEnv(), timeout: 90_000 });
  }
  await waitFor(() => {
    try { return docker(`unix://${paths.proxySocket}`, ["info", "--format", "{{.ID}}"], 5_000); }
    catch { return false; }
  }, "daemon Docker dédié READY", 60_000);
}

function publishEpoch(paths, invocationId) {
  const env = {
    ...dockerEnv(`unix://${paths.proxySocket}`), INVOCATION_ID: invocationId,
    BOBY_DOCKER_SOCKET_PATH: paths.proxySocket, BOBY_DOCKER_DATA_ROOT: paths.dataRoot,
    BOBY_DOCKER_EPOCH_FILE: paths.epochFile, BOBY_DOCKER_BIN: DOCKER,
  };
  sync(process.execPath, [join(ROOT, "deploy/sandbox/publish-docker-epoch.mjs")], { env, timeout: 30_000 });
  return JSON.parse(readFileSync(paths.epochFile, "utf8"));
}

function lifecycleEnv(paths) {
  return {
    PATH: SAFE_PATH, HOME: "/home/ubuntu", XDG_RUNTIME_DIR: "/run/user/1000",
    DOCKER_HOST: `unix://${paths.proxySocket}`, BOBY_DOCKER_REQUIRE_DEDICATED: "1",
    BOBY_DOCKER_SOCKET_PATH: paths.proxySocket, BOBY_DOCKER_DATA_ROOT: paths.dataRoot,
    BOBY_DOCKER_EPOCH_FILE: paths.epochFile,
  };
}

function installLifecycleEnv(paths) {
  const env = lifecycleEnv(paths);
  process.env.PATH = env.PATH;
  process.env.XDG_RUNTIME_DIR = env.XDG_RUNTIME_DIR;
  process.env.DOCKER_HOST = env.DOCKER_HOST;
  process.env.BOBY_DOCKER_REQUIRE_DEDICATED = env.BOBY_DOCKER_REQUIRE_DEDICATED;
  process.env.BOBY_DOCKER_SOCKET_PATH = env.BOBY_DOCKER_SOCKET_PATH;
  process.env.BOBY_DOCKER_DATA_ROOT = env.BOBY_DOCKER_DATA_ROOT;
  process.env.BOBY_DOCKER_EPOCH_FILE = env.BOBY_DOCKER_EPOCH_FILE;
}

async function importRuntime() {
  return import(pathToFileURL(join(ROOT, "src/server/jobs/sandbox_lifecycle.ts")).href);
}

async function reconcileMode(configPath) {
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  installLifecycleEnv(config.paths);
  const runtime = await importRuntime();
  const report = await runtime.initializeSandboxLifecycleRuntime({
    dockerBin: DOCKER, journalRoot: config.paths.journalRoot,
    keyRoot: config.paths.keyRoot, resultRoot: config.paths.resultRoot, sleep: () => {},
  });
  if (!report.clean) fail(`réconciliation refusée: ${report.reason}`);
  await runtime.releaseSandboxLifecycleRuntimeLock();
  process.stdout.write(`${JSON.stringify({ reconciled: true })}\n`);
}

async function normalMode(configPath) {
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  installLifecycleEnv(config.paths);
  const runtime = await importRuntime();
  const report = await runtime.initializeSandboxLifecycleRuntime({
    dockerBin: DOCKER, journalRoot: config.paths.journalRoot,
    keyRoot: config.paths.keyRoot, resultRoot: config.paths.resultRoot, sleep: () => {},
  });
  if (!report.clean) fail(`epoch neuf indisponible: ${report.reason}`);
  const lease = runtime.acquireSandboxLifecycleLease(undefined, {
    journalRoot: config.paths.journalRoot, keyRoot: config.paths.keyRoot,
    resultRoot: config.paths.resultRoot, worktreePath: config.paths.worktree,
  });
  try {
    const raw = (args) => {
      const result = spawnSync(DOCKER, args, { encoding: "utf8", timeout: 15_000, env: dockerEnv(`unix://${config.paths.proxySocket}`) });
      return { status: result.status, signal: result.signal, error: result.error, stdout: result.stdout, stderr: result.stderr };
    };
    lease.bindDaemon(raw);
    const created = lease.runDockerCommand([
      "create", "--name", `boby-sbox-${lease.runId}`, "--network=none",
      "--label", "boby.sandbox.managed=1", "--label", lease.runLabel,
      "--label", `boby.sandbox.owner=${lease.ownerId}`, "--label", "boby.sandbox.kind=cage",
      "busybox:latest", "true",
    ], raw);
    if (created.status !== 0 || created.transportUnknown) fail("create normal non prouvé sur nouvel epoch");
    runtime.strictCleanupSandboxRun(lease.runId, lease.ownerId, (args) => lease.runDockerCommand(args, raw), () => {});
    lease.markClean();
  } finally {
    lease.release();
    await runtime.releaseSandboxLifecycleRuntimeLock();
  }
  process.stdout.write(`${JSON.stringify({ normal_create: true })}\n`);
}

async function main() {
  const sharedBefore = sharedSnapshot();
  const root = mkdtempSync(join(tmpdir(), "boby-docker-causal-"));
  if (!root.startsWith(join(tmpdir(), "boby-docker-causal-"))) fail("racine canary inattendue");
  const runtimeRoot = join(root, "boby-docker", "runtime");
  const paths = {
    root, runtimeRoot, realSocket: join(runtimeRoot, "daemon.sock"),
    proxySocket: join(runtimeRoot, "docker.sock"), epochFile: join(runtimeRoot, "epoch.ready"),
    rootlesskit: join(runtimeRoot, "rootlesskit"), execRoot: join(runtimeRoot, "exec"),
    pidFile: join(runtimeRoot, "dockerd.pid"), dataRoot: join(root, "data"),
    journalRoot: join(root, "sandbox-runtime"), keyRoot: join(root, "sandbox-gw-tmp"),
    resultRoot: join(root, "sandbox-results"), worktree: join(root, "worktree"),
    armFile: join(root, "arm-create"), acceptedFile: join(root, "accepted-create"),
    traceFile: join(root, "proxy-create.trace"),
    sliceUnit: `boby-docker-canary-${process.pid}.slice`,
  };
  for (const path of [runtimeRoot, paths.dataRoot, paths.worktree]) mkdirSync(path, { recursive: true, mode: 0o700 });
  const unit = `boby-docker-canary-${process.pid}-${randomBytes(3).toString("hex")}.service`;
  const proxy = spawn(process.execPath, [
    SCRIPT, "--proxy", paths.realSocket, paths.proxySocket,
    paths.armFile, paths.acceptedFile, paths.traceFile,
  ], {
    stdio: ["ignore", "pipe", "pipe"], env: { PATH: SAFE_PATH, HOME: "/home/ubuntu" },
  });
  let success = false;
  try {
    await waitFor(() => existsSync(paths.proxySocket), "socket proxy");
    await startDaemon(unit, paths);
    const oldInvocation = systemctlValue(unit, "InvocationID");
    const oldEpoch = publishEpoch(paths, oldInvocation);
    statSync(paths.realSocket);
    const imageTar = join(root, "busybox.tar");
    docker(SHARED_HOST, ["image", "save", "--output", imageTar, "busybox:latest"], 120_000);
    docker(`unix://${paths.proxySocket}`, ["image", "load", "--input", imageTar], 120_000);
    const healthName = `boby-fence-health-${process.pid}`;
    docker(`unix://${paths.proxySocket}`, ["run", "-d", "--network=none", "--name", healthName, "busybox:latest", "sleep", "300"]);
    const oldControlGroup = systemctlValue(paths.sliceUnit, "ControlGroup");
    const oldPids = cgroupPids(oldControlGroup);
    if (oldPids.length < 3) fail("cgroup daemon dédié sans descendants attendus");
    const oldPidNamespaces = oldPids.map((pid) => {
      try { return readlinkSync(`/proc/${pid}/ns/pid`); } catch { return null; }
    }).filter(Boolean);

    installLifecycleEnv(paths);
    const runtime = await importRuntime();
    const taints = [];
    runtime.setSandboxLifecycleTaintHandler((event) => taints.push(event));
    const boot = await runtime.initializeSandboxLifecycleRuntime({
      dockerBin: DOCKER, journalRoot: paths.journalRoot,
      keyRoot: paths.keyRoot, resultRoot: paths.resultRoot, sleep: () => {},
    });
    if (!boot.clean) fail(`boot lifecycle canary: ${boot.reason}`);
    const lease = runtime.acquireSandboxLifecycleLease(undefined, {
      journalRoot: paths.journalRoot, keyRoot: paths.keyRoot,
      resultRoot: paths.resultRoot, worktreePath: paths.worktree,
    });
    const raw = (args) => {
      const result = spawnSync(DOCKER, args, { encoding: "utf8", timeout: 15_000, env: dockerEnv(`unix://${paths.proxySocket}`) });
      return { status: result.status, signal: result.signal, error: result.error, stdout: result.stdout, stderr: result.stderr };
    };
    lease.bindDaemon(raw);
    writeFileSync(paths.armFile, "armed\n", { mode: 0o600 });
    const createArgs = [
      "create", "--name", `boby-sbox-${lease.runId}`, "--network=none",
      "--label", "boby.sandbox.managed=1", "--label", lease.runLabel,
      "--label", `boby.sandbox.owner=${lease.ownerId}`, "--label", "boby.sandbox.kind=cage",
      "busybox:latest", "sleep", "300",
    ];
    const ambiguous = await lease.runDockerCommandAsync(createArgs, () => new Promise((resolvePromise) => {
      const child = spawn(DOCKER, createArgs, { stdio: ["ignore", "pipe", "pipe"], env: dockerEnv(`unix://${paths.proxySocket}`) });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      waitFor(() => existsSync(paths.acceptedFile), "POST /containers/create accepté", 20_000)
        .then(() => child.kill("SIGKILL"))
        .catch(() => child.kill("SIGKILL"));
      child.on("error", (error) => resolvePromise({ status: null, signal: null, error, stdout, stderr }));
      child.on("exit", (status, signal) => resolvePromise({ status, signal, stdout, stderr }));
    }));
    if (!existsSync(paths.acceptedFile) || ambiguous.transportUnknownKind !== "docker-client-signal" ||
        ambiguous.signal !== "SIGKILL" || taints.length !== 1 || !lease.signal.aborted) {
      fail(`sortie create non classée causalement: ${JSON.stringify(ambiguous)}`);
    }
    rmSync(paths.armFile, { force: true });
    let postTaintCalls = 0;
    const blocked = lease.runDockerCommand(["rm", "-f", "forbidden"], () => {
      postTaintCalls += 1;
      return { status: 0, stdout: "", stderr: "" };
    });
    if (!blocked.transportUnknown || postTaintCalls !== 0) fail("mutation Docker permise après taint locale");
    let cleanRejected = false;
    try { lease.markClean(); } catch { cleanRejected = true; }
    if (!cleanRejected) fail("markClean permis après issue ambiguë");
    let admissionRejected = false;
    try { runtime.acquireSandboxLifecycleLease(); } catch { admissionRejected = true; }
    if (!admissionRejected) fail("nouvelle admission permise après taint");
    const journal = join(paths.journalRoot, `${lease.runId}.json`);
    if (!existsSync(journal)) fail("journal absent après SIGKILL");
    lease.release();
    await runtime.releaseSandboxLifecycleRuntimeLock();
    await waitFor(() => docker(`unix://${paths.realSocket}`, ["ps", "-aq", "--filter", `label=boby.sandbox.run=${lease.runId}`]), "création tardive réelle");

    systemctl(["kill", "--kill-whom=main", "--signal=SIGKILL", unit]);
    try { systemctl(["stop", unit]); } catch { /* unit déjà tombée */ }
    try { systemctl(["kill", "--kill-whom=all", "--signal=SIGKILL", paths.sliceUnit]); } catch { /* déjà vide */ }
    await waitFor(() => oldPids.every((pid) => !existsSync(`/proc/${pid}`)), "extinction ancien cgroup/PID namespace", 30_000);
    const cgroupPath = join("/sys/fs/cgroup", oldControlGroup);
    if (existsSync(cgroupPath) && !/^populated 0$/m.test(readFileSync(join(cgroupPath, "cgroup.events"), "utf8"))) fail("ancien cgroup encore peuplé");
    let staleSocketRejected = false;
    try { docker(`unix://${paths.realSocket}`, ["info"], 3_000); }
    catch { staleSocketRejected = true; }
    if (!staleSocketRejected) fail("ancienne socket accepte encore des requêtes après fence");
    rmSync(paths.realSocket, { force: true });
    if (existsSync(paths.realSocket)) fail("ancienne socket daemon non supprimée après fence");

    await startDaemon(unit, paths);
    const newInvocation = systemctlValue(unit, "InvocationID");
    if (newInvocation === oldInvocation || !/^[a-f0-9]{32}$/.test(newInvocation)) fail("InvocationID non renouvelé");
    const newEpoch = publishEpoch(paths, newInvocation);
    if (newEpoch.invocation_id === oldEpoch.invocation_id || !existsSync(paths.realSocket)) fail("epoch/socket du daemon non renouvelé");

    const configPath = join(root, "gate-config.json");
    writeFileSync(configPath, `${JSON.stringify({ paths })}\n`, { mode: 0o600 });
    sync(process.execPath, ["--experimental-strip-types", SCRIPT, "--reconcile", configPath], {
      env: { PATH: SAFE_PATH, HOME: "/home/ubuntu" }, timeout: 60_000,
    });
    if (existsSync(journal) || docker(`unix://${paths.proxySocket}`, ["ps", "-aq", "--filter", `label=boby.sandbox.run=${lease.runId}`])) {
      fail("journal/ressource ancien epoch après réconciliation");
    }
    docker(`unix://${paths.proxySocket}`, ["rm", "-f", healthName]);
    sync(process.execPath, ["--experimental-strip-types", SCRIPT, "--normal", configPath], {
      env: { PATH: SAFE_PATH, HOME: "/home/ubuntu" }, timeout: 60_000,
    });
    const sharedAfter = sharedSnapshot();
    if (JSON.stringify(sharedAfter) !== JSON.stringify(sharedBefore)) fail("daemon/conteneurs partagés modifiés");
    success = true;
    process.stdout.write(`${JSON.stringify({
      verdict: "P0_DOCKER_CAUSAL_FENCE_PASS", unit,
      old_invocation_id: oldInvocation, new_invocation_id: newInvocation,
      engine_id: newEpoch.engine_id, accepted_create_sigkill: true,
      journal_preserved_before_reset: true, old_cgroup_pid_count: oldPids.length,
      old_pid_namespaces: [...new Set(oldPidNamespaces)], shared_unchanged: true,
    }, null, 2)}\n`);
  } finally {
    try { systemctl(["stop", unit]); } catch { /* canary seulement */ }
    try { systemctl(["kill", "--kill-whom=all", "--signal=SIGKILL", paths.sliceUnit]); } catch { /* canary seulement */ }
    try { systemctl(["stop", paths.sliceUnit]); } catch { /* canary seulement */ }
    proxy.kill("SIGTERM");
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
    if (success) removeCanaryRoot(root);
    else process.stderr.write(`docker causal gate: artefacts conservés dans ${root}\n`);
  }
}

const [mode, ...args] = process.argv.slice(2);
if (mode === "--proxy") startProxy(...args);
else if (mode === "--reconcile") await reconcileMode(args[0]);
else if (mode === "--normal") await normalMode(args[0]);
else await main();
