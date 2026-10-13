import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

const MAX_TREE_ENTRIES = 50_000;
const MAX_TREE_BYTES = 512 * 1024 * 1024;

function isInside(parent, candidate) {
  const rel = relative(parent, candidate);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function ownerUid() {
  return typeof process.getuid === "function" ? process.getuid() : undefined;
}

/**
 * Valide un fichier/dossier d'artefact E2E sous une racine temporaire privée.
 * Aucun composant existant sous tmp ne peut être un symlink ou appartenir à
 * un autre uid. Au moins un ancêtre doit être 0700 (ou plus strict), ce qui
 * permet les sous-dossiers c8 0755 sans les exposer aux autres utilisateurs.
 */
export function validatePrivateTemporaryArtifact(path, { repoRoot, kind }) {
  if (typeof path !== "string" || !isAbsolute(path)) {
    throw new Error("artefact E2E doit être un chemin absolu");
  }
  if (kind !== "file" && kind !== "directory") {
    throw new Error("type d'artefact E2E invalide");
  }
  const lexical = resolve(path);
  const canonicalTmp = realpathSync.native(tmpdir());
  const canonicalRepo = realpathSync.native(resolve(repoRoot));
  if (!isInside(canonicalTmp, lexical)) {
    throw new Error("artefact E2E doit rester sous la racine temporaire système");
  }
  if (lexical === canonicalRepo || isInside(canonicalRepo, lexical)) {
    throw new Error("artefact E2E interdit dans le dépôt");
  }

  let existing = kind === "file" ? dirname(lexical) : lexical;
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing || parent === canonicalTmp) {
      throw new Error("artefact E2E sans racine privée existante");
    }
    existing = parent;
  }
  if (realpathSync.native(existing) !== existing) {
    throw new Error("artefact E2E redirigé par symlink");
  }

  const uid = ownerUid();
  const rel = relative(canonicalTmp, existing);
  const components = rel.split(sep).filter(Boolean);
  let cursor = canonicalTmp;
  let privateAncestor = false;
  for (const component of components) {
    cursor = resolve(cursor, component);
    const info = lstatSync(cursor);
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error("composant d'artefact E2E non fiable");
    }
    if (uid !== undefined && info.uid !== uid) {
      throw new Error("artefact E2E détenu par un autre utilisateur");
    }
    if ((info.mode & 0o077) === 0) privateAncestor = true;
  }
  if (!privateAncestor) {
    throw new Error("artefact E2E sans ancêtre privé");
  }

  if (existsSync(lexical)) {
    const info = lstatSync(lexical);
    if (info.isSymbolicLink() || realpathSync.native(lexical) !== lexical) {
      throw new Error("artefact E2E redirigé par symlink");
    }
    if (kind === "file" && (!info.isFile() || info.nlink !== 1)) {
      throw new Error("fichier d'artefact E2E non fiable");
    }
    if (kind === "directory" && !info.isDirectory()) {
      throw new Error("dossier d'artefact E2E non fiable");
    }
    if (uid !== undefined && info.uid !== uid) {
      throw new Error("artefact E2E détenu par un autre utilisateur");
    }
  }
  return lexical;
}

function updateField(hash, value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
  const size = Buffer.allocUnsafe(8);
  size.writeBigUInt64BE(BigInt(bytes.length));
  hash.update(size);
  hash.update(bytes);
}

/** Empreinte déterministe, sans suivre les symlinks, d'un dossier déployable. */
export function snapshotTreeSha256(root) {
  const hash = createHash("sha256");
  const absolute = resolve(root);
  if (!existsSync(absolute)) {
    updateField(hash, "absent");
    return hash.digest("hex");
  }
  const rootInfo = lstatSync(absolute);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new Error("racine déployable non fiable");
  }
  let entries = 0;
  let bytes = 0;
  const walk = (directory, prefix) => {
    for (const name of readdirSync(directory).sort()) {
      entries += 1;
      if (entries > MAX_TREE_ENTRIES) throw new Error("arbre déployable trop vaste");
      const path = resolve(directory, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const info = lstatSync(path);
      updateField(hash, rel);
      updateField(hash, info.mode & 0o7777);
      if (info.isDirectory() && !info.isSymbolicLink()) {
        updateField(hash, "directory");
        walk(path, rel);
      } else if (info.isFile() && !info.isSymbolicLink()) {
        bytes += info.size;
        if (bytes > MAX_TREE_BYTES) throw new Error("arbre déployable trop volumineux");
        updateField(hash, "file");
        updateField(hash, readFileSync(path));
      } else if (info.isSymbolicLink()) {
        updateField(hash, "symlink");
        updateField(hash, readlinkSync(path));
      } else {
        updateField(hash, `other:${info.mode}`);
      }
    }
  };
  walk(absolute, "");
  return hash.digest("hex");
}
