// Suppression définitive d'un PROJET archivé : sa fiche, ses constructions, sa mémoire, ses patches (en cascade)
// et le dossier que Boby a lui-même créé sous la racine des projets. Les discussions liées restent (elles perdent
// seulement le lien), de même que les journaux. Un dossier désigné par l'utilisateur n'est JAMAIS touché.

import { lstatSync, realpathSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { db, getProject, type Project } from "./db.ts";
import { PROJECTS_ROOT, projectDirFor } from "./projects/workspace.ts";
import { getWorkflow } from "./workflows/store.ts";

export type ProjectDeleteResult =
  | { outcome: "deleted"; keptFolder: string | null }
  | { outcome: "missing" | "not_archived" | "busy" | "protected" };

/** Dossier projet créé par Boby (`<racine>/<slug>`, avec `repo` dedans), ou null s'il n'existe plus ou n'est pas le sien. */
function bobyFolder(p: Project): string | null {
  if (!p.slug || !p.repo_path) return null;
  try {
    const dir = projectDirFor(p.slug);
    if (lstatSync(dir).isSymbolicLink()) return null;
    const canonical = realpathSync.native(dir);
    const root = realpathSync.native(PROJECTS_ROOT);
    if (!canonical.startsWith(root + "/")) return null;
    return realpathSync.native(p.repo_path) === join(canonical, "repo") ? canonical : null;
  } catch { return null; } // dossier absent ou illisible : rien à effacer
}

function buildRunning(id: string): boolean {
  try { return db.prepare("SELECT 1 FROM project_builds WHERE project_id = ? AND status IN ('running','stopping')").get(id) != null; }
  catch { return false; } // table créée à la demande : sans elle, aucune construction
}

export function deleteProjectForever(id: string): ProjectDeleteResult {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) return { outcome: "missing" };
  const p = getProject(id);
  if (!p) return { outcome: "missing" };
  if (p.archived_at == null) return { outcome: "not_archived" }; // deux gestes voulus : archiver, puis supprimer
  if (buildRunning(id) || (p.last_workflow_id && getWorkflow(p.last_workflow_id)?.status === "running")) return { outcome: "busy" };
  const folder = bobyFolder(p);
  try { db.prepare("DELETE FROM projects WHERE id = ?").run(id); }
  catch { return { outcome: "protected" }; } // historique de continuité : la base refuse, rien n'a bougé
  let stuck: string | null = null; // dossier que le système a refusé d'effacer : la fiche est partie, on le dit
  if (folder) try { rmSync(folder, { recursive: true, force: true }); } catch { stuck = folder; }
  const kept = [p.root_path, p.repo_path].find((x) => x && !(folder && p.repo_path && resolve(x) === resolve(p.repo_path)));
  return { outcome: "deleted", keptFolder: stuck ?? kept ?? null };
}
