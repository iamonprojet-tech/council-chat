import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createProject, getProject, getProjectBySlug, insertAuditEvent, updateProject } from "../db.ts";
import { projectDirFor, provisionProjectWorkspace, runWorkspaceBootstrapGit, slugify } from "./workspace.ts";
import { staticSiteFiles } from "./templates.ts";
import type { LaunchProjectInput, LaunchProjectResult } from "./lifecycle.ts";

/** La description saisie à la création n'a pas de colonne : elle vit dans la page d'accueil du site (recette `staticSiteFiles`). */
export function projectDescription(repoPath: string | null): string | null {
  if (!repoPath) return null;
  try {
    const m = /<p class="description">([^<]*)<\/p>/.exec(readFileSync(join(repoPath, "index.html"), "utf8"));
    if (!m) return null;
    const text = m[1]!.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").trim();
    return text || null;
  } catch { return null; }
}

/** Préparation de la recette serveur, indépendante des permissions d'écriture génériques MCP. */
export async function prepareStaticProject(input: LaunchProjectInput): Promise<LaunchProjectResult> {
  if (input.template_id !== "web-vitrine" || typeof input.name !== "string" || !input.name.trim() || input.name.length > 200 ||
      typeof input.inputs.description !== "string" || !input.inputs.description.trim() || input.inputs.description.length > 4000 ||
      (input.inputs.domain !== undefined && (typeof input.inputs.domain !== "string" || input.inputs.domain.length > 253))) {
    return { ok: false, error: "Le site demande un nom (200 caractères maximum) et une description (4 000 caractères maximum)." };
  }
  const base = slugify(input.name).slice(0, 55).replace(/-$/, "");
  let slug: string | null = null;
  for (let i = 1; i <= 100; i++) {
    const candidate = i === 1 ? base : `${base}-${i}`;
    if (!getProjectBySlug(candidate) && !existsSync(projectDirFor(candidate))) { slug = candidate; break; }
  }
  if (!slug) return { ok: false, error: "Aucun nom de dossier libre pour ce site." };
  let projectId: string | null = null;
  try {
    // mkdir exclusif est l'autorité ; le contrôle précédent n'est qu'un choix de nom.
    const repo = await provisionProjectWorkspace(slug, true);
    const project = createProject(input.name.trim(), repo, undefined, slug, repo);
    projectId = project.id;
    updateProject(project.id, { status: "planning", template_id: "web-vitrine" });
    const manifest: Array<{ path: string; bytes: number; sha256: string }> = [];
    const sources = staticSiteFiles({ ...input.inputs, name: input.name.trim() });
    for (const [name, content] of sources) {
      // Les noms et le script viennent exclusivement de la recette versionnée.
      const path = join(repo, name);
      writeFileSync(path, content, { flag: "wx", mode: 0o644 });
      const bytes = readFileSync(path);
      if (!bytes.equals(Buffer.from(content))) throw new Error("Préparation de fichier non confirmée.");
      manifest.push({ path: name, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    }
    const names = sources.map(([name]) => name).sort();
    const pending = await runWorkspaceBootstrapGit(repo, ["status", "--porcelain=v1", "--untracked-files=all"]);
    if (pending.stdout !== names.map((name) => `?? ${name}\n`).join("")) throw new Error("Le nouveau dépôt contient des modifications hors recette.");
    await runWorkspaceBootstrapGit(repo, ["add", "--", ...names]);
    await runWorkspaceBootstrapGit(repo, ["commit", "--only", "-q", "-m", "feat: initialize static site", "--", ...names]);
    const sourceCommit = (await runWorkspaceBootstrapGit(repo, ["rev-parse", "HEAD"])).stdout.trim();
    if (!/^[a-f0-9]{40}$/.test(sourceCommit)) throw new Error("Version initiale du site non confirmée.");
    const tree = (await runWorkspaceBootstrapGit(repo, ["ls-tree", "-r", sourceCommit])).stdout;
    const entries = tree.trimEnd().split("\n");
    if (entries.length !== names.length || entries.some((entry, i) => {
      const parsed = /^100644 blob [a-f0-9]{40}\t(.+)$/.exec(entry);
      return !parsed || parsed[1] !== names[i];
    })) {
      throw new Error("La version initiale contient des fichiers hors recette.");
    }
    for (const [name, content] of sources) {
      const tracked = await runWorkspaceBootstrapGit(repo, ["show", "--no-textconv", `${sourceCommit}:${name}`]);
      if (tracked.stdout !== content || readFileSync(join(repo, name), "utf8") !== content) throw new Error("Les sources versionnées diffèrent de la recette.");
    }
    if ((await runWorkspaceBootstrapGit(repo, ["status", "--porcelain=v1", "--untracked-files=all"])).stdout) throw new Error("Le dépôt a changé pendant sa préparation.");
    insertAuditEvent("project.static.prepared", input.user_id, { projectId, templateVersion: 1, sourceCommit, files: manifest });
    updateProject(project.id, { status: "completed", acceptance_criteria_json: JSON.stringify(["Quatre sources du site préparées et vérifiées"]), last_workflow_id: null });
    return { ok: true, project: getProject(project.id)! };
  } catch (error) {
    // Préserver le dossier de cette tentative ; aucune reprise implicite d'un dépôt partiel.
    if (projectId) updateProject(projectId, { status: "failed" });
    insertAuditEvent("project.static.failed", input.user_id, { projectId, reservedSlug: slug, filesPreserved: true });
    return { ok: false, error: `Préparation du site refusée : ${error instanceof Error ? error.message : String(error)}` };
  }
}
