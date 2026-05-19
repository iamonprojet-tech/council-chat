// Helper de lancement de processus pour les connecteurs Tier 1 (CLI).
import { spawn } from "node:child_process";

export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Levée quand l'exécutable est introuvable (CLI non installé / hors PATH). */
export class CliNotFoundError extends Error {
  readonly cmd: string;
  constructor(cmd: string) {
    super(`Commande introuvable : ${cmd}`);
    this.name = "CliNotFoundError";
    this.cmd = cmd;
  }
}

/** Levée quand un CLI dépasse son délai. */
export class CliTimeoutError extends Error {
  constructor(cmd: string, ms: number) {
    super(`Délai dépassé (${ms} ms) pour : ${cmd}`);
    this.name = "CliTimeoutError";
  }
}

export interface RunOptions {
  input?: string;
  cwd?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

/**
 * Environnement minimal transmis aux processus enfants. Évite d'exposer
 * d'éventuels secrets d'environnement aux CLI agentiques (audit Codex).
 * On garde de quoi résoudre le PATH et l'authentification des CLI.
 */
export function safeEnv(): NodeJS.ProcessEnv {
  const exact = new Set([
    "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TERM", "TMPDIR", "PWD",
  ]);
  const prefixes = [
    "LC_", "XDG_", "ANTHROPIC_", "CLAUDE_", "OPENAI_", "CODEX_",
    "GEMINI_", "GOOGLE_", "KIMI_", "MOONSHOT_", "OLLAMA_",
  ];
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (exact.has(k) || prefixes.some((p) => k.startsWith(p))) out[k] = v;
  }
  return out;
}

/** Tue un processus et son groupe (les enfants éventuels du CLI). */
export function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL"); // -pid = groupe entier (spawn detached)
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* déjà mort */
    }
  }
}

/** Lance une commande, collecte stdout/stderr, renvoie le résultat complet. */
export function runCli(
  cmd: string,
  args: string[],
  opts: RunOptions = {},
): Promise<CliResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      signal: opts.signal,
      env: opts.env ?? safeEnv(),
      detached: true, // groupe de processus dédié → kill de l'arbre possible
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killTree(child.pid);
        }, opts.timeoutMs)
      : null;

    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (timer) clearTimeout(timer);
      if (err.code === "ENOENT") reject(new CliNotFoundError(cmd));
      else reject(err);
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (timedOut) reject(new CliTimeoutError(cmd, opts.timeoutMs ?? 0));
      else resolvePromise({ code, stdout, stderr });
    });

    if (opts.input !== undefined) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}

/** Teste la présence d'un CLI via `<cmd> --version`. */
export async function cliAvailable(cmd: string): Promise<boolean> {
  try {
    const r = await runCli(cmd, ["--version"], { timeoutMs: 8000 });
    return r.code === 0;
  } catch {
    return false;
  }
}
