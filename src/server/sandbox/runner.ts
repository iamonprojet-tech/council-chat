// Orchestrateur Pre-execution sandbox.
//
// Pipeline :
//   1. Vérifie allowlist (réutilise isPathAllowed de executor.ts)
//   2. Sauvegarde la branche actuelle de l'utilisateur (currentBranch)
//   3. Crée branche éphémère sandbox/<woId>-<ts>
//   4. Délègue l'exécution réelle à un callback (typically un wrap
//      de l'executor existant)
//   5. Capture diff + stats + tests
//   6. Retourne SandboxResult — l'humain décidera approve/reject
//   7. cleanupSandboxBranch ou mergeSandboxBranch selon le verdict
//
// Cette PR pose la STRUCTURE. Le branchement réel dans executor.ts
// (qui appellerait runSandboxed avant l'execution normale) sera une
// PR séparée pour limiter le risque.

import { spawn } from "node:child_process";
import { insertAuditEvent } from "../db.ts";
import {
  captureDiff,
  captureDiffStats,
  captureHeadSha,
  cleanupSandboxBranch,
  createSandboxBranch,
  currentBranch,
  mergeSandboxBranch,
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

/**
 * Run un work order en sandbox (branche éphémère).
 *
 * `execute` est un callback fourni par l'appelant qui doit faire le
 * vrai travail (typically appelle l'executor avec Claude Code / Codex
 * / Gemini sur la branche checked out). Le runner ne sait pas
 * comment exécuter — il ne fait que :
 *   - préparer la sandbox
 *   - inviter `execute` à muter le code
 *   - capturer ce qui a été muté
 *
 * Si `execute` throw, on capture l'erreur, on cleanup, et on retourne
 * un SandboxResult avec ok=false.
 */
export async function runSandboxed(
  config: SandboxConfig,
  execute: () => Promise<void>,
): Promise<SandboxResult> {
  const t0 = Date.now();
  const createdAt = new Date(t0).toISOString();

  // 1. Vérifs préalables (lance si projet invalide).
  verifyProjectPath(config.projectPath);
  const originalBranch = currentBranch(config.projectPath);

  // 2. Crée la branche éphémère.
  let branch;
  try {
    branch = createSandboxBranch(
      config.projectPath,
      config.workOrderId,
      config.baseRef,
    );
  } catch (err) {
    return errorResult(config.workOrderId, t0, "create-branch-failed", err);
  }

  insertAuditEvent("sandbox.branch.created", "sandbox", {
    workOrderId: config.workOrderId,
    branch: branch.name,
    baseSha: branch.baseSha,
  });

  // 3. Exécute le callback (l'agent fait son boulot).
  let execError: unknown = null;
  try {
    await execute();
  } catch (err) {
    execError = err;
  }

  // 4. Capture l'état après exécution, même si execute a throw.
  let diff = "";
  let diffStats = { additions: 0, deletions: 0, filesChanged: 0 };
  let headSha: string | null = null;
  try {
    headSha = captureHeadSha(config.projectPath);
    const cap = captureDiff(config.projectPath, branch.baseSha);
    diff = cap.diff;
    diffStats = captureDiffStats(config.projectPath, branch.baseSha);
  } catch (err) {
    // capture a foiré, on retourne quand même un résultat partiel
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
      config.projectPath,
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
    preview,
    ok,
    testStatus,
    durationMs,
    filesChanged: diffStats.filesChanged,
    originalBranch, // pour le cleanup futur
  });

  return result;
}

/**
 * Applique le verdict humain sur un SandboxResult.
 * - approve-and-merge : merge la branche dans l'originale
 * - reject-and-cleanup : supprime la branche
 * - investigate : laisse la branche en l'état (Bibi inspecte manuellement)
 */
export function applyDecision(
  result: SandboxResult,
  projectPath: string,
  originalBranch: string,
  decision: ApprovalDecision,
): { ok: boolean; message: string } {
  if (decision === "investigate") {
    insertAuditEvent("sandbox.decision.investigate", "user", {
      workOrderId: result.workOrderId,
      branch: result.branch.name,
    });
    return {
      ok: true,
      message: `Branche ${result.branch.name} laissée pour investigation. ` +
               `Pour cleanup manuel : git branch -D ${result.branch.name}`,
    };
  }

  if (decision === "reject-and-cleanup") {
    const r = cleanupSandboxBranch(projectPath, result.branch, originalBranch);
    insertAuditEvent("sandbox.decision.reject", "user", {
      workOrderId: result.workOrderId,
      branch: result.branch.name,
      cleanupOk: r.cleaned,
    });
    return {
      ok: r.cleaned,
      message: r.cleaned
        ? `Branche ${result.branch.name} supprimée, retour sur ${originalBranch}.`
        : `Cleanup échoué : ${r.error ?? "inconnu"}`,
    };
  }

  // approve-and-merge
  const merge = mergeSandboxBranch(
    projectPath,
    result.branch,
    originalBranch,
    `WO ${result.workOrderId}: merge sandbox preview validé par humain`,
  );
  insertAuditEvent("sandbox.decision.approve", "user", {
    workOrderId: result.workOrderId,
    branch: result.branch.name,
    mergeOk: merge.merged,
  });
  return {
    ok: merge.merged,
    message: merge.merged
      ? `Branche ${result.branch.name} mergée dans ${originalBranch} (merge commit créé).`
      : `Merge échoué : ${merge.error ?? "inconnu"}`,
  };
}

// --- Helpers internes ------------------------------------------------------

interface TestRunResult {
  status: SandboxTestStatus;
  output: string;
  exitCode: number | null;
}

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
    });

    let out = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGKILL"); } catch { /* déjà mort */ }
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
      baseSha: "",
      headSha: null,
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
