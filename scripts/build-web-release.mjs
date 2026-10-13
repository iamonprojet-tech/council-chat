#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  canonicalSha256,
  loadTrustedAssets,
  sha256,
  snapshotIndex,
  validateNodeLock,
} from "./security-index-gate.mjs";

const MODULE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MAX_DEPENDENCY_ENTRIES = 200_000;
const MAX_DEPENDENCY_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_OUTPUT_ENTRIES = 10_000;
const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;

export class WebReleaseError extends Error {
  constructor(message, code) {
    if (code === undefined) code = "WEB_RELEASE_FAILED";
    super(message);
    this.name = "WebReleaseError";
    this.code = code;
  }
}

function strictUtf8(bytes, label) {
  const text = Buffer.from(bytes).toString("utf8");
  if (!Buffer.from(text, "utf8").equals(Buffer.from(bytes))) {
    throw new WebReleaseError(`${label} non UTF-8`, "INVALID_BUILD_TREE");
  }
  return text;
}

function safeRelativeTarget(path, target, root) {
  if (!target || target.includes("\0") || posix.isAbsolute(target)) return false;
  const relPath = relative(root, path).split(sep).join("/");
  const resolved = posix.normalize(posix.join(posix.dirname(relPath), target));
  return resolved !== ".." && !resolved.startsWith("../");
}

function isInsideOrEqual(parent, candidate) {
  const rel = relative(parent, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function scanTree(root, limits, options) {
  if (options === undefined) options = {};
  const absoluteRoot = resolve(root);
  const rootInfo = lstatSync(absoluteRoot);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || realpathSync.native(absoluteRoot) !== absoluteRoot) {
    throw new WebReleaseError("racine d'arbre non fiable", "INVALID_BUILD_TREE");
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  if (options.requireOwnedUnwritable &&
      ((uid !== undefined && rootInfo.uid !== uid) || (rootInfo.mode & 0o022) !== 0)) {
    throw new WebReleaseError("racine d'arbre inscriptible par un tiers", "INVALID_BUILD_TREE");
  }
  let entryCount = 0;
  let totalBytes = 0;
  const entries = [];
  const walk = (directory, prefix) => {
    const names = readdirSync(directory, { encoding: "buffer" }).sort(Buffer.compare);
    for (const rawName of names) {
      const name = strictUtf8(rawName, "nom d'entrée");
      const path = join(directory, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const info = lstatSync(path);
      if (options.requireOwnedUnwritable &&
          ((uid !== undefined && info.uid !== uid) || (info.mode & 0o022) !== 0)) {
        throw new WebReleaseError(`entrée inscriptible par un tiers: ${rel}`, "INVALID_BUILD_TREE");
      }
      entryCount += 1;
      if (entryCount > limits.entries) throw new WebReleaseError("arbre trop vaste", "BUILD_TREE_LIMIT");
      if (info.isDirectory() && !info.isSymbolicLink()) {
        entries.push({ path: rel, type: "directory", mode: info.mode & 0o777 });
        walk(path, rel);
      } else if (info.isFile() && !info.isSymbolicLink()) {
        if (options.requireSingleLink && info.nlink !== 1) {
          throw new WebReleaseError(`hardlink interdit: ${rel}`, "INVALID_BUILD_TREE");
        }
        totalBytes += info.size;
        if (totalBytes > limits.bytes) throw new WebReleaseError("arbre trop volumineux", "BUILD_TREE_LIMIT");
        const raw = readFileSync(path);
        entries.push({
          path: rel,
          type: "file",
          mode: info.mode & 0o777,
          bytes: raw.length,
          sha256: sha256(raw),
        });
      } else if (info.isSymbolicLink() && options.allowInternalSymlinks) {
        const target = strictUtf8(readlinkSync(path, { encoding: "buffer" }), `symlink ${rel}`);
        let canonicalTarget;
        try {
          canonicalTarget = realpathSync.native(path);
        } catch {
          throw new WebReleaseError(`symlink pendant: ${rel}`, "INVALID_BUILD_TREE");
        }
        if (!safeRelativeTarget(path, target, absoluteRoot) || !isInsideOrEqual(absoluteRoot, canonicalTarget)) {
          throw new WebReleaseError(`symlink externe: ${rel}`, "INVALID_BUILD_TREE");
        }
        entries.push({ path: rel, type: "symlink", target });
      } else {
        throw new WebReleaseError(`entrée interdite: ${rel}`, "INVALID_BUILD_TREE");
      }
    }
  };
  walk(absoluteRoot, "");
  return { entries, entryCount, totalBytes, sha256: canonicalSha256(entries) };
}

/** Observateur par défaut : la copie nominale n'a rien à signaler. */
function ignoreCopiedEntry() {}

/**
 * `onEntry` est appelé juste avant l'inspection de chaque entrée. Les
 * validations qui suivent ne protègent PAS la même chose que `scanTree` : elles
 * couvrent la fenêtre entre l'inventaire initial et la copie, où un tiers peut
 * encore substituer une entrée. Ce point d'observation permet de les éprouver
 * en matérialisant la substitution au bon moment, sans rien simuler.
 */
export function copyDependencySnapshot(source, destination, onEntry) {
  if (onEntry === undefined) onEntry = ignoreCopiedEntry;
  const sourceRoot = realpathSync.native(resolve(source));
  const before = scanTree(sourceRoot, {
    entries: MAX_DEPENDENCY_ENTRIES,
    bytes: MAX_DEPENDENCY_BYTES,
  }, { allowInternalSymlinks: true });
  mkdirSync(destination, { mode: 0o700 });
  const copy = (from, to) => {
    for (const rawName of readdirSync(from, { encoding: "buffer" }).sort(Buffer.compare)) {
      const name = strictUtf8(rawName, "nom dépendance");
      const sourcePath = join(from, name);
      const targetPath = join(to, name);
      onEntry(sourcePath);
      const info = lstatSync(sourcePath);
      if (info.isDirectory() && !info.isSymbolicLink()) {
        mkdirSync(targetPath, { mode: 0o700 });
        copy(sourcePath, targetPath);
      } else if (info.isFile() && !info.isSymbolicLink()) {
        copyFileSync(sourcePath, targetPath, fsConstants.COPYFILE_FICLONE);
        chmodSync(targetPath, (info.mode & 0o111) !== 0 ? 0o700 : 0o600);
        if (sha256(readFileSync(sourcePath)) !== sha256(readFileSync(targetPath))) {
          throw new WebReleaseError(`copie dépendance divergente: ${name}`, "DEPENDENCY_CHANGED");
        }
      } else if (info.isSymbolicLink()) {
        const target = strictUtf8(readlinkSync(sourcePath, { encoding: "buffer" }), `symlink ${name}`);
        let canonicalTarget;
        try {
          canonicalTarget = realpathSync.native(sourcePath);
        } catch {
          throw new WebReleaseError(`symlink dépendance pendant: ${name}`, "INVALID_BUILD_TREE");
        }
        if (!safeRelativeTarget(sourcePath, target, sourceRoot) || !isInsideOrEqual(sourceRoot, canonicalTarget)) {
          throw new WebReleaseError(`symlink dépendance externe: ${name}`, "INVALID_BUILD_TREE");
        }
        symlinkSync(target, targetPath);
      } else {
        throw new WebReleaseError(`entrée dépendance interdite: ${name}`, "INVALID_BUILD_TREE");
      }
    }
  };
  copy(sourceRoot, destination);
  const after = scanTree(sourceRoot, {
    entries: MAX_DEPENDENCY_ENTRIES,
    bytes: MAX_DEPENDENCY_BYTES,
  }, { allowInternalSymlinks: true });
  if (before.sha256 !== after.sha256) {
    throw new WebReleaseError("node_modules modifié pendant sa copie", "DEPENDENCY_CHANGED");
  }
  return before;
}

export function snapshotDependencyTree(root) {
  return scanTree(root, {
    entries: MAX_DEPENDENCY_ENTRIES,
    bytes: MAX_DEPENDENCY_BYTES,
  }, { allowInternalSymlinks: true });
}

export function removeExtraneousDependencies(root, problems) {
  if (!Array.isArray(problems)) {
    throw new WebReleaseError("inventaire npm invalide", "INVALID_DEPENDENCY_TREE");
  }
  const prefix = "/tmp/workspace/node_modules/";
  const rootAbsolute = resolve(root);
  const relativePaths = problems.map((problem) => {
    const match = /^extraneous: [^\s]+ (\/tmp\/workspace\/node_modules\/(.+))$/.exec(String(problem));
    if (!match) {
      throw new WebReleaseError(`écart npm non extraneous: ${String(problem)}`, "INVALID_DEPENDENCY_TREE");
    }
    const rel = match[2];
    if (!rel || rel.includes("\\") || rel.includes("\0") || posix.isAbsolute(rel) ||
        posix.normalize(rel) !== rel || rel === ".." || rel.startsWith("../")) {
      throw new WebReleaseError("chemin extraneous npm invalide", "INVALID_DEPENDENCY_TREE");
    }
    const target = resolve(rootAbsolute, ...rel.split("/"));
    if (!isInsideOrEqual(rootAbsolute, target) || target === rootAbsolute) {
      throw new WebReleaseError("chemin extraneous npm hors snapshot", "INVALID_DEPENDENCY_TREE");
    }
    return { rel, target };
  });
  relativePaths.sort((left, right) => right.rel.length - left.rel.length || left.rel.localeCompare(right.rel));
  const removed = [];
  for (const item of relativePaths) {
    if (!existsSync(item.target)) continue;
    rmSync(item.target, { recursive: true, force: true });
    if (existsSync(item.target)) {
      throw new WebReleaseError(`suppression extraneous non prouvée: ${item.rel}`, "INVALID_DEPENDENCY_TREE");
    }
    removed.push(item.rel);
  }
  return removed.sort();
}

export function removeDanglingInternalSymlinks(root) {
  const rootAbsolute = realpathSync.native(resolve(root));
  const removed = [];
  const walk = (directory, prefix) => {
    for (const rawName of readdirSync(directory, { encoding: "buffer" }).sort(Buffer.compare)) {
      const name = strictUtf8(rawName, "nom dépendance");
      const path = join(directory, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const info = lstatSync(path);
      if (info.isDirectory() && !info.isSymbolicLink()) {
        walk(path, rel);
        continue;
      }
      if (!info.isSymbolicLink()) continue;
      const target = strictUtf8(readlinkSync(path, { encoding: "buffer" }), `symlink ${rel}`);
      if (!safeRelativeTarget(path, target, rootAbsolute)) {
        throw new WebReleaseError(`symlink dépendance externe: ${rel}`, "INVALID_BUILD_TREE");
      }
      try {
        const canonicalTarget = realpathSync.native(path);
        if (!isInsideOrEqual(rootAbsolute, canonicalTarget)) {
          throw new WebReleaseError(`symlink dépendance externe: ${rel}`, "INVALID_BUILD_TREE");
        }
      } catch (error) {
        if (error instanceof WebReleaseError) throw error;
        if (error?.code !== "ENOENT") throw error;
        rmSync(path, { force: true });
        if (existsSync(path)) {
          throw new WebReleaseError(`suppression symlink pendant non prouvée: ${rel}`, "INVALID_BUILD_TREE");
        }
        removed.push(rel);
      }
    }
  };
  walk(rootAbsolute, "");
  return removed.sort();
}

function outputReferenceCandidates(fromPath, targetPath) {
  const rel = posix.relative(posix.dirname(fromPath), targetPath);
  return [targetPath, `/${targetPath}`, rel.startsWith(".") ? rel : `./${rel}`];
}

export function validateReleaseOutput(root) {
  const tree = scanTree(root, { entries: MAX_OUTPUT_ENTRIES, bytes: MAX_OUTPUT_BYTES }, {
    requireSingleLink: true,
    requireOwnedUnwritable: true,
  });
  const files = tree.entries.filter((entry) => entry.type === "file");
  if (!files.some((entry) => entry.path === "index.html")) {
    throw new WebReleaseError("index.html absent", "INVALID_RELEASE_OUTPUT");
  }
  const textByPath = new Map();
  for (const entry of files) {
    if (entry.path.endsWith(".map")) {
      throw new WebReleaseError(`sourcemap interdite: ${entry.path}`, "INVALID_RELEASE_OUTPUT");
    }
    if (/\.(?:html|css|js|mjs)$/.test(entry.path)) {
      const text = strictUtf8(readFileSync(join(root, ...entry.path.split("/"))), entry.path);
      if (text.includes("__coverage__") || text.includes("sourceMappingURL=")) {
        throw new WebReleaseError(`instrumentation interdite: ${entry.path}`, "INVALID_RELEASE_OUTPUT");
      }
      textByPath.set(entry.path, text);
    }
  }
  const reachable = new Set(["index.html"]);
  const queue = ["index.html"];
  while (queue.length > 0) {
    const current = queue.shift();
    const text = textByPath.get(current) ?? "";
    for (const target of files) {
      if (reachable.has(target.path)) continue;
      if (outputReferenceCandidates(current, target.path).some((candidate) => text.includes(candidate))) {
        reachable.add(target.path);
        queue.push(target.path);
      }
    }
  }
  const unreachable = files.map((entry) => entry.path).filter((path) => !reachable.has(path));
  if (unreachable.length > 0) {
    throw new WebReleaseError(`asset hors fermeture: ${unreachable.join(", ")}`, "INVALID_RELEASE_OUTPUT");
  }
  return { ...tree, files };
}

export function buildBubblewrapArgs(config) {
  const { source, dependencies, output } = config;
  let { dependenciesWritable } = config;
  if (dependenciesWritable === undefined) dependenciesWritable = false;
  return [
    "--unshare-net", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup-try",
    "--die-with-parent", "--new-session", "--ro-bind", "/usr", "/usr",
    "--symlink", "usr/bin", "/bin", "--symlink", "usr/sbin", "/sbin",
    "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
    "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--tmpfs", "/run", "--tmpfs", "/home",
    "--dir", "/tmp/home", "--dir", "/tmp/workspace", "--dir", "/tmp/boby-release-build",
    "--dir", "/tmp/boby-release-build/web-dist",
    "--ro-bind", source, "/tmp/workspace",
    dependenciesWritable ? "--bind" : "--ro-bind", dependencies, "/tmp/workspace/node_modules",
    "--bind", output, "/tmp/boby-release-build/web-dist",
    "--clearenv", "--setenv", "HOME", "/tmp/home", "--setenv", "TMPDIR", "/tmp",
    "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "NODE_ENV", "production",
    "--setenv", "NO_COLOR", "1", "--setenv", "TZ", "UTC",
    "--setenv", "npm_config_offline", "true", "--setenv", "npm_config_ignore_scripts", "true",
    "--setenv", "npm_config_audit", "false", "--setenv", "npm_config_fund", "false",
    "--setenv", "BOBY_RELEASE_WEB_DIST", "/tmp/boby-release-build/web-dist",
    "--chdir", "/tmp/workspace",
  ];
}

/** Sortie JSON d'un outil ; une sortie vide vaut un objet vide. */
function jsonOrEmptyObject(stdout) {
  if (typeof stdout !== "string" || stdout.length === 0) return "{}";
  return stdout;
}

/** Journal d'un run : les deux flux concaténés, un flux absent valant vide. */
function joinRunStreams(result) {
  let out = result.stdout;
  if (out === undefined || out === null) out = "";
  let err = result.stderr;
  if (err === undefined || err === null) err = "";
  return `${out}${err}`;
}

/** Texte d'un échec : le message quand il existe, l'erreur brute sinon. */
function failureText(error) {
  const message = error?.message;
  if (message === undefined || message === null) return String(error);
  return message;
}

function trustedExecutable(path, expectedSha256) {
  if (expectedSha256 === undefined) expectedSha256 = null;
  const info = lstatSync(path);
  const raw = readFileSync(path);
  let untrusted = !info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.uid !== 0 ||
    info.gid !== 0 || (info.mode & 0o022) !== 0 || (info.mode & 0o111) === 0 ||
    realpathSync.native(path) !== path;
  if (!untrusted && expectedSha256 !== null) untrusted = sha256(raw) !== expectedSha256;
  if (untrusted) {
    throw new WebReleaseError(`outil de build non fiable: ${path}`, "TOOLCHAIN_MISMATCH");
  }
  return { path, sha256: sha256(raw), mode: info.mode & 0o777 };
}

function runInBuildCage(bwrap, commonArgs, output, command, options) {
  if (options === undefined) options = {};
  const args = buildBubblewrapArgs({ ...commonArgs, output, ...options });
  const result = spawnSync(bwrap, [...args, ...command], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", HOME: "/tmp", LC_ALL: "C" },
    timeout: 5 * 60_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return result;
}

function writeJsonAtomic(path, value) {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

export function parseWebReleaseArgs(argv) {
  const out = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!value || !["--repo", "--out"].includes(key)) {
      throw new WebReleaseError("usage: build-web-release --repo <path> [--out <path>]", "INVALID_ARGUMENTS");
    }
    if (out[key.slice(2)] !== undefined) throw new WebReleaseError(`argument dupliqué: ${key}`, "INVALID_ARGUMENTS");
    out[key.slice(2)] = value;
  }
  if (!out.repo) throw new WebReleaseError("--repo obligatoire", "INVALID_ARGUMENTS");
  return out;
}

export function runWebRelease(options) {
  const repo = realpathSync.native(resolve(options.repo));
  let parentPath = options.out;
  if (parentPath === undefined) parentPath = tmpdir();
  const parent = realpathSync.native(resolve(parentPath));
  const canonicalTmp = realpathSync.native(tmpdir());
  if (!isInsideOrEqual(canonicalTmp, parent) || isInsideOrEqual(repo, parent)) {
    throw new WebReleaseError("racine d'artefact release interdite", "INVALID_ARGUMENTS");
  }
  const parentInfo = lstatSync(parent);
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink()) {
    throw new WebReleaseError("racine d'artefact release non fiable", "INVALID_ARGUMENTS");
  }
  const runRoot = mkdtempSync(join(parent, "boby-release-web-"));
  const subjectRoot = join(runRoot, "subject");
  const afterRoot = join(runRoot, "after");
  const dependencyRoot = join(runRoot, "dependencies");
  const outputA = join(runRoot, "web-dist");
  const outputB = join(runRoot, "web-dist-second");
  mkdirSync(subjectRoot, { mode: 0o700 });
  mkdirSync(outputA, { mode: 0o700 });
  mkdirSync(outputB, { mode: 0o700 });
  let result;
  try {
    const assets = loadTrustedAssets(MODULE_ROOT);
    const subject = snapshotIndex(repo, subjectRoot, process.env, assets);
    const lock = validateNodeLock(subject.snapshot, subject.policy);
    const nodeModules = join(repo, "node_modules");
    copyDependencySnapshot(nodeModules, dependencyRoot);
    mkdirSync(join(subject.snapshot, "node_modules"), { mode: 0o700 });

    const bwrap = trustedExecutable("/usr/bin/bwrap", subject.policy.tools.bubblewrap.sha256);
    const node = trustedExecutable("/usr/bin/node");
    const common = { source: subject.snapshot, dependencies: dependencyRoot };
    const npmBefore = runInBuildCage(bwrap.path, common, outputA, [
      "/usr/bin/npm", "ls", "--all", "--json",
    ]);
    if ((npmBefore.status !== 0 && npmBefore.status !== 1) || npmBefore.signal || npmBefore.error) {
      throw new WebReleaseError("inventaire npm initial illisible", "INVALID_DEPENDENCY_TREE");
    }
    let initialTree;
    try {
      initialTree = JSON.parse(jsonOrEmptyObject(npmBefore.stdout));
    } catch {
      throw new WebReleaseError("inventaire npm initial non JSON", "INVALID_DEPENDENCY_TREE");
    }
    let initialProblems = initialTree.problems;
    if (initialProblems === undefined || initialProblems === null) initialProblems = [];
    const removedExtraneous = removeExtraneousDependencies(dependencyRoot, initialProblems);
    const removedDanglingLinks = removeDanglingInternalSymlinks(dependencyRoot);
    writeFileSync(join(runRoot, "npm-extraneous.json"), `${JSON.stringify({
      packages: removedExtraneous,
      dangling_links: removedDanglingLinks,
    }, null, 2)}\n`, { mode: 0o600 });
    const dependencies = snapshotDependencyTree(dependencyRoot);
    const npmCheck = runInBuildCage(bwrap.path, common, outputA, [
      "/usr/bin/npm", "ls", "--all", "--json",
    ]);
    if (npmCheck.status !== 0 || npmCheck.signal || npmCheck.error) {
      throw new WebReleaseError("inventaire npm installé divergent", "INVALID_DEPENDENCY_TREE");
    }
    const npmTree = JSON.parse(jsonOrEmptyObject(npmCheck.stdout));
    if (Array.isArray(npmTree.problems) && npmTree.problems.length > 0) {
      throw new WebReleaseError("inventaire npm installé incomplet", "INVALID_DEPENDENCY_TREE");
    }

    const buildCommand = [
      "/usr/bin/node", "--input-type=module", "-e",
      "process.umask(0o077);process.argv=['node','vite','build','--configLoader','runner'];" +
        "await import('/tmp/workspace/node_modules/vite/bin/vite.js')",
    ];
    const first = runInBuildCage(bwrap.path, common, outputA, buildCommand);
    writeFileSync(join(runRoot, "build-first.log"), joinRunStreams(first), { mode: 0o600 });
    if (first.status !== 0 || first.signal || first.error) {
      throw new WebReleaseError(`première build échouée (${first.status ?? first.signal})`, "BUILD_FAILED");
    }
    const firstOutput = validateReleaseOutput(outputA);
    const second = runInBuildCage(bwrap.path, common, outputB, buildCommand);
    writeFileSync(join(runRoot, "build-second.log"), joinRunStreams(second), { mode: 0o600 });
    if (second.status !== 0 || second.signal || second.error) {
      throw new WebReleaseError(`seconde build échouée (${second.status ?? second.signal})`, "BUILD_FAILED");
    }
    const secondOutput = validateReleaseOutput(outputB);
    if (firstOutput.sha256 !== secondOutput.sha256) {
      throw new WebReleaseError("build web non déterministe", "NONDETERMINISTIC_BUILD");
    }

    mkdirSync(afterRoot, { mode: 0o700 });
    const after = snapshotIndex(repo, afterRoot, process.env, assets);
    if (subject.manifestSha256 !== after.manifestSha256 || subject.headSha !== after.headSha) {
      throw new WebReleaseError("INDEX/HEAD modifié pendant la build", "SUBJECT_CHANGED");
    }
    copyFileSync(subject.manifestPath, join(runRoot, "source-manifest.jsonl"));
    chmodSync(join(runRoot, "source-manifest.jsonl"), 0o600);
    result = {
      schema_version: "boby.web-release.v1",
      verdict: "PASS",
      release_eligible: true,
      provider_calls: 0,
      network: "bubblewrap-unshare-net",
      subject: {
        head_sha: subject.headSha,
        index_manifest_sha256: subject.manifestSha256,
        entries: subject.entries.length,
      },
      dependencies: {
        lock_packages: lock.package_count,
        snapshot_sha256: dependencies.sha256,
        entries: dependencies.entryCount,
        bytes: dependencies.totalBytes,
        npm_tree_sha256: sha256(jsonOrEmptyObject(npmCheck.stdout)),
        extraneous_removed: removedExtraneous,
        dangling_links_removed: removedDanglingLinks,
      },
      toolchain: { node, bubblewrap: bwrap },
      output: {
        path: outputA,
        sha256: firstOutput.sha256,
        entries: firstOutput.entryCount,
        bytes: firstOutput.totalBytes,
        files: firstOutput.files,
        deterministic_rebuild: true,
        sourcemaps: 0,
        instrumented_files: 0,
      },
    };
    writeJsonAtomic(join(runRoot, "result.json"), result);
    return { ...result, artifact_dir: runRoot };
  } catch (error) {
    result = {
      schema_version: "boby.web-release.v1",
      verdict: "FAIL",
      release_eligible: false,
      code: error?.code ?? "WEB_RELEASE_FAILED",
      error: failureText(error),
    };
    writeJsonAtomic(join(runRoot, "result.json"), result);
    if (error && typeof error === "object") error.artifact_dir = runRoot;
    throw error;
  } finally {
    for (const path of [subjectRoot, afterRoot, dependencyRoot, outputB]) {
      if (existsSync(path)) rmSync(path, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = runWebRelease(parseWebReleaseArgs(process.argv.slice(2)));
    console.log(JSON.stringify(result, null, 2));
    console.log(`WEB_RELEASE_PASS ${result.output.sha256}`);
  } catch (error) {
    console.error(`WEB_RELEASE_FAIL ${failureText(error)}`);
    if (error?.artifact_dir) console.error(`WEB_RELEASE_ARTIFACT_DIR ${error.artifact_dir}`);
    process.exitCode = 1;
  }
}
