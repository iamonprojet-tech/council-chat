// PR5 — Workspace Sandbox Executor : exécute commandes + apply patch
// dans un container Docker rootless dédié.
//
// Contrat de sécurité (audit Bibi PR5) :
//   - mount UNIQUEMENT le repo_path canonique en /workspace:rw
//   - cwd = /workspace
//   - --network=none (V1)
//   - --cap-drop=ALL + --security-opt=no-new-privileges
//   - --read-only (rootfs immuable) + --tmpfs /tmp
//   - --pids-limit + --memory + --cpus
//   - env minimal (PATH, HOME=/tmp, LANG)
//   - JAMAIS de monter /home, /var/lib/boby, /run/secrets, ~/.claude, etc.
//   - JAMAIS de sudo, JAMAIS de docker rootful
//   - timeout dur (kill container)
//   - stdout/stderr cap (truncate)
//
// Aucune commande arbitraire : seules les clés de l'allowlist
// (commands.ts) sont admises. L'argv réelle est résolue ici via
// WORKSPACE_COMMAND_ARGV — impossible d'injecter des flags.

import { execFile, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { WORKSPACE_IMAGE_NAME, getSandboxStatus } from "./guards.ts";

const execFileP = promisify(execFile);

/** Argv réelle exécutée dans le container, indexée par commandKey. */
export const WORKSPACE_COMMAND_ARGV: Record<string, readonly string[]> = {
  "git.status": ["git", "status", "--short"],
  "git.diff":   ["git", "diff", "--no-color", "--no-ext-diff"],
  "git.log":    ["git", "log", "--oneline", "-20"],
  "npm.test":   ["npm", "test", "--silent"],
  "npm.build":  ["npm", "run", "build", "--silent"],
  "npm.lint":   ["npm", "run", "lint", "--silent"],
};

const MAX_OUTPUT_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const APPLY_TIMEOUT_MS = 60_000;

// Limites ressources container (audit Bibi : éviter qu'une commande
// rogue mange tout le VPS).
const MEMORY_LIMIT = "512m";
const CPUS_LIMIT = "1.0";
const PIDS_LIMIT = "256";

export interface SandboxRunResult {
  ok: boolean;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  durationMs: number;
}

export class SandboxNotReadyError extends Error {
  readonly detail: Record<string, unknown>;
  constructor(reason: string, detail: Record<string, unknown> = {}) {
    super(`workspace sandbox not ready: ${reason}`);
    this.name = "SandboxNotReadyError";
    this.detail = detail;
  }
}

/**
 * True si TOUS les pré-requis sandbox sont remplis (Docker rootless +
 * image + wired). Ne lit pas l'opt-in env — c'est l'affaire de
 * assertWriteAllowed.
 */
export function isWorkspaceSandboxReady(): boolean {
  const s = getSandboxStatus();
  return s.dockerAvailable && s.dockerRootless && s.workspaceImageAvailable && s.realWorkspaceSandboxWired;
}

/** Construit les arguments `docker run` communs à toutes les invocations. */
function buildBaseRunArgs(repoPathCanonical: string, extraEnv: string[] = []): string[] {
  return [
    "run", "--rm",
    "--network=none",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--read-only",
    "--tmpfs=/tmp:rw,nosuid,nodev,size=64m",
    "--tmpfs=/run:rw,nosuid,nodev,size=8m",
    `--pids-limit=${PIDS_LIMIT}`,
    `--memory=${MEMORY_LIMIT}`,
    `--cpus=${CPUS_LIMIT}`,
    "--workdir=/workspace",
    // Mount UNIQUEMENT le repo canonique. Aucun autre bind.
    `--mount=type=bind,source=${repoPathCanonical},target=/workspace`,
    // Env minimal.
    "--env", "HOME=/tmp",
    "--env", "LANG=C.UTF-8",
    "--env", "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    ...extraEnv.flatMap((e) => ["--env", e]),
  ];
}

/**
 * Exécute une commande allowlistée dans le container. L'appelant DOIT
 * avoir passé assertWriteAllowed avant (writeEnabled=true et repo
 * canonique). Si la sandbox n'est plus prête (race), throw.
 */
export interface RunInSandboxInput {
  repoPathCanonical: string;
  commandKey: string;
  timeoutMs?: number;
}

export async function runWorkspaceCommandInSandbox(
  input: RunInSandboxInput,
): Promise<SandboxRunResult> {
  if (!isWorkspaceSandboxReady()) {
    throw new SandboxNotReadyError("isWorkspaceSandboxReady=false", { ...getSandboxStatus() });
  }
  const argv = WORKSPACE_COMMAND_ARGV[input.commandKey];
  if (!argv) {
    throw new Error(`commandKey hors WORKSPACE_COMMAND_ARGV: ${input.commandKey}`);
  }
  const baseArgs = buildBaseRunArgs(input.repoPathCanonical);
  const fullArgs = [...baseArgs, WORKSPACE_IMAGE_NAME, ...argv];
  return await runDocker(fullArgs, input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
}

/**
 * Applique un patch dans le container : git apply --check puis apply +
 * add -A + commit. Le patch est passé via un fichier mount-only-rw qui
 * vit dans un tmp host, monté en /tmp/patch.diff RO du container.
 *
 * AUCUN git op sur le host.
 */
export interface ApplyInSandboxInput {
  repoPathCanonical: string;
  patchText: string;
  /** Auteur du commit (format "Name <email>"). */
  author: string;
  /** Message du commit. */
  message: string;
  timeoutMs?: number;
}

export interface ApplyInSandboxResult {
  ok: boolean;
  commitSha: string | null;
  /** Pour debug : stdout/stderr des étapes (check/apply/add/commit). */
  steps: Array<{ name: string; result: SandboxRunResult }>;
}

export async function applyPatchInSandbox(
  input: ApplyInSandboxInput,
): Promise<ApplyInSandboxResult> {
  if (!isWorkspaceSandboxReady()) {
    throw new SandboxNotReadyError("isWorkspaceSandboxReady=false", { ...getSandboxStatus() });
  }

  // Écrit le patch dans un tmp host (mode 0600), mount RO dans container.
  const tmpDir = mkdtempSync(join(tmpdir(), "boby-patch-sandbox-"));
  const patchPath = join(tmpDir, "proposal.patch");
  writeFileSync(patchPath, input.patchText, { mode: 0o600 });

  const steps: Array<{ name: string; result: SandboxRunResult }> = [];
  const timeoutMs = input.timeoutMs ?? APPLY_TIMEOUT_MS;

  try {
    // 1. git apply --check (dry-run)
    const checkArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      `--mount=type=bind,source=${patchPath},target=/tmp/proposal.patch,readonly`,
      WORKSPACE_IMAGE_NAME,
      "git", "apply", "--check", "/tmp/proposal.patch",
    ];
    const check = await runDocker(checkArgs, timeoutMs);
    steps.push({ name: "git.apply.check", result: check });
    if (!check.ok) {
      return { ok: false, commitSha: null, steps };
    }

    // 2. git apply réel
    const applyArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      `--mount=type=bind,source=${patchPath},target=/tmp/proposal.patch,readonly`,
      WORKSPACE_IMAGE_NAME,
      "git", "apply", "/tmp/proposal.patch",
    ];
    const applyRes = await runDocker(applyArgs, timeoutMs);
    steps.push({ name: "git.apply", result: applyRes });
    if (!applyRes.ok) {
      return { ok: false, commitSha: null, steps };
    }

    // 3. git add -A
    const addArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      WORKSPACE_IMAGE_NAME,
      "git", "add", "-A",
    ];
    const addRes = await runDocker(addArgs, timeoutMs);
    steps.push({ name: "git.add", result: addRes });
    if (!addRes.ok) {
      return { ok: false, commitSha: null, steps };
    }

    // 4. git commit (auteur + message contrôlés). On force aussi user.email
    // local au repo pour éviter d'avoir besoin d'une config globale.
    const commitArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      "--env", `GIT_AUTHOR_NAME=${input.author.split("<")[0].trim() || "boby"}`,
      "--env", `GIT_AUTHOR_EMAIL=${extractEmail(input.author)}`,
      "--env", `GIT_COMMITTER_NAME=boby`,
      "--env", `GIT_COMMITTER_EMAIL=boby@local`,
      WORKSPACE_IMAGE_NAME,
      "git", "commit", "-q", "-m", input.message,
    ];
    const commitRes = await runDocker(commitArgs, timeoutMs);
    steps.push({ name: "git.commit", result: commitRes });
    if (!commitRes.ok) {
      return { ok: false, commitSha: null, steps };
    }

    // 5. git rev-parse HEAD pour récupérer le sha
    const revArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      WORKSPACE_IMAGE_NAME,
      "git", "rev-parse", "HEAD",
    ];
    const revRes = await runDocker(revArgs, timeoutMs);
    steps.push({ name: "git.rev_parse_head", result: revRes });
    if (!revRes.ok) {
      return { ok: false, commitSha: null, steps };
    }
    const commitSha = revRes.stdout.trim();
    return { ok: true, commitSha, steps };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function extractEmail(author: string): string {
  const m = /<([^>]+)>/.exec(author);
  if (m) return m[1];
  // Format "agent-id" sans email → on fabrique un email pseudo local.
  return `${author.replace(/[^a-zA-Z0-9._-]/g, "_")}@boby.local`;
}

/**
 * Spawn `docker` avec args complets. Capture stdout/stderr avec cap,
 * timeout dur (kill SIGTERM puis SIGKILL après 2s).
 */
function runDocker(args: string[], timeoutMs: number): Promise<SandboxRunResult> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn("docker", args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        // PATH minimal pour atteindre /home/ubuntu/bin/docker côté boby.service.
        PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/home/ubuntu/bin",
        HOME: process.env.HOME ?? "/home/ubuntu",
        // DOCKER_HOST hérité pour pointer vers la socket rootless.
        ...(process.env.DOCKER_HOST ? { DOCKER_HOST: process.env.DOCKER_HOST } : {}),
        XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? "",
      },
    });

    let stdoutBuf = "";
    let stderrBuf = "";
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    let killTimer: NodeJS.Timeout | null = null;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 2_000);
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdoutBuf.length >= MAX_OUTPUT_BYTES) {
        stdoutTruncated = true;
        return;
      }
      const room = MAX_OUTPUT_BYTES - stdoutBuf.length;
      stdoutBuf += chunk.toString("utf8", 0, Math.min(chunk.length, room));
      if (chunk.length > room) stdoutTruncated = true;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrBuf.length >= MAX_OUTPUT_BYTES) {
        stderrTruncated = true;
        return;
      }
      const room = MAX_OUTPUT_BYTES - stderrBuf.length;
      stderrBuf += chunk.toString("utf8", 0, Math.min(chunk.length, room));
      if (chunk.length > room) stderrTruncated = true;
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      const durationMs = Date.now() - t0;
      resolve({
        ok: code === 0 && !timedOut,
        exitCode: typeof code === "number" ? code : null,
        signal,
        timedOut,
        stdout: stdoutBuf,
        stderr: stderrBuf,
        stdoutTruncated,
        stderrTruncated,
        durationMs,
      });
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({
        ok: false,
        exitCode: null,
        signal: null,
        timedOut: false,
        stdout: stdoutBuf,
        stderr: `docker spawn error: ${err.message}`,
        stdoutTruncated,
        stderrTruncated,
        durationMs: Date.now() - t0,
      });
    });
  });
}

// Exports pour tests.
export const _internals = { runDocker, buildBaseRunArgs, extractEmail };
// Re-export du spawn standard pour mocker en tests (DI module-level si besoin).
export { execFileP as _execFileP };
