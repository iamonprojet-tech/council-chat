// Boby builder — workspace isolé par run pour le moteur (Phase 2 exécution).
//
// Deux modes (choix Bibi : auto par défaut, ciblable) :
//   - projectId fourni → on bosse dans le repo du projet existant.
//   - sinon → on auto-crée un projet éphémère (repo git réel sous PROJECTS_ROOT).
//
// Le point clé : l'agent n'écrit JAMAIS dans le repo canonique du projet. Chaque
// run reçoit un clone dédié sous PROJECTS_ROOT/.engine-runs/<runId>/repo. Le
// filesystem et les tests sont scopés sur ce clone ; seul un patch approuvé peut
// ensuite modifier la cible canonique.

import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { createProject, getProject, getProjectBySlug } from "../db.ts";
import { deriveConversationTitle } from "../conversation_title.ts";
import {
  assertUnderProjectsRoot,
  PROJECTS_ROOT,
  provisionProjectWorkspace,
  slugify,
} from "../projects/workspace.ts";
import { getOrCreateFilesystemAdapter, setConvServerState } from "../mcp/gateway/state.ts";
import type { McpServerId } from "../mcp/gateway/types.ts";
import { listAll } from "../mcp/gateway/tools_registry.ts";
import { buildToolSpecsFromEntries, type ToolSpecBundle } from "../agentic/tool_specs.ts";

const execFileP = promisify(execFile);
const ENGINE_RUN_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const SAFE_GIT_ENV = {
  PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
  HOME: "/nonexistent",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
};

// Toolset FOCALISÉ du moteur : garantit la présence des outils d'écriture
// filesystem (que le cap générique de buildToolSpecs — 60 outils round-robin —
// évince au profit des 64 outils gmail, etc.). Ordre = priorité d'exposition.
const ENGINE_TOOL_IDS: readonly string[] = [
  "filesystem.write_file",
  "filesystem.create_directory",
  "filesystem.edit_file",
  "filesystem.read_text_file",
  "filesystem.list_directory",
  "filesystem.search_files",
  // Portée dev (colonne OS) : LIRE issues/repos/PRs pour "lis l'issue → corrige → PR"
  // (lectures no-confirm). Les écritures restent requires_confirm (pause → Bibi).
  "github.GITHUB_GET_AN_ISSUE",
  "github.GITHUB_GET_A_REPOSITORY",
  "github.GITHUB_GET_REPOSITORY_CONTENT",
  "github.GITHUB_LIST_REPOSITORY_ISSUES",
  "github.GITHUB_GET_A_PULL_REQUEST",
  "github.GITHUB_LIST_PULL_REQUESTS",
  // Colonne OS — Gmail LECTURE (requires_confirm=false dans PER_TOOL_REQUIRES_CONFIRM,
  // sans external_write) : "boby, récupère mes mails non lus et écris un résumé".
  // Les écritures Gmail (SEND/DRAFT/REPLY/MODIFY) héritent requires_confirm=true au
  // niveau server → auto-exclues ici (gate humain via mode Agentique). Même pattern
  // que github : lectures dans le moteur, écritures gatées.
  "gmail.GMAIL_FETCH_EMAILS",
  "gmail.GMAIL_SEARCH_EMAILS",
  "gmail.GMAIL_FETCH_MESSAGE_BY_ID",
  "gmail.GMAIL_GET_THREAD",
  "gmail.GMAIL_LIST_LABELS",
  "gmail.GMAIL_GET_PROFILE",
  "tavily.search",
  "web.search",
  "gh.create_pr",
  "gh.issue",
  "npm.test",
];

const ENGINE_READ_ONLY_TOOL_IDS: ReadonlySet<string> = new Set([
  "filesystem.read_text_file",
  "filesystem.list_directory",
  "filesystem.search_files",
]);

// Ces trois outils mutent uniquement le clone isolé du run. Leur confirmation
// humaine est le patch final (jamais chaque écriture de fichier). Le registre
// global reste fail-closed `requires_confirm=true` pour tous les autres usages.
const ENGINE_PATCH_GATED_FILESYSTEM_TOOLS: ReadonlySet<string> = new Set([
  "filesystem.write_file",
  "filesystem.create_directory",
  "filesystem.edit_file",
]);

export type EngineWorkspaceAccessMode = "READ_ONLY" | "WRITE";

/** Bundle d'outils curé pour la boucle agentique du moteur (injecté via toolSpecs). */
export function buildEngineToolSpecs(accessMode: EngineWorkspaceAccessMode = "WRITE"): ToolSpecBundle {
  const want = new Set(ENGINE_TOOL_IDS);
  const ready = listAll().filter(
    (e) =>
      want.has(e.tool_id) &&
      (accessMode === "WRITE" || ENGINE_READ_ONLY_TOOL_IDS.has(e.tool_id)) &&
      e.install_status === "ready" &&
      // Robustesse : le moteur est AUTONOME sur les outils safe ; la pause humaine
      // = l'approbation du PATCH livré (Phase 4), pas des appels d'outils. On EXCLUT
      // donc les outils requires_confirm (sinon la boucle pause et le moteur, qui ne
      // gère pas la reprise, erre). Ils restent dispo en mode Agentique (pause→Bibi).
      (!e.requires_confirm || ENGINE_PATCH_GATED_FILESYSTEM_TOOLS.has(e.tool_id)),
  );
  // Tri selon l'ordre de priorité ENGINE_TOOL_IDS (write_file en tête).
  ready.sort((a, b) => ENGINE_TOOL_IDS.indexOf(a.tool_id) - ENGINE_TOOL_IDS.indexOf(b.tool_id));
  return buildToolSpecsFromEntries(ready);
}

export interface EngineWorkspace {
  projectId: string;
  slug: string;
  /** Clone isolé et jetable utilisé par l'agent pour ce run. */
  repoPath: string;
  /** Repo canonique du projet, jamais exposé en écriture à l'agent. */
  targetRepoPath: string;
  /** HEAD immuable de la cible au moment du clone (gate anti-conflit à l'apply). */
  baseRef: string;
  created: boolean;
}

/** Conv id stable d'un engine run (sert de clé pour l'adapter filesystem scopé). */
export function engineConvId(runId: string): string {
  return `engine:${runId}`;
}

/**
 * Résout le workspace : projet ciblé OU auto-création d'un projet éphémère.
 * Renvoie toujours un repo git réel (HEAD valide) sous le contrôle de boby.
 */
export async function ensureEngineWorkspace(opts: {
  projectId?: string | null;
  goal: string;
  runId: string;
}): Promise<EngineWorkspace> {
  let projectId: string | null = null;
  let slug: string;
  let targetRepoPath: string;
  let created = false;

  // 1. Projet ciblé.
  if (opts.projectId) {
    const p = getProject(opts.projectId);
    if (!p) throw new Error(`projet ciblé introuvable : ${opts.projectId}`);
    if (!p.slug) throw new Error(`projet ${opts.projectId} sans slug (repo non géré par boby)`);
    projectId = p.id;
    slug = p.slug;
    // `repo_path` est la cible canonique enregistrée. Le slug sert à nommer le
    // projet, pas à reconstruire silencieusement un autre chemin de dépôt.
    targetRepoPath = projectRepoPath(p.id);
  } else {
    // 2. Auto-création. Slug unique dérivé du goal + suffixe aléatoire court.
    const base = slugify(opts.goal).slice(0, 24) || "tache";
    slug = `engine-${base}-${randomUUID().slice(0, 6)}`;
    while (getProjectBySlug(slug)) slug = `engine-${base}-${randomUUID().slice(0, 6)}`;

    targetRepoPath = await provisionProjectWorkspace(slug);
    created = true;
  }

  const isolated = await cloneWorkspaceForRun(targetRepoPath, opts.runId);
  if (created) {
    projectId = createProject(
      // Nom lisible : le début de la demande, coupé au mot, sans préfixe technique.
      deriveConversationTitle(opts.goal) ?? "Projet sans titre",
      null,
      "#7c9cff",
      slug,
      targetRepoPath,
    ).id;
  }
  if (!projectId) throw new Error("projet moteur non résolu");
  return {
    projectId,
    slug,
    repoPath: isolated.repoPath,
    targetRepoPath,
    baseRef: isolated.baseRef,
    created,
  };
}

/**
 * Rouvre en lecture seule le clone déterministe d'une mission déjà provisionnée.
 * Contrairement à ensureEngineWorkspace, cette fonction ne crée ni projet, ni
 * dossier, ni clone : toute absence ou divergence de HEAD est terminale.
 */
export async function resolveExistingEngineWorkspace(opts: {
  projectId: string;
  runId: string;
}): Promise<EngineWorkspace> {
  if (!ENGINE_RUN_ID_RE.test(opts.runId)) throw new Error("runId moteur invalide");
  const project = getProject(opts.projectId);
  if (!project) throw new Error(`projet ciblé introuvable : ${opts.projectId}`);
  if (!project.slug) throw new Error(`projet ${opts.projectId} sans slug (repo non géré par boby)`);
  if (!project.repo_path) throw new Error(`projet ${opts.projectId} sans repo_path canonique`);

  const targetRepoPath = realpathSync.native(project.repo_path);
  const expectedRepoPath = resolve(PROJECTS_ROOT, ".engine-runs", opts.runId, "repo");
  if (!existsSync(expectedRepoPath)) {
    throw new Error(`workspace moteur préexistant requis pour le run ${opts.runId}`);
  }
  const repoPath = realpathSync.native(expectedRepoPath);
  assertUnderProjectsRoot(targetRepoPath);
  assertUnderProjectsRoot(repoPath);

  const [{ stdout: workspaceHead }, { stdout: targetHead }] = await Promise.all([
    execFileP("git", ["-c", "core.hooksPath=/dev/null", "rev-parse", "--verify", "HEAD"], {
      cwd: repoPath,
      env: SAFE_GIT_ENV,
    }),
    execFileP("git", ["-c", "core.hooksPath=/dev/null", "rev-parse", "--verify", "HEAD"], {
      cwd: targetRepoPath,
      env: SAFE_GIT_ENV,
    }),
  ]);
  const baseRef = workspaceHead.trim();
  if (!/^[a-f0-9]{40,64}$/i.test(baseRef) || targetHead.trim() !== baseRef) {
    throw new Error("workspace moteur préexistant divergent de la cible canonique");
  }
  return {
    projectId: project.id,
    slug: project.slug,
    repoPath,
    targetRepoPath,
    baseRef,
    created: false,
  };
}

/**
 * Rend un `git status --porcelain` lisible : quelques fichiers nommés, le
 * reste compté. Borné pour ne pas déverser un status de 500 lignes dans une
 * bulle de chat.
 */
export function summarizeDirtyStatus(porcelain: string, maxListed = 10): string {
  const lines = porcelain.split("\n").map((l) => l.trimEnd()).filter(Boolean);
  const shown = lines.slice(0, maxListed).map((l) => `  ${l}`);
  const rest = lines.length - shown.length;
  const suffix = rest > 0 ? `\n  … et ${rest} autre(s) fichier(s)` : "";
  return `${lines.length} fichier(s) en attente :\n${shown.join("\n")}${suffix}`;
}

/**
 * Chemin du repo d'un projet boby, sans rien créer.
 *
 * Les routes d'inspection/déblocage prennent un `project_id`, jamais un chemin
 * brut : le client ne peut donc pas viser un dépôt arbitraire de l'hôte.
 */
export function projectRepoPath(projectId: string): string {
  const p = getProject(projectId);
  if (!p) throw new Error(`projet introuvable : ${projectId}`);
  if (!p.slug) throw new Error(`projet ${projectId} sans slug (repo non géré par boby)`);
  if (!p.repo_path) throw new Error(`projet ${projectId} sans repo_path canonique`);
  const target = realpathSync.native(p.repo_path);
  assertUnderProjectsRoot(target);
  return target;
}

export interface WorkspaceCleanliness {
  clean: boolean;
  /** Lignes brutes de `git status --porcelain=v1` (bornées). */
  entries: string[];
  /** Résumé prêt à afficher, vide si propre. */
  summary: string;
}

export const WORKSPACE_DIRTY_ERROR_CODE = "WORKSPACE_DIRTY";

export class WorkspaceDirtyError extends Error {
  readonly code = WORKSPACE_DIRTY_ERROR_CODE;
  readonly state: WorkspaceCleanliness;

  constructor(state: WorkspaceCleanliness) {
    super(
      `repo projet non propre : clone moteur refusé pour préserver les modifications existantes.\n` +
      `${state.summary}\n` +
      `Committe ou remise ces changements (git stash -u), puis relance.`,
    );
    this.name = "WorkspaceDirtyError";
    this.state = state;
  }
}

export function isWorkspaceDirtyErrorMessage(message: string | null | undefined): boolean {
  return typeof message === "string" && message.startsWith("repo projet non propre :");
}

/**
 * État de propreté du repo cible, en LECTURE SEULE.
 *
 * Le moteur refusait un repo sale sans dire lequel des fichiers posait
 * problème : cul-de-sac (audit ticket unique 2026-08-10, P0 #7). L'UI
 * interroge cette fonction pour afficher la liste AVANT de proposer une
 * action.
 */
export async function inspectWorkspaceCleanliness(
  targetRepoPath: string,
): Promise<WorkspaceCleanliness> {
  const target = realpathSync.native(targetRepoPath);
  // Défense : la lecture reste bornée au périmètre des projets boby.
  assertUnderProjectsRoot(target);
  const { stdout } = await execFileP(
    "git",
    ["-c", "core.hooksPath=/dev/null", "status", "--porcelain=v1", "--untracked-files=all"],
    { cwd: target, env: SAFE_GIT_ENV },
  );
  const entries = stdout.split("\n").map((l) => l.trimEnd()).filter(Boolean);
  return {
    clean: entries.length === 0,
    entries: entries.slice(0, 200),
    summary: entries.length === 0 ? "" : summarizeDirtyStatus(stdout),
  };
}

export async function inspectProjectWorkspaceCleanliness(
  projectId: string,
): Promise<WorkspaceCleanliness> {
  return inspectWorkspaceCleanliness(projectRepoPath(projectId));
}

/**
 * Remise les modifications du repo cible (`git stash push -u`) pour débloquer
 * le moteur.
 *
 * Bornes délibérées :
 *  - le chemin DOIT être sous PROJECTS_ROOT (`assertUnderProjectsRoot`) : cette
 *    action ne peut pas viser un dépôt arbitraire de l'hôte ;
 *  - `stash` est RÉVERSIBLE (`git stash pop`) — on n'expose ni `reset --hard`,
 *    ni `checkout --force`, ni un mode « forcer » qui produirait un patch basé
 *    sur un HEAD inexact ;
 *  - l'appel est audité, et l'UI demande une confirmation explicite.
 */
export async function stashWorkspaceChanges(
  targetRepoPath: string,
): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const target = realpathSync.native(targetRepoPath);
  assertUnderProjectsRoot(target);
  const state = await inspectWorkspaceCleanliness(target);
  if (state.clean) return { ok: true, message: "Rien à remiser : le repo est déjà propre." };
  try {
    const { stdout } = await execFileP(
      "git",
      [
        "-c", "core.hooksPath=/dev/null",
        "stash", "push", "--include-untracked",
        "-m", "boby-moteur : remisage avant clone",
      ],
      { cwd: target, env: SAFE_GIT_ENV },
    );
    return {
      ok: true,
      message:
        `${state.entries.length} fichier(s) remisés. ${stdout.trim()} ` +
        `Récupérables avec « git stash pop » dans ${target}.`,
    };
  } catch (err) {
    return { ok: false, error: `git stash a échoué : ${(err as Error).message}` };
  }
}

/**
 * Crée un clone propre par run sans hériter de config Git globale/système.
 * Refuse une cible dirty : un patch doit toujours être basé sur un HEAD exact.
 */
export async function cloneWorkspaceForRun(
  targetRepoPath: string,
  runId: string,
): Promise<{ repoPath: string; baseRef: string }> {
  if (!ENGINE_RUN_ID_RE.test(runId)) throw new Error("runId moteur invalide");
  const target = realpathSync.native(targetRepoPath);
  assertUnderProjectsRoot(target);

  const state = await inspectWorkspaceCleanliness(target);
  if (!state.clean) {
    // Le message ne disait QUE « non propre » : aucun moyen de savoir quoi
    // nettoyer, donc cul-de-sac (audit ticket unique 2026-08-10, P0 #7). On
    // liste les fichiers en cause et on donne la sortie.
    //
    // On n'offre volontairement PAS de « forcer » : un patch du moteur doit
    // être basé sur un HEAD exact, sinon le diff produit est ininterprétable
    // et peut écraser du travail non commité. Le déblocage reste une décision
    // humaine explicite (stash ou commit).
    throw new WorkspaceDirtyError(state);
  }
  const { stdout: head } = await execFileP(
    "git",
    ["-c", "core.hooksPath=/dev/null", "rev-parse", "--verify", "HEAD"],
    { cwd: target, env: SAFE_GIT_ENV },
  );
  const baseRef = head.trim();
  if (!/^[a-f0-9]{40,64}$/i.test(baseRef)) throw new Error("HEAD projet invalide");

  const runsRoot = resolve(PROJECTS_ROOT, ".engine-runs");
  mkdirSync(runsRoot, { recursive: true, mode: 0o700 });
  const runDir = resolve(runsRoot, runId);
  const repoPath = resolve(runDir, "repo");
  if (existsSync(runDir)) {
    throw new Error(`workspace moteur déjà présent pour le run ${runId}`);
  }
  mkdirSync(runDir, { mode: 0o700 });
  await execFileP(
    "git",
    [
      "-c", "core.hooksPath=/dev/null",
      "clone", "--quiet", "--no-hardlinks", "--no-recurse-submodules",
      target, repoPath,
    ],
    { env: SAFE_GIT_ENV },
  );
  // Un clone sur disque insensible à la casse (macOS) repose core.ignorecase=true, que le
  // workspace scellé refuse à la livraison : même réglage que le dépôt du projet.
  await execFileP("git", ["-c", "core.hooksPath=/dev/null", "config", "core.ignorecase", "false"], { cwd: repoPath, env: SAFE_GIT_ENV });
  const canonical = realpathSync.native(repoPath);
  assertUnderProjectsRoot(canonical);
  return { repoPath: canonical, baseRef };
}

/**
 * Prépare la conv agentique pour qu'elle bosse DANS le repo :
 *  - pré-chauffe l'adapter filesystem scopé à [repoPath] (avant tout dispatch) ;
 *  - active filesystem (fs:read/fs:write) + les autres servers ready pour la conv
 *    (single-user boby : on accorde les scopes requis, comme le workflow executor).
 */
export function prepareAgentWorkspace(
  convId: string,
  repoPath: string,
  accessMode: EngineWorkspaceAccessMode = "WRITE",
): void {
  // Adapter filesystem scopé au repo (idempotent : pré-création dans le pool).
  getOrCreateFilesystemAdapter(convId, [repoPath]);
  setConvServerState(convId, "filesystem" as McpServerId, {
    enabled: true,
    grantedScopes: accessMode === "WRITE" ? ["fs:read", "fs:write"] : ["fs:read"],
  });

  // Active les autres servers des outils ready (tavily/gh/git/npm/sandbox…) avec
  // leurs scopes requis — sinon le safety hook gateway bloque "server not enabled".
  const scopesByServer = new Map<string, Set<string>>();
  for (const e of listAll()) {
    if (e.install_status !== "ready") continue;
    if (e.server_id === "filesystem") continue; // déjà fait (scopé)
    const set = scopesByServer.get(e.server_id) ?? new Set<string>();
    for (const s of e.required_scopes) set.add(s);
    scopesByServer.set(e.server_id, set);
  }
  if (accessMode === "READ_ONLY") {
    for (const server of scopesByServer.keys()) {
      setConvServerState(convId, server as McpServerId, {
        enabled: false,
        grantedScopes: [],
      });
    }
    return;
  }
  for (const [server, scopes] of scopesByServer) {
    setConvServerState(convId, server as McpServerId, {
      enabled: true,
      grantedScopes: Array.from(scopes),
    });
  }
}

/** Préfixe system prompt qui ancre l'agent dans le repo du projet. */
export function buildWorkspaceSystemPrefix(ws: EngineWorkspace): string {
  return (
    `[Workspace] Tu travailles dans le dépôt git d'un projet boby, racine : ${ws.repoPath}\n` +
    `Utilise uniquement les outils effectivement fournis pour cette mission. Si des outils ` +
    `filesystem.* sont fournis, leurs chemins doivent rester ABSOLUS et strictement SOUS ` +
    `${ws.repoPath}. Si un outil de recherche web ou de lecture GitHub est fourni, tu peux ` +
    `l'utiliser pour comprendre la tâche; son absence signifie qu'il n'est pas disponible. ` +
    `Toute action sensible reste soumise aux contrôles et confirmations affichés par Boby. ` +
    `Relis tes fichiers (read_text_file) pour vérifier ta cohérence avant de conclure. Quand ` +
    `l'objectif est atteint, conclus en texte : le council relira ton diff et un humain ` +
    `l'approuvera avant livraison.`
  );
}
