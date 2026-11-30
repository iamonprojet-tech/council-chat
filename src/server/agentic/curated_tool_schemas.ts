// L1.1 (frontier P1.x) — Schémas d'arguments RÉELS par outil (curés).
//
// Contexte : `ToolRegistryEntry` (mcp/gateway/tools_registry.ts) ne porte AUCUN
// JSON Schema d'arguments — les adapters valident à l'appel via des sets ad-hoc
// (`GH_CREATE_PR_ARGS`, `ALLOWED_SCRIPTS`, …). La v1 de la boucle agentique
// exposait donc un schéma générique `{ args: object }` : le modèle DEVINE les
// champs. Ici on cure un JSON Schema par outil LIVE high-value, dérivé des sets
// d'args réels des adapters (vérifiés ligne par ligne) → function-calling fiable
// (le modèle remplit les BONS champs, à plat, au lieu de deviner).
//
// Discipline : on n'expose QUE des schémas dont les champs sont confirmés dans
// l'adapter correspondant. Tout outil sans schéma curé retombe sur le générique
// `{ args: object }` (cf. tool_specs.ts) — jamais de schéma inventé.
//
// Les valeurs sont les `parameters` (JSON Schema objet) d'un OpenAITool. Les
// args sont passés À PLAT (pas de wrapper `args`) — la boucle (loop.ts) le sait
// via `flatFns` du ToolSpecBundle.

/** JSON Schema des `parameters` d'un outil (format OpenAI function-calling). */
export type ToolParametersSchema = Record<string, unknown>;

function obj(
  properties: Record<string, unknown>,
  required: string[],
): ToolParametersSchema {
  return { type: "object", properties, required, additionalProperties: false };
}

const str = (description: string): Record<string, unknown> => ({ type: "string", description });

// Sources (adapters, args vérifiés) :
//   tavily.ts:17-21          → query, max_results, search_depth
//   gh_local.ts:13-16        → GH_CREATE_PR_ARGS / GH_ISSUE_ARGS / GH_MERGE_PR_ARGS / GH_RELEASE_ARGS
//   gh_local.ts:18,93-95     → merge_method ∈ {merge,squash,rebase} ; base ∈ {main,develop}
//   npm_local.ts:11-12       → cwd, script ∈ {check,test:workflows,test:connectors,test:web,test:all}
//   filesystem.ts:285-290    → read_text_file / list_directory / search_files / write_file / create_directory
//   ask_human.ts (spec 006)  → question, options (conversation_id posé par le gateway)
const CURATED: Record<string, ToolParametersSchema> = {
  "ask_human": obj(
    {
      question: str("Question posée à Bibi, en français, ≤ 700 caractères. Seulement si l'information manque vraiment."),
      options: {
        type: "array",
        items: { type: "string", maxLength: 80 },
        maxItems: 6,
        description: "Réponses proposées (≤ 6, ≤ 80 caractères chacune). Bibi peut aussi répondre librement.",
      },
    },
    ["question"],
  ),

  "web.search": obj({ query: str("Ce qu'il faut chercher sur le web, en langage naturel.") }, ["query"]),

  "tavily.search": obj(
    {
      query: str("Requête de recherche web en langage naturel."),
      max_results: { type: "integer", minimum: 1, maximum: 10, description: "Nombre de résultats (défaut 5)." },
      search_depth: { type: "string", enum: ["basic", "advanced"], description: "Profondeur (défaut basic)." },
    },
    ["query"],
  ),

  "gh.create_pr": obj(
    {
      cwd: str("Chemin absolu d'un worktree git autorisé."),
      title: str("Titre de la PR (sans saut de ligne)."),
      body: str("Corps Markdown de la PR."),
      base: { type: "string", enum: ["main", "develop"], description: "Branche cible (défaut main)." },
    },
    ["cwd", "title", "body"],
  ),

  "gh.issue": obj(
    {
      cwd: str("Chemin absolu d'un worktree git autorisé."),
      title: str("Titre de l'issue."),
      body: str("Corps Markdown de l'issue."),
      labels: { type: "array", items: { type: "string" }, description: "Labels (alphanumérique + tiret)." },
    },
    ["cwd", "title"],
  ),

  "gh.merge_pr": obj(
    {
      cwd: str("Chemin absolu d'un worktree git autorisé."),
      pr_number: { type: "integer", minimum: 1, description: "Numéro de la PR à merger." },
      merge_method: { type: "string", enum: ["merge", "squash", "rebase"], description: "Méthode (défaut merge)." },
    },
    ["cwd", "pr_number"],
  ),

  "gh.release_create": obj(
    {
      cwd: str("Chemin absolu d'un worktree git autorisé."),
      tag: str("Tag de la release (ex: v1.2.3)."),
      title: str("Titre de la release."),
      notes: str("Notes de version (Markdown)."),
      prerelease: { type: "boolean", description: "true = pré-release." },
    },
    ["cwd", "tag"],
  ),

  "npm.test": obj(
    {
      cwd: str("Chemin absolu d'un worktree local autorisé."),
      script: {
        type: "string",
        enum: ["check", "test:workflows", "test:connectors", "test:web", "test:all"],
        description: "Script npm whitelisté (défaut check).",
      },
    },
    ["cwd"],
  ),

  "filesystem.read_text_file": obj(
    { path: str("Chemin du fichier à lire.") },
    ["path"],
  ),

  "filesystem.list_directory": obj(
    { path: str("Chemin du répertoire à lister.") },
    ["path"],
  ),

  "filesystem.search_files": obj(
    {
      path: str("Répertoire racine de la recherche."),
      pattern: str("Glob ou sous-chaîne à matcher."),
    },
    ["path", "pattern"],
  ),

  "filesystem.write_file": obj(
    {
      path: str("Chemin du fichier à écrire (écrase)."),
      content: str("Contenu complet du fichier."),
    },
    ["path", "content"],
  ),

  "filesystem.create_directory": obj(
    { path: str("Chemin du répertoire à créer ; son parent doit déjà exister.") },
    ["path"],
  ),
};

/** Schéma curé d'un outil, ou null si non curé (→ fallback générique). */
export function curatedSchemaFor(tool_id: string): ToolParametersSchema | null {
  return CURATED[tool_id] ?? null;
}

/** Liste des tool_id qui possèdent un schéma curé (pour audit/tests). */
export function curatedToolIds(): string[] {
  return Object.keys(CURATED);
}
