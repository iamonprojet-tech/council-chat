// Boby builder — self-audit : provisionne un CLONE ISOLÉ du dépôt live de boby
// pour que le moteur l'audite et le répare, SANS jamais toucher le repo réel.
//
// Garde-fous (alignés sur la demande "auto-audit + auto-réparation gouvernée") :
//   - ISOLATION : le clone vit sous PROJECTS_ROOT/<boby-self>/repo. Le moteur
//     écrit dans ce clone, jamais dans /home/ubuntu/council-chat (le live).
//   - ROLLBACK : à chaque déclenchement on RECRÉE le clone à neuf depuis le HEAD
//     live → toute modif d'un run précédent NON livrée est effacée. Repartir
//     d'un état propre = le rollback (un seul chemin, pas de resync à dériver).
//   - ZÉRO SECRET : clone SHALLOW (`--depth 1`) → seulement l'arbre du HEAD,
//     PAS l'historique git (cross-review : un secret committé puis scrubé dans
//     le passé resterait sinon lisible). .env*, data/council.sqlite,
//     node_modules/ et secrets.json sont gitignorés / hors-repo → absents.
//   - ANTI-SYMLINK : on valide que repoPath est un vrai répertoire sous
//     PROJECTS_ROOT AVANT toute opération destructive (cross-review HIGH).
//   - LIVRAISON GATÉE : le moteur ne produit qu'un PATCH PROPOSAL que Bibi
//     approuve puis applique (modèle existant) — rien n'est appliqué au live.
//
// Ne fait AUCUN write sur le repo live : seule lecture (git clone shallow depuis
// `file://<live>`) ; les writes (rm/clone/init du CLONE) restent sous
// PROJECTS_ROOT, via execFile (pas de shell).

import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { promisify } from "node:util";
import { createProject, getProjectBySlug } from "../db.ts";
import {
  assertUnderProjectsRoot,
  projectDirFor,
  repoPathFor,
  validateSlug,
} from "../projects/workspace.ts";
import type { EngineWorkspace } from "./workspace_context.ts";
import { log } from "../logger.ts";

const execFileP = promisify(execFile);

/** Slug stable du projet "boby s'audite lui-même". */
export const SELF_PROJECT_SLUG = "boby-self";

// Verrou en mémoire (boby = process unique) qui sérialise le provisioning
// (rm + clone) ET la fenêtre check→spawn du run. test-and-set SYNCHRONE →
// atomique dans la boucle d'événements JS, donc sans TOCTOU (cross-review HIGH :
// le seul countActiveForProject laissait passer 2 requêtes concurrentes avant
// qu'un run soit enregistré). À relâcher quand le run initial s'achève (à la
// pause d'approbation pour plan_approval) — countActiveForProject prend alors le
// relais pour la fenêtre longue (run en attente d'approbation / exécution).
let selfAuditInFlight = false;

/** Réserve le self-audit. Renvoie false si un est déjà en vol (→ 409 côté route). */
export function tryAcquireSelfAudit(): boolean {
  if (selfAuditInFlight) return false;
  selfAuditInFlight = true;
  return true;
}

/** Libère le verrou self-audit (à appeler en finally du run initial). */
export function releaseSelfAudit(): void {
  selfAuditInFlight = false;
}

/**
 * Racine du dépôt live de boby à auditer. Override via BOBY_SELF_REPO ; défaut =
 * cwd du process serveur (en prod boby tourne depuis /home/ubuntu/council-chat).
 */
export function liveRepoRoot(): string {
  return process.env.BOBY_SELF_REPO || process.cwd();
}

/** Objectif par défaut du self-audit (surchargeable via le body de la route). */
export const SELF_AUDIT_GOAL =
  "Audite le code source de boby (council-chat) présent dans CE workspace (un clone " +
  "isolé du dépôt live) puis corrige les défauts les plus importants que tu trouves.\n\n" +
  "1. AUDIT : parcours src/server/ (et src/web/ si pertinent). Cherche de VRAIS défauts — " +
  "sécurité (auth, crypto, exécution de sous-process, SSRF, injection, secrets en clair, " +
  "contournement de garde-fous) et correctness (races, await manquant, gestion d'erreur " +
  "cassée). Cite fichier:ligne.\n" +
  "2. PRIORISE : choisis les 1 à 3 défauts les plus impactants ET sûrs à corriger. Ne " +
  "touche pas à ce qui marche.\n" +
  "3. CORRIGE : correctifs chirurgicaux et minimaux (parcimonie + chirurgie). Ajoute ou " +
  "ajuste un test qui prouve le fix quand c'est pertinent.\n" +
  "4. INTERDIT : ne modifie JAMAIS src/server/safety/ (verrouillé). Ne touche pas aux " +
  "secrets. Aucun refactor cosmétique non demandé. Travaille uniquement dans le workspace " +
  "isolé déjà fourni : ne crée ni branche ni worktree supplémentaire. Ne fais aucun commit, " +
  "aucune signature, aucun tag, aucun push et aucune pull request.\n" +
  "5. LIVRE UNIQUEMENT UN DIFF LOCAL : le council relira ce diff et Bibi décidera ensuite. " +
  "N'appelle aucun outil de publication ou de communication externe.\n" +
  "6. CONCLUS en texte : liste ce que tu as trouvé et corrigé. Le council relira ton diff " +
  "et Bibi approuvera le patch avant toute application sur le repo réel.";

/** HEAD sha d'un repo git. Throw si le chemin n'est pas un dépôt git. */
async function gitHead(repo: string): Promise<string> {
  const { stdout } = await execFileP("git", ["rev-parse", "HEAD"], { cwd: repo });
  return stdout.trim();
}

/**
 * Provisionne (1er appel) ou resynchronise (appels suivants) le clone isolé du
 * dépôt live de boby, enregistre le projet `boby-self` si besoin, et renvoie
 * l'EngineWorkspace ciblable par runEngine({ projectId }).
 *
 * Idempotent : ensureEngineWorkspace (le provider par défaut du moteur) voit
 * ensuite `.git` présent et réutilise CE clone tel quel — c'est pourquoi on
 * resynchronise ICI, au déclenchement.
 */
export async function ensureSelfAuditWorkspace(): Promise<EngineWorkspace> {
  validateSlug(SELF_PROJECT_SLUG);
  const live = liveRepoRoot();
  // Sanity : le live doit être un dépôt git (sinon rien à auditer).
  let liveHead: string;
  try {
    liveHead = await gitHead(live);
  } catch {
    throw new Error(`dépôt live introuvable ou non-git : ${live} (override BOBY_SELF_REPO)`);
  }

  const projectDir = projectDirFor(SELF_PROJECT_SLUG);
  const repoPath = repoPathFor(SELF_PROJECT_SLUG);
  if (!existsSync(projectDir)) {
    mkdirSync(projectDir, { recursive: true, mode: 0o755 });
  }

  // Recréation à neuf (rollback + isolation). ANTI-SYMLINK : on refuse un
  // repoPath qui serait un lien symbolique et on valide qu'il pointe SOUS
  // PROJECTS_ROOT AVANT le rm destructif (cross-review HIGH : sinon un symlink
  // planté ferait porter le rm/clone sur une cible hors workspace).
  if (existsSync(repoPath)) {
    if (lstatSync(repoPath).isSymbolicLink()) {
      throw new Error(`workspace self-audit est un lien symbolique — refusé : ${repoPath}`);
    }
    assertUnderProjectsRoot(realpathSync.native(repoPath));
    rmSync(repoPath, { recursive: true, force: true });
  }

  // Clone SHALLOW depuis file://<live> : seulement l'arbre du HEAD (depth 1),
  // donc AUCUN historique git → aucun secret historiquement committé n'est
  // exposé. --no-hardlinks : clone jetable, pas de partage d'objets avec le live.
  await execFileP("git", ["clone", "--depth", "1", "--no-hardlinks", "--quiet", `file://${live}`, repoPath]);

  // Anti path-traversal post-clone (cohérent avec projects/workspace.ts).
  const canonical = realpathSync.native(repoPath);
  assertUnderProjectsRoot(canonical);

  // Identité git locale au clone (la collecte sandbox stage le diff ; certaines
  // commandes git refusent sans user configuré). Ne pollue pas le git global.
  await execFileP("git", ["-C", canonical, "config", "user.email", "boby@local"]);
  await execFileP("git", ["-C", canonical, "config", "user.name", "boby"]);

  const existing = getProjectBySlug(SELF_PROJECT_SLUG);
  const project =
    existing ??
    createProject("boby (self-audit)", null, "#c96442", SELF_PROJECT_SLUG, canonical);

  log("engine", {
    self_audit: "workspace_ready",
    live,
    live_head: liveHead.slice(0, 8),
    repo: canonical,
    created: !existing,
  });
  return {
    projectId: project.id,
    slug: SELF_PROJECT_SLUG,
    repoPath: canonical,
    targetRepoPath: canonical,
    baseRef: liveHead,
    created: !existing,
  };
}
