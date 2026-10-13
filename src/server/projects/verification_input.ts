import {
  chmodSync, closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  opendirSync, readSync, readlinkSync, realpathSync, symlinkSync, writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { assertDedicatedRuntimeRoot, cleanupOrphanedSealedWorkspaceRoot } from "../jobs/sealed_workspace.ts";
import { workspaceContentIdentity } from "./workspace_identity.ts";

/** Entrée privée du verify, créée après liaison du daemon et supprimée après sa cage. */
export function prepareVerificationInput(source: string, resultRoot: string, runId: string, discardBuildOutput = false) {
  if (!/^[a-f0-9]{32}$/.test(runId)) throw new Error("verify : runId invalide");
  if (realpathSync(source) !== resolve(source) || !lstatSync(source).isDirectory()) {
    throw new Error("verify : source non canonique");
  }
  const root = assertDedicatedRuntimeRoot(resultRoot, source, resultRoot);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const info = lstatSync(root);
  if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(root) !== root ||
      (info.mode & 0o077) !== 0 || info.uid !== process.getuid!()) {
    throw new Error("verify : racine privée requise");
  }
  const active = join(root, "active");
  // Même verrou, marqueur d'ownership et réconciliation que les couriers du lifecycle.
  mkdirSync(active, { mode: 0o700 });
  const cleanup = () => cleanupOrphanedSealedWorkspaceRoot(root, runId);
  try {
    const marker = openSync(join(active, ".boby-run-id"), "wx", 0o600);
    try { writeFileSync(marker, `${runId}\n`); fsyncSync(marker); } finally { closeSync(marker); }
    for (const directory of [active, root]) {
      const fd = openSync(directory, "r");
      try { fsyncSync(fd); } finally { closeSync(fd); }
    }
    const path = join(active, "verify-input");
    let entries = 0;
    let bytes = 0;
    const copyDirectory = (from: string, to: string, depth: number): void => {
      if (depth > 128) throw new Error("verify : profondeur de copie dépassée");
      const fd = openSync(from, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try {
        const mode = fstatSync(fd).mode & 0o7777;
        mkdirSync(to, { mode: 0o700 });
        // Chaque descendant est résolu depuis un descripteur de répertoire ouvert.
        // Aucun lien du workspace n'est suivi par le processus hôte.
        const anchored = `/proc/self/fd/${fd}`;
        const directory = opendirSync(anchored);
        try {
          for (let entry = directory.readSync(); entry !== null; entry = directory.readSync()) {
            // Ne jamais certifier une ancienne sortie comme résultat du nouveau build.
            if (discardBuildOutput && depth === 0 && entry.name === "dist") continue;
            if (++entries > 50_000) throw new Error("verify : nombre d'entrées dépassé");
            const input = join(anchored, entry.name);
            const output = join(to, entry.name);
            if (entry.isDirectory()) { copyDirectory(input, output, depth + 1); continue; }
            if (entry.isSymbolicLink()) { symlinkSync(readlinkSync(input), output); continue; }
            if (!entry.isFile()) throw new Error("verify : type de fichier non admissible");
            const file = openSync(input, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
            try {
              const stat = fstatSync(file);
              // Dépendances comprises : la copie ne peut remplir le disque sans borne.
              if (!stat.isFile() || stat.size > 32 * 1024 * 1024 || bytes + stat.size > 512 * 1024 * 1024) {
                throw new Error("verify : budget de copie dépassé ou fichier non régulier");
              }
              const buffer = Buffer.allocUnsafe(stat.size);
              let offset = 0;
              while (offset < buffer.length) {
                const read = readSync(file, buffer, offset, buffer.length - offset, offset);
                if (read === 0) throw new Error("verify : lecture incomplète");
                offset += read;
              }
              const after = fstatSync(file);
              if (after.size !== stat.size || after.mode !== stat.mode) throw new Error("verify : entrée instable");
              writeFileSync(output, buffer, { flag: "wx", mode: 0o600 });
              chmodSync(output, stat.mode & 0o7777);
              bytes += stat.size;
            } finally { closeSync(file); }
          }
        } finally { directory.closeSync(); }
        chmodSync(to, mode);
      } finally { closeSync(fd); }
    };
    copyDirectory(source, path, 0);
    const contentIdentity = workspaceContentIdentity(path);
    if (contentIdentity === null) throw new Error("verify : identité de l'entrée inconnue");
    return { path, contentIdentity, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}
