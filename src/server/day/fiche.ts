// Fiche d'une demande à approuver : ce qui va se passer, cible, coût,
// réversibilité, auteur et aperçu, établis côté serveur avant toute décision.
// Module pur : il ne lit que ce qu'on lui passe. Une information qui ne
// s'établit pas vaut `null` (l'interface affiche « inconnu ») : rien n'est
// déduit d'un nom d'outil, seulement des capacités déclarées au registre et
// des arguments signés lus selon un schéma connu.

export interface Champ {
  valeur: string | null;
}

export type FicheType = "agentic_run" | "engine_plan";

export interface Fiche {
  type: FicheType;
  id: string;
  /** Confirmation que la fiche décrit : une décision sur une autre n'est pas couverte par elle. */
  confirm_id: string | null;
  quoi: Champ;
  cible: Champ;
  cout: Champ;
  reversible: Champ;
  prepare_par: Champ;
  apercu: Champ;
}

const champ = (valeur: string | null): Champ => ({ valeur });

export const EXTERNAL_READ = "Non ; l’outil interroge un service extérieur, ce qui lui est envoyé ne se reprend pas";

/** Capacités déclarées au registre ; `null` : outil absent du registre. */
export function reversibleFromCapabilities(capabilities: readonly string[] | null): string | null {
  if (!capabilities) return null;
  if (capabilities.includes("irreversible")) return "Non ; outil déclaré irréversible";
  if (capabilities.includes("monetary")) return "Non ; outil déclaré avec dépense d’argent";
  // Même une lecture : ses arguments partent vers un service extérieur, canal
  // sortant que `workflows/auto_approve.ts` refuse d'auto-approuver en chaîne.
  // `credential_required` seul ne le prouve pas (posé aussi sur des outils
  // locaux à scope) : inconnu.
  if (capabilities.includes("external_read")) return EXTERNAL_READ;
  return null;
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim().length > 0 ? v : null);

/**
 * Cible lue dans les arguments, pour les seuls outils dont le schéma est connu
 * (`agentic/curated_tool_schemas.ts`, champs vérifiés dans leurs adaptateurs).
 */
const TARGETS: Record<string, (a: Record<string, unknown>) => string | null> = {
  "filesystem.read_text_file": (a) => text(a.path),
  "filesystem.list_directory": (a) => text(a.path),
  "filesystem.search_files": (a) => text(a.path),
  "filesystem.write_file": (a) => text(a.path),
  "filesystem.create_directory": (a) => text(a.path),
  "npm.test": (a) => (text(a.cwd) ? `Dossier ${a.cwd as string}` : null),
  "gh.issue": (a) => (text(a.cwd) ? `Dépôt Git du dossier ${a.cwd as string}` : null),
  "gh.release_create": (a) => (text(a.cwd) ? `Dépôt Git du dossier ${a.cwd as string}` : null),
  // `base` absente : l'adaptateur prend « main ».
  "gh.create_pr": (a) => (text(a.cwd) && (a.base === undefined || text(a.base))
    ? `Branche ${(a.base as string | undefined) ?? "main"} du dépôt Git du dossier ${a.cwd as string}` : null),
  "gh.merge_pr": (a) => (text(a.cwd) && Number.isInteger(a.pr_number)
    ? `PR n° ${a.pr_number as number} du dépôt Git du dossier ${a.cwd as string}` : null),
};

function parseArgs(json: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(json) as unknown;
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export interface AgenticFicheInput {
  run: { id: string; model: string | null; confirm_id: string | null; pending_tool_id: string | null };
  /** Confirmation signée du run (`tools_pending_confirm`), `null` si introuvable. */
  pending: { tool_id: string; args_json: string; estimated_cost: string | null } | null;
  /** Capacités déclarées de l'outil au registre, `null` s'il n'y figure pas. */
  capabilities: readonly string[] | null;
}

export function agenticFiche(i: AgenticFicheInput): Fiche {
  const tool = i.pending ? i.pending.tool_id : i.run.pending_tool_id;
  const args = i.pending ? parseArgs(i.pending.args_json) : null;
  // Clés propres seulement : un identifiant d'outil vient de l'extérieur (`toString`, `__proto__`…).
  const target = tool && args && Object.hasOwn(TARGETS, tool) ? TARGETS[tool] : undefined;
  return {
    type: "agentic_run",
    id: i.run.id,
    confirm_id: i.run.confirm_id,
    quoi: champ(tool ? `Appeler l’outil ${tool}, puis reprendre le run` : null),
    cible: champ(target && args ? target(args) : null),
    cout: champ(i.pending ? text(i.pending.estimated_cost) : null),
    reversible: champ(reversibleFromCapabilities(i.capabilities)),
    prepare_par: champ(text(i.run.model)),
    apercu: champ(args ? JSON.stringify(args, null, 2) : null),
  };
}

export const DIRECT_EXECUTION = "Exécution directe de l’objectif : aucun plan du conseil n’a été produit.";

export interface EnginePlanFicheInput {
  run: { id: string; project_id: string | null; access_mode: string; confirm_id: string | null };
  /** Nom du projet visé, `null` s'il est introuvable. */
  project_name: string | null;
  /** Plan signé et vérifié (`getVerifiedPendingPlan`) : `""` exécution directe, `null` illisible. */
  plan: string | null;
  estimated_cost: string | null;
}

const ACCESS: Record<string, string> = { READ_ONLY: ", en lecture seule", WRITE: ", avec écriture autorisée" };

export function enginePlanFiche(i: EnginePlanFicheInput): Fiche {
  const cible = i.run.project_id
    ? (i.project_name ? `Projet ${i.project_name}` : null)
    : "Un nouveau projet, créé automatiquement";
  return {
    type: "engine_plan",
    id: i.run.id,
    confirm_id: i.run.confirm_id,
    quoi: champ(`Exécuter le plan de la mission${ACCESS[i.run.access_mode] ?? ""}`),
    cible: champ(cible),
    cout: champ(text(i.estimated_cost)),
    // Aucune capacité déclarée pour une mission : ni « oui » ni « non » ne s'établit.
    reversible: champ(null),
    prepare_par: champ(i.plan ? "Le conseil" : null),
    apercu: champ(i.plan === "" ? DIRECT_EXECUTION : i.plan),
  };
}
