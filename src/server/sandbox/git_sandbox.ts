// Helpers Git pour créer/utiliser/nettoyer des branches éphémères.
// Phase 2.1 sandbox — utilisé par runner.ts.
//
// Sécurité : on REFUSE de toucher un dossier hors allowlist
// (isPathAllowed du executor). Aucune commande shell injectée :
// execFileSync avec array d'args.

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isPathAllowed } from "../executor.ts";
import type { SandboxBranch } from "./types.ts";

const GIT = "/usr/bin/git";

function runGit(cwd: string, args: string[], timeoutMs = 30_000): string {
  try {
    return execFileSync(GIT, args, {
      cwd,
      timeout: timeoutMs,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).toString();
  } catch (err) {
    const e = err as { stderr?: Buffer; message?: string };
    const stderr = e.stderr ? e.stderr.toString().trim() : (e.message ?? "git error");
    throw new Error(stderr);
  }
}

/** Vérifie que le dossier est un repo git valide ET dans l'allowlist. */
export function verifyProjectPath(projectPath: string): void {
  if (!existsSync(projectPath)) {
    throw new Error(`Project path n'existe pas : ${projectPath}`);
  }
  if (!isPathAllowed(projectPath)) {
    throw new Error(`Project path hors allowlist : ${projectPath}`);
  }
  if (!existsSync(`${projectPath}/.git`)) {
    throw new Error(`Pas un repo git : ${projectPath}/.git absent`);
  }
}

/** SHA du HEAD courant. */
export function currentSha(projectPath: string): string {
  verifyProjectPath(projectPath);
  return runGit(projectPath, ["rev-parse", "HEAD"]).trim();
}

/** Nom courant de la branche checked out (ou "HEAD" si detached). */
export function currentBranch(projectPath: string): string {
  verifyProjectPath(projectPath);
  return runGit(projectPath, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
}

/**
 * Crée une branche éphémère "sandbox/<woId>-<timestamp>" à partir de
 * baseRef (défaut : HEAD courant). Retourne le snapshot.
 *
 * IMPORTANT : on PRÉSERVE la branche courante de l'utilisateur. Cette
 * fonction fait `git worktree add` à l'idéal, mais worktree nécessite
 * une dépendance disk + risque conflits. Pour simplifier la v1 :
 * `git stash` user-state puis `git checkout -b` puis on rendra possible
 * via `restoreUserState()`.
 *
 * Nom de branche normalisé : caractères non-alphanum remplacés par "-",
 * tronqué à 60 chars.
 */
export function createSandboxBranch(
  projectPath: string,
  workOrderId: string,
  baseRef?: string,
): SandboxBranch {
  verifyProjectPath(projectPath);
  const safeId = workOrderId.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 40);
  const ts = Date.now();
  const name = `sandbox/${safeId}-${ts}`;

  const base = baseRef ?? "HEAD";
  const baseSha = runGit(projectPath, ["rev-parse", base]).trim();

  // Checkout la nouvelle branche depuis base.
  runGit(projectPath, ["checkout", "-b", name, base]);

  return {
    name,
    baseSha,
    headSha: null,
    createdAt: new Date(ts).toISOString(),
  };
}

/** Capture le SHA HEAD courant après exécution. */
export function captureHeadSha(projectPath: string): string | null {
  verifyProjectPath(projectPath);
  try {
    return runGit(projectPath, ["rev-parse", "HEAD"]).trim();
  } catch {
    return null;
  }
}

/** Diff unifié entre baseSha et HEAD courant. Tronqué si > maxChars. */
export function captureDiff(
  projectPath: string,
  baseSha: string,
  maxChars = 50_000,
): { diff: string; truncated: boolean } {
  verifyProjectPath(projectPath);
  // --no-color pour pas avoir d'ANSI dans le diff
  const diff = runGit(projectPath, ["diff", "--no-color", baseSha, "HEAD"]);
  if (diff.length > maxChars) {
    return {
      diff: diff.slice(0, maxChars) + `\n\n[...tronqué (${diff.length} chars total)...]`,
      truncated: true,
    };
  }
  return { diff, truncated: false };
}

/**
 * Statistiques de diff : nb fichiers, additions, deletions.
 * Utilise `git diff --shortstat`.
 */
export function captureDiffStats(
  projectPath: string,
  baseSha: string,
): { additions: number; deletions: number; filesChanged: number } {
  verifyProjectPath(projectPath);
  // shortstat output : " 2 files changed, 10 insertions(+), 3 deletions(-)"
  const out = runGit(projectPath, ["diff", "--shortstat", baseSha, "HEAD"]).trim();
  if (!out) return { additions: 0, deletions: 0, filesChanged: 0 };
  const filesMatch = /(\d+) files? changed/.exec(out);
  const addMatch = /(\d+) insertions?\(\+\)/.exec(out);
  const delMatch = /(\d+) deletions?\(-\)/.exec(out);
  return {
    filesChanged: filesMatch ? Number(filesMatch[1]) : 0,
    additions: addMatch ? Number(addMatch[1]) : 0,
    deletions: delMatch ? Number(delMatch[1]) : 0,
  };
}

/** Liste les fichiers modifiés entre baseSha et HEAD. */
export function listChangedFiles(projectPath: string, baseSha: string): string[] {
  verifyProjectPath(projectPath);
  const out = runGit(projectPath, ["diff", "--name-only", baseSha, "HEAD"]).trim();
  return out ? out.split("\n").filter(Boolean) : [];
}

/**
 * Revient à la branche d'origine et supprime la branche éphémère.
 * Idempotent : si déjà supprimée ou pas sur la branche, ne crash pas.
 *
 * En cas de modifications non commitées sur la sandbox : `git checkout
 * -f` force le retour à originalBranch (les modifs sont perdues, ce
 * qui est OK car la branche éphémère sera supprimée).
 */
export function cleanupSandboxBranch(
  projectPath: string,
  branch: SandboxBranch,
  originalBranch: string,
): { cleaned: boolean; error?: string } {
  try {
    verifyProjectPath(projectPath);
    // Force checkout originalBranch (perd les modifs non commitées).
    try {
      runGit(projectPath, ["checkout", "-f", originalBranch]);
    } catch (err) {
      // Si originalBranch n'existe pas/plus, fallback main.
      try {
        runGit(projectPath, ["checkout", "-f", "main"]);
      } catch {
        return {
          cleaned: false,
          error: `Impossible de revenir sur ${originalBranch} ni main : ${String(err)}`,
        };
      }
    }
    // Supprime la branche.
    try {
      runGit(projectPath, ["branch", "-D", branch.name]);
    } catch {
      // Déjà supprimée ou jamais créée : OK.
    }
    return { cleaned: true };
  } catch (err) {
    return {
      cleaned: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Merge la branche éphémère vers la branche d'origine. Utilisé quand
 * Bibi APPROUVE après preview. Garde le merge propre (--no-ff pour
 * traçabilité).
 *
 * IMPORTANT : ne pousse PAS automatiquement vers remote. Bibi pousse
 * manuellement après le merge local s'il le souhaite.
 */
export function mergeSandboxBranch(
  projectPath: string,
  branch: SandboxBranch,
  originalBranch: string,
  message?: string,
): { merged: boolean; error?: string } {
  try {
    verifyProjectPath(projectPath);
    runGit(projectPath, ["checkout", originalBranch]);
    const msg = message ?? `Merge sandbox branch ${branch.name}`;
    runGit(projectPath, ["merge", "--no-ff", "-m", msg, branch.name]);
    // Cleanup après merge réussi.
    runGit(projectPath, ["branch", "-d", branch.name]);
    return { merged: true };
  } catch (err) {
    return {
      merged: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
