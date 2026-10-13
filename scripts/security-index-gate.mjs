#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, posix, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SECURITY_CLAIM = "SECURITY_MIN_OFFLINE_ONLY";
const POLICY_PATH = "security/index-gate/policy.json";
const GITLEAKS_CONFIG = "security/index-gate/gitleaks.toml";
const SEMGREP_CONFIG = "security/index-gate/semgrep.yml";
const MODULE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export class SecurityGateError extends Error {
  constructor(message, code, details) {
    if (code === undefined) code = "SECURITY_GATE_ERROR";
    if (details === undefined) details = null;
    super(message);
    this.name = "SecurityGateError";
    this.code = code;
    this.details = details;
  }
}

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

export function canonicalSha256(value) {
  return sha256(JSON.stringify(canonical(value)));
}

export function hashTrustedTree(root, options) {
  if (options === undefined) options = {};
  const absoluteRoot = resolve(root);
  const expectedUid = options.expectedUid ?? 0;
  const expectedGid = options.expectedGid ?? 0;
  const maxEntries = options.maxEntries ?? 20_000;
  const maxBytes = options.maxBytes ?? 1024 * 1024 * 1024;
  if (realpathSync.native(absoluteRoot) !== absoluteRoot) {
    throw new SecurityGateError("racine toolchain redirigée", "TOOLCHAIN_MISMATCH");
  }
  const digest = createHash("sha256");
  let entryCount = 0;
  let totalBytes = 0;
  const visit = (absolute, relative) => {
    const info = lstatSync(absolute);
    if (info.uid !== expectedUid || info.gid !== expectedGid) {
      throw new SecurityGateError(`métadonnée toolchain non fiable: ${relative || "."}`, "TOOLCHAIN_MISMATCH");
    }
    entryCount += 1;
    if (entryCount > maxEntries) throw new SecurityGateError("toolchain trop vaste", "TOOLCHAIN_MISMATCH");
    if (info.isDirectory()) {
      if ((info.mode & 0o7022) !== 0) {
        throw new SecurityGateError(`répertoire toolchain inscriptible: ${relative || "."}`, "TOOLCHAIN_MISMATCH");
      }
      digest.update(`${JSON.stringify({ path: relative, type: "dir", mode: info.mode & 0o777 })}\n`);
      const names = readdirSync(absolute, { encoding: "buffer" }).sort(Buffer.compare);
      for (const rawName of names) {
        const name = decodeUtf8Strict(rawName, "nom toolchain");
        visit(join(absolute, name), relative ? `${relative}/${name}` : name);
      }
      return;
    }
    if (info.isSymbolicLink()) {
      const target = decodeUtf8Strict(readlinkSync(absolute, { encoding: "buffer" }), "symlink toolchain");
      const resolved = posix.normalize(posix.join(posix.dirname(relative), target));
      if (!target || posix.isAbsolute(target) || resolved === ".." || resolved.startsWith("../")) {
        throw new SecurityGateError(`symlink toolchain externe: ${relative}`, "TOOLCHAIN_MISMATCH");
      }
      digest.update(`${JSON.stringify({ path: relative, type: "symlink", target })}\n`);
      return;
    }
    if (!info.isFile() || info.nlink !== 1) {
      throw new SecurityGateError(`entrée toolchain interdite: ${relative}`, "TOOLCHAIN_MISMATCH");
    }
    if ((info.mode & 0o7022) !== 0) {
      throw new SecurityGateError(`fichier toolchain inscriptible: ${relative}`, "TOOLCHAIN_MISMATCH");
    }
    totalBytes += info.size;
    if (totalBytes > maxBytes) throw new SecurityGateError("toolchain trop volumineuse", "TOOLCHAIN_MISMATCH");
    digest.update(`${JSON.stringify({
      path: relative,
      type: "file",
      mode: info.mode & 0o777,
      bytes: info.size,
      sha256: sha256(readFileSync(absolute)),
    })}\n`);
  };
  visit(absoluteRoot, "");
  return { sha256: digest.digest("hex"), entry_count: entryCount, total_bytes: totalBytes };
}

function readTrustedRegular(path, label) {
  const absolute = resolve(path);
  const info = lstatSync(absolute);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || realpathSync.native(absolute) !== absolute) {
    throw new SecurityGateError(`${label} non fiable`, "INVALID_POLICY");
  }
  return readFileSync(absolute);
}

export function loadTrustedAssets(moduleRoot) {
  if (moduleRoot === undefined) moduleRoot = MODULE_ROOT;
  const policyPath = join(moduleRoot, POLICY_PATH);
  const gitleaksPath = join(moduleRoot, GITLEAKS_CONFIG);
  const semgrepPath = join(moduleRoot, SEMGREP_CONFIG);
  const policyRaw = readTrustedRegular(policyPath, "policy externe");
  const gitleaksRaw = readTrustedRegular(gitleaksPath, "configuration Gitleaks externe");
  const semgrepRaw = readTrustedRegular(semgrepPath, "configuration Semgrep externe");
  let policy;
  try {
    policy = JSON.parse(decodeUtf8Strict(policyRaw, "policy externe"));
  } catch (error) {
    if (error instanceof SecurityGateError) throw error;
    throw new SecurityGateError(`policy JSON invalide: ${error.message}`, "INVALID_POLICY");
  }
  validatePolicy(policy);
  const configHashes = { gitleaks: sha256(gitleaksRaw), semgrep: sha256(semgrepRaw) };
  if (canonicalSha256(configHashes) !== canonicalSha256(policy.config_sha256)) {
    throw new SecurityGateError("empreintes des configurations sécurité divergentes", "INVALID_POLICY");
  }
  return { policy, policyRaw, gitleaksRaw, semgrepRaw, configHashes };
}

function materializeTrustedAssets(runRoot, assets) {
  const root = join(runRoot, "trusted-assets");
  mkdirSync(root, { mode: 0o700 });
  const gitleaksPath = join(root, "gitleaks.toml");
  const semgrepPath = join(root, "semgrep.yml");
  const gitleaksIgnorePath = join(root, "gitleaksignore");
  writeFileSync(gitleaksPath, assets.gitleaksRaw, { mode: 0o600, flag: "wx" });
  writeFileSync(semgrepPath, assets.semgrepRaw, { mode: 0o600, flag: "wx" });
  writeFileSync(gitleaksIgnorePath, "", { mode: 0o600, flag: "wx" });
  return { root, gitleaksPath, semgrepPath, gitleaksIgnorePath, configHashes: assets.configHashes };
}

export function decodeUtf8Strict(buffer, label) {
  const decoded = buffer.toString("utf8");
  if (!Buffer.from(decoded, "utf8").equals(buffer)) {
    throw new SecurityGateError(`${label} non UTF-8`, "INVALID_INDEX_PATH");
  }
  return decoded;
}

function splitNul(buffer) {
  const parts = [];
  let start = 0;
  for (let index = 0; index < buffer.length; index += 1) {
    if (buffer[index] !== 0) continue;
    parts.push(buffer.subarray(start, index));
    start = index + 1;
  }
  if (start !== buffer.length) throw new SecurityGateError("sortie Git NUL tronquée", "INVALID_INDEX");
  return parts;
}

export function parseIndexEntries(raw, objectFormat, limits) {
  if (objectFormat === undefined) objectFormat = "sha1";
  if (limits === undefined) limits = {};
  const oidLength = objectFormat === "sha256" ? 64 : objectFormat === "sha1" ? 40 : 0;
  if (!oidLength) throw new SecurityGateError(`format objet Git interdit: ${objectFormat}`, "INVALID_INDEX");
  const entries = [];
  const exact = new Set();
  const folded = new Map();
  for (const token of splitNul(raw)) {
    const tab = token.indexOf(9);
    if (tab < 0) throw new SecurityGateError("entrée index sans tabulation", "INVALID_INDEX");
    const header = token.subarray(0, tab).toString("ascii");
    const match = header.match(new RegExp(`^(100644|100755|120000) ([a-f0-9]{${oidLength}}) ([0-3])$`));
    if (!match || match[3] !== "0") {
      throw new SecurityGateError(`entrée index interdite: ${header}`, "INVALID_INDEX");
    }
    const path = decodeUtf8Strict(token.subarray(tab + 1), "chemin index");
    if (!path || path.startsWith("/") || path.includes("\\") || path.split("/").some((part) => !part || part === "." || part === "..")) {
      throw new SecurityGateError(`chemin index interdit: ${JSON.stringify(path)}`, "INVALID_INDEX_PATH");
    }
    if (exact.has(path)) throw new SecurityGateError(`chemin index dupliqué: ${path}`, "INVALID_INDEX_PATH");
    const fold = path.toLowerCase();
    const prior = folded.get(fold);
    if (prior && prior !== path) throw new SecurityGateError(`collision de casse: ${prior} / ${path}`, "INVALID_INDEX_PATH");
    exact.add(path);
    folded.set(fold, path);
    entries.push({ mode: match[1], oid: match[2], path });
  }
  if (entries.length === 0 || entries.length > (limits.max_entries ?? 20_000)) {
    throw new SecurityGateError(`nombre d'entrées index invalide: ${entries.length}`, "INVALID_INDEX");
  }
  return entries.sort((a, b) => a.path < b.path ? -1 : 1);
}

function run(command, args, options, accepted) {
  if (options === undefined) options = {};
  if (accepted === undefined) accepted = [0];
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    input: options.input,
    encoding: options.encoding === undefined ? "utf8" : options.encoding,
    maxBuffer: options.maxBuffer ?? 128 * 1024 * 1024,
    timeout: options.timeout,
    stdio: options.stdio,
  });
  if (!accepted.includes(result.status)) {
    const stderr = Buffer.isBuffer(result.stderr) ? result.stderr : Buffer.from(String(result.stderr ?? ""));
    const stdout = Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(String(result.stdout ?? ""));
    throw new SecurityGateError(
      `${command} ${args.join(" ")} a échoué (exit=${result.status ?? result.signal})`,
      result.error?.code === "ETIMEDOUT" ? "SCANNER_TIMEOUT" : "COMMAND_FAILED",
      { stderr_sha256: sha256(stderr), stdout_sha256: sha256(stdout) },
    );
  }
  return result;
}

function safeGitEnv(indexPath, sourceEnv) {
  if (sourceEnv === undefined) sourceEnv = process.env;
  return {
    PATH: sourceEnv.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: "/nonexistent-boby-security-gate",
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    ...(indexPath ? { GIT_INDEX_FILE: indexPath } : {}),
  };
}

function git(root, args, options) {
  if (options === undefined) options = {};
  const { indexPath, input, sourceEnv } = options;
  let { encoding, gitBin } = options;
  if (encoding === undefined) encoding = "utf8";
  if (gitBin === undefined) gitBin = "/usr/bin/git";
  return run(gitBin, ["-c", "protocol.allow=never", ...args], {
    cwd: root,
    env: safeGitEnv(indexPath, sourceEnv),
    encoding,
    input,
  }).stdout;
}

export function parseBatchObjects(output, requested) {
  const objects = new Map();
  let offset = 0;
  for (const oid of requested) {
    const newline = output.indexOf(10, offset);
    if (newline < 0) throw new SecurityGateError("cat-file batch tronqué", "INVALID_OBJECT");
    const header = output.subarray(offset, newline).toString("ascii");
    const match = header.match(/^([a-f0-9]{40,64}) blob ([0-9]+)$/);
    if (!match || match[1] !== oid) throw new SecurityGateError(`objet Git invalide: ${header}`, "INVALID_OBJECT");
    const size = Number(match[2]);
    const start = newline + 1;
    const end = start + size;
    if (!Number.isSafeInteger(size) || end >= output.length || output[end] !== 10) {
      throw new SecurityGateError(`taille objet Git invalide: ${oid}`, "INVALID_OBJECT");
    }
    objects.set(oid, output.subarray(start, end));
    offset = end + 1;
  }
  if (offset !== output.length) throw new SecurityGateError("cat-file batch contient des octets inattendus", "INVALID_OBJECT");
  return objects;
}

export function gitBlobOid(raw, objectFormat) {
  return createHash(objectFormat).update(`blob ${raw.length}\0`).update(raw).digest("hex");
}

export function assertSensitivePathSafe(path) {
  const base = posix.basename(path).toLowerCase();
  if (/^\.env(?:\..+)?$/.test(base) && !/^\.env\.(?:example|sample|template)$/.test(base)) {
    throw new SecurityGateError(`fichier d'environnement sensible suivi: ${path}`, "SENSITIVE_PATH");
  }
  if ([".npmrc", ".pypirc", ".netrc"].includes(base) || /(?:^|\.)id_(?:rsa|dsa|ecdsa|ed25519)$/.test(base) ||
      /\.(?:pem|p12|pfx|jks|keystore|key)$/.test(base)) {
    throw new SecurityGateError(`fichier sensible suivi: ${path}`, "SENSITIVE_PATH");
  }
}

export function assertSymlinksSafe(entries, objects) {
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  for (const entry of entries.filter((item) => item.mode === "120000")) {
    let current = entry;
    let currentPath = entry.path;
    const seen = new Set([entry.path]);
    for (;;) {
      const target = decodeUtf8Strict(objects.get(current.oid), `cible symlink ${currentPath}`);
      if (!target || target.includes("\0") || posix.isAbsolute(target)) {
        throw new SecurityGateError(`symlink absolu/invalide: ${currentPath}`, "INVALID_SYMLINK");
      }
      const resolved = posix.normalize(posix.join(posix.dirname(currentPath), target));
      if (!resolved || resolved === "." || resolved === ".." || resolved.startsWith("../")) {
        throw new SecurityGateError(`symlink hors snapshot: ${currentPath}`, "INVALID_SYMLINK");
      }
      const next = byPath.get(resolved);
      if (!next) {
        if (![...byPath.keys()].some((path) => path.startsWith(`${resolved}/`))) {
          throw new SecurityGateError(`symlink pendant/non résolu: ${currentPath}`, "INVALID_SYMLINK");
        }
        break;
      }
      if (next.mode !== "120000") break;
      if (seen.has(resolved)) throw new SecurityGateError(`cycle de symlink: ${entry.path}`, "INVALID_SYMLINK");
      seen.add(resolved);
      current = next;
      currentPath = resolved;
    }
  }
}

function writeSnapshot(snapshot, entries, objects, objectFormat, limits) {
  const manifest = [];
  let totalBytes = 0;
  for (const entry of entries) {
    assertSensitivePathSafe(entry.path);
    const raw = objects.get(entry.oid);
    if (!raw || raw.length > limits.max_blob_bytes) {
      throw new SecurityGateError(`blob absent/trop grand: ${entry.path}`, "INVALID_OBJECT");
    }
    if (gitBlobOid(raw, objectFormat) !== entry.oid) {
      throw new SecurityGateError(`hash objet Git faux: ${entry.path}`, "INVALID_OBJECT");
    }
    totalBytes += raw.length;
    if (totalBytes > limits.max_total_blob_bytes) {
      throw new SecurityGateError("snapshot INDEX trop volumineux", "INVALID_OBJECT");
    }
    const out = join(snapshot, ...entry.path.split("/"));
    mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
    writeFileSync(out, raw, { mode: entry.mode === "100755" ? 0o700 : 0o600, flag: "wx" });
    chmodSync(out, entry.mode === "100755" ? 0o700 : 0o600);
    manifest.push({ ...entry, bytes: raw.length, blob_sha256: sha256(raw) });
  }
  assertSymlinksSafe(entries, objects);
  return manifest;
}

export function snapshotIndex(root, runRoot, sourceEnv, trustedAssets) {
  if (sourceEnv === undefined) sourceEnv = process.env;
  if (trustedAssets === undefined) trustedAssets = loadTrustedAssets();
  const gitBin = trustedAssets.policy.tools.git.path;
  const repoRoot = git(root, ["rev-parse", "--show-toplevel"], { sourceEnv, gitBin }).trim();
  const gitIndex = git(repoRoot, ["rev-parse", "--path-format=absolute", "--git-path", "index"], { sourceEnv, gitBin }).trim();
  const info = lstatSync(gitIndex);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || realpathSync.native(gitIndex) !== resolve(gitIndex)) {
    throw new SecurityGateError("index Git non fiable", "INVALID_INDEX");
  }
  const liveBefore = readFileSync(gitIndex);
  const copiedIndex = join(runRoot, "subject.index");
  copyFileSync(gitIndex, copiedIndex);
  chmodSync(copiedIndex, 0o600);
  if (!readFileSync(copiedIndex).equals(liveBefore)) {
    throw new SecurityGateError("INDEX modifié pendant sa copie", "SUBJECT_CHANGED");
  }
  const objectFormat = git(repoRoot, ["rev-parse", "--show-object-format"], { indexPath: copiedIndex, sourceEnv, gitBin }).trim();
  const sharedIndex = git(repoRoot, ["rev-parse", "--shared-index-path"], {
    indexPath: copiedIndex,
    sourceEnv,
    gitBin,
  }).trim();
  if (sharedIndex) throw new SecurityGateError("split index non autorisé", "INVALID_INDEX");
  const policy = trustedAssets.policy;
  const indexRaw = git(repoRoot, ["ls-files", "--stage", "-z"], { indexPath: copiedIndex, encoding: null, sourceEnv, gitBin });
  const entries = parseIndexEntries(indexRaw, objectFormat, policy.limits);
  const oids = [...new Set(entries.map((entry) => entry.oid))];
  const batch = git(repoRoot, ["cat-file", "--batch"], {
    indexPath: copiedIndex,
    encoding: null,
    input: Buffer.from(`${oids.join("\n")}\n`),
    sourceEnv,
    gitBin,
  });
  const objects = parseBatchObjects(batch, oids);
  const snapshot = join(runRoot, "snapshot");
  mkdirSync(snapshot, { mode: 0o700 });
  const manifest = writeSnapshot(snapshot, entries, objects, objectFormat, policy.limits);
  const requiredRegular = [POLICY_PATH, GITLEAKS_CONFIG, SEMGREP_CONFIG, "package.json", "package-lock.json"];
  for (const path of requiredRegular) {
    if (!entries.some((entry) => entry.path === path && /^100(?:644|755)$/.test(entry.mode))) {
      throw new SecurityGateError(`fichier de gate absent ou non régulier: ${path}`, "INVALID_POLICY");
    }
  }
  for (const [path, trustedRaw] of [
    [POLICY_PATH, trustedAssets.policyRaw],
    [GITLEAKS_CONFIG, trustedAssets.gitleaksRaw],
    [SEMGREP_CONFIG, trustedAssets.semgrepRaw],
  ]) {
    const entry = entries.find((item) => item.path === path);
    if (!objects.get(entry.oid).equals(trustedRaw)) {
      throw new SecurityGateError(`asset de gate différent de l'ancre externe: ${path}`, "INVALID_POLICY");
    }
  }
  const manifestText = manifest.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
  const manifestPath = join(runRoot, "index.manifest.jsonl");
  writeFileSync(manifestPath, manifestText, { mode: 0o600 });
  return {
    repoRoot,
    gitIndex,
    liveIndexSha256: sha256(liveBefore),
    headSha: git(repoRoot, ["rev-parse", "HEAD"], { sourceEnv, gitBin }).trim(),
    objectFormat,
    entries,
    manifest,
    manifestPath,
    manifestSha256: sha256(manifestText),
    snapshot,
    policy,
    policySha256: sha256(trustedAssets.policyRaw),
    sourceEnv,
    gitBin,
  };
}

export function validatePolicy(policy) {
  if (policy?.schema_version !== "boby.security-index-policy.v1" || !policy.tools || !policy.limits || !policy.config_sha256) {
    throw new SecurityGateError("policy sécurité invalide", "INVALID_POLICY");
  }
  for (const name of ["gitleaks", "semgrep"]) {
    if (!/^[a-f0-9]{64}$/.test(policy.config_sha256[name] ?? "")) {
      throw new SecurityGateError(`configuration non pinnée: ${name}`, "INVALID_POLICY");
    }
  }
  const requiredTools = ["bubblewrap", "git", "gitleaks", "semgrep", "trufflehog"];
  if (canonicalSha256(Object.keys(policy.tools).sort()) !== canonicalSha256(requiredTools)) {
    throw new SecurityGateError("inventaire outils invalide", "INVALID_POLICY");
  }
  for (const name of requiredTools) {
    const item = policy.tools[name];
    if (!item || !isAbsolute(item.path) || !/^[a-f0-9]{64}$/.test(item.sha256) ||
        typeof item.version !== "string" || item.version.trim() === "") {
      throw new SecurityGateError(`outil non pinné: ${name}`, "INVALID_POLICY");
    }
    if (name === "semgrep" && (!isAbsolute(item.tree_root ?? "") ||
        !item.path.startsWith(`${resolve(item.tree_root)}${sep}`) || !/^[a-f0-9]{64}$/.test(item.tree_sha256 ?? ""))) {
      throw new SecurityGateError("bundle Semgrep non pinné", "INVALID_POLICY");
    }
  }
  for (const key of ["scanner_timeout_ms", "max_blob_bytes", "max_total_blob_bytes", "max_entries", "max_findings"]) {
    if (!Number.isSafeInteger(policy.limits[key]) || policy.limits[key] <= 0) {
      throw new SecurityGateError(`limite invalide: ${key}`, "INVALID_POLICY");
    }
  }
  for (const key of ["npm_install_scripts", "legacy_unpinned_images", "trufflehog_allowlist"]) {
    if (!Array.isArray(policy[key])) throw new SecurityGateError(`liste policy invalide: ${key}`, "INVALID_POLICY");
  }
  for (const item of policy.npm_install_scripts) {
    if (!item || typeof item.path !== "string" || !item.path.startsWith("node_modules/") ||
        typeof item.version !== "string" || !item.version) {
      throw new SecurityGateError("inventaire npm invalide", "INVALID_POLICY");
    }
  }
  for (const item of policy.legacy_unpinned_images) {
    if (!item || typeof item.path !== "string" || !item.path || typeof item.reference !== "string" || !item.reference) {
      throw new SecurityGateError("allowlist image invalide", "INVALID_POLICY");
    }
  }
  for (const item of policy.trufflehog_allowlist) {
    if (!item || typeof item.detector !== "string" || !item.detector || typeof item.path !== "string" || !item.path ||
        !Number.isSafeInteger(item.line) || item.line <= 0 || !/^[a-f0-9]{64}$/.test(item.raw_sha256 ?? "")) {
      throw new SecurityGateError("allowlist TruffleHog invalide", "INVALID_POLICY");
    }
  }
}

function toolVersion(name, path, cwd, policy) {
  const args = name === "gitleaks" ? ["version"] :
    name === "semgrep" ? ["--version", "--disable-version-check"] : ["--version"];
  if (name === "bubblewrap") {
    const result = run(path, args, {
      cwd,
      env: { PATH: "/usr/bin:/bin", HOME: "/tmp", LC_ALL: "C" },
      timeout: 30_000,
    });
    return joinToolOutput(result);
  }
  const bwrap = policy.tools.bubblewrap.path;
  const toolPath = `${dirname(path)}:/usr/local/bin:/usr/bin:/bin`;
  const result = run(bwrap, [
    "--unshare-net", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup-try",
    "--die-with-parent", "--new-session", "--ro-bind", "/", "/", "--tmpfs", "/tmp",
    "--tmpfs", "/run", "--tmpfs", "/home", "--dev", "/dev", "--proc", "/proc",
    "--dir", "/tmp/home", "--clearenv", "--setenv", "HOME", "/tmp/home",
    "--setenv", "PATH", toolPath, "--setenv", "LC_ALL", "C.UTF-8",
    "--setenv", "TZ", "UTC", "--setenv", "SEMGREP_ENABLE_VERSION_CHECK", "0",
    "--chdir", "/", path, ...args,
  ], { cwd, env: { PATH: "/usr/bin:/bin", HOME: "/tmp", LC_ALL: "C" }, timeout: 30_000 });
  return joinToolOutput(result);
}

/** Sortie combinée d'un outil : flux absents traités comme vides. */
function joinToolOutput(result) {
  let out = result.stdout;
  if (out === undefined || out === null) out = "";
  let err = result.stderr;
  if (err === undefined || err === null) err = "";
  return `${out}\n${err}`.trim();
}

export function verifyToolchain(policy, root, dependencies) {
  if (dependencies === undefined) dependencies = {};
  const tools = {};
  const trees = {};
  const hashTree = dependencies.hashTrustedTree ?? hashTrustedTree;
  for (const [name, item] of Object.entries(policy.tools)) {
    const info = lstatSync(item.path);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || realpathSync.native(item.path) !== item.path ||
        (info.mode & 0o022) !== 0 || (info.mode & 0o111) === 0 || sha256(readFileSync(item.path)) !== item.sha256) {
      throw new SecurityGateError(`empreinte outil invalide: ${name}`, "TOOLCHAIN_MISMATCH");
    }
    if (item.tree_root) {
      const tree = hashTree(item.tree_root);
      if (tree.sha256 !== item.tree_sha256) throw new SecurityGateError(`bundle outil invalide: ${name}`, "TOOLCHAIN_MISMATCH");
      trees[name] = tree;
    }
  }
  for (const [name, item] of Object.entries(policy.tools)) {
    const actualVersion = (dependencies.toolVersion ?? toolVersion)(name, item.path, root, policy);
    if (!actualVersion.includes(item.version) || sha256(readFileSync(item.path)) !== item.sha256) {
      throw new SecurityGateError(`version outil invalide: ${name}: ${actualVersion}`, "TOOLCHAIN_MISMATCH");
    }
    if (item.tree_root && hashTree(item.tree_root).sha256 !== item.tree_sha256) {
      throw new SecurityGateError(`bundle outil modifié pendant le probe: ${name}`, "TOOLCHAIN_MISMATCH");
    }
    tools[name] = {
      path: item.path,
      version: actualVersion.split(/\r?\n/, 1)[0],
      sha256: item.sha256,
      ...(trees[name] ? { tree_sha256: trees[name].sha256, tree_entries: trees[name].entry_count } : {}),
    };
  }
  return tools;
}

export function bwrapRun(subject, tool, args, options, accepted, dependencies) {
  if (options === undefined) options = {};
  if (accepted === undefined) accepted = [0];
  if (dependencies === undefined) dependencies = {};
  const reports = options.reports;
  const bwrap = subject.policy.tools.bubblewrap.path;
  const bwrapArgs = [
    "--unshare-net", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup-try",
    "--die-with-parent", "--new-session", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc",
    "--tmpfs", "/tmp", "--tmpfs", "/run", "--tmpfs", "/home",
    "--dir", "/tmp/workspace", "--dir", "/tmp/trusted", "--dir", "/tmp/reports", "--dir", "/tmp/home",
    "--ro-bind", subject.snapshot, "/tmp/workspace",
    "--ro-bind", subject.trusted.root, "/tmp/trusted",
    "--bind", reports, "/tmp/reports",
    "--clearenv", "--setenv", "HOME", "/tmp/home", "--setenv", "TMPDIR", "/tmp",
    "--setenv", "PATH", `${dirname(tool)}:/usr/local/bin:/usr/bin:/bin`, "--setenv", "LC_ALL", "C.UTF-8",
    "--setenv", "TZ", "UTC", "--chdir", "/tmp/workspace",
    tool, ...args,
  ];
  return (dependencies.run ?? run)(bwrap, bwrapArgs, {
    cwd: subject.repoRoot,
    env: { PATH: "/usr/bin:/bin", HOME: "/tmp", LC_ALL: "C" },
    timeout: subject.policy.limits.scanner_timeout_ms,
    maxBuffer: 128 * 1024 * 1024,
  }, accepted);
}

function parseJson(path, label) {
  try {
    return JSON.parse(decodeUtf8Strict(readFileSync(path), label));
  } catch (error) {
    throw new SecurityGateError(`${label} JSON invalide: ${error.message}`, "INVALID_SCANNER_REPORT");
  }
}

function scannerCheck(id, findings, extra) {
  if (extra === undefined) extra = {};
  const sorted = [...findings].sort((a, b) => {
    const left = JSON.stringify(canonical(a));
    const right = JSON.stringify(canonical(b));
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return { id, required: true, status: sorted.length === 0 ? "PASS" : "FAIL", finding_count: sorted.length, findings: sorted, ...extra };
}

function trufflehogFinding(item) {
  const data = item?.SourceMetadata?.Data?.Filesystem ?? {};
  const raw = typeof item?.RawV2 === "string" && item.RawV2.length > 0
    ? item.RawV2
    : String(item?.Raw ?? "");
  let detectorValue = "";
  if (item?.DetectorName !== undefined && item.DetectorName !== null) {
    detectorValue = item.DetectorName;
  } else if (item?.DetectorType !== undefined && item.DetectorType !== null) {
    detectorValue = item.DetectorType;
  }
  const detector = String(detectorValue);
  const path = String(data.file ?? data.File ?? "").replace(/^\.\//, "");
  const line = Number(data.line ?? data.Line ?? 0);
  if (!detector || !path || !Number.isSafeInteger(line) || line <= 0 || !raw) {
    throw new SecurityGateError("finding TruffleHog incomplet", "INVALID_SCANNER_REPORT");
  }
  return { detector, path, line, raw_sha256: sha256(raw) };
}

export function applyExactAllowlist(findings, allowlist) {
  const expected = new Map();
  for (const item of allowlist ?? []) {
    const key = canonicalSha256(item);
    if (expected.has(key)) throw new SecurityGateError("allowlist TruffleHog dupliquée", "INVALID_POLICY");
    expected.set(key, item);
  }
  const unexpected = [];
  for (const finding of findings) {
    const key = canonicalSha256(finding);
    if (expected.has(key)) expected.delete(key);
    else unexpected.push(finding);
  }
  if (expected.size > 0) {
    throw new SecurityGateError("allowlist TruffleHog inutilisée/périmée", "STALE_ALLOWLIST", [...expected.values()]);
  }
  return unexpected;
}

export function runSecretAndSastScanners(subject, runRoot, dependencies) {
  if (dependencies === undefined) dependencies = {};
  const invoke = dependencies.bwrapRun ?? bwrapRun;
  const reports = join(runRoot, "scanner-reports");
  mkdirSync(reports, { mode: 0o700 });
  const checks = [];
  const gitleaksPath = join(reports, "gitleaks.raw.json");
  const subjectGitleaksIgnore = join(subject.snapshot, ".gitleaksignore");
  const parkedGitleaksIgnore = join(runRoot, "subject.gitleaksignore");
  if (existsSync(subjectGitleaksIgnore)) renameSync(subjectGitleaksIgnore, parkedGitleaksIgnore);
  let gitleaks;
  try {
    gitleaks = invoke(subject, subject.policy.tools.gitleaks.path, [
      "detect", "--no-git", "--redact", "--no-banner", "--source", ".",
      "--ignore-gitleaks-allow",
      "--gitleaks-ignore-path", "/tmp/trusted/gitleaksignore",
      "--config", "/tmp/trusted/gitleaks.toml", "--report-format", "json",
      "--report-path", "/tmp/reports/gitleaks.raw.json", "--exit-code", "7",
    ], { reports }, [0, 7]);
  } finally {
    if (existsSync(parkedGitleaksIgnore)) renameSync(parkedGitleaksIgnore, subjectGitleaksIgnore);
  }
  const gitleaksFindings = existsSync(gitleaksPath) ? parseJson(gitleaksPath, "Gitleaks") : [];
  if (!Array.isArray(gitleaksFindings) || gitleaksFindings.length > subject.policy.limits.max_findings) {
    throw new SecurityGateError("rapport Gitleaks invalide", "INVALID_SCANNER_REPORT");
  }
  const safeGitleaks = gitleaksFindings.map((item) => ({
    rule: String(item.RuleID ?? ""), path: String(item.File ?? ""), line: Number(item.StartLine ?? 0),
  }));
  if ((gitleaks.status === 0) !== (safeGitleaks.length === 0)) {
    throw new SecurityGateError("exit/report Gitleaks incohérent", "INVALID_SCANNER_REPORT");
  }
  checks.push(scannerCheck("gitleaks", safeGitleaks, { exit_code: gitleaks.status }));

  const truffle = invoke(subject, subject.policy.tools.trufflehog.path, [
    "filesystem", "--no-update", "--no-verification", "--concurrency=1", "--fail", "--json", ".",
  ], { reports }, [0, 183]);
  const truffleText = decodeUtf8Strict(Buffer.isBuffer(truffle.stdout) ? truffle.stdout : Buffer.from(truffle.stdout), "TruffleHog");
  const truffleItems = truffleText.split(/\r?\n/).filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { throw new SecurityGateError("JSONL TruffleHog invalide", "INVALID_SCANNER_REPORT"); }
  });
  const truffleFindings = truffleItems.filter((item) => item?.DetectorName || item?.DetectorType).map(trufflehogFinding);
  if (truffleFindings.length > subject.policy.limits.max_findings) {
    throw new SecurityGateError("trop de findings TruffleHog", "INVALID_SCANNER_REPORT");
  }
  const unexpected = applyExactAllowlist(truffleFindings, subject.policy.trufflehog_allowlist);
  if ((truffle.status === 0) !== (truffleFindings.length === 0)) {
    throw new SecurityGateError("exit/report TruffleHog incohérent", "INVALID_SCANNER_REPORT");
  }
  checks.push(scannerCheck("trufflehog", unexpected, {
    exit_code: truffle.status, observed_count: truffleFindings.length, allowlisted_count: truffleFindings.length - unexpected.length,
  }));

  const ignored = join(subject.snapshot, ".semgrepignore");
  const parked = join(runRoot, "subject.semgrepignore");
  if (existsSync(ignored)) renameSync(ignored, parked);
  let semgrep;
  try {
    semgrep = invoke(subject, subject.policy.tools.semgrep.path, [
      "--config", "/tmp/trusted/semgrep.yml", "--json", "--metrics=off",
      "--disable-version-check", "--disable-nosem", "--error", "--strict", "--no-git-ignore",
      "--exclude", "tests", "--exclude", "**/*.test.*", "--exclude", "**/*_test.py", ".",
    ], { reports }, [0, 1]);
  } finally {
    if (existsSync(parked)) renameSync(parked, ignored);
  }
  let semgrepReport;
  try {
    const semgrepText = decodeUtf8Strict(Buffer.isBuffer(semgrep.stdout) ? semgrep.stdout : Buffer.from(semgrep.stdout), "Semgrep");
    semgrepReport = JSON.parse(semgrepText);
  } catch (error) {
    throw new SecurityGateError(`Semgrep JSON invalide: ${error.message}`, "INVALID_SCANNER_REPORT");
  }
  if (!Array.isArray(semgrepReport.results) || (semgrepReport.errors?.length ?? 0) > 0) {
    throw new SecurityGateError("rapport Semgrep incomplet/avec erreurs", "INVALID_SCANNER_REPORT", semgrepReport.errors);
  }
  const semgrepFindings = semgrepReport.results.map((item) => ({
    rule: String(item.check_id ?? ""), path: String(item.path ?? ""),
    line: Number(item.start?.line ?? 0), severity: String(item.extra?.severity ?? ""),
  }));
  if (semgrepFindings.length > subject.policy.limits.max_findings ||
      (semgrep.status === 0) !== (semgrepFindings.length === 0)) {
    throw new SecurityGateError("exit/report Semgrep incohérent", "INVALID_SCANNER_REPORT");
  }
  checks.push(scannerCheck("semgrep-local", semgrepFindings, { exit_code: semgrep.status }));

  rmSync(gitleaksPath, { force: true });
  return checks;
}

export function validateNodeLock(snapshot, policy) {
  const pkg = JSON.parse(readFileSync(join(snapshot, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(snapshot, "package-lock.json"), "utf8"));
  if (lock.lockfileVersion !== 3 || !lock.packages?.[""]) {
    throw new SecurityGateError("package-lock v3 absent", "INVALID_NODE_LOCK");
  }
  for (const key of ["dependencies", "devDependencies", "optionalDependencies"]) {
    if (canonicalSha256(pkg[key] ?? {}) !== canonicalSha256(lock.packages[""][key] ?? {})) {
      throw new SecurityGateError(`package.json/package-lock divergent: ${key}`, "INVALID_NODE_LOCK");
    }
  }
  const scripts = [];
  let packages = 0;
  for (const [path, item] of Object.entries(lock.packages)) {
    if (!path) continue;
    packages += 1;
    if (item.link) throw new SecurityGateError(`lien npm non autorisé: ${path}`, "INVALID_NODE_LOCK");
    if (typeof item.resolved !== "string" || !item.resolved.startsWith("https://registry.npmjs.org/") ||
        /https:\/\/[^/@]+@/.test(item.resolved) || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(item.integrity ?? "")) {
      throw new SecurityGateError(`dépendance npm non pinnée: ${path}`, "INVALID_NODE_LOCK");
    }
    if (item.hasInstallScript) scripts.push({ path, version: item.version });
  }
  scripts.sort((a, b) => a.path < b.path ? -1 : 1);
  const resolveLockedDependency = (packagePath, name) => {
    let scope = packagePath;
    for (;;) {
      const candidate = scope ? `${scope}/node_modules/${name}` : `node_modules/${name}`;
      if (lock.packages[candidate]) return candidate;
      if (!scope) return null;
      const nested = scope.lastIndexOf("/node_modules/");
      scope = nested >= 0 ? scope.slice(0, nested) : "";
    }
  };
  for (const [packagePath, item] of Object.entries(lock.packages)) {
    for (const key of ["dependencies", "devDependencies", "optionalDependencies"]) {
      const declared = item[key] ?? {};
      if (!declared || typeof declared !== "object" || Array.isArray(declared)) {
        throw new SecurityGateError(`graphe npm invalide: ${packagePath || "."}`, "INVALID_NODE_LOCK");
      }
      for (const name of Object.keys(declared)) {
        if (!resolveLockedDependency(packagePath, name)) {
          throw new SecurityGateError(`dépendance npm absente du lock: ${packagePath || "."} -> ${name}`, "INVALID_NODE_LOCK");
        }
      }
    }
  }
  if (canonicalSha256(scripts) !== canonicalSha256(policy.npm_install_scripts ?? [])) {
    throw new SecurityGateError("inventaire npm install scripts divergent", "INVALID_NODE_LOCK", scripts);
  }
  return { package_count: packages, install_scripts: scripts };
}

export function validateContainerPins(snapshot, policy) {
  const observed = [];
  const walk = (dir, prefix) => {
    if (prefix === undefined) prefix = "";
    for (const name of readdirSync(dir)) {
      const rel = prefix ? `${prefix}/${name}` : name;
      const path = join(dir, name);
      const info = lstatSync(path);
      if (info.isDirectory()) walk(path, rel);
      else if (info.isFile() && (/Dockerfile/.test(name) || /\.ya?ml$/.test(name))) {
        const source = readFileSync(path, "utf8");
        if (/Dockerfile/.test(name)) {
          const stages = new Set();
          for (const line of source.split(/\r?\n/)) {
            const from = line.match(/^\s*FROM\s+(?:--platform=[^\s]+\s+)?([^\s#]+)(?:\s+AS\s+([A-Za-z0-9_.-]+))?/i);
            if (!from) continue;
            const reference = from[1];
            if (reference.toLowerCase() !== "scratch" && !stages.has(reference.toLowerCase()) &&
                !/@sha256:[a-f0-9]{64}$/.test(reference)) {
              observed.push({ path: rel, reference });
            }
            if (from[2]) stages.add(from[2].toLowerCase());
          }
        } else {
          for (const line of source.split(/\r?\n/)) {
            const image = line.match(/^\s*(?:-\s*)?image\s*:\s*(["']?)([^\s#"']+)\1\s*(?:#.*)?$/);
            if (!image) continue;
            const reference = image[2];
            if (!/@sha256:[a-f0-9]{64}$/.test(reference)) observed.push({ path: rel, reference });
          }
        }
      }
    }
  };
  walk(snapshot);
  observed.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 :
    a.reference < b.reference ? -1 : a.reference > b.reference ? 1 : 0);
  const expected = [...(policy.legacy_unpinned_images ?? [])].sort(
    (a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 :
      a.reference < b.reference ? -1 : a.reference > b.reference ? 1 : 0,
  );
  if (canonicalSha256(observed) !== canonicalSha256(expected)) {
    throw new SecurityGateError("références conteneur non pinnées divergentes", "UNPINNED_CONTAINER", observed);
  }
  return { legacy_waived: observed };
}

export function assertSubjectStable(subject) {
  const current = readFileSync(subject.gitIndex);
  if (sha256(current) !== subject.liveIndexSha256) {
    throw new SecurityGateError("INDEX modifié pendant le scan", "SUBJECT_CHANGED");
  }
  const headNow = git(subject.repoRoot, ["rev-parse", "HEAD"], {
    sourceEnv: subject.sourceEnv,
    gitBin: subject.gitBin,
  }).trim();
  if (headNow !== subject.headSha) {
    throw new SecurityGateError("HEAD modifié pendant le scan", "SUBJECT_CHANGED");
  }
}

export function parseSecurityGateArgs(argv) {
  const out = {};
  if (argv.length === 0 || argv.length % 2 !== 0) {
    throw new SecurityGateError("usage: security-index-gate --repo <git> --out <dir>", "USAGE");
  }
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!value || !["--repo", "--out"].includes(key)) {
      throw new SecurityGateError("usage: security-index-gate --repo <git> --out <dir>", "USAGE");
    }
    const name = key.slice(2);
    if (Object.hasOwn(out, name)) throw new SecurityGateError(`argument dupliqué: ${key}`, "USAGE");
    out[name] = value;
  }
  if (!out.repo || !out.out || !isAbsolute(out.repo) || !isAbsolute(out.out)) {
    throw new SecurityGateError("--repo et --out absolus requis", "USAGE");
  }
  return { repo: resolve(out.repo), out: resolve(out.out) };
}

export function assertExternalVerifier(repoRoot, verifierRoot) {
  if (verifierRoot === undefined) verifierRoot = MODULE_ROOT;
  const subject = realpathSync.native(resolve(repoRoot));
  const verifier = realpathSync.native(resolve(verifierRoot));
  if (verifier === subject || verifier.startsWith(`${subject}${sep}`)) {
    throw new SecurityGateError("le vérificateur doit être externe à l'INDEX sujet", "UNTRUSTED_VERIFIER_LOCATION");
  }
  return { subject, verifier };
}

function cleanupSensitiveArtifacts(runRoot) {
  for (const name of ["snapshot", "subject.index", "trusted-assets", "scanner-reports", "subject.gitleaksignore", "subject.semgrepignore"]) {
    rmSync(join(runRoot, name), { recursive: true, force: true });
    if (existsSync(join(runRoot, name))) {
      throw new SecurityGateError(`artefact sensible non supprimé: ${name}`, "SENSITIVE_ARTIFACT_CLEANUP_FAILED");
    }
  }
}

export function reportSecurityGateFailure(runRoot, subject, error) {
  let reportedError = error;
  try {
    cleanupSensitiveArtifacts(runRoot);
  } catch (cleanupError) {
    let originalCode = error?.code;
    if (originalCode === undefined || originalCode === null) originalCode = "SECURITY_GATE_ERROR";
    cleanupError.details = { original_code: originalCode };
    reportedError = cleanupError;
  }
  if (reportedError === error && error?.code === "SECURITY_FINDINGS" && error?.details?.verdict === "FAIL") {
    error.artifact_dir = runRoot;
    throw error;
  }
  let failureCode = reportedError?.code;
  if (failureCode === undefined || failureCode === null) failureCode = "SECURITY_GATE_ERROR";
  let failureMessage = reportedError?.message;
  if (failureMessage === undefined || failureMessage === null) failureMessage = String(reportedError);
  let failureDetails = reportedError?.details;
  if (failureDetails === undefined || failureDetails === null) failureDetails = null;
  const failure = {
    schema_version: "boby.security-index-gate.v1", verdict: "ERROR",
    claim: SECURITY_CLAIM, release_eligible: false,
    code: failureCode, error: failureMessage,
    details: failureDetails,
    subject: subject ? { index_sha256: subject.liveIndexSha256, index_manifest_sha256: subject.manifestSha256 } : null,
    artifact_dir: runRoot,
  };
  writeFileSync(join(runRoot, "result.json"), `${JSON.stringify(failure, null, 2)}\n`, { mode: 0o600 });
  if (reportedError && typeof reportedError === "object") reportedError.artifact_dir = runRoot;
  throw reportedError;
}

export function runSecurityIndexGate(options) {
  const outRoot = resolve(options.out);
  mkdirSync(outRoot, { recursive: true, mode: 0o700 });
  const outInfo = lstatSync(outRoot);
  if (!outInfo.isDirectory() || outInfo.isSymbolicLink() || realpathSync.native(outRoot) !== outRoot) {
    throw new SecurityGateError("répertoire de preuve non fiable", "USAGE");
  }
  const runRoot = mkdtempSync(join(outRoot, "run-"));
  let subject;
  try {
    const trustedAssets = loadTrustedAssets();
    const tools = verifyToolchain(trustedAssets.policy, options.repo);
    subject = snapshotIndex(options.repo, runRoot, process.env, trustedAssets);
    assertExternalVerifier(subject.repoRoot);
    subject.trusted = materializeTrustedAssets(runRoot, trustedAssets);
    const checks = runSecretAndSastScanners(subject, runRoot);
    const nodeLock = validateNodeLock(subject.snapshot, subject.policy);
    const containerPins = validateContainerPins(subject.snapshot, subject.policy);
    assertSubjectStable(subject);
    const failed = checks.filter((check) => check.status !== "PASS");
    cleanupSensitiveArtifacts(runRoot);
    const proof = {
      schema_version: "boby.security-index-gate.v1",
      verdict: failed.length === 0 ? "PASS" : "FAIL",
      claim: SECURITY_CLAIM,
      release_eligible: false,
      subject: {
        kind: "git-index", head_sha: subject.headSha, object_format: subject.objectFormat,
        index_sha256: subject.liveIndexSha256, index_manifest_sha256: subject.manifestSha256,
        entry_count: subject.entries.length, equal_at_start_and_end: true,
      },
      verifier: {
        policy_sha256: subject.policySha256,
        gitleaks_config_sha256: subject.trusted.configHashes.gitleaks,
        semgrep_config_sha256: subject.trusted.configHashes.semgrep,
        runner_sha256: sha256(readFileSync(new URL(import.meta.url))),
        external_to_subject: true,
      },
      isolation: {
        filesystem: "bwrap-root-read-only",
        network: "bwrap-unshare-net-and-runtime-sockets-masked",
        process: "bwrap-unshare-pid-ipc-uts",
        environment: "clearenv",
        provider_calls: 0,
        sensitive_artifacts_removed: true,
      },
      tools,
      checks: [
        { id: "index-shape-and-blobs", required: true, status: "PASS", entry_count: subject.entries.length },
        { id: "node-lock-integrity", required: true, status: "PASS", ...nodeLock },
        { id: "container-pins", required: true, status: "PASS", ...containerPins },
        ...checks,
      ],
      not_run: [
        { id: "dependency-cve-snapshot", reason: "aucune base CVE offline pinnée" },
        { id: "semgrep-community-packs", reason: "packs distants non vendorisés" },
        { id: "python-lock-audit", reason: "lock Python absent" },
      ],
    };
    const resultPath = join(runRoot, "result.json");
    writeFileSync(resultPath, `${JSON.stringify(proof, null, 2)}\n`, { mode: 0o600 });
    if (failed.length > 0) throw new SecurityGateError("findings sécurité non autorisés", "SECURITY_FINDINGS", proof);
    return { ...proof, artifact_dir: runRoot };
  } catch (error) {
    reportSecurityGateFailure(runRoot, subject, error);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = runSecurityIndexGate(parseSecurityGateArgs(process.argv.slice(2)));
    console.log(JSON.stringify(result, null, 2));
    console.log(`SECURITY_INDEX_GATE_PASS ${result.subject.index_manifest_sha256}`);
  } catch (error) {
    let cliCode = error?.code;
    if (cliCode === undefined || cliCode === null) cliCode = "ERROR";
    let cliMessage = error?.message;
    if (cliMessage === undefined || cliMessage === null) cliMessage = error;
    console.error(`SECURITY_INDEX_GATE_FAIL [${cliCode}] ${cliMessage}`);
    if (error?.artifact_dir) console.error(`SECURITY_ARTIFACT_DIR ${error.artifact_dir}`);
    process.exitCode = error?.code === "USAGE" ? 2 : 1;
  }
}
