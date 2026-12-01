import { createHash } from "node:crypto";
import { constants, closeSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { dataRoot } from "./data_root.ts";
import { getConversation } from "./db.ts";
import { PROJECT_DIR, restoreProject } from "./conversation_project.ts";
import { atelierInputs, MAX_FILE_BYTES, MAX_PENDING_FILES, rollbackAtelierFiles, storeConversationFile } from "./conversation_files.ts";

const locks = new Map<string, Promise<void>>();
const deliverable = /\.(pdf|docx|xlsx|html|csv|txt|md|png|jpe?g|gif|svg|mp4|webm)$/i;

function directory(path: string): string {
  try { mkdirSync(path, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  if (!lstatSync(path).isDirectory() || realpathSync(path) !== path) throw new Error("chemin atelier refusé");
  return path;
}

function readRegular(path: string): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE_BYTES) throw new Error("fichier atelier refusé (type ou taille)");
    const bytes = readFileSync(fd);
    if (bytes.length > MAX_FILE_BYTES) throw new Error("fichier atelier trop gros");
    return bytes;
  } finally { closeSync(fd); }
}

function snapshot(root: string): Map<string, string> {
  const hashes = new Map<string, string>();
  let entries = 0;
  let bytes = 0;
  function walk(dir: string, depth: number) {
    if (depth > 6) throw new Error("atelier trop profond");
    for (const name of readdirSync(dir)) {
      if (++entries > 2000) throw new Error("atelier trop rempli");
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new Error("lien atelier refusé");
      // `projet/` n'est pas livré fichier par fichier : il est gardé à part (conversation_project.ts).
      if (stat.isDirectory()) { if (path !== join(root, "tmp") && path !== join(root, PROJECT_DIR)) walk(path, depth + 1); continue; }
      if (!stat.isFile() || stat.nlink !== 1) throw new Error("fichier atelier refusé");
      bytes += stat.size;
      if (bytes > 200 * 1024 * 1024) throw new Error("atelier trop rempli (200 Mo)");
      if (!path.startsWith(join(root, "tmp") + sep) && deliverable.test(name)) hashes.set(path, createHash("sha256").update(readRegular(path)).digest("hex"));
    }
  }
  walk(root, 0);
  return hashes;
}

/** Un seul écrivain par discussion ; la libération est obligatoire même après annulation. */
export async function openAtelier(conversationId: string) {
  if (!getConversation(conversationId) || !/^[a-zA-Z0-9-]+$/.test(conversationId)) throw new Error("conversation atelier refusée");
  const previous = locks.get(conversationId);
  let unlock!: () => void;
  const pending = new Promise<void>((r) => { unlock = r; });
  locks.set(conversationId, pending);
  await previous;
  const release = () => {
    if (locks.get(conversationId) === pending) locks.delete(conversationId);
    unlock();
  };
  try {
    // BOBY_ATELIER_ROOT sort l'atelier du dépôt sans déplacer la base (prod : <dépôt>/data).
    const root = realpathSync(process.env.BOBY_ATELIER_ROOT || dataRoot());
    // Le défaut historique <dépôt>/data n'est pas un emplacement d'exécution.
    if (root === resolve(process.cwd()) || root.startsWith(resolve(process.cwd()) + sep)) throw new Error("Atelier indisponible sur ce serveur : BOBY_ATELIER_ROOT doit être hors du dépôt");
    const path = directory(join(directory(join(root, "ateliers")), conversationId));
    // Les livraisons sont conservées en base ; aucun résidu refusé ne bloque le tour suivant.
    for (const name of readdirSync(path)) rmSync(join(path, name), { recursive: true, force: true });
    const pieces = directory(join(path, "pieces"));
    const inputs = atelierInputs(conversationId);
    for (const input of inputs) {
      const target = join(pieces, input.name);
      const data = readRegular(input.path);
      if (data.length !== input.size) throw new Error("pièce jointe indisponible");
      const fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1) throw new Error("pièce jointe refusée");
        // Un ancien fichier de même nom est remplacé par l'original enregistré.
        ftruncateSync(fd, 0);
        writeFileSync(fd, data);
      } finally { closeSync(fd); }
    }
    restoreProject(conversationId, path);
    const before = snapshot(path);
    return {
      path,
      release,
      async collect(messageId: string, signal?: AbortSignal) {
        const after = snapshot(path);
        const changed = [...after].filter(([file, hash]) => before.get(file) !== hash);
        if (changed.length > MAX_PENDING_FILES) throw new Error("10 livraisons au plus par message");
        const saved: Awaited<ReturnType<typeof storeConversationFile>>[] = [];
        try {
          for (const [file] of changed) {
            signal?.throwIfAborted();
            const name = dirname(file) === pieces ? (inputs.find((input) => input.name === basename(file))?.originalName ?? basename(file)) : basename(file);
            saved.push(await storeConversationFile(conversationId, messageId, name, Readable.from(readRegular(file))));
          }
          signal?.throwIfAborted();
          return saved;
        } catch (e) {
          rollbackAtelierFiles(conversationId, saved.map((f) => f.id));
          throw e;
        }
      },
    };
  } catch (e) { release(); throw e; }
}
