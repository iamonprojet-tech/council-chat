// P1.1 - Dedicated local git.commit adapter.
//
// This is intentionally not a generic shell adapter: the only exposed tool is
// git.commit, and the argv is built from a strict allowlist.

import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, parse, relative, resolve } from "node:path";
import { GIT_HARDENED_ENV, GIT_HARDENING_ARGS } from "../../../projects/workspace.ts";
import type { McpServerId, ToolAdapter, ToolCallResult, ToolSpec } from "../types.ts";

export const LOCAL_TOOL_TIMEOUT_MS = 60_000;
export const LOCAL_TOOL_OUTPUT_CAP_BYTES = 256 * 1024;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const GIT_COMMIT_ARGS = new Set(["cwd", "message", "files"]);
const STARTUP_HOME = realpathSync(homedir());
const FORBIDDEN_BROAD_ROOTS = new Set([
  parse(STARTUP_HOME).root,
  dirname(STARTUP_HOME),
  STARTUP_HOME,
]);

export interface LocalCommandResult {
  ok: boolean;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  error?: string;
}

export function rejectUnknownArgs(args: Record<string, unknown>, allowed: ReadonlySet<string>): string | null {
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) return `unknown arg "${key}"`;
  }
  return null;
}

export function requireString(args: Record<string, unknown>, key: string): string | { error: string } {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) {
    return { error: `${key} must be a non-empty string` };
  }
  return value;
}

export function rejectControlChars(label: string, value: string): string | null {
  return CONTROL_CHARS.test(value) ? `${label} contains control characters` : null;
}

export function minimalEnv(includeGhToken = false): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  if (process.env.PATH !== undefined) env.PATH = process.env.PATH;
  if (process.env.HOME !== undefined) env.HOME = process.env.HOME;
  if (includeGhToken && process.env.GH_TOKEN !== undefined) env.GH_TOKEN = process.env.GH_TOKEN;
  return env;
}

/** Git durci (pas de fsmonitor, de hooks ni de filtres du dépôt : la cage peut les modifier), avec l'identité git de l'utilisateur. */
function hardenedGitEnv(): NodeJS.ProcessEnv {
  const home = process.env.HOME;
  return {
    ...GIT_HARDENED_ENV,
    ...(process.env.PATH !== undefined ? { PATH: process.env.PATH } : {}),
    ...(home ? { HOME: home, GIT_CONFIG_GLOBAL: resolve(home, ".gitconfig") } : {}),
  };
}

export function resolveAllowedCwd(rawCwd: unknown): string | { error: string } {
  if (typeof rawCwd !== "string" || rawCwd.length === 0) {
    return { error: "cwd must be a non-empty string" };
  }
  if (rawCwd.includes("\0") || rawCwd.includes("..")) {
    return { error: "cwd must not contain NUL or '..'" };
  }

  try {
    const cwd = realpathSync(resolve(rawCwd));
    const configuredRoots = [
      process.env.BOBY_DEV_TOOLS_ROOT ?? process.cwd(),
      process.env.BOBY_PROJECTS_ROOT,
      process.env.BOBY_WORKSPACES_ROOT,
    ].filter((root): root is string => typeof root === "string" && root.length > 0);
    const roots: string[] = [];
    const unavailableRoots: string[] = [];
    for (const rawRoot of configuredRoots) {
      try {
        const root = realpathSync(resolve(rawRoot));
        if (FORBIDDEN_BROAD_ROOTS.has(root)) {
          return { error: `configured allowed root is too broad: ${rawRoot}` };
        }
        roots.push(root);
      } catch {
        unavailableRoots.push(rawRoot);
      }
    }
    if (roots.length === 0) {
      return { error: `all configured allowed roots are unavailable: ${unavailableRoots.join(", ")}` };
    }
    for (const root of roots) {
      const rel = relative(root, cwd);
      if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) return cwd;
    }
    return { error: `cwd escapes allowed roots: ${roots.join(", ")}` };
  } catch (err) {
    return { error: `cwd validation failed: ${(err as Error).message}` };
  }
}

function validateGitFiles(raw: unknown): string[] | { error: string } {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return { error: "files must be an array of relative paths" };
  const files: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || item.length === 0) {
      return { error: "files must contain only non-empty strings" };
    }
    if (rejectControlChars("file path", item)) return { error: "file path contains control characters" };
    if (item.includes("..") || item.includes("\0") || isAbsolute(item) || item.startsWith("-")) {
      return { error: `invalid git pathspec "${item}"` };
    }
    files.push(item);
  }
  return files;
}

export async function runLocalCommand(
  command: string,
  argv: string[],
  opts: { cwd?: string; env: NodeJS.ProcessEnv; input?: string },
): Promise<LocalCommandResult> {
  return await new Promise<LocalCommandResult>((resolveResult) => {
    let stdout = "";
    let stderr = "";
    let capturedBytes = 0;
    let truncated = false;
    let settled = false;
    let timedOut = false;

    function append(which: "stdout" | "stderr", chunk: Buffer | string): void {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = LOCAL_TOOL_OUTPUT_CAP_BYTES - capturedBytes;
      if (remaining <= 0) {
        truncated = true;
        return;
      }
      const slice = buf.subarray(0, remaining);
      capturedBytes += slice.length;
      if (slice.length < buf.length) truncated = true;
      if (which === "stdout") stdout += slice.toString("utf8");
      else stderr += slice.toString("utf8");
    }

    function finish(result: LocalCommandResult): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveResult(result);
    }

    const child = spawn(command, argv, {
      cwd: opts.cwd,
      env: opts.env,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, LOCAL_TOOL_TIMEOUT_MS);
    timer.unref();

    child.stdout.on("data", (chunk: Buffer) => append("stdout", chunk));
    child.stderr.on("data", (chunk: Buffer) => append("stderr", chunk));
    child.on("error", (err) => {
      finish({
        ok: false,
        exitCode: null,
        signal: null,
        stdout,
        stderr,
        truncated,
        error: `spawn ${command} failed: ${err.message}`,
      });
    });
    child.on("close", (code, signal) => {
      if (timedOut) {
        finish({
          ok: false,
          exitCode: code,
          signal,
          stdout,
          stderr,
          truncated,
          error: `${command} timed out after ${LOCAL_TOOL_TIMEOUT_MS}ms`,
        });
        return;
      }
      finish({
        ok: code === 0,
        exitCode: code,
        signal,
        stdout,
        stderr,
        truncated,
        error: code === 0 ? undefined : `${command} exited with ${code ?? signal ?? "unknown status"}`,
      });
    });

    child.stdin.on("error", () => {
      // The child may exit before stdin is fully written. close/error handlers
      // above own the final result.
    });
    child.stdin.end(opts.input);
  });
}

export class GitLocalAdapter implements ToolAdapter {
  readonly id = "git" as McpServerId;
  private connected = true;

  async connect(_config: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string }> {
    this.connected = true;
    return { ok: true };
  }

  isConnected(): boolean {
    return this.connected;
  }

  listTools(): ToolSpec[] {
    return [
      {
        name: "git.commit",
        description: "Commit les fichiers sélectionnés dans un worktree local autorisé",
        requiredScopes: ["dev:write"],
      },
    ];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (tool !== "git.commit") {
      return { ok: false, error: `unknown tool "${tool}" for git adapter` };
    }

    const unknown = rejectUnknownArgs(args, GIT_COMMIT_ARGS);
    if (unknown) return { ok: false, error: unknown };

    const cwd = resolveAllowedCwd(args.cwd);
    if (typeof cwd !== "string") return { ok: false, error: cwd.error };

    const message = requireString(args, "message");
    if (typeof message !== "string") return { ok: false, error: message.error };
    const messageError = rejectControlChars("message", message);
    if (messageError) return { ok: false, error: messageError };

    const files = validateGitFiles(args.files);
    if (!Array.isArray(files)) return { ok: false, error: files.error };

    const add = await runLocalCommand("git", ["-C", cwd, ...GIT_HARDENING_ARGS, "add", ...files], {
      env: hardenedGitEnv(),
    });
    if (!add.ok) {
      return { ok: false, error: `git add failed: ${add.error}`, data: { add } };
    }

    const commit = await runLocalCommand("git", ["-C", cwd, ...GIT_HARDENING_ARGS, "commit", "-m", message], {
      env: hardenedGitEnv(),
    });
    if (!commit.ok) {
      // Fix audit final agy : si commit échoue (hook pre-commit, rien à commit,
      // etc.), rollback les fichiers stagés pour ne pas laisser l'index sale.
      // best-effort : on log l'échec du rollback mais on ne masque pas l'erreur
      // commit originale.
      const rollback = await runLocalCommand("git", ["-C", cwd, ...GIT_HARDENING_ARGS, "reset", "HEAD", "--", ...files], {
        env: hardenedGitEnv(),
      });
      return {
        ok: false,
        error: `git commit failed: ${commit.error}`,
        data: { add, commit, rollback },
      };
    }

    return { ok: true, data: { add, commit } };
  }
}
