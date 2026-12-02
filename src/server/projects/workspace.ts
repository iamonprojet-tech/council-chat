// PR2 — Workspace projet : slug, repo_path, git init, diff.
//
// Tous les workspaces vivent sous PROJECTS_ROOT (`/var/lib/boby/projects`).
// Le slug est l'identifiant URL-safe stable et unique. Le chemin final est
// résolu via realpath et vérifié pour rester sous PROJECTS_ROOT (protection
// path-traversal).
//
// Le bootstrap initialise le dépôt. La recette native peut ensuite versionner
// ses quatre sources fixes dans ce seul dépôt neuf ; elle n'applique aucun
// patch d'agent aux fichiers existants de l'utilisateur.

import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { promisify } from "node:util";
import { resolve, sep } from "node:path";
import {
  getProjectBySlug,
  listProjectSlugs,
} from "../db.ts";

const execFileP = promisify(execFile);

/**
 * Durcissement de TOUT git lancé sur l'hôte dans un dépôt de projet : la cage Docker peut écrire dans
 * `.git/config`, donc fsmonitor, hooks, attributs globaux et signature ne doivent jamais s'exécuter.
 */
export const GIT_HARDENING_ARGS = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "core.attributesFile=/dev/null",
  "-c", "init.templateDir=", "-c", "commit.gpgSign=false"];
export const GIT_HARDENED_ENV = { PATH: "/usr/bin:/bin", HOME: "/nonexistent-boby-git-home", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_ATTR_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1" };

function runProjectGit(cwd: string, args: string[], limits: { timeout: number; maxBuffer?: number }) {
  return execFileP("/usr/bin/git", [...GIT_HARDENING_ARGS, ...args], { cwd, env: GIT_HARDENED_ENV, ...limits });
}

/** Git de la préparation native : configuration hôte, hooks et signature interactive exclus. */
export function runWorkspaceBootstrapGit(repoPath: string, args: string[]) {
  const canonical = assertRealDirectory(repoPath, "repo de préparation");
  assertUnderProjectsRoot(canonical);
  return runProjectGit(canonical, args, { timeout: 5_000 });
}

/**
 * Racine de tous les workspaces. Calculé une fois au module load.
 * Override via env `BOBY_PROJECTS_ROOT` — utilisé par les tests qui ne
 * peuvent pas écrire sous `/var/lib/boby/projects`.
 */
export const PROJECTS_ROOT = process.env.BOBY_PROJECTS_ROOT || "/var/lib/boby/projects";

/** Regex stricte slug — règles Bibi PR2 :
 *  - lowercase
 *  - 1..63 caractères
 *  - [a-z0-9-]
 *  - pas de leading/trailing hyphen
 *  - pas de . / : / /
 */
export const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export class SlugError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SlugError";
  }
}

export class PathTraversalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathTraversalError";
  }
}

/** Valide un slug. Throw SlugError si invalide. */
export function validateSlug(slug: unknown): asserts slug is string {
  if (typeof slug !== "string") {
    throw new SlugError("slug doit être une chaîne");
  }
  if (slug.length < 1 || slug.length > 63) {
    throw new SlugError("slug doit faire 1..63 caractères");
  }
  if (!SLUG_REGEX.test(slug)) {
    throw new SlugError(
      `slug invalide : ${slug}. Format attendu : lowercase, alphanumeric + tirets, pas de leading/trailing hyphen.`,
    );
  }
}

/**
 * Slugify un nom libre vers un slug candidat. Best-effort :
 *   "Mon Projet  Génial" → "mon-projet-genial"
 * NE garantit PAS l'unicité — voir `nextAvailableSlug`.
 */
export function slugify(name: string): string {
  const normalized = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // strip diacritiques
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/, "");
  // Cas pathologique : nom = "!!!" → slugified = "" → fallback "project".
  return normalized || "project";
}

/**
 * Renvoie le premier slug libre parmi `base, base-2, base-3, …, base-99`.
 * Throw si tout est pris (improbable mais on évite l'infini).
 */
export function nextAvailableSlug(base: string): string {
  validateSlug(base);
  const existing = new Set(listProjectSlugs());
  if (!existing.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const suffix = `-${i}`;
    const stem = base.slice(0, 63 - suffix.length).replace(/-+$/, "");
    const candidate = stem + suffix;
    if (!existing.has(candidate)) return candidate;
  }
  throw new SlugError(`Impossible de trouver un slug libre pour "${base}" (100 tentatives).`);
}

/**
 * Chemin du dossier projet sur disque (parent du repo).
 *  → `/var/lib/boby/projects/<slug>`
 */
export function projectDirFor(slug: string): string {
  validateSlug(slug);
  return resolve(PROJECTS_ROOT, slug);
}

/**
 * Chemin du repo géré par boby pour ce projet.
 *  → `/var/lib/boby/projects/<slug>/repo`
 */
export function repoPathFor(slug: string): string {
  return resolve(projectDirFor(slug), "repo");
}

/**
 * Vérifie qu'un chemin canonique reste strictement sous PROJECTS_ROOT.
 * Protège contre path-traversal après symlink / .. / etc.
 */
export function assertUnderProjectsRoot(canonicalPath: string): void {
  const rootCanonical = realpathSync.native(PROJECTS_ROOT);
  if (canonicalPath !== rootCanonical && !canonicalPath.startsWith(rootCanonical + sep)) {
    throw new PathTraversalError(
      `Chemin "${canonicalPath}" hors de ${rootCanonical} (path-traversal détecté).`,
    );
  }
}

function assertRealDirectory(path: string, label: string): string {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new PathTraversalError(`${label} doit être un dossier réel, jamais un lien symbolique.`);
  }
  const canonical = realpathSync.native(path);
  assertUnderProjectsRoot(canonical);
  return canonical;
}

/**
 * Crée le dossier projet + repo + `git init` si pas déjà fait.
 * Idempotent : si tout existe déjà, no-op (cas restart serveur).
 * Returns le repo_path canonique (post-realpath) pour stockage DB.
 */
export async function ensureRepoExists(slug: string, exclusive = false): Promise<string> {
  validateSlug(slug);
  mkdirSync(PROJECTS_ROOT, { recursive: true, mode: 0o755 });
  const projectDir = projectDirFor(slug);
  const repoPath = repoPathFor(slug);

  // 1. Vérifie chaque composant AVANT toute écriture dans le repo. Un dossier
  // de slug précréé comme symlink ne doit jamais faire suivre git hors racine.
  if (exclusive || !existsSync(projectDir)) mkdirSync(projectDir, { recursive: false, mode: 0o755 });
  assertRealDirectory(projectDir, "dossier projet");
  if (!existsSync(repoPath)) mkdirSync(repoPath, { recursive: false, mode: 0o755 });
  const canonical = assertRealDirectory(repoPath, "repo projet");

  // 2. git init si .git absent. On utilise execFile (pas shell) pour éviter
  // toute interpolation. `-q` pour ne pas polluer les logs.
  const gitDir = resolve(repoPath, ".git");
  const runGit = (args: string[]) => exclusive
    ? runWorkspaceBootstrapGit(canonical, args)
    : runProjectGit(repoPath, args, { timeout: 30_000 });
  if (!existsSync(gitDir)) {
    await runGit(["init", "-q"]);
    if (exclusive) assertRealDirectory(gitDir, "métadonnées Git");
    // Commit technique vide : aucun hook, signature interactive ou configuration hôte.
    await runGit(["config", "user.email", "boby@local"]);
    await runGit(["config", "user.name", "boby"]);
    await runGit(["commit", "--allow-empty", "-q", "-m", "init"]);
    if (exclusive) {
      const { stdout } = await runGit(["rev-parse", "--show-toplevel", "HEAD"]);
      const [top, head] = stdout.trim().split("\n");
      if (top !== canonical || typeof head !== "string" || !/^[a-f0-9]{40}$/.test(head)) throw new PathTraversalError("Identité du nouveau dépôt non confirmée.");
      assertRealDirectory(gitDir, "métadonnées Git");
    }
  }

  // Sur un disque insensible à la casse (macOS), `git init` pose core.ignorecase=true, que le
  // workspace scellé refuse (« arbre exact ») : toute mission échouait à la livraison. Idempotent,
  // donc les dépôts déjà créés sur Mac sont réparés au passage.
  await runGit(["config", "core.ignorecase", "false"]);

  // 3. Seconde vérification après les opérations git (défense en profondeur).
  assertUnderProjectsRoot(canonical);
  return canonical;
}

/**
 * Renvoie le HEAD sha du repo. Null si le repo n'a pas (encore) de commit.
 */
export async function getRepoHead(repoPath: string): Promise<string | null> {
  try {
    const { stdout } = await runProjectGit(repoPath, ["rev-parse", "HEAD"], { timeout: 30_000 });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Renvoie le diff actuel du working tree vs HEAD. Vide si rien n'a changé.
 * Ne fait AUCUN write sur le repo.
 */
export async function getRepoDiff(repoPath: string): Promise<string> {
  // --no-color pour stockage propre. --no-ext-diff pour éviter des hooks.
  // -- pour terminer les options.
  const { stdout } = await runProjectGit(repoPath, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "HEAD", "--"],
    { timeout: 30_000, maxBuffer: 10 * 1024 * 1024 });
  return stdout;
}

/**
 * Combo helper pour la création complète d'un nouveau projet PR2.
 * - Valide le slug
 * - Vérifie unicité (throw 409-like si pris)
 * - Crée le repo + git init
 * - Retourne le repo_path canonique
 */
export async function provisionProjectWorkspace(slug: string, exclusive = true): Promise<string> {
  validateSlug(slug);
  if (getProjectBySlug(slug)) {
    throw new SlugError(`slug déjà pris : ${slug}`);
  }
  return ensureRepoExists(slug, exclusive);
}
