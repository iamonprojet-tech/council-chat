// Révision du build servie par /health et /api/version (BOBY-AUDIT-0011).
//
// Défaut d'origine : deux versions différentes et aucune ne référençait le
// commit déployé — `/health` renvoyait la constante `0.92.0`, `/api/version`
// la chaîne `0.2.1-audit-fixes`. Impossible de dire, depuis l'extérieur, quel
// code tourne réellement.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

let cache: string | null | undefined;

function lireSha(chemin: string): string | null {
  try {
    const sha = readFileSync(chemin, "utf8").trim();
    return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

function lireDepuisGit(racine: string): string | null {
  try {
    const gitPath = join(racine, ".git");
    if (!existsSync(gitPath)) return null;
    // Un worktree a un `.git` FICHIER qui pointe vers son répertoire privé ;
    // un checkout normal a un `.git` RÉPERTOIRE.
    let gitDir = gitPath;
    if (statSync(gitPath).isFile()) {
      const pointeur = readFileSync(gitPath, "utf8").trim();
      if (!pointeur.startsWith("gitdir:")) return null;
      gitDir = resolve(racine, pointeur.slice("gitdir:".length).trim());
    }
    const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    if (!head.startsWith("ref:")) return /^[0-9a-f]{40}$/.test(head) ? head : null;
    const ref = head.slice(4).trim();

    // Les refs de branche vivent dans le répertoire COMMUN, pas dans le
    // répertoire privé du worktree : sans ça, tout worktree renvoie `null`.
    const racinesRefs = [gitDir];
    const commondirPath = join(gitDir, "commondir");
    if (existsSync(commondirPath)) {
      racinesRefs.push(resolve(gitDir, readFileSync(commondirPath, "utf8").trim()));
    }

    for (const base of racinesRefs) {
      const direct = lireSha(join(base, ref));
      if (direct) return direct;
      const packed = join(base, "packed-refs");
      if (!existsSync(packed)) continue;
      for (const ligne of readFileSync(packed, "utf8").split("\n")) {
        const [sha, nom] = ligne.trim().split(/\s+/);
        if (nom === ref && sha && /^[0-9a-f]{40}$/.test(sha)) return sha;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * SHA du commit déployé, ou `null` s'il n'est pas déterminable.
 * `BOBY_COMMIT_SHA` prime : c'est la seule source fiable pour un artefact
 * déployé hors dépôt Git. On ne devine JAMAIS une valeur : `null` est une
 * réponse honnête, une version inventée ne l'est pas.
 */
export function buildRevision(): string | null {
  if (cache !== undefined) return cache;
  const fromEnv = process.env.BOBY_COMMIT_SHA?.trim();
  if (fromEnv && /^[0-9a-f]{40}$/.test(fromEnv)) {
    cache = fromEnv;
    return cache;
  }
  cache = lireDepuisGit(process.cwd());
  return cache;
}

export function _resetBuildRevisionForTest(): void {
  cache = undefined;
}
