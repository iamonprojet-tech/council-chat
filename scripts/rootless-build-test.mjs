#!/usr/bin/env node
// Lance un daemon Docker rootless dédié aux builds/tests, puis exécute une
// commande enfant avec son seul endpoint éphémère. Aucun socket Boby n'est
// réutilisé et la suppression est exécutée sur sortie normale ou signal.
import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const SAFE_ENV = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TZ", "TERM"];
const DEFAULT_TIMEOUT_MS = 20_000;

export function createIsolatedPaths(uid = process.getuid?.() ?? 0, nonce = randomBytes(16).toString("hex")) {
  if (!Number.isInteger(uid) || uid < 1) throw new Error("rootless-build: uid utilisateur invalide");
  if (!/^[a-f0-9]{32}$/.test(nonce)) throw new Error("rootless-build: nonce invalide");
  const runtime = `/run/user/${uid}/boby-build-test/${nonce}`;
  return {
    nonce, runtime, data: join(runtime, "data"), exec: join(runtime, "exec"),
    rootlesskit: join(runtime, "rootlesskit"), pidfile: join(runtime, "docker.pid"), logs: join(runtime, "logs"),
    artifacts: join(runtime, "artifacts"), socket: join(runtime, "docker.sock"),
  };
}

export function assertAllowedHost(host, uid = process.getuid?.() ?? 0) {
  const prefix = `unix:///run/user/${uid}/boby-build-test/`;
  if (typeof host !== "string" || !host.startsWith(prefix) || !host.endsWith("/docker.sock")) {
    throw new Error("rootless-build: endpoint Docker non autorisé");
  }
  return host;
}

function requiredBinary(name) {
  const r = spawnSync("which", [name], { encoding: "utf8" });
  if (r.status !== 0 || !r.stdout.trim()) throw new Error(`rootless-build: prérequis absent (${name})`);
  return r.stdout.trim();
}

export function buildChildEnv(source, host) {
  assertAllowedHost(host);
  const env = {};
  for (const key of SAFE_ENV) if (typeof source?.[key] === "string") env[key] = source[key];
  env.BOBY_BUILD_DOCKER_HOST = host;
  delete env.DOCKER_HOST;
  return env;
}

export function buildDaemonPath(currentPath = "") {
  const parts = currentPath.split(":").filter(Boolean);
  for (const required of ["/usr/local/sbin", "/usr/sbin", "/sbin"]) {
    if (!parts.includes(required)) parts.push(required);
  }
  return parts.join(":");
}

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function waitForSocket(socket, timeoutMs, dockerBin, host) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(socket)) {
      const probe = spawnSync(dockerBin, ["-H", host, "info"], { stdio: "ignore", timeout: 1000 });
      if (probe.status === 0) return;
    }
    await pause(100);
  }
  throw new Error("rootless-build: daemon non prêt avant le délai");
}

function processExited(child) {
  return !child || child.exitCode !== null || child.signalCode !== null;
}

function signalTree(child, signal) {
  if (!child?.pid || processExited(child)) return;
  try { process.kill(-child.pid, signal); }
  catch { try { child.kill(signal); } catch {} }
}

function waitForExit(child, timeoutMs) {
  if (processExited(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (exited) => {
      clearTimeout(timer);
      child.removeListener("exit", onExit);
      resolve(exited);
    };
    const onExit = () => done(true);
    const timer = setTimeout(() => done(false), timeoutMs);
    child.once("exit", onExit);
    // Le processus peut sortir entre le premier contrôle et l'abonnement.
    if (processExited(child)) done(true);
  });
}

async function terminateTree(child, graceMs = 2_000) {
  if (processExited(child)) return;
  signalTree(child, "SIGTERM");
  if (await waitForExit(child, graceMs)) return;
  signalTree(child, "SIGKILL");
  await waitForExit(child, graceMs);
}

function makeDirectoriesRemovable(root) {
  if (!existsSync(root)) return;
  try { chmodSync(root, 0o700); } catch {}
  let entries = [];
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.isDirectory()) makeDirectoriesRemovable(join(root, entry.name));
  }
}

function removeTrees(roots, rootlesskitBin) {
  const existing = roots.filter((root) => existsSync(root));
  if (existing.length === 0) return;
  const removed = spawnSync(rootlesskitBin, ["--net=host", "/bin/rm", "-rf", "--", ...existing], {
    stdio: "ignore",
    timeout: 10_000,
  });
  if (removed.status === 0 && existing.every((root) => !existsSync(root))) return;
  // Secours pour les fixtures et les chemins qui ne contiennent aucun UID remappé.
  for (const root of existing) {
    makeDirectoriesRemovable(root);
    rmSync(root, { recursive: true, force: true });
  }
}

export async function runRootlessBuildTest(command, options = {}) {
  if (!Array.isArray(command) || command.length === 0) throw new Error("rootless-build: commande requise");
  const uid = process.getuid?.() ?? 0;
  const paths = createIsolatedPaths(uid, options.nonce);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const rootless = options.rootlessBin ?? requiredBinary("dockerd-rootless.sh");
  const rootlesskit = options.rootlesskitBin ?? requiredBinary("rootlesskit");
  requiredBinary("slirp4netns"); requiredBinary("fuse-overlayfs");
  requiredBinary("newuidmap"); requiredBinary("newgidmap");
  const docker = options.dockerBin ?? requiredBinary("docker");
  mkdirSync(dirname(paths.runtime), { recursive: true, mode: 0o700 });
  for (const dir of [paths.runtime, paths.data, paths.exec, paths.rootlesskit, paths.logs, paths.artifacts]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const host = `unix://${paths.socket}`;
  assertAllowedHost(host, uid);
  const daemonEnv = { PATH: buildDaemonPath(process.env.PATH ?? "/usr/bin:/bin"), HOME: process.env.HOME ?? tmpdir(), XDG_RUNTIME_DIR: `/run/user/${uid}`, DOCKERD_ROOTLESS_ROOTLESSKIT_STATE_DIR: paths.rootlesskit };
  const daemonArgs = ["--experimental=false", "--host", host, "--data-root", paths.data, "--exec-root", paths.exec, "--pidfile", paths.pidfile];
  let daemon;
  let child;
  const logFds = [];
  let cleanupPromise;
  const cleanup = () => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      await terminateTree(child);
      await terminateTree(daemon);
      for (const fd of logFds.splice(0)) { try { closeSync(fd); } catch {} }
      removeTrees([paths.socket, paths.pidfile, paths.data, paths.exec, paths.rootlesskit], rootlesskit);
    })();
    return cleanupPromise;
  };
  const onSignal = async (exitCode) => {
    await cleanup();
    process.exit(exitCode);
  };
  const onSigint = () => void onSignal(130);
  const onSigterm = () => void onSignal(143);
  process.once("SIGINT", onSigint); process.once("SIGTERM", onSigterm);
  try {
    const stdoutFd = openSync(join(paths.logs, "daemon.stdout"), "a", 0o600);
    const stderrFd = openSync(join(paths.logs, "daemon.stderr"), "a", 0o600);
    logFds.push(stdoutFd, stderrFd);
    daemon = spawn(rootless, daemonArgs, { env: daemonEnv, stdio: ["ignore", stdoutFd, stderrFd], detached: true });
    await waitForSocket(paths.socket, timeoutMs, docker, host);
    child = spawn(command[0], command.slice(1), { env: buildChildEnv(process.env, host), stdio: "inherit", detached: true });
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (c, s) => resolve(s ? 128 : (c ?? 1)));
    });
    return code;
  } finally {
    process.removeListener("SIGINT", onSigint); process.removeListener("SIGTERM", onSigterm);
    await cleanup();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  if (args[0] !== "--") { console.error("usage: rootless-build-test.mjs -- <commande> [args…]"); process.exit(2); }
  runRootlessBuildTest(args.slice(1)).then((code) => process.exit(code)).catch((error) => { console.error(error.message); process.exit(1); });
}
