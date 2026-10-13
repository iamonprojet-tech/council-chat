// Git worktree manager pour isoler chaque job dans son propre arbre.
//
// Convention :
// - Répertoire racine des worktrees : BOBY_WORKTREE_DIR (défaut
//   `/var/lib/boby/worktrees`).
// - Chemin par job : `${rootDir}/${jobId}`.
// - Nom logique de livraison : `feat/job-${jobId}` ; aucune ref locale n'est
//   créée. Le worktree reste détaché sur sa base immuable.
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
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import {
  assertManagedWorktreeRootIntegrity,
  assertTrustedHostGitMutationBoundary,
} from "./sealed_workspace.ts";
import { isTerminalState, type JobState } from "./state-machine.ts";

const GIT = "/usr/bin/git";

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
  /** SHA de départ à persister avant toute exécution agent. */
  baseSha: string;
  /** Propreté PROUVÉE au retour : `git status --porcelain=v1` vide. */
  clean: boolean;
  /** True si un worktree sale a été détruit puis recréé. */
  recreated: boolean;
  /** Statut porcelain constaté avant recréation (diagnostic, vide sinon). */
  dirtyBefore: string;
}

export interface OrphanQuarantineResult {
  quarantined: boolean;
  path: string;
  quarantinePath?: string;
  reason: string;
}

export function quarantineJobDecision(job: { currentState: string } | null): { allowed: boolean; error?: string } {
  if (job && !isTerminalState(job.currentState as JobState)) {
    return { allowed: false, error: "quarantaine refusée : run encore actif" };
  }
  return { allowed: true };
}

/**
 * Déplace explicitement un résidu non rattaché vers une zone récupérable.
 * Aucun déplacement automatique : Git et l'appelant doivent prouver
 * l'absence d'attachement actif avant la mutation.
 */
export function quarantineOrphanWorktree(
  jobId: string,
  opts: WorktreeOptions & { activeJobIds?: readonly string[] },
  audit: (event: { jobId: string; path: string; quarantinePath: string; reason: string }) => void,
): OrphanQuarantineResult {
  assertTrustedRepo(opts);
  const root = trustedWorktreeRoot(opts);
  const path = jobPath(jobId, opts);
  if (opts.activeJobIds?.includes(jobId)) {
    return { quarantined: false, path, reason: "run actif rattaché" };
  }
  if (!existsSync(path)) return { quarantined: false, path, reason: "cible absente" };
  const listed = runGit(opts, ["worktree", "list", "--porcelain"]);
  if (listed.split("\n").some((line) => line === `worktree ${path}`)) {
    return { quarantined: false, path, reason: "worktree encore enregistré par Git" };
  }
  const quarantineRoot = join(root, ".quarantine");
  mkdirSync(quarantineRoot, { recursive: true, mode: 0o700 });
  const quarantinePath = join(quarantineRoot, `${basename(path)}-${Date.now()}`);
  renameSync(path, quarantinePath);
  const reason = "chemin présent, absent du registre Git et sans run actif";
  audit({ jobId, path, quarantinePath, reason });
  return { quarantined: true, path, quarantinePath, reason };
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

function trustedWorktreeRoot(opts?: WorktreeOptions): string {
  const root = resolve(worktreeRoot(opts));
  const info = lstatSync(root);
  if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(root) !== root ||
      (typeof process.getuid === "function" && info.uid !== process.getuid()) ||
      (info.mode & 0o022) !== 0) {
    throw new Error(`Racine worktrees non fiable : ${root}`);
  }
  return root;
}

const SAFE_JOB_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

function jobPath(jobId: string, opts?: WorktreeOptions): string {
  if (!SAFE_JOB_ID.test(jobId)) {
    throw new Error(`jobId worktree invalide : ${jobId}`);
  }
  const root = trustedWorktreeRoot(opts);
  const path = resolve(root, jobId);
  if (relative(root, path) !== jobId) {
    throw new Error(`Chemin worktree hors racine : ${path}`);
  }
  return path;
}

/**
 * Chemin du worktree d'un job — SOURCE UNIQUE DE VÉRITÉ.
 *
 * Le pipeline le recalculait par concaténation de chaînes
 * (`${BOBY_WORKTREE_DIR}/${jobId}`), sans `resolve()` ni contrôle de `jobId` :
 * deux définitions du même chemin, dont une non durcie.
 */
export function jobWorktreePath(jobId: string, opts?: WorktreeOptions): string {
  return jobPath(jobId, opts);
}

function assertExistingJobWorktree(
  jobId: string,
  path: string,
  branch: string,
  opts?: WorktreeOptions,
): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Worktree existant non fiable : ${path}`);
  }
  const realRoot = trustedWorktreeRoot(opts);
  const realPath = realpathSync(path);
  if (relative(realRoot, realPath) !== jobId) {
    throw new Error(`Worktree existant hors racine canonique : ${realPath}`);
  }
  const dotGit = resolve(path, ".git");
  const dotGitStat = lstatSync(dotGit);
  if (dotGitStat.isSymbolicLink() || !dotGitStat.isFile() ||
      dotGitStat.size < 1 || dotGitStat.size > 4_096) {
    throw new Error(`Pointeur .git worktree non fiable : ${dotGit}`);
  }
  const pointer = readFileSync(dotGit, "utf8");
  const match = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(pointer);
  if (!match || !resolve(match[1]!).startsWith("/")) {
    throw new Error(`Pointeur .git worktree invalide : ${dotGit}`);
  }
  const top = realpathSync(runGit(opts, ["-C", path, "rev-parse", "--show-toplevel"]).trim());
  if (top !== realPath) {
    throw new Error(`Top-level Git inattendu pour ${path} : ${top}`);
  }
  const currentRef = runGit(
    opts,
    ["-C", path, "symbolic-ref", "-q", "HEAD"],
    { allowFail: true },
  ).trim();
  if (currentRef !== "") {
    throw new Error(`Worktree job non détaché : ${currentRef}`);
  }
  const logicalRef = runGit(
    opts,
    ["rev-parse", "--verify", `refs/heads/${branch}`],
    { allowFail: true },
  ).trim();
  if (logicalRef !== "") {
    throw new Error(`Ref locale interdite pour le worktree détaché : ${branch}`);
  }
  const actualSha = runGit(opts, ["-C", path, "rev-parse", "HEAD"]).trim();
  if (!/^[0-9a-f]{40,64}$/.test(actualSha)) {
    throw new Error(`SHA worktree incohérent pour ${jobId}`);
  }
  const mainCommon = realpathSync(
    runGit(opts, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim(),
  );
  const worktreeCommon = realpathSync(
    runGit(opts, ["-C", path, "rev-parse", "--path-format=absolute", "--git-common-dir"]).trim(),
  );
  if (mainCommon !== worktreeCommon) {
    throw new Error(`Worktree ${jobId} non rattaché au dépôt attendu`);
  }
  const pointedGitDir = realpathSync(match[1]!);
  const actualGitDir = realpathSync(
    runGit(opts, ["-C", path, "rev-parse", "--absolute-git-dir"]).trim(),
  );
  if (pointedGitDir !== actualGitDir) {
    throw new Error(`Pointeur .git incohérent pour ${jobId}`);
  }
  const worktreesDir = realpathSync(resolve(mainCommon, "worktrees"));
  const gitDirEntry = relative(worktreesDir, actualGitDir);
  if (!gitDirEntry || gitDirEntry.startsWith("..") || gitDirEntry.includes("/")) {
    throw new Error(`git-dir worktree hors dépôt attendu : ${actualGitDir}`);
  }
}

function pathEntryExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Le create détaché ne doit modifier aucune ref. Après un checkout échoué, on
 * ne déclare la compensation prouvée que si cible, registre et ref logique
 * sont tous restés absents.
 */
function compensateFailedWorktreeCreate(
  path: string,
  branch: string,
  managedRoot: string,
  opts?: WorktreeOptions,
): void {
  assertTrustedRepo(opts);
  assertManagedWorktreeRootIntegrity(managedRoot);
  if (pathEntryExists(path)) {
    throw new Error("cible partielle présente après échec de création");
  }
  const ref = `refs/heads/${branch}`;
  const currentSha = runGit(opts, ["rev-parse", "--verify", ref], { allowFail: true }).trim();
  if (currentSha !== "") {
    throw new Error("ref logique créée après échec du worktree détaché");
  }
  for (const line of runGit(opts, ["worktree", "list", "--porcelain"]).split("\n")) {
    if (line === `worktree ${path}`) {
      throw new Error("worktree partiel encore enregistré après échec");
    }
  }
}

/**
 * État de propreté d'un worktree : `git status --porcelain=v1` intégral.
 * Chaîne vide = propre. Volontairement brut : les résidus réels observés
 * (`?? boby-task.md`, `A  boby-task.md`) doivent apparaître tels quels dans
 * les diagnostics et dans le ledger.
 */
export function worktreeStatus(path: string, opts?: WorktreeOptions): string {
  // Surtout PAS de `trim()` : le porcelain est positionnel — colonne 1 = index,
  // colonne 2 = arbre de travail. Rogner le début transformerait ` M fichier`
  // (modifié non indexé) en `M fichier` (modifié indexé), deux états distincts.
  // Seuls les retours à la ligne de fin sont retirés.
  return runGit(opts, ["-C", path, "status", "--porcelain=v1"]).replace(/\n+$/, "");
}

/**
 * Crée un worktree pour un job, ou en REPART PROPRE.
 *
 * Correction du 2026-08-20 (NO-GO B). Avant : le répertoire existant était
 * réutilisé tel quel dès qu'il était identitairement valide — jamais de test de
 * propreté. Les cinq worktrees historiques réels portent tous un résidu
 * (`?? boby-task.md` ×2, `A  boby-task.md` ×3), et `freezePatchForApproval`
 * photographie le disque avec `git add -A` sur un index temporaire : un fichier
 * non suivi laissé par un run précédent entrait donc dans le tree, dans le diff
 * et dans le reçu, indiscernable d'un patch neuf. Le commit figé étant une
 * fonction pure de (tree, base, jobId), deux cycles sur un worktree inchangé
 * produisaient un reçu bit-à-bit identique : recyclage de patch.
 *
 * Désormais un worktree sale n'est jamais réutilisé : il est détruit puis
 * recréé, et sa propreté est PROUVÉE avant de rendre la main. Tout ce qui
 * apparaît ensuite vient donc du run courant.
 */
export function createJobWorktree(
  jobId: string,
  opts?: WorktreeOptions,
): JobWorktree {
  assertTrustedRepo(opts);
  const managedRoot = trustedWorktreeRoot(opts);
  assertManagedWorktreeRootIntegrity(managedRoot);
  const path = jobPath(jobId, opts);
  const branch = `feat/job-${jobId}`;
  let recreated = false;
  let dirtyBefore = "";
  if (existsSync(path)) {
    // Une reprise n'est idempotente que si le répertoire existant est le
    // worktree Git exact de ce job. Un dossier stale/symlink ne doit jamais
    // être monté RW dans la cage.
    assertExistingJobWorktree(jobId, path, branch, opts);
    const canonicalPath = realpathSync(path);
    assertTrustedHostGitMutationBoundary(canonicalPath, managedRoot);
    dirtyBefore = worktreeStatus(path, opts);
    if (dirtyBefore === "") {
      const baseSha = runGit(opts, ["-C", path, "rev-parse", "HEAD"]).trim();
      return { jobId, path, branch, baseSha, clean: true, recreated: false, dirtyBefore: "" };
    }
    teardownJobWorktree(jobId, opts);
    recreated = true;
  }
  const base = baseBranch(opts);
  const baseSha = runGit(opts, ["rev-parse", "--verify", base]).trim();
  if (!/^[0-9a-f]{40,64}$/.test(baseSha)) {
    throw new Error(`SHA de base worktree invalide : ${base}`);
  }
  const logicalRef = runGit(
    opts,
    ["rev-parse", "--verify", `refs/heads/${branch}`],
    { allowFail: true },
  ).trim();
  if (logicalRef !== "") throw new Error(`Ref locale de job déjà existante : ${branch}`);
  // Aucune ref `feat/job-*` n'est créée : un admin Git forgé hors du registre
  // peut partager le common-dir, mais un checkout détaché ne fait naître ni
  // n'avance aucune ref visible par cet alias.
  try {
    runGit(opts, ["worktree", "add", "--detach", path, base]);
  } catch (error) {
    let original = String(error);
    if (error instanceof Error) original = error.message;
    try {
      compensateFailedWorktreeCreate(path, branch, managedRoot, opts);
    } catch (compensationError) {
      let detail = String(compensationError);
      if (compensationError instanceof Error) detail = compensationError.message;
      throw new Error(`${original}\nCompensation worktree non prouvée : ${detail}`);
    }
    throw new Error(`${original}\nCréation worktree compensée sans résidu`);
  }
  assertTrustedHostGitMutationBoundary(realpathSync(resolve(repoRoot(opts))));
  assertExistingJobWorktree(jobId, path, branch, opts);
  assertTrustedHostGitMutationBoundary(realpathSync(path), managedRoot);
  const actualSha = runGit(opts, ["-C", path, "rev-parse", "HEAD"]).trim();
  if (actualSha !== baseSha) throw new Error("Worktree créé sur une base inattendue");
  // Propreté PROUVÉE, pas supposée : un worktree fraîchement créé qui ne serait
  // pas vierge invaliderait toute la provenance du patch à venir.
  const statusAfter = worktreeStatus(path, opts);
  if (statusAfter !== "") {
    throw new Error(`Worktree neuf non propre : ${statusAfter.split("\n")[0] ?? ""}`);
  }
  return { jobId, path, branch, baseSha, clean: true, recreated, dirtyBefore };
}

/**
 * Retire le worktree détaché. Aucune ref locale de job n'existe à supprimer.
 */
export function teardownJobWorktree(
  jobId: string,
  opts?: WorktreeOptions,
): void {
  assertTrustedRepo(opts);
  const managedRoot = trustedWorktreeRoot(opts);
  const path = jobPath(jobId, opts);
  const branch = `feat/job-${jobId}`;
  // Une cible absente est un vrai no-op idempotent. Ne jamais lancer ici un
  // `worktree prune` global ni supprimer une ref seulement parce que son nom
  // ressemble au job : elle peut appartenir à un autre worktree actif.
  if (!existsSync(path)) return;
  assertManagedWorktreeRootIntegrity(managedRoot);
  {
    // Ne jamais laisser `git worktree remove` suivre un symlink ou agir sur
    // le worktree d'un autre job. La même identité stricte que create/reprise
    // est requise avant toute suppression.
    assertExistingJobWorktree(jobId, path, branch, opts);
    // La preuve d'identité locale ne suffit pas : un second marqueur `.git`
    // enfoui sous la racine gérée peut partager ce git-dir. Le supprimer
    // casserait alors silencieusement l'autre worktree. La frontière forte
    // scanne récursivement toute la racine AVANT la première mutation.
    const canonicalPath = realpathSync(path);
    assertTrustedHostGitMutationBoundary(canonicalPath, managedRoot);
    // --force pour passer outre les changements non-commités (un agent
    // qui crash en plein milieu d'un patch ne doit pas bloquer le teardown).
    // PAS allowFail : si le remove échoue alors que le chemin existe, c'est
    // une vraie erreur (locked dir, permission, corruption) qu'il faut voir.
    // Sinon pruneOrphanWorktrees reporte le job comme nettoyé alors que le
    // directory traîne, et une future createJobWorktree le traitera comme
    // valide (state stale). Fix audit Codex T#4 P2.
    runGit(opts, ["worktree", "remove", "--force", path]);
    assertTrustedHostGitMutationBoundary(realpathSync(resolve(repoRoot(opts))));
    if (existsSync(path)) {
      throw new Error(
        `teardownJobWorktree: ${path} existe encore après git worktree remove --force`,
      );
    }
    assertManagedWorktreeRootIntegrity(managedRoot);
    const logicalRef = runGit(
      opts,
      ["rev-parse", "--verify", `refs/heads/${branch}`],
      { allowFail: true },
    ).trim();
    if (logicalRef !== "") {
      throw new Error(`Ref locale inattendue après teardown détaché : ${branch}`);
    }
  }
}

/**
 * Liste les worktrees actifs (parsé du `git worktree list --porcelain`).
 * Retourne uniquement ceux dans worktreeRoot (filtre les autres pour
 * éviter de prune les worktrees système).
 */
/** Décrit un worktree listé, propreté constatée à la lecture. */
function describeListedWorktree(
  jobId: string,
  path: string,
  baseSha: string,
  opts?: WorktreeOptions,
): JobWorktree {
  const status = worktreeStatus(path, opts);
  return {
    jobId,
    path,
    branch: `feat/job-${jobId}`,
    baseSha,
    clean: status === "",
    recreated: false,
    dirtyBefore: status,
  };
}

export function listJobWorktrees(opts?: WorktreeOptions): JobWorktree[] {
  const out = runGit(opts, ["worktree", "list", "--porcelain"]);
  const root = trustedWorktreeRoot(opts);
  const results: JobWorktree[] = [];
  let currentPath: string | null = null;
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) {
      if (currentPath) {
        const jobId = extractJobIdFromPath(currentPath, root);
        if (jobId) {
          const baseSha = runGit(opts, ["-C", currentPath, "rev-parse", "HEAD"]).trim();
          results.push(describeListedWorktree(jobId, currentPath, baseSha, opts));
        }
      }
      currentPath = line.slice("worktree ".length).trim();
    }
  }
  if (currentPath) {
    const jobId = extractJobIdFromPath(currentPath, root);
    if (jobId) {
      const baseSha = runGit(opts, ["-C", currentPath, "rev-parse", "HEAD"]).trim();
      results.push(describeListedWorktree(jobId, currentPath, baseSha, opts));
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

function safeGitEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    HOME: "/nonexistent-boby-git-home",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_LITERAL_PATHSPECS: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_NO_LAZY_FETCH: "1",
  };
}

function hardenedArgs(args: string[]): string[] {
  return [
    "-c", "core.hooksPath=/dev/null",
    "-c", "core.fsmonitor=false",
    "-c", "commit.gpgSign=false",
    "-c", "merge.gpgSign=false",
    ...args,
  ];
}

function assertTrustedRepo(opts?: WorktreeOptions): void {
  const root = resolve(repoRoot(opts));
  if (!existsSync(root)) throw new Error(`Repo jobs absent : ${root}`);
  const realRoot = realpathSync(root);
  const top = realpathSync(runGit(opts, ["rev-parse", "--show-toplevel"]).trim());
  if (top !== realRoot) throw new Error(`core.worktree jobs interdit : ${top}`);
  assertTrustedHostGitMutationBoundary(realRoot);
  const replaceRef = runGit(
    opts,
    ["for-each-ref", "--format=%(refname)", "refs/replace/"],
  ).trim();
  if (replaceRef) throw new Error(`Refs Git replace interdites : ${replaceRef}`);
  const names = runGit(opts, ["config", "--local", "--name-only", "--list"], { allowFail: true })
    .split("\n")
    .filter(Boolean);
  const dangerous = names.find((name) =>
    /^core\.worktree$/i.test(name) ||
    /^filter\..+\.(?:clean|smudge|process)$/i.test(name) ||
    /^merge\..+\.driver$/i.test(name) ||
    /^diff\..+\.(?:command|textconv)$/i.test(name));
  if (dangerous) throw new Error(`Configuration Git jobs interdite : ${dangerous}`);
}

function runGit(
  opts: WorktreeOptions | undefined,
  args: string[],
  runOpts: RunOptions = {},
): string {
  const cwd = repoRoot(opts);
  const res = spawnSync(GIT, hardenedArgs(args), {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: safeGitEnv(),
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
  if (!existsSync(path) || lstatSync(path).isSymbolicLink()) return null;
  const resolved = realpathSync(path);
  const rootResolved = existsSync(root) ? realpathSync(root) : resolve(root);
  const rest = relative(rootResolved, resolved);
  if (!SAFE_JOB_ID.test(rest)) return null;
  return rest;
}
