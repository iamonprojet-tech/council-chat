// PR3 — Command runner allowlisté pour les workspaces projet.
//
// Aucune exécution shell arbitraire : seules les commandes de l'allowlist
// ci-dessous sont autorisées. Chaque exécution :
//   - cwd forcé sur le repo_path canonique (post-realpath)
//   - timeout dur
//   - stdout/stderr capturés et tronqués
//   - audit event `project.command.executed`
//   - refus si projet inconnu / hors workspace / writeEnabled=false
//
// CRITIQUE (audit Bibi post-PR3) :
// PR3 ne câble PAS l'executor réel dans Docker rootless. L'exécution
// serait sur le host avec cwd forcé. Pour ne pas présenter du write
// host comme sandboxé, le gate `REAL_WORKSPACE_SANDBOX_WIRED` (dans
// guards.ts) est false. Cette fonction renverra donc TOUJOURS 403
// "workspace write executor not wired yet" en prod, même avec
// BOBY_SANDBOX_ACTIVE=true et Docker dispo.
//
// PR4+ flippera la constante UNIQUEMENT quand cette fonction exécutera
// réellement via Docker rootless avec mount du repo + uid mapping.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { insertAuditEvent } from "../db.ts";
import { assertWriteAllowed, WriteRefusedError } from "./guards.ts";

const execFileP = promisify(execFile);

/** Maximum bytes capturés par stream (stdout/stderr). Au-delà : tronqué. */
const MAX_OUTPUT_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Allowlist : clé canonique → [bin, ...args]. La clé est ce que l'API
 * accepte ; l'argv réelle est fixée ici (impossible d'injecter des flags).
 */
export const COMMAND_ALLOWLIST: Record<string, readonly string[]> = {
  "git.status":   ["git", "status", "--short"],
  "git.diff":     ["git", "diff", "--no-color", "--no-ext-diff"],
  "git.log":      ["git", "log", "--oneline", "-20"],
  "npm.test":     ["npm", "test", "--silent"],
  "npm.build":    ["npm", "run", "build", "--silent"],
  "npm.lint":     ["npm", "run", "lint", "--silent"],
};

export const ALLOWLIST_KEYS: ReadonlySet<string> = new Set(Object.keys(COMMAND_ALLOWLIST));

export interface RunCommandInput {
  project: { id: string; repo_path: string | null; slug: string | null };
  commandKey: string;
  timeoutMs?: number;
  actor?: string; // user | agent:<id>
  /**
   * TESTS UNIQUEMENT : simule writeEnabled=true (= futur câblage PR4+).
   * NE PAS passer en prod — bypasse le gate REAL_WORKSPACE_SANDBOX_WIRED.
   */
  writeEnabledOverride?: boolean;
}

export interface RunCommandResult {
  ok: boolean;
  commandKey: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  durationMs: number;
}

export async function runProjectCommand(input: RunCommandInput): Promise<RunCommandResult> {
  // 1. Gate write : check toutes les conditions PR3.
  const { repoPathCanonical } = assertWriteAllowed({
    project: input.project,
    commandKey: input.commandKey,
    allowlist: ALLOWLIST_KEYS,
    writeEnabledOverride: input.writeEnabledOverride,
  });

  const argv = COMMAND_ALLOWLIST[input.commandKey];
  if (!argv) {
    // Should never happen (assertWriteAllowed a vérifié l'allowlist), mais
    // ceinture+bretelles.
    throw new WriteRefusedError("commande hors allowlist (post-check)", {
      commandKey: input.commandKey,
    });
  }

  const [bin, ...args] = argv;
  const t0 = Date.now();
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let stdout = "";
  let stderr = "";
  let exitCode: number | null = null;
  let signal: NodeJS.Signals | null = null;
  let timedOut = false;
  let stdoutTruncated = false;
  let stderrTruncated = false;
  let ok = false;

  try {
    const r = await execFileP(bin, args, {
      cwd: repoPathCanonical, // forcé sous PROJECTS_ROOT
      timeout: timeoutMs,
      maxBuffer: MAX_OUTPUT_BYTES * 2, // marge pour détecter overflow
      // env minimal : pas d'inheritance des secrets sensibles.
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        LANG: process.env.LANG ?? "C",
      },
    });
    stdout = r.stdout ?? "";
    stderr = r.stderr ?? "";
    exitCode = 0;
    ok = true;
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string; code?: number | string; killed?: boolean; signal?: NodeJS.Signals };
    stdout = e.stdout ?? "";
    stderr = e.stderr ?? "";
    if (e.killed && (e.code === "ETIMEDOUT" || e.signal === "SIGTERM")) {
      timedOut = true;
    }
    if (typeof e.code === "number") {
      exitCode = e.code;
    } else if (e.signal) {
      signal = e.signal;
    }
    ok = false;
  }

  // Truncate
  if (stdout.length > MAX_OUTPUT_BYTES) {
    stdout = stdout.slice(0, MAX_OUTPUT_BYTES);
    stdoutTruncated = true;
  }
  if (stderr.length > MAX_OUTPUT_BYTES) {
    stderr = stderr.slice(0, MAX_OUTPUT_BYTES);
    stderrTruncated = true;
  }

  const durationMs = Date.now() - t0;

  // Audit log obligatoire (PR3 contrat)
  insertAuditEvent("project.command.executed", input.actor ?? "user", {
    projectId: input.project.id,
    slug: input.project.slug,
    commandKey: input.commandKey,
    ok,
    exitCode,
    signal,
    timedOut,
    durationMs,
    stdoutSize: stdout.length,
    stderrSize: stderr.length,
    stdoutTruncated,
    stderrTruncated,
  });

  return {
    ok,
    commandKey: input.commandKey,
    exitCode,
    signal,
    timedOut,
    stdout,
    stderr,
    stdoutTruncated,
    stderrTruncated,
    durationMs,
  };
}
