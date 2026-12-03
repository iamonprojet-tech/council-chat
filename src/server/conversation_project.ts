// Projet d'une discussion : un dossier de plusieurs fichiers (pages, styles, scripts, images, code) que l'IA
// construit dans `projet/` de son atelier. L'atelier est vidé à chaque tour ; le projet, lui, est gardé ici et
// remis dans l'atelier au tour suivant. boby l'affiche (s'il contient une page), le donne en archive et le met
// en ligne. Rien de ce dossier n'est servi tel quel : l'aperçu passe par l'assemblage protégé de project_bundle.

import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dataRoot } from "./data_root.ts";
import { artifactDigest, staticArtifactZip, validArtifactPath, type StaticFile } from "./projects/static_artifact.ts";

export const PROJECT_DIR = "projet";
export const PROJECT_LIMITS = Object.freeze({ files: 400, depth: 6, fileBytes: 5 * 1024 * 1024, totalBytes: 20 * 1024 * 1024 });
/** Dossiers d'outillage que l'IA peut créer mais qui ne font pas partie du projet. */
const SKIPPED = new Set(["node_modules", "__pycache__", "dist", "build", "tmp"]);

const storeOf = (conversationId: string): string => {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(conversationId)) throw new Error("discussion refusée");
  return join(dataRoot(), "conversation-projects", conversationId);
};

function readOne(path: string): Buffer | null {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    return stat.isFile() && stat.nlink === 1 && stat.size <= PROJECT_LIMITS.fileBytes ? readFileSync(fd) : null;
  } finally { closeSync(fd); }
}

/** Fichiers d'un dossier, chemins relatifs avec « / ». Liens, fichiers cachés, trop gros ou en trop : ignorés, jamais suivis. */
export function readTree(root: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  let bytes = 0;
  const walk = (dir: string, rel: string, depth: number): void => {
    if (depth > PROJECT_LIMITS.depth) return;
    let names: string[];
    try { names = readdirSync(dir).sort(); } catch { return; }
    for (const name of names) {
      if (files.size >= PROJECT_LIMITS.files) return;
      const path = join(dir, name); const relPath = rel ? `${rel}/${name}` : name;
      let stat; try { stat = lstatSync(path); } catch { continue; }
      if (stat.isSymbolicLink() || !validArtifactPath(relPath)) continue;
      if (stat.isDirectory()) { if (!SKIPPED.has(name)) walk(path, relPath, depth + 1); continue; }
      let data: Buffer | null = null; try { data = readOne(path); } catch { /* illisible : ignoré */ }
      if (!data || bytes + data.length > PROJECT_LIMITS.totalBytes) continue;
      bytes += data.length;
      files.set(relPath, data);
    }
  };
  walk(root, "", 0);
  return files;
}

export const readProject = (conversationId: string): Map<string, Buffer> => readTree(storeOf(conversationId));

const digest = (files: ReadonlyMap<string, Buffer>): string =>
  createHash("sha256").update(JSON.stringify([...files].map(([p, d]) => [p, createHash("sha256").update(d).digest("hex")]))).digest("hex");

function writeTree(root: string, files: ReadonlyMap<string, Buffer>): void {
  for (const [rel, data] of files) {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, data, { mode: 0o600, flag: "wx" });
  }
}

/** Remet le projet gardé dans l'atelier qui vient d'être ouvert. */
export function restoreProject(conversationId: string, atelierPath: string): void {
  const target = join(atelierPath, PROJECT_DIR);
  mkdirSync(target, { recursive: true, mode: 0o700 });
  writeTree(target, readProject(conversationId));
}

/** Remplace le projet gardé par ces fichiers (écriture atomique : dossier `.nouveau`, puis renommage). */
export function writeProject(conversationId: string, files: ReadonlyMap<string, Buffer>): void {
  const store = storeOf(conversationId);
  const fresh = `${store}.nouveau`;
  rmSync(fresh, { recursive: true, force: true });
  mkdirSync(fresh, { recursive: true, mode: 0o700 });
  writeTree(fresh, files);
  rmSync(store, { recursive: true, force: true });
  renameSync(fresh, store);
}

/** Garde le dossier `projet/` de l'atelier. Renvoie son état, et s'il a changé pendant ce tour. */
export function saveProject(conversationId: string, atelierPath: string): { files: number; page: boolean; changed: boolean } {
  const store = storeOf(conversationId);
  const before = digest(readTree(store));
  const now = readTree(join(atelierPath, PROJECT_DIR));
  const changed = digest(now) !== before;
  if (changed) writeProject(conversationId, now);
  return { files: now.size, page: [...now.keys()].some((p) => /\.html?$/i.test(p)), changed };
}

/** Archive du projet, à télécharger. */
export function projectZip(conversationId: string): Buffer | null {
  const files: StaticFile[] = [...readProject(conversationId)].map(([path, content]) => ({ path, content, sha256: createHash("sha256").update(content).digest("hex") }));
  if (files.length === 0) return null;
  return staticArtifactZip({ files, bytes: files.reduce((n, f) => n + f.content.length, 0), manifestSha256: artifactDigest(files) });
}
