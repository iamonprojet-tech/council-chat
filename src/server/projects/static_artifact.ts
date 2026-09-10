import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, opendirSync, readSync } from "node:fs";
import { crc32 } from "node:zlib";

export const STATIC_LIMITS = Object.freeze({ files: 2048, depth: 16, fileBytes: 8 * 1024 * 1024, totalBytes: 20 * 1024 * 1024 });
export interface StaticFile { path: string; sha256: string; content: Buffer }
export interface StaticArtifact { files: StaticFile[]; bytes: number; manifestSha256: string }

export function artifactDigest(files: StaticFile[]): string {
  return createHash("sha256").update(JSON.stringify(files.map(({ path, sha256, content }) =>
    ({ path, sha256, bytes: content.length })))).digest("hex");
}

/** Chemins portables : aucun fichier caché, segment relatif, contrôle ou séparateur alternatif. */
export function validArtifactPath(path: string): boolean {
  return path.length > 0 && Buffer.from(path).toString("utf8") === path && !path.includes("\uFFFD") && Buffer.byteLength(path) <= 512 && !/[\\:*?"<>|\x00-\x1f\x7f]/.test(path) &&
    path.split("/").every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".") && !part.endsWith(" ") && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

/** Clé conservative des préfixes : décomposition Unicode puis majuscules, fichier/dossier unique. */
function assertPortableArtifactPaths(paths: string[]): void {
  const seen = new Map<string, { path: string; directory: boolean }>();
  for (const path of paths) {
    if (!validArtifactPath(path)) throw new Error("artefact : contenu invalide");
    const parts = path.split("/");
    for (let i = 0; i < parts.length; i++) {
      const prefix = parts.slice(0, i + 1).join("/"), directory = i < parts.length - 1;
      const key = prefix.normalize("NFD").toUpperCase().normalize("NFD"), previous = seen.get(key);
      if (previous && (previous.path !== prefix || !previous.directory || !directory)) throw new Error("artefact : noms ambigus, contenu invalide");
      seen.set(key, { path: prefix, directory });
    }
  }
}

/** Appelé uniquement après quiescence de la cage ; descendants ancrés aux FD Linux. */
export function collectStaticArtifact(workspace: string): StaticArtifact {
  if (process.platform !== "linux") throw new Error("artefact : collecte Linux requise");
  const files: StaticFile[] = [];
  let bytes = 0;
  let entries = 0;
  const walk = (path: string, prefix: string, depth: number): void => {
    if (depth > STATIC_LIMITS.depth) throw new Error("artefact : profondeur dépassée");
    const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const dir = opendirSync(`/proc/self/fd/${fd}`);
      try {
        for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
          const name = prefix + entry.name;
          if (!validArtifactPath(name) || ++entries > STATIC_LIMITS.files) throw new Error("artefact : nom ou nombre d'entrées refusé");
          const anchored = `/proc/self/fd/${fd}/${entry.name}`;
          if (entry.isDirectory()) { walk(anchored, `${name}/`, depth + 1); continue; }
          if (!entry.isFile()) throw new Error("artefact : liens et fichiers spéciaux refusés");
          const file = openSync(anchored, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
          try {
            const before = fstatSync(file);
            if (!before.isFile() || before.nlink !== 1 || before.size > STATIC_LIMITS.fileBytes ||
                bytes + before.size > STATIC_LIMITS.totalBytes) throw new Error("artefact : type ou budget refusé");
            const content = Buffer.alloc(before.size);
            let offset = 0;
            while (offset < content.length) {
              const count = readSync(file, content, offset, content.length - offset, offset);
              if (count === 0) throw new Error("artefact : lecture incomplète");
              offset += count;
            }
            const after = fstatSync(file);
            if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs ||
                after.nlink !== 1) throw new Error("artefact : fichier instable");
            files.push({ path: name, content, sha256: createHash("sha256").update(content).digest("hex") });
            bytes += content.length;
          } finally { closeSync(file); }
        }
      } finally { dir.closeSync(); }
    } finally { closeSync(fd); }
  };
  // O_NOFOLLOW porte aussi sur la racine workspace et le répertoire dist.
  const root = openSync(workspace, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { walk(`/proc/self/fd/${root}/dist`, "", 0); } finally { closeSync(root); }
  files.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  assertPortableArtifactPaths(files.map((file) => file.path));
  if (!files.some((file) => file.path === "index.html")) throw new Error("artefact : dist/index.html manquant");
  return { files, bytes, manifestSha256: artifactDigest(files) };
}

/** ZIP STORE déterministe, sans dépendance : noms UTF-8, date fixe, CRC des octets conservés. */
export function staticArtifactZip(artifact: StaticArtifact): Buffer {
  if (artifact.files.length > STATIC_LIMITS.files || artifact.bytes > STATIC_LIMITS.totalBytes ||
      artifact.files.reduce((sum, file) => sum + file.content.length, 0) !== artifact.bytes ||
      artifactDigest(artifact.files) !== artifact.manifestSha256) throw new Error("artefact : manifeste invalide");
  const body: Buffer[] = [];
  const central: Buffer[] = [];
  assertPortableArtifactPaths(artifact.files.map((file) => file.path));
  let offset = 0;
  for (const file of artifact.files) {
    if (file.content.length > STATIC_LIMITS.fileBytes ||
        createHash("sha256").update(file.content).digest("hex") !== file.sha256) throw new Error("artefact : contenu invalide");
    const name = Buffer.from(file.path);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(33, 12); local.writeUInt32LE(crc32(file.content), 14);
    local.writeUInt32LE(file.content.length, 18); local.writeUInt32LE(file.content.length, 22);
    local.writeUInt16LE(name.length, 26);
    body.push(local, name, file.content);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50); record.writeUInt16LE(20, 4); record.writeUInt16LE(20, 6);
    local.copy(record, 8, 6, 28); record.writeUInt32LE(offset, 42);
    central.push(record, name);
    offset += local.length + name.length + file.content.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(artifact.files.length, 8); end.writeUInt16LE(artifact.files.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, directory, end]);
}
