// PR-PROJECTS v0.96 — Helpers utilitaires pour les templates de projets.
//
// Fournit :
//   - resolveCredsRef : remplace les références "creds:<key>" par la vraie
//     valeur en clair UNE FOIS au moment du dispatch (jamais persisté en
//     logs ni en DB en clair). À utiliser dans args avant invokeTool.
//   - scaffoldProjectDirectory : crée /var/lib/boby/projects/<project_id>/
//     avec gitignore + README de base. Utilisable par les templates Kimi.
//   - emitProjectAuditEvent : helper audit standardisé pour les events de
//     cycle de vie projet (launched, build_started, deployed, failed, etc.).

import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { resolve, relative, isAbsolute } from "node:path";
import { insertAuditEvent } from "../db.ts";
import { getCredentialValue } from "../mcp/gateway/credentials.ts";

const PROJECTS_ROOT_DEFAULT = "/var/lib/boby/projects";

// Fix audit agy : path traversal. Le project_id doit être strictement
// alphanumérique (+ tirets/underscores) pour empêcher toute injection ../
// ou /absolute/path. Tout caractère hors regex → throw.
const PROJECT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

export function projectsRoot(): string {
  return process.env.BOBY_PROJECTS_ROOT ?? PROJECTS_ROOT_DEFAULT;
}

/**
 * Remplace toute valeur "creds:<service>.<field>" par la valeur en clair
 * issue de tools_credentials (déchiffrée AES-256-GCM). Pour la sécurité, on
 * ne logue jamais la valeur, et on n'ajoute la résolution qu'au moment du
 * dispatch (jamais en DB ni dans le workflow JSON canonique).
 *
 * Retourne un objet args résolu. Si une référence est invalide ou la creds
 * manque, on garde la string brute (le dispatcher en aval renverra une
 * erreur explicite à l'exécution).
 */
function resolveSingleValue(v: unknown, user_id: string): unknown {
  if (typeof v === "string" && v.startsWith("creds:")) {
    const refKey = v.slice("creds:".length);
    const [service, field] = refKey.split(".", 2);
    if (!service || !field) return v;
    const value = getCredentialValue(user_id, service, field);
    return value ?? v;
  }
  if (Array.isArray(v)) {
    // Fix audit agy : étendre la résolution aux éléments d'array.
    return v.map((item) => resolveSingleValue(item, user_id));
  }
  if (v && typeof v === "object") {
    return resolveCredsRef(v as Record<string, unknown>, user_id);
  }
  return v;
}

export function resolveCredsRef(
  args: Record<string, unknown>,
  user_id: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    out[k] = resolveSingleValue(v, user_id);
  }
  return out;
}

/**
 * Crée un dossier de scaffolding pour un projet : /var/lib/boby/projects/<id>/
 * avec un README.md minimal + .gitignore. Idempotent : si le dossier existe
 * déjà, no-op.
 *
 * Retourne le path absolu créé.
 */
export function scaffoldProjectDirectory(opts: {
  project_id: string;
  project_name: string;
  template_id: string;
}): string {
  // Fix audit agy : valider strictement project_id pour éviter path traversal.
  if (!PROJECT_ID_RE.test(opts.project_id)) {
    throw new Error(`invalid project_id "${opts.project_id}" — must match ${PROJECT_ID_RE}`);
  }
  const root = projectsRoot();
  const dir = resolve(root, opts.project_id);
  // Defense in depth : vérifier que le path résolu reste sous root.
  const rel = relative(root, dir);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`project_id resolves outside projects root: ${opts.project_id}`);
  }
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    const readme = `# ${opts.project_name}

Projet généré par boby (template: ${opts.template_id}).
Created at ${new Date().toISOString()}.
`;
    writeFileSync(resolve(dir, "README.md"), readme, "utf8");
    const gitignore = `node_modules/
.env
.env.local
dist/
build/
.DS_Store
*.log
`;
    writeFileSync(resolve(dir, ".gitignore"), gitignore, "utf8");
  }
  return dir;
}

export type ProjectAuditKind =
  | "project.created"
  | "project.launched"
  | "project.workflow_attached"
  | "project.build_started"
  | "project.build_done"
  | "project.deployed"
  | "project.failed"
  | "project.resumed"
  | "project.cancelled";

export function emitProjectAuditEvent(
  project_id: string,
  kind: ProjectAuditKind,
  payload: Record<string, unknown>,
): void {
  insertAuditEvent(kind, "projects", {
    project_id,
    ...payload,
    ts: new Date().toISOString(),
  });
}
