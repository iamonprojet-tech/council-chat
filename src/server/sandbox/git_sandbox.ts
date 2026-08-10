// Helpers Git pour worktrees éphémères (Pre-execution sandbox).
//
// CHANGEMENT MAJEUR vs version initiale (suite audit Codex + Gemini) :
// on n'utilise PLUS `git checkout` dans le worktree principal — on crée
// un WORKTREE ISOLÉ via `git worktree add` dans `data/sandboxes/<woId>/`.
//
// Bénéfices :
//   - Worktree principal de Bibi INTACT (zéro perte de WIP local)
//   - Plusieurs sandboxes en parallèle (un worktree distinct chacune)
//   - capture diff inclut TOUTES les modifs (auto-commit avant capture)
//
// Sécurité :
//   - isPathAllowed obligatoire AVANT toute commande
//   - execFileSync sans shell (array d'args)
//   - baseRef refusé s'il commence par "-" (anti flag injection)

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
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

/** Vérifie projet : existe, dans allowlist, repo git. */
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

/**
 * Refuse les baseRef qui ressemblent à des flags git pour éviter
 * l'injection de --all, --help, etc. Suite audit Gemini PR #22.
 */
function sanitizeBaseRef(baseRef: string | undefined): string {
  if (!baseRef) return "HEAD";
  if (baseRef.startsWith("-")) {
    throw new Error(`baseRef invalide (flag refusé) : ${baseRef}`);
  }
  // Limite raisonnable de longueur pour éviter abus.
  if (baseRef.length > 200) {
    throw new Error(`baseRef trop long : ${baseRef.length} > 200`);
  }
  return baseRef;
}

export function currentSha(projectPath: string): string {
  verifyProjectPath(projectPath);
  return runGit(projectPath, ["rev-parse", "HEAD"]).trim();
}

export function currentBranch(projectPath: string): string {
  verifyProjectPath(projectPath);
  return runGit(projectPath, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
}

/** Base dir pour les worktrees sandbox (hors repo principal). */
function sandboxesRoot(): string {
  return resolve(process.cwd(), "data", "sandboxes");
}

/**
 * Crée un WORKTREE ISOLÉ pour le work order dans data/sandboxes/<woId>/.
 * La branche éphémère est créée sur ce worktree, jamais sur le
 * principal. Le worktree principal de Bibi reste INTACT.
 */
export function createSandboxWorktree(
  projectPath: string,
  workOrderId: string,
  baseRef?: string,
): SandboxBranch {
  verifyProjectPath(projectPath);
  const safeBase = sanitizeBaseRef(baseRef);
  const safeId = workOrderId.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 40);
  const ts = Date.now();
  const branchName = `sandbox/${safeId}-${ts}`;
  const worktreePath = resolve(sandboxesRoot(), `${safeId}-${ts}`);

  // Crée le dossier parent s'il n'existe pas.
  mkdirSync(sandboxesRoot(), { recursive: true });

  // Refuse si le worktreePath existe déjà (collision improbable mais
  // bloque pour ne jamais détruire).
  if (existsSync(worktreePath)) {
    throw new Error(`Worktree path existe déjà : ${worktreePath}`);
  }

  const originalBranch = currentBranch(projectPath);
  const baseSha = runGit(projectPath, ["rev-parse", safeBase]).trim();

  // git worktree add -b <branch> <path> <baseRef>
  // → crée le dossier worktree avec un checkout sur une nouvelle branche
  //   créée depuis baseRef. Le repo principal n'est PAS touché.
  runGit(projectPath, [
    "worktree", "add",
    "-b", branchName,
    worktreePath,
    safeBase,
  ]);

  return {
    name: branchName,
    worktreePath,
    baseSha,
    headSha: null,
    originalBranch,
    createdAt: new Date(ts).toISOString(),
  };
}

/**
 * Auto-commit toutes les modifications dans le worktree avant capture.
 * Inclut les fichiers untracked (anti-faille Codex : sans ça, `captureDiff`
 * ignorait les modifs unstaged).
 *
 * Si rien à committer, ne fait rien (git refuse les commits vides
 * sans --allow-empty, on ignore l'erreur).
 */
export function autoCommitWorktree(branch: SandboxBranch, message?: string): string | null {
  if (!existsSync(branch.worktreePath)) return null;
  try {
    runGit(branch.worktreePath, ["add", "-A"]);
    const status = runGit(branch.worktreePath, ["status", "--porcelain"]).trim();
    if (!status) {
      // Rien à committer.
      return null;
    }
    runGit(branch.worktreePath, [
      "commit",
      "-m", message ?? `sandbox auto-commit: ${branch.name}`,
      "--no-verify", // évite les hooks pre-commit qui pourraient bloquer
    ]);
    return captureHeadSha(branch.worktreePath);
  } catch {
    return null;
  }
}

export function captureHeadSha(worktreePath: string): string | null {
  try {
    return runGit(worktreePath, ["rev-parse", "HEAD"]).trim();
  } catch {
    return null;
  }
}

/** Diff entre baseSha et HEAD du worktree, tronqué. */
export function captureDiff(
  worktreePath: string,
  baseSha: string,
  maxChars = 50_000,
): { diff: string; truncated: boolean } {
  const diff = runGit(worktreePath, ["diff", "--no-color", baseSha, "HEAD"]);
  if (diff.length > maxChars) {
    return {
      diff: diff.slice(0, maxChars) + `\n\n[...tronqué (${diff.length} chars total)...]`,
      truncated: true,
    };
  }
  return { diff, truncated: false };
}

export function captureDiffStats(
  worktreePath: string,
  baseSha: string,
): { additions: number; deletions: number; filesChanged: number } {
  const out = runGit(worktreePath, ["diff", "--shortstat", baseSha, "HEAD"]).trim();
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

export function listChangedFiles(worktreePath: string, baseSha: string): string[] {
  const out = runGit(worktreePath, ["diff", "--name-only", baseSha, "HEAD"]).trim();
  return out ? out.split("\n").filter(Boolean) : [];
}

/**
 * Supprime le worktree sandbox et la branche éphémère.
 * Idempotent : ne crash pas si déjà supprimés.
 *
 * IMPORTANT : ne touche JAMAIS au worktree principal — le user-state
 * de Bibi est intact par construction.
 */
export function cleanupSandboxWorktree(
  projectPath: string,
  branch: SandboxBranch,
): { cleaned: boolean; error?: string } {
  try {
    verifyProjectPath(projectPath);

    // git worktree remove --force (force pour ignorer modifs non-commit)
    try {
      runGit(projectPath, ["worktree", "remove", "--force", branch.worktreePath]);
    } catch {
      // worktree déjà supprimé ou jamais ajouté côté git : on supprime
      // le dossier à la main et on continue.
      try {
        if (existsSync(branch.worktreePath)) {
          rmSync(branch.worktreePath, { recursive: true, force: true });
        }
      } catch { /* best-effort */ }
    }

    // Supprime la branche associée.
    try {
      runGit(projectPath, ["branch", "-D", branch.name]);
    } catch {
      // Déjà supprimée : OK.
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
 * Merge la branche sandbox vers `originalBranch` DANS LE WORKTREE
 * PRINCIPAL (projectPath). Puis nettoie le worktree sandbox.
 *
 * Vérifications (anti-TOCTOU, audit Codex) :
 *   - La branche pointe encore sur `expectedHeadSha` (si fourni)
 *   - originalBranch existe encore
 *   - Pas de modifs en cours sur originalBranch (sinon refus)
 *
 * Ne pousse PAS vers remote.
 */
export function mergeSandboxWorktree(
  projectPath: string,
  branch: SandboxBranch,
  opts: {
    expectedHeadSha?: string;
    message?: string;
  } = {},
): { merged: boolean; error?: string } {
  try {
    verifyProjectPath(projectPath);

    // TOCTOU check : la branche pointe-t-elle toujours sur l'expected SHA ?
    if (opts.expectedHeadSha) {
      const current = runGit(projectPath, [
        "rev-parse", branch.name,
      ]).trim();
      if (current !== opts.expectedHeadSha) {
        return {
          merged: false,
          error:
            `TOCTOU détecté : branche ${branch.name} pointe sur ${current} ` +
            `au lieu de l'expected ${opts.expectedHeadSha} (modifiée entre ` +
            `la review et le merge)`,
        };
      }
    }

    // Vérifie que originalBranch existe.
    try {
      runGit(projectPath, ["rev-parse", "--verify", branch.originalBranch]);
    } catch {
      return {
        merged: false,
        error: `originalBranch "${branch.originalBranch}" n'existe plus`,
      };
    }

    // Refuse si le worktree principal a des modifs en cours.
    const status = runGit(projectPath, ["status", "--porcelain"]).trim();
    if (status) {
      return {
        merged: false,
        error:
          `Le worktree principal a des modifs non-commit. ` +
          `Commit ou stash avant d'approuver une sandbox.`,
      };
    }

    // Checkout originalBranch dans le worktree principal (safe, pas dirty).
    runGit(projectPath, ["checkout", branch.originalBranch]);
    const msg = opts.message ?? `Merge sandbox branch ${branch.name}`;
    try {
      runGit(projectPath, ["merge", "--no-ff", "-m", msg, branch.name]);
    } catch (mergeErr) {
      // Un merge en conflit laisse le dépôt PRINCIPAL en état intermédiaire,
      // avec marqueurs de conflit dans les fichiers. Sans ce `--abort`, un
      // refus de fusion laissait Bibi avec un dépôt à moitié fusionné à
      // réparer à la main (cross-review Codex).
      try {
        runGit(projectPath, ["merge", "--abort"]);
      } catch { /* pas de merge en cours : rien à annuler */ }
      return {
        merged: false,
        error:
          `Merge impossible (conflit ou refus git) : ${
            mergeErr instanceof Error ? mergeErr.message : String(mergeErr)
          }. Le dépôt a été remis dans son état d'avant la tentative ; le ` +
          `worktree sandbox est conservé.`,
      };
    }

    // Cleanup worktree + branche après merge réussi.
    cleanupSandboxWorktree(projectPath, branch);

    return { merged: true };
  } catch (err) {
    return {
      merged: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
