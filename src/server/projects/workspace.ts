// PR2 — Workspace projet : slug, repo_path, git init, diff.
//
// Tous les workspaces vivent sous PROJECTS_ROOT (`/var/lib/boby/projects`).
// Le slug est l'identifiant URL-safe stable et unique. Le chemin final est
// résolu via realpath et vérifié pour rester sous PROJECTS_ROOT (protection
// path-traversal).
//
// PR2 ne fait JAMAIS de write applicatif (pas d'application de patch, pas
// d'écriture dans le repo par un agent). git init est la seule opération
// d'écriture autorisée — au moment de la création du projet.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { promisify } from "node:util";
import { resolve, sep } from "node:path";
import {
  getProjectBySlug,
  listProjectSlugs,
} from "../db.ts";

const execFileP = promisify(execFile);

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
    .slice(0, 63);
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
    const candidate = `${base}-${i}`;
    if (candidate.length > 63) break;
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

/**
 * Crée le dossier projet + repo + `git init` si pas déjà fait.
 * Idempotent : si tout existe déjà, no-op (cas restart serveur).
 * Returns le repo_path canonique (post-realpath) pour stockage DB.
 */
export async function ensureRepoExists(slug: string): Promise<string> {
  validateSlug(slug);
  const projectDir = projectDirFor(slug);
  const repoPath = repoPathFor(slug);

  // 1. mkdir -p (les permissions parent existent déjà — créées par sysadmin).
  if (!existsSync(projectDir)) {
    mkdirSync(projectDir, { recursive: true, mode: 0o755 });
  }
  if (!existsSync(repoPath)) {
    mkdirSync(repoPath, { recursive: true, mode: 0o755 });
  }

  // 2. git init si .git absent. On utilise execFile (pas shell) pour éviter
  // toute interpolation. `-q` pour ne pas polluer les logs.
  const gitDir = resolve(repoPath, ".git");
  if (!existsSync(gitDir)) {
    await execFileP("git", ["init", "-q"], { cwd: repoPath });
    // Premier commit vide pour avoir un HEAD valide (sinon `git diff HEAD` plante).
    // identity locale au repo, ne pollue pas global git config.
    await execFileP("git", ["config", "user.email", "boby@local"], { cwd: repoPath });
    await execFileP("git", ["config", "user.name", "boby"], { cwd: repoPath });
    await execFileP("git", ["commit", "--allow-empty", "-q", "-m", "init"], { cwd: repoPath });
  }

  // 3. Vérification path-traversal post-realpath.
  const canonical = realpathSync.native(repoPath);
  assertUnderProjectsRoot(canonical);
  return canonical;
}

/**
 * Renvoie le HEAD sha du repo. Null si le repo n'a pas (encore) de commit.
 */
export async function getRepoHead(repoPath: string): Promise<string | null> {
  try {
    const { stdout } = await execFileP("git", ["rev-parse", "HEAD"], { cwd: repoPath });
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
  const { stdout } = await execFileP(
    "git",
    ["diff", "--no-color", "--no-ext-diff", "HEAD", "--"],
    { cwd: repoPath, maxBuffer: 10 * 1024 * 1024 },
  );
  return stdout;
}

/**
 * Stage TOUT (y compris les fichiers non-trackés créés par l'agent) puis renvoie
 * le diff complet vs HEAD. Contrairement à getRepoDiff (`git diff HEAD` = trackés
 * uniquement), capture les nouveaux fichiers → indispensable pour le patch livré
 * par le moteur builder. Écrit dans l'index git (pas de commit).
 */
export async function getRepoStagedDiff(repoPath: string): Promise<string> {
  await execFileP("git", ["add", "-A"], { cwd: repoPath });
  const { stdout } = await execFileP(
    "git",
    ["diff", "--cached", "--no-color", "--no-ext-diff", "HEAD", "--"],
    { cwd: repoPath, maxBuffer: 10 * 1024 * 1024 },
  );
  return stdout;
}

/**
 * Combo helper pour la création complète d'un nouveau projet PR2.
 * - Valide le slug
 * - Vérifie unicité (throw 409-like si pris)
 * - Crée le repo + git init
 * - Retourne le repo_path canonique
 */
export async function provisionProjectWorkspace(slug: string): Promise<string> {
  validateSlug(slug);
  if (getProjectBySlug(slug)) {
    throw new SlugError(`slug déjà pris : ${slug}`);
  }
  return ensureRepoExists(slug);
}
