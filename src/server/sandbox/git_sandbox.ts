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
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { sandboxesRoot } from "../data_root.ts";
import { isPathAllowed } from "../executor.ts";
import { assertUnderProjectsRoot } from "../projects/workspace.ts";
import type { SandboxBranch } from "./types.ts";

const GIT = "/usr/bin/git";

function runGit(cwd: string, args: string[], timeoutMs?: number, input?: string): string {
  if (timeoutMs === undefined) timeoutMs = 30_000;
  try {
    return execFileSync(GIT, [
      "-c", "core.hooksPath=/dev/null",
      "-c", "core.fsmonitor=false",
      "-c", "commit.gpgSign=false",
      "-c", "merge.gpgSign=false",
      ...args,
    ], {
      cwd,
      timeout: timeoutMs,
      encoding: "utf8",
      input,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        HOME: "/nonexistent-boby-git-home",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_ATTR_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_OPTIONAL_LOCKS: "0",
      },
    }).toString();
  } catch (err) {
    const e = err as { stderr?: Buffer; message?: string };
    const stderr = e.stderr ? e.stderr.toString().trim() : (e.message ?? "git error");
    throw new Error(stderr);
  }
}

function assertSafeSandboxPath(path: string): void {
  const root = ensureSafeSandboxesRoot();
  const target = resolve(path);
  const parent = existsSync(target) ? realpathSync(target) : resolve(target);
  if (parent === root || !parent.startsWith(root + "/")) {
    throw new Error(`Chemin sandbox hors racine autorisée : ${parent}`);
  }
}

function assertSafeBranchName(name: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}$/.test(name) || name.includes("..") || name.includes("//")) {
    throw new Error(`Nom de branche sandbox invalide : ${name}`);
  }
}

function sandboxChangedPaths(worktreePath: string): string[] {
  // `git status` peut déjà lancer un filter.clean/process. ls-files ne lit que
  // l'index + les noms du worktree, sans convertir leur contenu.
  const raw = runGit(worktreePath, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  return [...new Set(raw.split("\0").filter(Boolean))];
}

function assertNoCustomGitDrivers(worktreePath: string): void {
  const configNames = runGit(worktreePath, ["config", "--local", "--name-only", "--list"])
    .split("\n")
    .filter(Boolean);
  const dangerousConfig = configNames.find((name) =>
    /^core\.worktree$/i.test(name) ||
    /^filter\..+\.(?:clean|smudge|process)$/i.test(name) ||
    /^merge\..+\.driver$/i.test(name) ||
    /^diff\..+\.(?:command|textconv)$/i.test(name));
  if (dangerousConfig) {
    throw new Error(`Driver Git local interdit : ${dangerousConfig}`);
  }
  const paths = sandboxChangedPaths(worktreePath);
  if (paths.length === 0) return;
  const raw = runGit(
    worktreePath,
    ["check-attr", "-z", "--stdin", "filter", "diff", "merge"],
    30_000,
    `${paths.join("\0")}\0`,
  );
  const values = raw.split("\0");
  for (let index = 0; index + 2 < values.length; index += 3) {
    const [path, attribute, value] = values.slice(index, index + 3);
    const safe = value === "unspecified" || value === "unset" ||
      ((attribute === "diff" || attribute === "merge") && value === "set");
    if (safe) continue;
    throw new Error(`Driver Git externe interdit pour ${path}: ${attribute}=${value}`);
  }
}

/**
 * Préflight Git sans checkout ni lecture transformée. Il doit passer AVANT la
 * consommation humaine : `git worktree add` peut sinon lancer un smudge/process
 * configuré par le dépôt sur l'hôte.
 */
export function preflightSandboxProject(projectPath: string): void {
  verifyProjectPath(projectPath);
  assertNoCustomGitDrivers(projectPath);
}

/** Vérifie projet : existe, dans allowlist, repo git. */
export function verifyProjectPath(projectPath: string): void {
  if (!existsSync(projectPath)) {
    throw new Error(`Project path n'existe pas : ${projectPath}`);
  }
  let managedProject = false;
  try {
    assertUnderProjectsRoot(realpathSync(projectPath));
    managedProject = true;
  } catch { /* hors racine Projet gérée : l'allowlist executor reste requise */ }
  if (!managedProject && !isPathAllowed(projectPath)) {
    throw new Error(`Project path hors allowlist : ${projectPath}`);
  }
  const gitMarker = resolve(projectPath, ".git");
  if (!existsSync(gitMarker)) {
    throw new Error(`Pas un repo git : ${gitMarker} absent`);
  }
  if (lstatSync(gitMarker).isSymbolicLink()) {
    throw new Error(`Dépôt Git non canonique : ${gitMarker} est un lien symbolique`);
  }

  // `core.worktree` peut faire suivre toutes les commandes Git vers un autre
  // dossier que celui autorisé. On lie donc explicitement le worktree, le
  // git-dir et le common-dir au chemin canonique AVANT toute opération hôte.
  const projectReal = realpathSync(projectPath);
  const topLevel = realpathSync(runGit(projectPath, ["rev-parse", "--show-toplevel"]).trim());
  if (topLevel !== projectReal) {
    throw new Error(`Worktree Git hors projet autorisé : ${topLevel} (attendu ${projectReal})`);
  }
  const expectedGitDir = realpathSync(gitMarker);
  const gitDir = realpathSync(runGit(projectPath, ["rev-parse", "--absolute-git-dir"]).trim());
  const commonDir = realpathSync(runGit(
    projectPath,
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
  ).trim());
  const insideExpectedGitDir = (path: string): boolean =>
    path === expectedGitDir || path.startsWith(expectedGitDir + sep);
  if (!insideExpectedGitDir(gitDir) || !insideExpectedGitDir(commonDir)) {
    throw new Error(
      `Métadonnées Git hors projet autorisé : git-dir=${gitDir}, common-dir=${commonDir}`,
    );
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

function ensureSafeSandboxesRoot(): string {
  // Racine surchargeable (BOBY_SANDBOXES_ROOT / BOBY_DATA_ROOT) — BOBY-AUDIT-0009.
  // Défaut prod inchangé : <cwd>/data/sandboxes.
  const root = sandboxesRoot();
  const parent = dirname(root);
  if (existsSync(parent) && lstatSync(parent).isSymbolicLink()) {
    throw new Error(`Racine data symlink interdite : ${parent}`);
  }
  if (existsSync(root) && lstatSync(root).isSymbolicLink()) {
    throw new Error(`Racine sandboxes symlink interdite : ${root}`);
  }
  mkdirSync(root, { recursive: true });
  const real = realpathSync(root);
  if (real !== root) throw new Error(`Racine sandboxes non canonique : ${real}`);
  return real;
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
  preflightSandboxProject(projectPath);
  const safeBase = sanitizeBaseRef(baseRef);
  const safeId = workOrderId.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 40);
  const ts = Date.now();
  const branchName = `sandbox/${safeId}-${ts}`;
  const root = ensureSafeSandboxesRoot();
  const worktreePath = resolve(root, `${safeId}-${ts}`);

  // Crée le dossier parent s'il n'existe pas.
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
  assertSafeSandboxPath(branch.worktreePath);
  assertNoCustomGitDrivers(branch.worktreePath);
  runGit(branch.worktreePath, ["add", "-A"]);
  const status = runGit(branch.worktreePath, ["status", "--porcelain"]).trim();
  if (!status) {
    // Rien à committer.
    branch.headSha = captureHeadSha(branch.worktreePath);
    return null;
  }
  runGit(branch.worktreePath, [
    "-c", "user.name=boby",
    "-c", "user.email=boby@council-chat.local",
    "commit",
    "-m", message ?? `sandbox auto-commit: ${branch.name}`,
    "--no-verify",
  ]);
  const headSha = runGit(branch.worktreePath, ["rev-parse", "HEAD"]).trim();
  branch.headSha = headSha;
  return headSha;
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
  assertSafeSandboxPath(worktreePath);
  const diff = runGit(worktreePath, ["diff", "--no-ext-diff", "--no-textconv", "--no-color", baseSha, "HEAD"]);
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
  assertSafeSandboxPath(worktreePath);
  const out = runGit(worktreePath, ["diff", "--no-ext-diff", "--no-textconv", "--shortstat", baseSha, "HEAD"]).trim();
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
  assertSafeSandboxPath(worktreePath);
  const out = runGit(worktreePath, ["diff", "--no-ext-diff", "--no-textconv", "--name-only", baseSha, "HEAD"]).trim();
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
  expectedHeadSha?: string,
): { cleaned: boolean; error?: string } {
  if (expectedHeadSha === undefined) expectedHeadSha = branch.headSha ?? branch.baseSha;
  try {
    verifyProjectPath(projectPath);
    assertSafeSandboxPath(branch.worktreePath);
    assertSafeBranchName(branch.name);
    if (!/^[0-9a-f]{40,64}$/.test(expectedHeadSha)) {
      throw new Error("SHA attendu invalide pour le nettoyage sandbox");
    }

    let branchExists = false;
    try {
      const current = runGit(projectPath, ["rev-parse", "--verify", `refs/heads/${branch.name}`]).trim();
      branchExists = true;
      if (current !== expectedHeadSha) {
        throw new Error(
          `Nettoyage refusé : ${branch.name} pointe sur ${current}, ${expectedHeadSha} attendu`,
        );
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Nettoyage refusé")) throw error;
      branchExists = false; // branche déjà absente : idempotent
    }

    // git worktree remove --force (force pour ignorer modifs non-commit)
    try {
      runGit(projectPath, ["worktree", "remove", "--force", branch.worktreePath]);
    } catch {
      // worktree déjà supprimé ou jamais ajouté côté git : on supprime
      // le dossier à la main et on continue.
      if (existsSync(branch.worktreePath)) {
        rmSync(branch.worktreePath, { recursive: true, force: true });
      }
      runGit(projectPath, ["worktree", "prune"]);
    }

    // Supprime la branche associée.
    if (branchExists) {
      // Suppression compare-and-swap : si un autre processus repointe la
      // branche après notre lecture, update-ref refuse au lieu de supprimer
      // une référence que le juge humain n'a jamais approuvée.
      runGit(projectPath, ["update-ref", "-d", `refs/heads/${branch.name}`, expectedHeadSha]);
    }

    if (existsSync(branch.worktreePath)) {
      return { cleaned: false, error: `Worktree toujours présent après nettoyage : ${branch.worktreePath}` };
    }
    try {
      runGit(projectPath, ["rev-parse", "--verify", `refs/heads/${branch.name}`]);
      return { cleaned: false, error: `Branche sandbox toujours présente : ${branch.name}` };
    } catch {
      // Absence prouvée.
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
    assertSafeSandboxPath(branch.worktreePath);
    assertSafeBranchName(branch.name);
    assertNoCustomGitDrivers(branch.worktreePath);

    if (currentBranch(projectPath) !== branch.originalBranch) {
      return {
        merged: false,
        error: `Branche principale changée depuis la création (${branch.originalBranch} attendu).`,
      };
    }
    const primaryHead = runGit(projectPath, ["rev-parse", "HEAD"]).trim();
    if (primaryHead !== branch.baseSha) {
      return {
        merged: false,
        error:
          `HEAD principal changé depuis la création de la sandbox ` +
          `(${branch.baseSha} attendu, ${primaryHead} observé).`,
      };
    }

    // TOCTOU check : la branche pointe-t-elle toujours sur l'expected SHA ?
    if (opts.expectedHeadSha) {
      if (!/^[0-9a-f]{40,64}$/.test(opts.expectedHeadSha)) {
        return { merged: false, error: "SHA sandbox attendu invalide" };
      }
      try {
        runGit(projectPath, ["cat-file", "-e", `${opts.expectedHeadSha}^{commit}`]);
      } catch {
        return { merged: false, error: "Commit sandbox attendu introuvable" };
      }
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

    if (!opts.expectedHeadSha) {
      return { merged: false, error: "SHA sandbox attendu obligatoire" };
    }
    const msg = opts.message ?? `Merge sandbox branch ${branch.name}`;
    const mergeTarget = opts.expectedHeadSha;
    try {
      runGit(projectPath, ["merge", "--no-ff", "-m", msg, mergeTarget]);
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
    const cleanup = cleanupSandboxWorktree(projectPath, branch, opts.expectedHeadSha);

    return { merged: true, ...(cleanup.cleaned ? {} : { error: cleanup.error }) };
  } catch (err) {
    return {
      merged: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
