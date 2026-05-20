// Orchestrateur Pre-execution sandbox.
//
// Pipeline (post-audit Codex + Gemini round 1) :
//   1. Vérifs préalables (isPathAllowed)
//   2. Lock par projectPath (anti race conditions parallèles)
//   3. Crée worktree ISOLÉ data/sandboxes/<woId>/
//   4. Délègue l'exécution à un callback (l'agent travaille DANS
//      worktree, jamais dans le projet principal)
//   5. Auto-commit tout (incluant untracked) — anti faille Codex
//   6. Capture diff + stats + tests
//   7. Retourne SandboxResult — humain décide approve/reject
//   8. applyDecision : merge --no-ff (avec TOCTOU check) OU cleanup
//
// Process group kill au timeout (anti faille Gemini : zombies).

import { spawn } from "node:child_process";
import { insertAuditEvent } from "../db.ts";
import {
  autoCommitWorktree,
  captureDiff,
  captureDiffStats,
  captureHeadSha,
  cleanupSandboxWorktree,
  createSandboxWorktree,
  mergeSandboxWorktree,
  verifyProjectPath,
} from "./git_sandbox.ts";
import type {
  ApprovalDecision,
  SandboxConfig,
  SandboxResult,
  SandboxTestStatus,
} from "./types.ts";

const DEFAULT_TEST_TIMEOUT_MS = 5 * 60_000;
const MAX_TEST_OUTPUT_CHARS = 20_000;

/** Lock par projectPath : sérialise les sandboxes sur un même projet. */
const projectLocks = new Map<string, Promise<unknown>>();

async function withProjectLock<T>(
  projectPath: string,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = projectLocks.get(projectPath) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const next = new Promise<void>((res) => { release = res; });
  // Chaine : on attend la précédente puis on installe la nôtre.
  const chained = previous.then(() => next);
  projectLocks.set(projectPath, chained);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    // Cleanup si on est la dernière en file.
    if (projectLocks.get(projectPath) === chained) {
      projectLocks.delete(projectPath);
    }
  }
}

/**
 * Run un work order en sandbox isolée (worktree).
 *
 * `execute(worktreePath)` est un callback fourni par l'appelant —
 * IL DOIT TRAVAILLER DANS LE WORKTREE FOURNI, pas dans projectPath.
 * Un agent (Claude Code / Codex / Gemini) lancé avec `cwd: worktreePath`
 * naturellement travaille dans le bon dossier.
 */
export async function runSandboxed(
  config: SandboxConfig,
  execute: (worktreePath: string) => Promise<void>,
): Promise<SandboxResult> {
  return withProjectLock(config.projectPath, () =>
    doRunSandboxed(config, execute),
  );
}

async function doRunSandboxed(
  config: SandboxConfig,
  execute: (worktreePath: string) => Promise<void>,
): Promise<SandboxResult> {
  const t0 = Date.now();
  const createdAt = new Date(t0).toISOString();

  verifyProjectPath(config.projectPath);

  // 1. Crée worktree isolé.
  let branch;
  try {
    branch = createSandboxWorktree(
      config.projectPath,
      config.workOrderId,
      config.baseRef,
    );
  } catch (err) {
    insertAuditEvent("sandbox.create_failed", "sandbox", {
      workOrderId: config.workOrderId,
      error: err instanceof Error ? err.message : String(err),
    });
    return errorResult(config.workOrderId, t0, "create-worktree-failed", err);
  }

  insertAuditEvent("sandbox.worktree.created", "sandbox", {
    workOrderId: config.workOrderId,
    branch: branch.name,
    worktreePath: branch.worktreePath,
    baseSha: branch.baseSha,
    originalBranch: branch.originalBranch,
  });

  // 2. Exécution callback (l'agent travaille DANS le worktree).
  let execError: unknown = null;
  try {
    await execute(branch.worktreePath);
  } catch (err) {
    execError = err;
  }

  // 3. Auto-commit toutes les modifs (incluant untracked) pour que
  //    captureDiff ne mente pas.
  const autoCommitSha = autoCommitWorktree(branch);

  // 4. Capture l'état après exécution + commit.
  let diff = "";
  let diffStats = { additions: 0, deletions: 0, filesChanged: 0 };
  let headSha: string | null = null;
  try {
    headSha = captureHeadSha(branch.worktreePath) ?? autoCommitSha;
    const cap = captureDiff(branch.worktreePath, branch.baseSha);
    diff = cap.diff;
    diffStats = captureDiffStats(branch.worktreePath, branch.baseSha);
  } catch (err) {
    return errorResult(
      config.workOrderId,
      t0,
      `capture-failed: ${err instanceof Error ? err.message : String(err)}`,
      execError,
      branch,
    );
  }

  // 5. Tests si configurés.
  let testStatus: SandboxTestStatus = "not-run";
  let testOutput = "";
  let testExitCode: number | null = null;
  if (config.testCommand) {
    const r = await runTestCommand(
      branch.worktreePath,
      config.testCommand,
      config.testTimeoutMs ?? DEFAULT_TEST_TIMEOUT_MS,
    );
    testStatus = r.status;
    testOutput = r.output;
    testExitCode = r.exitCode;
  }

  const finishedAt = new Date().toISOString();
  const durationMs = Date.now() - t0;
  const ok = execError === null;
  const preview = ok && (testStatus === "pass" || testStatus === "not-run")
    ? "preview-ready" as const
    : "broken" as const;

  const result: SandboxResult = {
    workOrderId: config.workOrderId,
    branch: { ...branch, headSha },
    ok,
    error: execError
      ? execError instanceof Error ? execError.message : String(execError)
      : undefined,
    durationMs,
    diff,
    diffStats,
    testStatus,
    testOutput,
    testExitCode,
    preview,
    createdAt,
    finishedAt,
  };

  insertAuditEvent("sandbox.run.completed", "sandbox", {
    workOrderId: config.workOrderId,
    branch: branch.name,
    headSha,
    preview,
    ok,
    testStatus,
    durationMs,
    filesChanged: diffStats.filesChanged,
  });

  return result;
}

/**
 * Applique le verdict humain.
 *
 * Sécurité ajoutée suite audit Codex round 1 :
 * - approve-and-merge n'est autorisé QUE si preview === "preview-ready"
 *   ET result.ok. Refus immédiat sinon avec audit.
 * - TOCTOU check : la branche doit toujours pointer sur le SHA que
 *   l'humain a previewé.
 */
export function applyDecision(
  result: SandboxResult,
  projectPath: string,
  decision: ApprovalDecision,
): { ok: boolean; message: string } {
  if (decision === "investigate") {
    insertAuditEvent("sandbox.decision.investigate", "user", {
      workOrderId: result.workOrderId,
      branch: result.branch.name,
      worktreePath: result.branch.worktreePath,
    });
    return {
      ok: true,
      message:
        `Worktree ${result.branch.worktreePath} laissé pour investigation. ` +
        `Pour cleanup manuel : git -C "${projectPath}" worktree remove ` +
        `--force "${result.branch.worktreePath}" && git -C "${projectPath}" ` +
        `branch -D ${result.branch.name}`,
    };
  }

  if (decision === "reject-and-cleanup") {
    const r = cleanupSandboxWorktree(projectPath, result.branch);
    insertAuditEvent("sandbox.decision.reject", "user", {
      workOrderId: result.workOrderId,
      branch: result.branch.name,
      cleanupOk: r.cleaned,
    });
    return {
      ok: r.cleaned,
      message: r.cleaned
        ? `Worktree ${result.branch.worktreePath} supprimé. Aucun impact sur le projet principal.`
        : `Cleanup échoué : ${r.error ?? "inconnu"}`,
    };
  }

  // approve-and-merge — fort guard rails.
  if (result.preview !== "preview-ready" || !result.ok) {
    insertAuditEvent("sandbox.decision.approve_refused", "system", {
      workOrderId: result.workOrderId,
      branch: result.branch.name,
      preview: result.preview,
      resultOk: result.ok,
    });
    return {
      ok: false,
      message:
        `Refus de merge : preview="${result.preview}" et ok=${result.ok}. ` +
        `Une sandbox "broken" ne peut pas être mergée — utilise ` +
        `reject-and-cleanup ou investigate.`,
    };
  }
  if (!result.branch.headSha) {
    return {
      ok: false,
      message: `Refus de merge : aucun headSha capturé (rien à merger).`,
    };
  }

  const merge = mergeSandboxWorktree(projectPath, result.branch, {
    expectedHeadSha: result.branch.headSha,
    message: `WO ${result.workOrderId}: merge sandbox preview validé par humain`,
  });

  insertAuditEvent("sandbox.decision.approve", "user", {
    workOrderId: result.workOrderId,
    branch: result.branch.name,
    expectedHeadSha: result.branch.headSha,
    mergeOk: merge.merged,
  });

  return {
    ok: merge.merged,
    message: merge.merged
      ? `Merge --no-ff vers ${result.branch.originalBranch} terminé. ` +
        `Worktree sandbox supprimé. Pour pousser : git push.`
      : `Merge échoué : ${merge.error ?? "inconnu"}`,
  };
}

// --- Helpers internes ------------------------------------------------------

interface TestRunResult {
  status: SandboxTestStatus;
  output: string;
  exitCode: number | null;
}

/**
 * Lance la commande de test dans le worktree, tue tout le PROCESS GROUP
 * au timeout (anti faille Gemini : enfants orphelins).
 */
async function runTestCommand(
  cwd: string,
  command: string,
  timeoutMs: number,
): Promise<TestRunResult> {
  return new Promise((resolve) => {
    const parts = command.split(/\s+/);
    const child = spawn(parts[0], parts.slice(1), {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true, // nouveau groupe de processus → kill -pid tue tout
    });

    let out = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      // Tue le GROUPE entier (negative pid = groupe).
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          // Process déjà mort ou groupe inexistant : tente le simple kill.
          try { child.kill("SIGKILL"); } catch { /* déjà mort */ }
        }
      }
    }, timeoutMs);

    const pump = (data: Buffer): void => {
      out += data.toString();
      if (out.length > MAX_TEST_OUTPUT_CHARS) {
        out = out.slice(out.length - MAX_TEST_OUTPUT_CHARS);
      }
    };
    child.stdout?.on("data", pump);
    child.stderr?.on("data", pump);

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ status: "error", output: out + String(err), exitCode: null });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        resolve({ status: "timeout", output: out, exitCode: code });
      } else if (code === 0) {
        resolve({ status: "pass", output: out, exitCode: code });
      } else {
        resolve({ status: "fail", output: out, exitCode: code });
      }
    });
  });
}

function errorResult(
  workOrderId: string,
  t0: number,
  message: string,
  err?: unknown,
  branch?: SandboxResult["branch"],
): SandboxResult {
  const errStr = err instanceof Error ? err.message : err ? String(err) : "";
  return {
    workOrderId,
    branch: branch ?? {
      name: "<not-created>",
      worktreePath: "<not-created>",
      baseSha: "",
      headSha: null,
      originalBranch: "<unknown>",
      createdAt: new Date(t0).toISOString(),
    },
    ok: false,
    error: errStr ? `${message}: ${errStr}` : message,
    durationMs: Date.now() - t0,
    diff: "",
    diffStats: { additions: 0, deletions: 0, filesChanged: 0 },
    testStatus: "not-run",
    testOutput: "",
    testExitCode: null,
    preview: "broken",
    createdAt: new Date(t0).toISOString(),
    finishedAt: new Date().toISOString(),
  };
}
