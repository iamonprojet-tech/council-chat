// Boby builder — workspace persistant pour le moteur (Phase 2 exécution).
//
// Deux modes (choix Bibi : auto par défaut, ciblable) :
//   - projectId fourni → on bosse dans le repo du projet existant.
//   - sinon → on auto-crée un projet éphémère (repo git réel sous PROJECTS_ROOT).
//
// Le point clé : on SCOPE le filesystem de la boucle agentique vers le repo du
// projet en pré-chauffant son adapter (conv `engine:<runId>`) avec allowedRoots =
// [repoPath]. La boucle écrit alors DANS le repo (plus de /tmp jetable), et
// getRepoDiff() voit ses modifications → patch livrable.

import { randomUUID } from "node:crypto";
import { createProject, getProject, getProjectBySlug } from "../db.ts";
import {
  ensureRepoExists,
  provisionProjectWorkspace,
  slugify,
} from "../projects/workspace.ts";
import { getOrCreateFilesystemAdapter, setConvServerState } from "../mcp/gateway/state.ts";
import type { McpServerId } from "../mcp/gateway/types.ts";
import { listAll } from "../mcp/gateway/tools_registry.ts";
import { buildToolSpecsFromEntries, type ToolSpecBundle } from "../agentic/tool_specs.ts";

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
  "gh.create_pr",
  "gh.issue",
  "npm.test",
];

/** Bundle d'outils curé pour la boucle agentique du moteur (injecté via toolSpecs). */
export function buildEngineToolSpecs(): ToolSpecBundle {
  const want = new Set(ENGINE_TOOL_IDS);
  const ready = listAll().filter(
    (e) =>
      want.has(e.tool_id) &&
      e.install_status === "ready" &&
      // Robustesse : le moteur est AUTONOME sur les outils safe ; la pause humaine
      // = l'approbation du PATCH livré (Phase 4), pas des appels d'outils. On EXCLUT
      // donc les outils requires_confirm (sinon la boucle pause et le moteur, qui ne
      // gère pas la reprise, erre). Ils restent dispo en mode Agentique (pause→Bibi).
      !e.requires_confirm,
  );
  // Tri selon l'ordre de priorité ENGINE_TOOL_IDS (write_file en tête).
  ready.sort((a, b) => ENGINE_TOOL_IDS.indexOf(a.tool_id) - ENGINE_TOOL_IDS.indexOf(b.tool_id));
  return buildToolSpecsFromEntries(ready);
}

export interface EngineWorkspace {
  projectId: string;
  slug: string;
  repoPath: string;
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
}): Promise<EngineWorkspace> {
  // 1. Projet ciblé.
  if (opts.projectId) {
    const p = getProject(opts.projectId);
    if (!p) throw new Error(`projet ciblé introuvable : ${opts.projectId}`);
    if (!p.slug) throw new Error(`projet ${opts.projectId} sans slug (repo non géré par boby)`);
    const repoPath = await ensureRepoExists(p.slug);
    return { projectId: p.id, slug: p.slug, repoPath, created: false };
  }

  // 2. Auto-création. Slug unique dérivé du goal + suffixe aléatoire court.
  const base = slugify(opts.goal).slice(0, 24) || "tache";
  let slug = `engine-${base}-${randomUUID().slice(0, 6)}`;
  // Collision improbable mais on garantit l'unicité.
  while (getProjectBySlug(slug)) slug = `engine-${base}-${randomUUID().slice(0, 6)}`;

  const repoPath = await provisionProjectWorkspace(slug);
  const project = createProject(
    `Engine — ${opts.goal.slice(0, 60)}`,
    null,
    "#7c9cff",
    slug,
    repoPath,
  );
  return { projectId: project.id, slug, repoPath, created: true };
}

/**
 * Prépare la conv agentique pour qu'elle bosse DANS le repo :
 *  - pré-chauffe l'adapter filesystem scopé à [repoPath] (avant tout dispatch) ;
 *  - active filesystem (fs:read/fs:write) + les autres servers ready pour la conv
 *    (single-user boby : on accorde les scopes requis, comme le workflow executor).
 */
export function prepareAgentWorkspace(convId: string, repoPath: string): void {
  // Adapter filesystem scopé au repo (idempotent : pré-création dans le pool).
  getOrCreateFilesystemAdapter(convId, [repoPath]);
  setConvServerState(convId, "filesystem" as McpServerId, {
    enabled: true,
    grantedScopes: ["fs:read", "fs:write"],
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
    `Pour créer ou modifier des fichiers, utilise les outils filesystem.* (write_file, ` +
    `create_directory, read_text_file, list_directory) avec des chemins ABSOLUS situés ` +
    `SOUS ${ws.repoPath}. Ne tente jamais d'écrire hors de ce dossier (c'est bloqué). ` +
    `Tu peux aussi chercher sur le web (tavily.search) et LIRE des issues/repos GitHub ` +
    `(github.GITHUB_GET_AN_ISSUE, github.GITHUB_GET_REPOSITORY_CONTENT…) pour comprendre la ` +
    `tâche. Tu travailles de façon AUTONOME (aucun outil ne demande de confirmation ici). ` +
    `Relis tes fichiers (read_text_file) pour vérifier ta cohérence avant de conclure. Quand ` +
    `l'objectif est atteint, conclus en texte : le council relira ton diff et un humain ` +
    `l'approuvera avant livraison.`
  );
}
