import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ConsensusReviewerId,
  ReviewerRunner,
} from "./consensus_gate.ts";

const GATE_TIMEOUT_MS = 120_000;
const OUTPUT_LIMIT = 1_000_000;

export interface ConsensusGateProcessOptions {
  bin: string;
  args: string[];
  input: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface ConsensusGateProcessResult {
  stdout: string;
  stderr: string;
  code: number;
}

export type ConsensusGateProcessRunner = (
  options: ConsensusGateProcessOptions,
) => Promise<ConsensusGateProcessResult>;

type StreamParseResult =
  | { ok: true; raw: string }
  | { ok: false; error: string };

export function buildClaudeGateArgs(): string[] {
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--safe-mode",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--permission-mode",
    "dontAsk",
    "--tools",
    "",
    "--model",
    "opus",
    "--effort",
    "high",
  ];
}

export function buildCodexGateArgs(cwd: string): string[] {
  return [
    "exec",
    "-c",
    "model=gpt-6-astra",
    "-c",
    "model_reasoning_effort=high",
    "--ignore-user-config",
    "--ignore-rules",
    "--ephemeral",
    "--disable",
    "shell_tool",
    "--disable",
    "unified_exec",
    "--disable",
    "code_mode",
    "--disable",
    "apps",
    "--disable",
    "browser_use",
    "--disable",
    "in_app_browser",
    "--disable",
    "computer_use",
    "--sandbox",
    "read-only",
    "--skip-git-repo-check",
    "-C",
    cwd,
    "--json",
    "-",
  ];
}

export function buildConsensusGateEnv(
  source: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const safe: NodeJS.ProcessEnv = {};
  for (const key of [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "TERM",
    "TMPDIR",
  ]) {
    if (typeof source[key] === "string" && source[key] !== "") {
      safe[key] = source[key];
    }
  }
  return safe;
}

function parseJsonLines(stdout: string): unknown[] | null {
  const lines = stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return null;
  try {
    return lines.map((line) => JSON.parse(line));
  } catch {
    return null;
  }
}

function containsToolUse(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (
    "type" in value &&
    (value as { type?: unknown }).type === "tool_use"
  ) {
    return true;
  }
  return Object.values(value).some((child) =>
    Array.isArray(child)
      ? child.some((entry) => containsToolUse(entry))
      : containsToolUse(child),
  );
}

export function parseClaudeGateStream(stdout: string): StreamParseResult {
  const events = parseJsonLines(stdout);
  if (!events) return { ok: false, error: "stream_invalid" };
  const initEvents = events.filter(
    (event) =>
      event &&
      typeof event === "object" &&
      (event as { type?: unknown }).type === "system" &&
      (event as { subtype?: unknown }).subtype === "init",
  ) as Record<string, unknown>[];
  const init = initEvents[0];
  if (
    initEvents.length !== 1 ||
    !init ||
    !Array.isArray(init.tools) ||
    init.tools.length !== 0 ||
    !Array.isArray(init.mcp_servers) ||
    init.mcp_servers.length !== 0 ||
    !Array.isArray(init.slash_commands) ||
    init.slash_commands.length !== 0 ||
    events.some((event) => containsToolUse(event))
  ) {
    return { ok: false, error: "runtime_not_isolated" };
  }

  let raw = "";
  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    const object = event as Record<string, unknown>;
    if (object.type === "assistant") {
      const message = object.message as Record<string, unknown> | undefined;
      const content = Array.isArray(message?.content) ? message.content : [];
      for (const item of content) {
        if (
          item &&
          typeof item === "object" &&
          (item as { type?: unknown }).type === "text" &&
          typeof (item as { text?: unknown }).text === "string"
        ) {
          raw = (item as { text: string }).text;
        }
      }
    }
    if (
      object.type === "result" &&
      object.is_error !== true &&
      typeof object.result === "string"
    ) {
      raw = object.result;
    }
  }
  return raw.trim().length > 0
    ? { ok: true, raw }
    : { ok: false, error: "stream_invalid" };
}

export function parseCodexGateStream(stdout: string): StreamParseResult {
  const events = parseJsonLines(stdout);
  if (!events) return { ok: false, error: "stream_invalid" };
  let raw = "";
  for (const event of events) {
    if (!event || typeof event !== "object") {
      return { ok: false, error: "stream_invalid" };
    }
    const object = event as Record<string, unknown>;
    if (object.type === "item.started" || object.type === "item.completed") {
      const item = object.item;
      if (!item || typeof item !== "object") {
        return { ok: false, error: "runtime_not_isolated" };
      }
      const itemObject = item as Record<string, unknown>;
      if (
        itemObject.type !== "reasoning" &&
        itemObject.type !== "agent_message"
      ) {
        return { ok: false, error: "runtime_not_isolated" };
      }
      if (
        object.type === "item.completed" &&
        itemObject.type === "agent_message" &&
        typeof itemObject.text === "string"
      ) {
        raw = itemObject.text;
      }
    }
  }
  return raw.trim().length > 0
    ? { ok: true, raw }
    : { ok: false, error: "stream_invalid" };
}

function killProcessGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Le processus est déjà terminé.
    }
  }
}

export function runConsensusGateProcess(
  options: ConsensusGateProcessOptions,
): Promise<ConsensusGateProcessResult> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new Error("aborted"));
      return;
    }

    const child = spawn(options.bin, options.args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let terminalError: Error | null = null;
    let forceKillTimer: NodeJS.Timeout | null = null;

    const terminate = (error: Error): void => {
      if (terminalError) return;
      terminalError = error;
      killProcessGroup(child.pid, "SIGTERM");
      forceKillTimer = setTimeout(() => {
        killProcessGroup(child.pid, "SIGKILL");
      }, 50);
      forceKillTimer.unref();
    };
    const timeout = setTimeout(() => {
      terminate(new Error(`timeout après ${options.timeoutMs}ms`));
    }, options.timeoutMs);
    timeout.unref();
    const onAbort = (): void => terminate(new Error("aborted"));
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > OUTPUT_LIMIT) {
        terminate(new Error("output_limit_exceeded"));
        return;
      }
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes > OUTPUT_LIMIT) {
        terminate(new Error("output_limit_exceeded"));
        return;
      }
      stderr += chunk.toString("utf8");
    });
    child.once("error", (error) => {
      terminalError = error;
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      options.signal?.removeEventListener("abort", onAbort);
      if (terminalError) {
        reject(terminalError);
        return;
      }
      const exitCode = code ?? -1;
      if (exitCode !== 0) {
        reject(new Error(`process exit ${exitCode}`));
        return;
      }
      resolve({ stdout, stderr, code: exitCode });
    });
    child.stdin.on("error", () => {
      // Une fin de process anticipée est traitée par close/exit code.
    });
    child.stdin.end(options.input);
  });
}

export interface ConsensusGateReviewerFactoryOptions {
  binaries?: Record<ConsensusReviewerId, string>;
  processRunner?: ConsensusGateProcessRunner;
  sourceEnv?: NodeJS.ProcessEnv;
  createWorkdir?: (
    reviewerId: ConsensusReviewerId,
  ) => Promise<string> | string;
  removeWorkdir?: (path: string) => Promise<void> | void;
}

/**
 * Mêmes commandes que les connecteurs de chat (`CLAUDE_CLI`, `CODEX_CLI`, sinon le PATH).
 * Avant : chemins du VPS en dur, donc aucun vote possible sur une autre machine.
 */
export function consensusGateBinaries(env: NodeJS.ProcessEnv = process.env): Record<ConsensusReviewerId, string> {
  return { claude: env.CLAUDE_CLI || "claude", codex: env.CODEX_CLI || "codex" };
}

export function createConsensusGateReviewerRunner(
  options: ConsensusGateReviewerFactoryOptions = {},
): ReviewerRunner {
  const binaries = options.binaries ?? consensusGateBinaries(options.sourceEnv);
  const processRunner = options.processRunner ?? runConsensusGateProcess;
  const sourceEnv = options.sourceEnv ?? process.env;
  const createWorkdir =
    options.createWorkdir ??
    (async (reviewerId: ConsensusReviewerId) =>
      mkdtemp(join(tmpdir(), `boby-consensus-${reviewerId}-`)));
  const removeWorkdir =
    options.removeWorkdir ??
    (async (path: string) => {
      await rm(path, { recursive: true, force: true });
    });

  return async ({ reviewerId, prompt, signal }) => {
    const cwd = await createWorkdir(reviewerId);
    const startedAt = Date.now();
    try {
      const result = await processRunner({
        bin: binaries[reviewerId],
        args:
          reviewerId === "claude"
            ? buildClaudeGateArgs()
            : buildCodexGateArgs(cwd),
        input: prompt,
        cwd,
        env: buildConsensusGateEnv(sourceEnv),
        timeoutMs: GATE_TIMEOUT_MS,
        signal,
      });
      const parsed =
        reviewerId === "claude"
          ? parseClaudeGateStream(result.stdout)
          : parseCodexGateStream(result.stdout);
      if (!parsed.ok) {
        const error = new Error(parsed.error) as Error & { code?: string };
        error.code = parsed.error;
        throw error;
      }
      return { raw: parsed.raw, durationMs: Date.now() - startedAt };
    } finally {
      await removeWorkdir(cwd);
    }
  };
}

export const DEFAULT_CONSENSUS_GATE_REVIEWER_CONFIG = {
  binaries: consensusGateBinaries(),
  processRunner: runConsensusGateProcess,
} satisfies ConsensusGateReviewerFactoryOptions;

export const defaultConsensusGateReviewerRunner =
  createConsensusGateReviewerRunner(DEFAULT_CONSENSUS_GATE_REVIEWER_CONFIG);
