import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mock, test } from "node:test";
import { prepareVerificationInput } from "./verification_input.ts";
import { workspaceContentIdentity } from "./workspace_identity.ts";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_PROC_FD = linuxOnly("/proc/self/fd — copie du workspace ancrée par descripteur (verify)");

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "boby-verification-input-"));
  const repo = join(root, "repo");
  const results = join(root, "sandbox-results");
  mkdirSync(repo, { mode: 0o750 });
  writeFileSync(join(repo, "source.txt"), "entrée\n", { mode: 0o640 });
  return { root, repo, results, runId: "b".repeat(32), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("la copie conserve contenu, permissions, dépendances et liens sans partager les inodes", LINUX_PROC_FD, () => {
  const f = fixture();
  try {
    mkdirSync(join(f.repo, "node_modules"));
    writeFileSync(join(f.repo, "node_modules", "dependency.cjs"), "module.exports=42;\n");
    mkdirSync(join(f.repo, ".git"));
    writeFileSync(join(f.repo, ".git", "HEAD"), "ref: refs/heads/test\n");
    symlinkSync("source.txt", join(f.repo, "link.txt"));
    writeFileSync(join(f.repo, "empty.txt"), "");
    const expected = workspaceContentIdentity(f.repo);
    const input = prepareVerificationInput(f.repo, f.results, f.runId);
    assert.equal(input.contentIdentity, expected);
    assert.equal(workspaceContentIdentity(input.path), expected);
    assert.equal(lstatSync(input.path).mode & 0o7777, 0o750);
    assert.equal(lstatSync(join(input.path, "source.txt")).mode & 0o7777, 0o640);
    assert.notEqual(lstatSync(join(input.path, "source.txt")).ino, lstatSync(join(f.repo, "source.txt")).ino);
    assert.equal(readFileSync(join(input.path, "node_modules", "dependency.cjs"), "utf8"), "module.exports=42;\n");
    assert.equal(readFileSync(join(input.path, ".git", "HEAD"), "utf8"), "ref: refs/heads/test\n");
    assert.equal(readlinkSync(join(input.path, "link.txt")), "source.txt");
    // Modifications séquentielles de deux répertoires privés, sans processus concurrent.
    writeFileSync(join(f.repo, "source.txt"), "autre entrée\n");
    assert.equal(readFileSync(join(input.path, "source.txt"), "utf8"), "entrée\n");
    writeFileSync(join(input.path, "build-output.txt"), "résultat du test\n");
    assert.equal(existsSync(join(f.repo, "build-output.txt")), false);
    input.cleanup();
    assert.equal(existsSync(join(f.results, "active")), false);
    assert.equal(readFileSync(join(f.repo, "source.txt"), "utf8"), "autre entrée\n");
  } finally { f.cleanup(); }
});

test("l'identité borne aussi les répertoires et symlinks avant leur parcours", () => {
  const f = fixture();
  const entry = {
    name: "link",
    isDirectory: () => false,
    isFile: () => false,
    isSymbolicLink: () => true,
  };
  const entries = Array(20_001).fill(entry);
  let streamed = 0;
  let links = 0;
  let closed = false;
  const listing = mock.method(fs, "readdirSync", () => entries as never);
  const opening = mock.method(fs, "opendirSync", () => ({
    readSync: () => entries[streamed++] ?? null,
    closeSync: () => { closed = true; },
  }) as never);
  const linking = mock.method(fs, "readlinkSync", () => { links++; return "source.txt"; });
  syncBuiltinESMExports();
  try {
    assert.equal(workspaceContentIdentity(f.repo), null);
    assert.equal(links, 0, "la limite est vérifiée avant de suivre une entrée");
    assert.equal(closed, true);
  } finally {
    listing.mock.restore(); opening.mock.restore(); linking.mock.restore();
    syncBuiltinESMExports(); f.cleanup();
  }
});

test("un résidu attribué reste intact et interdit une seconde copie", LINUX_PROC_FD, () => {
  const f = fixture();
  try {
    const first = prepareVerificationInput(f.repo, f.results, f.runId);
    assert.throws(() => prepareVerificationInput(f.repo, f.results, "c".repeat(32)), /résidu|EEXIST/);
    assert.equal(readFileSync(join(f.results, "active", ".boby-run-id"), "utf8").trim(), f.runId);
    assert.equal(readFileSync(join(first.path, "source.txt"), "utf8"), "entrée\n");
    first.cleanup();
  } finally { f.cleanup(); }
});

for (const invalid of ["public-root", "oversized-file", "nested-root", "invalid-run-id", "root-link"] as const) {
  test(`la préparation refuse ${invalid} sans changer le workspace`, () => {
    const f = fixture();
    try {
      let source = f.repo;
      let results = f.results;
      let runId = f.runId;
      if (invalid === "public-root") { mkdirSync(results); chmodSync(results, 0o755); }
      if (invalid === "oversized-file") truncateSync(join(f.repo, "source.txt"), 32 * 1024 * 1024 + 1);
      if (invalid === "nested-root") results = join(f.repo, "sandbox-results");
      if (invalid === "invalid-run-id") runId = "invalid";
      if (invalid === "root-link") { source = join(f.root, "repo-link"); symlinkSync(f.repo, source); }
      const before = lstatSync(join(f.repo, "source.txt"));
      assert.throws(() => prepareVerificationInput(source, results, runId));
      assert.equal(lstatSync(join(f.repo, "source.txt")).size, before.size);
      assert.equal(lstatSync(join(f.repo, "source.txt")).mode, before.mode);
      assert.equal(existsSync(join(results, "active")), false);
    } finally { f.cleanup(); }
  });
}

for (const scenario of ["descriptor-type", "changed-mode", "changed-size", "short-read", "read-error", "identity-unreadable"] as const) {
  test(`une observation ${scenario} refuse l'entrée et libère son descripteur`, LINUX_PROC_FD, () => {
    const f = fixture();
    const original = { open: fs.openSync, stat: fs.fstatSync, read: fs.readSync };
    let descriptor: number | undefined;
    let observations = 0;
    let reads = 0;
    const opener = mock.method(fs, "openSync", (...args: Parameters<typeof fs.openSync>) => {
      const path = String(args[0]);
      if (scenario === "identity-unreadable" && typeof args[1] === "number" &&
          path === join(f.results, "active", "verify-input", "source.txt")) {
        throw new Error("fixture identité illisible");
      }
      const fd = original.open(...args);
      if (path.startsWith("/proc/self/fd/") && path.endsWith("/source.txt")) descriptor = fd;
      return fd;
    });
    const observer = mock.method(fs, "fstatSync", (fd: number) => {
      const stat = original.stat(fd);
      if (fd === descriptor) {
        observations++;
        if (scenario === "descriptor-type") stat.isFile = () => false;
        if (observations === 2 && scenario === "changed-mode") stat.mode ^= 0o100;
        if (observations === 2 && scenario === "changed-size") stat.size++;
      }
      return stat;
    });
    const reader = mock.method(fs, "readSync", (...args: Parameters<typeof fs.readSync>) => {
      if (args[0] === descriptor) {
        reads++;
        if (scenario === "short-read") return 0;
        if (scenario === "read-error") throw new Error("fixture lecture refusée");
      }
      return original.read(...args);
    });
    syncBuiltinESMExports();
    try {
      const reason = scenario === "descriptor-type" ? /non régulier/
        : scenario === "changed-mode" || scenario === "changed-size" ? /entrée instable/
        : scenario === "short-read" ? /lecture incomplète/
        : scenario === "read-error" ? /lecture refusée/ : /identité.*inconnue/;
      assert.throws(() => prepareVerificationInput(f.repo, f.results, f.runId), reason);
    } finally {
      opener.mock.restore(); observer.mock.restore(); reader.mock.restore(); syncBuiltinESMExports();
    }
    try {
      assert.equal(typeof descriptor, "number");
      assert.throws(() => fs.fstatSync(descriptor!), { code: "EBADF" });
      if (scenario === "descriptor-type") assert.equal(reads, 0);
      assert.equal(existsSync(join(f.results, "active")), false);
      assert.equal(readFileSync(join(f.repo, "source.txt"), "utf8"), "entrée\n");
      assert.equal(lstatSync(join(f.repo, "source.txt")).mode & 0o7777, 0o640);
    } finally { f.cleanup(); }
  });
}

test("un arbre trop profond est refusé sans abandonner une copie partielle", LINUX_PROC_FD, () => {
  const f = fixture();
  try {
    let dir = f.repo;
    for (let depth = 0; depth < 129; depth++) { dir = join(dir, "d"); mkdirSync(dir); }
    assert.throws(() => prepareVerificationInput(f.repo, f.results, f.runId), /profondeur/);
    assert.equal(existsSync(join(f.results, "active")), false);
    assert.equal(existsSync(dir), true);
    assert.equal(readFileSync(join(f.repo, "source.txt"), "utf8"), "entrée\n");
  } finally { f.cleanup(); }
});

for (const scenario of ["entry-limit", "special-entry"] as const) {
  test(`une énumération ${scenario} est bornée avant toute lecture de fichier`, LINUX_PROC_FD, () => {
    const f = fixture();
    const openDirectory = fs.opendirSync;
    const originals = { readlinkSync: fs.readlinkSync, symlinkSync: fs.symlinkSync };
    let links = 0;
    let filesRead = 0;
    const enumerator = mock.method(fs, "opendirSync", (...args: Parameters<typeof fs.opendirSync>) => {
      const directory = openDirectory(...args);
      const entry = directory.readSync()!;
      entry.isFile = () => false;
      entry.isSymbolicLink = () => scenario === "entry-limit";
      // Flux simulé infini : prouve l'arrêt sans créer 50000 fichiers.
      directory.readSync = () => entry;
      return directory;
    });
    Object.assign(fs, { readlinkSync: () => "source.txt", symlinkSync: () => { links++; } });
    const reader = mock.method(fs, "readSync", () => { filesRead++; throw new Error("lecture inattendue"); });
    syncBuiltinESMExports();
    try {
      assert.throws(() => prepareVerificationInput(f.repo, f.results, f.runId),
        scenario === "entry-limit" ? /nombre d'entrées/ : /type de fichier/);
      assert.equal(links, scenario === "entry-limit" ? 50_000 : 0);
      assert.equal(filesRead, 0);
    } finally {
      enumerator.mock.restore(); reader.mock.restore(); Object.assign(fs, originals);
      syncBuiltinESMExports();
    }
    try {
      assert.equal(existsSync(join(f.results, "active")), false);
      assert.equal(readFileSync(join(f.repo, "source.txt"), "utf8"), "entrée\n");
    } finally { f.cleanup(); }
  });
}

test("le budget cumulé arrête la copie avant de lire un fichier de trop", LINUX_PROC_FD, () => {
  const f = fixture();
  const original = { open: fs.openSync, stat: fs.fstatSync, read: fs.readSync,
    write: fs.writeFileSync, chmod: fs.chmodSync };
  const allocate = Buffer.allocUnsafe;
  const zeroFile = Buffer.alloc(32 * 1024 * 1024);
  const allocator = mock.method(Buffer, "allocUnsafe", (size: number) => size === zeroFile.length ? zeroFile : allocate(size));
  for (let i = 0; i < 17; i++) writeFileSync(join(f.repo, `empty-${i}`), "");
  const outputPrefix = join(f.results, "active", "verify-input") + "/";
  let descriptor: number | undefined;
  let copiedBytes = 0;
  let reads = 0;
  const opener = mock.method(fs, "openSync", (...args: Parameters<typeof fs.openSync>) => {
    const fd = original.open(...args);
    if (String(args[0]).startsWith("/proc/self/fd/") && typeof args[1] === "number" &&
        (args[1] & fs.constants.O_DIRECTORY) === 0) descriptor = fd;
    return fd;
  });
  const observer = mock.method(fs, "fstatSync", (fd: number) => {
    const stat = original.stat(fd);
    if (fd === descriptor) stat.size = 32 * 1024 * 1024;
    return stat;
  });
  const reader = mock.method(fs, "readSync", (...args: Parameters<typeof fs.readSync>) => {
    if (args[0] !== descriptor) return original.read(...args);
    reads++;
    // Même fixture initialisée pour chaque volume simulé, sans écriture disque.
    const buffer = args[1] as Buffer;
    assert.equal(buffer, zeroFile);
    return buffer.length;
  });
  const writer = mock.method(fs, "writeFileSync", (...args: Parameters<typeof fs.writeFileSync>) => {
    if (String(args[0]).startsWith(outputPrefix) && Buffer.isBuffer(args[1])) {
      copiedBytes += args[1].length;
      return;
    }
    return original.write(...args);
  });
  const permissions = mock.method(fs, "chmodSync", (...args: Parameters<typeof fs.chmodSync>) => {
    if (!String(args[0]).startsWith(outputPrefix)) original.chmod(...args);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => prepareVerificationInput(f.repo, f.results, f.runId), /budget de copie/);
    assert.equal(copiedBytes, 512 * 1024 * 1024);
    assert.equal(reads, 16, "le dix-septième fichier est refusé avant allocation et lecture");
  } finally {
    opener.mock.restore(); observer.mock.restore(); reader.mock.restore(); writer.mock.restore(); permissions.mock.restore();
    allocator.mock.restore();
    syncBuiltinESMExports();
  }
  try {
    assert.equal(existsSync(join(f.results, "active")), false);
    assert.throws(() => fs.fstatSync(descriptor!), { code: "EBADF" });
    assert.equal(readFileSync(join(f.repo, "source.txt"), "utf8"), "entrée\n");
    for (let i = 0; i < 17; i++) assert.equal(lstatSync(join(f.repo, `empty-${i}`)).size, 0);
  } finally { f.cleanup(); }
});
