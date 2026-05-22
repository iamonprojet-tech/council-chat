// Git worktree manager pour isoler chaque job dans son propre arbre.
//
// Convention :
// - Répertoire racine des worktrees : BOBY_WORKTREE_DIR (défaut
//   `/var/lib/boby/worktrees`).
// - Chemin par job : `${rootDir}/${jobId}`.
// - Branche jet par job : `feat/job-${jobId}`, créée from `baseBranch`
//   (défaut `main`).
//
// Pourquoi des worktrees et pas des clones :
// - Partage du .git (storage léger, fetch unique).
// - Création/teardown ~instantané (pas de copy du .git, juste un checkout).
// - Branches isolées physiquement → un agent ne peut pas écraser le travail
//   d'un autre.
//
// Pourquoi le repo de base est paramétrable (BOBY_REPO_ROOT) :
// - Tests : on bosse dans un repo git temporaire.
// - Multi-repo (futur) : un job peut viser un autre projet que council-chat.

import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";

export interface WorktreeOptions {
  /** Racine du repo dont on dérive les worktrees. Défaut: BOBY_REPO_ROOT ou cwd. */
  repoRoot?: string;
  /** Racine des worktrees. Défaut: BOBY_WORKTREE_DIR ou /var/lib/boby/worktrees. */
  worktreeRoot?: string;
  /** Branche de base (défaut: main). */
  baseBranch?: string;
}

export interface JobWorktree {
  jobId: string;
  path: string;
  branch: string;
}

function repoRoot(opts?: WorktreeOptions): string {
  return opts?.repoRoot ?? process.env.BOBY_REPO_ROOT ?? process.cwd();
}

function worktreeRoot(opts?: WorktreeOptions): string {
  return (
    opts?.worktreeRoot ??
    process.env.BOBY_WORKTREE_DIR ??
    "/var/lib/boby/worktrees"
  );
}

function baseBranch(opts?: WorktreeOptions): string {
  return opts?.baseBranch ?? "main";
}

/**
 * Crée un worktree pour un job. Idempotent : si le worktree existe déjà
 * pour ce jobId, retourne l'existant (utile pour reprises après crash).
 */
export function createJobWorktree(
  jobId: string,
  opts?: WorktreeOptions,
): JobWorktree {
  const path = resolve(worktreeRoot(opts), jobId);
  const branch = `feat/job-${jobId}`;
  if (existsSync(path)) {
    // Déjà créé — on assume que c'est le même job (jobId est UUID).
    return { jobId, path, branch };
  }
  const base = baseBranch(opts);
  // `git worktree add -b feat/job-{jobId} {path} {base}` : crée la branche
  // et le worktree en une seule commande.
  runGit(opts, ["worktree", "add", "-b", branch, path, base]);
  return { jobId, path, branch };
}

/**
 * Retire le worktree et supprime la branche jet. Idempotent : ignore les
 * erreurs si le worktree n'existe déjà plus.
 */
export function teardownJobWorktree(
  jobId: string,
  opts?: WorktreeOptions,
): void {
  const path = resolve(worktreeRoot(opts), jobId);
  const branch = `feat/job-${jobId}`;
  if (existsSync(path)) {
    // --force pour passer outre les changements non-commités (un agent
    // qui crash en plein milieu d'un patch ne doit pas bloquer le teardown).
    // PAS allowFail : si le remove échoue alors que le chemin existe, c'est
    // une vraie erreur (locked dir, permission, corruption) qu'il faut voir.
    // Sinon pruneOrphanWorktrees reporte le job comme nettoyé alors que le
    // directory traîne, et une future createJobWorktree le traitera comme
    // valide (state stale). Fix audit Codex T#4 P2.
    runGit(opts, ["worktree", "remove", "--force", path]);
    if (existsSync(path)) {
      throw new Error(
        `teardownJobWorktree: ${path} existe encore après git worktree remove --force`,
      );
    }
  }
  // Cleanup référence après suppression manuelle éventuelle du répertoire.
  runGit(opts, ["worktree", "prune"], { allowFail: true });
  // Supprime la branche jet (si elle existe encore — allowFail OK : branch -D
  // "échoue" si la branche n'existe pas, c'est attendu).
  runGit(opts, ["branch", "-D", branch], { allowFail: true });
}

/**
 * Liste les worktrees actifs (parsé du `git worktree list --porcelain`).
 * Retourne uniquement ceux dans worktreeRoot (filtre les autres pour
 * éviter de prune les worktrees système).
 */
export function listJobWorktrees(opts?: WorktreeOptions): JobWorktree[] {
  const out = runGit(opts, ["worktree", "list", "--porcelain"]);
  const root = resolve(worktreeRoot(opts));
  const results: JobWorktree[] = [];
  let currentPath: string | null = null;
  let currentBranch: string | null = null;
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) {
      if (currentPath && currentBranch) {
        const jobId = extractJobIdFromPath(currentPath, root);
        if (jobId) {
          results.push({ jobId, path: currentPath, branch: currentBranch });
        }
      }
      currentPath = line.slice("worktree ".length).trim();
      currentBranch = null;
    } else if (line.startsWith("branch ")) {
      // Format: "branch refs/heads/feat/job-xxx"
      currentBranch = line.slice("branch refs/heads/".length).trim();
    }
  }
  if (currentPath && currentBranch) {
    const jobId = extractJobIdFromPath(currentPath, root);
    if (jobId) {
      results.push({ jobId, path: currentPath, branch: currentBranch });
    }
  }
  return results;
}

/**
 * Supprime les worktrees orphelins (existent sur disque mais dont le
 * jobId n'est pas dans l'ensemble fourni). À appeler au démarrage avec
 * l'ensemble des jobs non-terminaux pour récupérer après un crash.
 *
 * Renvoie la liste des jobIds nettoyés.
 */
export function pruneOrphanWorktrees(
  activeJobIds: ReadonlySet<string>,
  opts?: WorktreeOptions,
): string[] {
  const active = listJobWorktrees(opts);
  const removed: string[] = [];
  for (const wt of active) {
    if (!activeJobIds.has(wt.jobId)) {
      teardownJobWorktree(wt.jobId, opts);
      removed.push(wt.jobId);
    }
  }
  return removed;
}

// --- Internes -------------------------------------------------------------

interface RunOptions {
  allowFail?: boolean;
}

function runGit(
  opts: WorktreeOptions | undefined,
  args: string[],
  runOpts: RunOptions = {},
): string {
  const cwd = repoRoot(opts);
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (res.status !== 0) {
    if (runOpts.allowFail) return res.stdout ?? "";
    const cmd = `git ${args.join(" ")}`;
    throw new Error(
      `${cmd} a échoué (cwd=${cwd}, status=${res.status}):\n${res.stderr ?? ""}`,
    );
  }
  return res.stdout;
}

function extractJobIdFromPath(path: string, root: string): string | null {
  // path = `${root}/${jobId}` — on extrait jobId si path est bien sous root.
  let resolved = resolve(path);
  let rootResolved = resolve(root);
  try {
    resolved = realpathSync(resolved);
  } catch {}
  try {
    rootResolved = realpathSync(rootResolved);
  } catch {}
  if (!resolved.startsWith(rootResolved + "/")) {
    return null;
  }
  const rest = resolved.slice(rootResolved.length + 1);
  // Si le job a des sous-répertoires, on ne prend que le premier segment.
  return rest.split("/")[0] || null;
}
