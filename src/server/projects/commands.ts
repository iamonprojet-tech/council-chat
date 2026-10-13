// PR3 + PR5 — Command runner allowlisté pour les workspaces projet.
//
// PR3 livrait un host exec (execFile) gated par REAL_WORKSPACE_SANDBOX_WIRED.
// PR5 remplace l'exécution réelle par le runner Docker rootless
// (workspace-sandbox.ts). Si writeEnabled=false → 403, JAMAIS de fallback
// host.
//
// Contrat :
//   - cwd forcé au repo canonique (post-realpath, sous PROJECTS_ROOT)
//   - allowlist stricte (impossible d'injecter des flags)
//   - timeout dur
//   - stdout/stderr capturés + tronqués
//   - audit `project.command.executed`
//   - refus si projet inconnu / hors workspace / writeEnabled=false

import { insertAuditEvent } from "../db.ts";
import { assertWriteAllowed, WriteRefusedError } from "./guards.ts";
import {
  runWorkspaceCommandInSandbox,
  type SandboxRunResult,
  type RunInSandboxInput,
} from "./workspace-sandbox.ts";

const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * Allowlist : clé canonique → label humain. L'argv réel vit dans
 * `workspace-sandbox.ts` (`WORKSPACE_COMMAND_ARGV`). Le mapping est
 * 1-1 et figé — impossible d'injecter une commande inconnue.
 */
export const COMMAND_ALLOWLIST: Record<string, { description: string }> = {
  "git.status": { description: "git status --short (lecture)" },
  "git.diff":   { description: "git diff (lecture)" },
  "git.log":    { description: "git log --oneline -20 (lecture)" },
  "npm.test":   { description: "npm test (exécution sandbox)" },
  "npm.build":  { description: "npm run build (exécution sandbox)" },
  "npm.lint":   { description: "npm run lint (exécution sandbox)" },
  "make.test":  { description: "make test (exécution sandbox)" },
  "python.pytest": { description: "python3 -m pytest -q (exécution sandbox)" },
};

export const ALLOWLIST_KEYS: ReadonlySet<string> = new Set(Object.keys(COMMAND_ALLOWLIST));

export interface RunCommandInput {
  project: { id: string; repo_path: string | null; slug: string | null };
  commandKey: string;
  timeoutMs?: number;
  actor?: string;
  signal?: AbortSignal;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  verificationInput?: boolean;
  staticArtifact?: boolean;
  /**
   * TESTS UNIQUEMENT : simule writeEnabled=true. Bypasse l'agrégation
   * mais NE remplace pas le runner — utiliser `sandboxRunner` pour
   * mocker l'exécution.
   */
  writeEnabledOverride?: boolean;
  /**
   * TESTS UNIQUEMENT : remplace le runner sandbox réel par un fake.
   * Permet de prouver le câblage (commands → sandbox runner) sans
   * Docker installé en CI.
   */
  sandboxRunner?: (args: RunInSandboxInput) => Promise<SandboxRunResult>;
}

export interface RunCommandResult extends SandboxRunResult { commandKey: string }

export async function runProjectCommand(input: RunCommandInput): Promise<RunCommandResult> {
  // 1. Gate write : check toutes les conditions PR3+PR5.
  const { repoPathCanonical } = assertWriteAllowed({
    project: input.project,
    commandKey: input.commandKey,
    allowlist: ALLOWLIST_KEYS,
    writeEnabledOverride: input.writeEnabledOverride,
  });

  if (!ALLOWLIST_KEYS.has(input.commandKey)) {
    // Ceinture+bretelles : assertWriteAllowed l'a déjà vérifié.
    throw new WriteRefusedError("commande hors allowlist (post-check)", {
      commandKey: input.commandKey,
    });
  }

  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const runner = input.sandboxRunner ?? runWorkspaceCommandInSandbox;
  const t0 = Date.now();

  // 2. Exec dans la sandbox Docker rootless. Aucun fallback host.
  const result = await runner({
    repoPathCanonical,
    commandKey: input.commandKey,
    timeoutMs,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.onStdout ? { onStdout: input.onStdout } : {}),
    ...(input.onStderr ? { onStderr: input.onStderr } : {}),
    ...(input.verificationInput ? { verificationInput: true } : {}),
    ...(input.staticArtifact ? { staticArtifact: true } : {}),
  });

  const durationMs = Date.now() - t0;

  // 3. Audit log obligatoire (PR3 contrat, conservé PR5).
  insertAuditEvent("project.command.executed", input.actor ?? "user", {
    projectId: input.project.id,
    slug: input.project.slug,
    commandKey: input.commandKey,
    ok: result.ok,
    exitCode: result.exitCode,
    signal: result.signal,
    timedOut: result.timedOut,
    cancelled: result.cancelled ?? false,
    durationMs,
    stdoutSize: result.stdout.length,
    stderrSize: result.stderr.length,
    stdoutTruncated: result.stdoutTruncated,
    stderrTruncated: result.stderrTruncated,
    runner: "docker-rootless",
  });

  return {
    ...result,
    ok: result.ok,
    commandKey: input.commandKey,
    exitCode: result.exitCode,
    signal: result.signal,
    timedOut: result.timedOut,
    stdout: result.stdout,
    stderr: result.stderr,
    stdoutTruncated: result.stdoutTruncated,
    stderrTruncated: result.stderrTruncated,
    durationMs,
  };
}
