import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readlinkSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

const GIT = "/usr/bin/git";
const PATCH_LIMIT_BYTES = 32 * 1024 * 1024;
const MANIFEST_LIMIT_BYTES = 4096;
const SOURCE_LIMIT_BYTES = 96 * 1024 * 1024;
const SOURCE_FILE_LIMIT_BYTES = 32 * 1024 * 1024;
const SOURCE_ENTRY_LIMIT = 12_000;
// Inodes logiques = fichiers/symlinks + tous les préfixes de répertoires
// distincts + la racine. Sans cette borne, 12k fichiers très profondément
// imbriqués pouvaient épuiser le tmpfs avant même le lancement de l'agent.
const SEALED_TREE_NODE_LIMIT = 25_000;
const SOURCE_ARCHIVE_LIMIT_BYTES = 112 * 1024 * 1024;
// Keep every accepted result admissible as the next run's source.  This
// closure is essential for multi-turn agent work: a successful run must not
// create a branch that the following run can no longer seal.
const RESULT_TREE_LIMIT_BYTES = SOURCE_LIMIT_BYTES;
const RESULT_FILE_LIMIT_BYTES = 32 * 1024 * 1024;
const QUARANTINE_OBJECT_FILE_LIMIT_BYTES = 33 * 1024 * 1024;
const CHECKOUT_TRANSFORM_ATTRIBUTES = [
  "ident",
  "filter",
  "working-tree-encoding",
  "text",
  "eol",
  "crlf",
  "export-ignore",
  "export-subst",
] as const;
const RESULT_ENTRY_LIMIT = SOURCE_ENTRY_LIMIT;
const MANAGED_WORKTREE_SCAN_LIMIT = 250_000;

export interface SealedWorkspaceArtifact {
  dir: string;
  patchPath: string;
  manifestPath: string;
  sourceArchivePath: string;
  sourceArchiveSha256: string;
  baseSha: string;
  gitIdentity: string;
  cleanup(): void;
}

export interface SealedWorkspaceImportResult {
  patchBytes: number;
  patchSha256: string;
  changed: boolean;
}

export class SealedWorkspaceImportError extends Error {
  readonly rollbackProven: boolean;
  constructor(message: string, rollbackProven: boolean) {
    super(message);
    this.name = "SealedWorkspaceImportError";
    this.rollbackProven = rollbackProven;
  }
}

interface SealedRecoveryMarkerV1 {
  version: 1;
  run_id: string;
  worktree_path: string;
  base_sha: string;
  git_identity: string;
}

const RECOVERY_MARKER = ".boby-recovery.json";

/**
 * Supprime uniquement le writer `active` laissé par un crash, après que le
 * runtime appelant a prouvé l'absence de toute ressource Docker managée.
 */
export function cleanupOrphanedSealedWorkspaceRoot(configuredRoot: string, expectedRunId?: string): void {
  const root = resolve(configuredRoot);
  if (!existsSync(root)) return;
  const info = lstatSync(root);
  if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(root) !== root ||
      basename(root) !== "sandbox-results") {
    throw new Error("workspace scellé : racine de résidus non fiable");
  }
  const active = join(root, "active");
  if (!existsSync(active)) return;
  const activeInfo = lstatSync(active);
  if (!activeInfo.isDirectory() || activeInfo.isSymbolicLink()) {
    throw new Error("workspace scellé : résidu active non fiable");
  }
  if (expectedRunId !== undefined) {
    if (!/^[a-f0-9]{32}$/.test(expectedRunId)) {
      throw new Error("workspace scellé : runId de réconciliation invalide");
    }
    const marker = join(active, ".boby-run-id");
    const markerInfo = lstatSync(marker);
    if (!markerInfo.isFile() || markerInfo.isSymbolicLink() ||
        readFileSync(marker, "utf8").trim() !== expectedRunId) {
      throw new Error("workspace scellé : résidu active attribué à un autre run");
    }
  }
  rmSync(active, { recursive: true, force: true });
  if (existsSync(active)) throw new Error("workspace scellé : suppression du résidu active non prouvée");
}

export function canonicalProspectivePath(input: string): string {
  let existing = resolve(input);
  const suffix: string[] = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) throw new Error(`aucun ancêtre canonique pour ${resolve(input)}`);
    suffix.unshift(relative(parent, existing));
    existing = parent;
  }
  return resolve(realpathSync(existing), ...suffix);
}

function isWithin(candidate: string, root: string): boolean {
  return candidate === root || candidate.startsWith(root + sep);
}

export function assertDedicatedRuntimeRoot(
  root: string,
  worktreePath: string,
  trustedRoot: string,
): string {
  const worktree = realpathSync(resolve(worktreePath));
  const canonical = canonicalProspectivePath(root);
  const expected = canonicalProspectivePath(trustedRoot);
  if (canonical !== expected) throw new Error("racine runtime différente de la racine dédiée configurée");
  const broadRoots = [resolve("/"), resolve(homedir()), resolve(tmpdir()), resolve(process.cwd())];
  if (broadRoots.includes(canonical) || isWithin(worktree, canonical)) {
    throw new Error("racine runtime trop large ou ancêtre d'un chemin protégé");
  }
  const forbidden = [
    worktree,
    canonicalProspectivePath(resolve(process.cwd(), "data", "sandboxes")),
    canonicalProspectivePath(process.env.BOBY_WORKTREE_DIR?.trim() || "/var/lib/boby/worktrees"),
  ];
  if (forbidden.some((candidate) => isWithin(canonical, candidate))) {
    throw new Error("racine runtime ne doit être sous aucune racine de worktrees");
  }
  if (!new Set(["sandbox-results", "sandbox-gw-tmp"]).has(basename(canonical))) {
    throw new Error("racine runtime doit avoir un nom dédié reconnu");
  }
  return canonical;
}

function safeGitEnv(): NodeJS.ProcessEnv {
  return {
    PATH: "/usr/bin:/bin",
    HOME: "/nonexistent-boby-sealed-workspace",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_LITERAL_PATHSPECS: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_NO_LAZY_FETCH: "1",
  };
}

function gitArgs(args: readonly string[]): string[] {
  return [
    "-c", "core.hooksPath=/dev/null",
    "-c", "core.fsmonitor=false",
    "-c", "core.autocrlf=false",
    "-c", "core.eol=lf",
    "-c", "core.safecrlf=true",
    "-c", "protocol.allow=never",
    "-c", "protocol.file.allow=never",
    "-c", "diff.external=",
    ...args,
  ];
}

function runGit(
  cwd: string,
  args: readonly string[],
  input?: Buffer,
  extraEnv?: Record<string, string>,
  fileSizeLimitBytes?: number,
): Buffer {
  if (extraEnv === undefined) extraEnv = {};
  if (fileSizeLimitBytes !== undefined &&
      (!Number.isSafeInteger(fileSizeLimitBytes) || fileSizeLimitBytes < 1 ||
       fileSizeLimitBytes > SOURCE_ARCHIVE_LIMIT_BYTES)) {
    throw new Error("workspace scellé : plafond fichier Git invalide");
  }
  const command = fileSizeLimitBytes === undefined ? GIT : "/usr/bin/prlimit";
  const commandArgs = fileSizeLimitBytes === undefined
    ? gitArgs(args)
    : [
        `--fsize=${fileSizeLimitBytes}:${fileSizeLimitBytes}`,
        "--",
        GIT,
        ...gitArgs(args),
      ];
  const result = spawnSync(command, commandArgs, {
    cwd,
    env: { ...safeGitEnv(), ...extraEnv },
    input,
    encoding: null,
    timeout: 15_000,
    maxBuffer: PATCH_LIMIT_BYTES + 1024 * 1024,
    stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    let label = args[0];
    if (label === undefined) label = "commande";
    throw new Error(`Git workspace scellé refusé (${label}, status=${String(result.status)})`);
  }
  if (!Buffer.isBuffer(result.stdout)) throw new Error("workspace scellé : sortie Git non binaire");
  return result.stdout;
}

function optionalEffectiveBooleanConfig(worktreePath: string, key: string): string | null {
  const result = spawnSync(GIT, gitArgs(["config", "--type=bool", "--get", key]), {
    cwd: worktreePath,
    env: safeGitEnv(),
    encoding: "utf8",
    timeout: 5_000,
    maxBuffer: 64 * 1024,
  });
  if (result.status === 1) return null;
  if (result.status !== 0) {
    throw new Error(`workspace scellé : lecture configuration Git refusée (${key})`);
  }
  return result.stdout.trim();
}

function assertSafeLocalGitConfig(worktreePath: string): void {
  const localNames = runGit(worktreePath, ["config", "--local", "--null", "--name-only", "--list"])
    .toString("utf8").split("\0").filter(Boolean);
  const names = [...localNames];
  if (localNames.some((name) => name.toLowerCase() === "extensions.worktreeconfig")) {
    names.push(...runGit(worktreePath, ["config", "--worktree", "--null", "--name-only", "--list"])
      .toString("utf8").split("\0").filter(Boolean));
  }
  const dangerous = names.find((name) =>
    /^core\.(?:worktree|sshcommand|autocrlf|eol|safecrlf|attributesfile|excludesfile)$/i.test(name) ||
    /^core\.(?:ignorestat|trustctime|checkstat)$/i.test(name) ||
    /^include(?:if\..+)?\.path$/i.test(name) ||
    /^filter\..+\.(?:clean|smudge|process|required)$/i.test(name) ||
    /^merge\..+\.driver$/i.test(name) ||
    /^diff\..+\.(?:command|textconv)$/i.test(name));
  if (dangerous) throw new Error(`workspace scellé : configuration Git locale interdite (${dangerous})`);
  const fileMode = optionalEffectiveBooleanConfig(worktreePath, "core.filemode");
  if (fileMode !== "true") {
    throw new Error("workspace scellé : core.fileMode=true requis pour préserver les modes");
  }
  if (optionalEffectiveBooleanConfig(worktreePath, "core.ignorecase") === "true") {
    throw new Error("workspace scellé : core.ignoreCase=true incompatible avec un arbre exact");
  }

  // Un ajout importé sans toucher l'index réel doit rester visible au runner
  // hôte. Une règle privée dans .git/info/exclude pourrait sinon cacher le
  // fichier au `git status`/`git add` qui suit, alors qu'elle n'existait pas
  // dans la cage scellée.
  const commonDir = realpathSync(resolve(runGit(worktreePath, [
    "rev-parse", "--path-format=absolute", "--git-common-dir",
  ]).toString("utf8").trim()));
  const excludePath = resolve(runGit(worktreePath, [
    "rev-parse", "--path-format=absolute", "--git-path", "info/exclude",
  ]).toString("utf8").trim());
  if (!isWithin(excludePath, commonDir)) {
    throw new Error("workspace scellé : exclude Git privé hors common-dir");
  }
  if (existsSync(excludePath)) {
    const info = lstatSync(excludePath);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024) {
      throw new Error("workspace scellé : exclude Git privé non fiable");
    }
    const rules = readFileSync(excludePath, "utf8")
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
    if (rules.length > 0) throw new Error("workspace scellé : exclude Git privé interdit");
  }
}

function assertObjectStoreHasNoRedirects(objectDir: string): void {
  let visited = 0;
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory)) {
      visited += 1;
      if (visited > 100_000) throw new Error("workspace scellé : object store Git trop vaste");
      const child = join(directory, name);
      const info = lstatSync(child);
      if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile()) ||
          (info.isFile() && info.nlink !== 1)) {
        throw new Error("workspace scellé : entrée object store Git non fiable");
      }
      if (info.isDirectory()) {
        if (realpathSync(child) !== child) {
          throw new Error("workspace scellé : répertoire object store Git redirigé");
        }
        walk(child);
      }
    }
  };
  walk(objectDir);
}

/**
 * Git écrit dans bien plus que l'index pendant un commit ou un rollback :
 * COMMIT_EDITMSG, refs, reflogs et fichiers lock sont aussi touchés. Un lien
 * symbolique dans l'un de ces emplacements ferait sortir l'écriture du dépôt
 * même si le worktree et l'object store sont canoniques. On refuse donc toute
 * redirection dans les sous-arbres de métadonnées qui peuvent être lus ou
 * écrits par les commandes Git trusted.
 */
function assertGitMetadataTreeHasNoRedirects(root: string): void {
  const initial = lstatSync(root);
  if (!initial.isDirectory() || initial.isSymbolicLink() || realpathSync(root) !== root) {
    throw new Error("workspace scellé : racine métadonnées Git redirigée");
  }
  let visited = 0;
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory)) {
      // objects/ possède son contrôle dédié (plus strict et avec rehash des
      // blobs). Ne pas le rescanner ici à chaque capture d'identité.
      if (directory === root && name === "objects") continue;
      visited += 1;
      if (visited > 100_000) {
        throw new Error("workspace scellé : métadonnées Git trop vastes");
      }
      const child = join(directory, name);
      const info = lstatSync(child);
      if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile()) ||
          (info.isFile() && info.nlink !== 1)) {
        throw new Error(`workspace scellé : métadonnée Git non fiable (${name})`);
      }
      if (info.isDirectory()) {
        if (realpathSync(child) !== child) {
          throw new Error(`workspace scellé : répertoire Git redirigé (${name})`);
        }
        walk(child);
      }
    }
  };
  walk(root);
}

function assertNoCheckoutTransforms(
  worktreePath: string,
  paths?: readonly string[],
  extraEnv?: Record<string, string>,
): void {
  if (extraEnv === undefined) extraEnv = {};
  let input: Buffer;
  if (paths) {
    // Liste NUL-terminée : un chemin vide ne doit pas produire un NUL orphelin.
    let joined = paths.join("\0");
    if (paths.length > 0) joined += "\0";
    input = Buffer.from(joined, "utf8");
  } else {
    input = runGit(worktreePath, ["ls-files", "-z", "--cached"], undefined, extraEnv);
  }
  if (input.length === 0) return;
  const output = runGit(
    worktreePath,
    ["check-attr", "--cached", "-z", "--all", "--stdin"],
    input,
    extraEnv,
  );
  const fields = output.toString("utf8").split("\0");
  if (fields.at(-1) === "") fields.pop();
  if (fields.length % 3 !== 0) {
    throw new Error("workspace scellé : réponse Git check-attr invalide");
  }
  for (let index = 0; index < fields.length; index += 3) {
    const path = fields[index]!;
    const attribute = fields[index + 1]!;
    const value = fields[index + 2]!;
    if (!path || !attribute || !value) {
      throw new Error("workspace scellé : réponse Git check-attr invalide");
    }
    if (CHECKOUT_TRANSFORM_ATTRIBUTES.includes(attribute as typeof CHECKOUT_TRANSFORM_ATTRIBUTES[number])) {
      throw new Error(`workspace scellé : attribut checkout interdit (${attribute}=${value}, ${path})`);
    }
  }
}

/**
 * Prouve qu'un git-dir de worktree n'est référencé que par le marqueur du
 * worktree courant. Le scan est récursif et ne suit aucun lien : un faux
 * `.git` enfoui sous un sibling partage sinon l'index de la tâche approuvée.
 */
interface ManagedWorktreeMarker {
  gitDir: string;
  worktreePath: string;
}

function scanManagedWorktreeMarkers(managedRoot: string): ManagedWorktreeMarker[] {
  const markers: ManagedWorktreeMarker[] = [];
  const pending = [managedRoot];
  let seen = 0;
  while (pending.length > 0) {
    const dir = pending.pop()!;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      seen += 1;
      if (seen > MANAGED_WORKTREE_SCAN_LIMIT) {
        throw new Error("workspace scellé : racine de worktrees trop vaste pour prouver l'unicité");
      }
      const child = join(dir, entry.name);
      if (entry.name.toLowerCase() === ".git") {
        if (entry.name !== ".git") {
          throw new Error("workspace scellé : casse ambiguë du marqueur .git");
        }
        const markerInfo = lstatSync(child);
        if (!markerInfo.isFile() || markerInfo.isSymbolicLink() || markerInfo.nlink !== 1 ||
            markerInfo.size < 1 || markerInfo.size > 4096) {
          throw new Error("workspace scellé : marqueur worktree imbriqué non fiable");
        }
        const text = readFileSync(child, "utf8");
        const match = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(text);
        if (!match || !match[1]!.startsWith("/")) {
          throw new Error("workspace scellé : pointeur worktree imbriqué invalide");
        }
        let target: string;
        try {
          target = realpathSync(match[1]!);
        } catch {
          throw new Error("workspace scellé : cible worktree imbriquée introuvable");
        }
        markers.push({ gitDir: target, worktreePath: realpathSync(dir) });
        continue;
      }
      if (entry.isDirectory()) {
        if (realpathSync(child) !== child) {
          throw new Error("workspace scellé : répertoire worktree imbriqué redirigé");
        }
        pending.push(child);
        continue;
      }
      if (entry.isSymbolicLink()) {
        // Ne jamais suivre le lien. Une cible-répertoire interne est déjà
        // parcourue par son vrai chemin et reste un symlink Git légitime ;
        // une cible externe pourrait en revanche cacher un faux `.git`.
        try {
          if (statSync(child).isDirectory() && !isWithin(realpathSync(child), managedRoot)) {
            throw new Error("workspace scellé : symlink de répertoire hors racine de worktrees");
          }
        } catch (error) {
          if (error instanceof Error && error.message.startsWith("workspace scellé :")) throw error;
          // Un lien dangling ne contient actuellement aucun marqueur ; la
          // frontière est revalidée avant et après chaque mutation trusted.
        }
      }
    }
  }
  return markers;
}

function resolvedWorktreeHeadRef(worktreePath: string): string | null {
  const result = spawnSync(GIT, gitArgs(["symbolic-ref", "-q", "HEAD"]), {
    cwd: worktreePath,
    env: safeGitEnv(),
    encoding: null,
    timeout: 5_000,
    maxBuffer: 64 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  // `symbolic-ref -q` returns 1 for a legitimate detached HEAD. Every other
  // failure means the managed worktree cannot participate in a proof.
  if (result.status === 1) return null;
  if (result.status !== 0) {
    throw new Error("workspace scellé : HEAD worktree imbriqué illisible");
  }
  if (!Buffer.isBuffer(result.stdout)) {
    throw new Error("workspace scellé : sortie Git non binaire");
  }
  const raw = result.stdout;
  const ref = raw.toString("utf8");
  if (!Buffer.from(ref, "utf8").equals(raw)) {
    throw new Error("workspace scellé : HEAD worktree imbriqué non UTF-8");
  }
  const normalized = ref.trim();
  if (!/^refs\/[A-Za-z0-9][A-Za-z0-9._\/-]*$/.test(normalized) ||
      normalized.includes("..") || normalized.endsWith("/") || normalized.includes("//")) {
    throw new Error("workspace scellé : symref worktree imbriquée invalide");
  }
  return normalized;
}

function registeredNonBareWorktreePaths(worktreePath: string): string[] {
  const raw = runGit(worktreePath, ["worktree", "list", "--porcelain", "-z"]);
  const text = raw.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(raw)) {
    throw new Error("workspace scellé : registre worktrees non UTF-8");
  }
  const paths: string[] = [];
  let currentPath: string | null = null;
  let currentBare = false;
  const finishRecord = (): void => {
    if (currentPath === null) return;
    if (!currentBare) {
      if (!currentPath.startsWith("/") || /[\r\n]/.test(currentPath)) {
        throw new Error("workspace scellé : chemin registre worktree invalide");
      }
      let canonical: string;
      try {
        canonical = realpathSync(currentPath);
      } catch {
        throw new Error("workspace scellé : worktree enregistré introuvable");
      }
      paths.push(canonical);
    }
    currentPath = null;
    currentBare = false;
  };
  for (const field of text.split("\0")) {
    if (field === "") {
      finishRecord();
      continue;
    }
    if (field.startsWith("worktree ")) {
      if (currentPath !== null) {
        throw new Error("workspace scellé : registre worktrees mal formé");
      }
      currentPath = field.slice("worktree ".length);
    } else if (field === "bare") {
      currentBare = true;
    }
  }
  finishRecord();
  if (new Set(paths).size !== paths.length) {
    throw new Error("workspace scellé : chemin worktree enregistré en double");
  }
  return paths;
}

function captureGitIdentity(worktreePath: string, managedRootHint?: string): string {
  const canonical = realpathSync(resolve(worktreePath));
  const marker = join(canonical, ".git");
  const markerInfo = lstatSync(marker);
  if (markerInfo.isSymbolicLink() ||
      (!markerInfo.isFile() && !markerInfo.isDirectory()) ||
      (markerInfo.isFile() && markerInfo.nlink !== 1)) {
    throw new Error("workspace scellé : marqueur .git non fiable");
  }
  const rawGitDir = resolve(runGit(canonical, ["rev-parse", "--absolute-git-dir"])
    .toString("utf8").trim());
  const rawCommonDir = resolve(runGit(canonical, [
    "rev-parse", "--path-format=absolute", "--git-common-dir",
  ]).toString("utf8").trim());
  const rawGitInfo = lstatSync(rawGitDir);
  const rawCommonInfo = lstatSync(rawCommonDir);
  if (!rawGitInfo.isDirectory() || rawGitInfo.isSymbolicLink() ||
      !rawCommonInfo.isDirectory() || rawCommonInfo.isSymbolicLink()) {
    throw new Error("workspace scellé : git-dir/common-dir non fiables");
  }
  const gitDir = realpathSync(rawGitDir);
  const commonDir = realpathSync(rawCommonDir);
  if (gitDir !== rawGitDir || commonDir !== rawCommonDir) {
    throw new Error("workspace scellé : git-dir/common-dir aliasés");
  }
  assertGitMetadataTreeHasNoRedirects(commonDir);
  if (gitDir !== commonDir) assertGitMetadataTreeHasNoRedirects(gitDir);
  const objectDir = join(commonDir, "objects");
  const objectInfo = lstatSync(objectDir);
  if (!objectInfo.isDirectory() || objectInfo.isSymbolicLink() || realpathSync(objectDir) !== objectDir) {
    throw new Error("workspace scellé : object store Git redirigé");
  }
  if (existsSync(join(objectDir, "info", "alternates"))) {
    throw new Error("workspace scellé : alternates Git interdits");
  }
  for (const entry of readdirSync(objectDir, { withFileTypes: true })) {
    if (!/^(?:[0-9a-f]{2}|info|pack)$/.test(entry.name) ||
        !entry.isDirectory() || entry.isSymbolicLink()) {
      throw new Error("workspace scellé : entrée object store Git non fiable");
    }
    const child = join(objectDir, entry.name);
    if (realpathSync(child) !== child) {
      throw new Error("workspace scellé : fanout object store Git redirigé");
    }
  }
  // Git suit sinon aussi bien un symlink de fanout qu'un symlink placé sur le
  // nom exact d'un objet. Le second cas peut détourner une lecture ou faire
  // croire à Git qu'un objet résultat existe déjà. Aucun lien n'est admis
  // sous objects/, y compris dans pack/info et les fanouts existants.
  assertObjectStoreHasNoRedirects(objectDir);
  let markerProof: string;
  if (markerInfo.isDirectory()) {
    if (realpathSync(marker) !== gitDir || commonDir !== gitDir) {
      throw new Error("workspace scellé : dépôt principal Git incohérent");
    }
    markerProof = `dir:${gitDir}`;
  } else {
    if (markerInfo.size < 1 || markerInfo.size > 4096) {
      throw new Error("workspace scellé : pointeur .git invalide");
    }
    const pointer = readFileSync(marker, "utf8");
    const match = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(pointer);
    if (!match || !match[1]!.startsWith("/") || realpathSync(match[1]!) !== gitDir) {
      throw new Error("workspace scellé : pointeur .git incohérent");
    }
    const rawWorktreesDir = join(commonDir, "worktrees");
    const worktreesInfo = lstatSync(rawWorktreesDir);
    if (!worktreesInfo.isDirectory() || worktreesInfo.isSymbolicLink() ||
        realpathSync(rawWorktreesDir) !== rawWorktreesDir) {
      throw new Error("workspace scellé : registre worktrees Git redirigé");
    }
    const worktreesDir = rawWorktreesDir;
    const entry = relative(worktreesDir, gitDir);
    if (!entry || entry.startsWith("..") || entry.includes(sep)) {
      throw new Error("workspace scellé : git-dir worktree hors common-dir");
    }
    for (const [required, maxBytes] of [
      ["gitdir", 64 * 1024],
      ["HEAD", 64 * 1024],
      ["index", 64 * 1024 * 1024],
      ["commondir", 64 * 1024],
    ] as const) {
      const requiredPath = join(gitDir, required);
      const requiredInfo = lstatSync(requiredPath);
      if (!requiredInfo.isFile() || requiredInfo.isSymbolicLink() || requiredInfo.size > maxBytes) {
        throw new Error(`workspace scellé : métadonnée worktree non fiable (${required})`);
      }
    }
    const backlink = readFileSync(join(gitDir, "gitdir"), "utf8");
    if (!/^\/[^\r\n]+\r?\n?$/.test(backlink) || resolve(backlink.trim()) !== marker) {
      throw new Error("workspace scellé : backlink git-dir vers un autre worktree");
    }
    const managedRoots = [
      ...(managedRootHint ? [resolve(managedRootHint)] : []),
      resolve(process.cwd(), "data", "sandboxes"),
      resolve(process.env.BOBY_WORKTREE_DIR?.trim() || "/var/lib/boby/worktrees"),
    ].flatMap((root) => {
      try { return [realpathSync(root)]; } catch { return []; }
    });
    const managedRoot = managedRoots.find((root) => isWithin(canonical, root));
    if (!managedRoot) {
      throw new Error("workspace scellé : linked worktree hors racine Boby gérée");
    }
    const managedMarkers = scanManagedWorktreeMarkers(managedRoot);
    const aliases = managedMarkers
      .filter((managedMarker) => managedMarker.gitDir === gitDir)
      .map((managedMarker) => managedMarker.worktreePath);
    if (aliases.length !== 1 || aliases[0] !== canonical) {
      throw new Error("workspace scellé : git-dir partagé ou aliasé entre worktrees");
    }
    // L'unicité du git-dir n'est pas suffisante : deux git-dirs distincts
    // peuvent résoudre leur HEAD vers la même branche. Un commit dans le
    // worktree approuvé avancerait alors silencieusement le HEAD de l'autre
    // tâche. Cette preuve doit vivre dans la frontière commune afin d'être
    // rejouée juste avant freeze/commit, pas seulement lors de la création.
    const selectedHeadRef = resolvedWorktreeHeadRef(canonical);
    if (selectedHeadRef !== null) {
      // Le registre global inclut le worktree principal et les worktrees liés
      // hors de la racine Boby. Les marqueurs gérés incluent en plus les
      // aliases forgés/non enregistrés. Comparer sans casse est nécessaire
      // sur APFS/HFS+ : deux graphies de ref peuvent viser le même inode.
      const candidatePaths = new Set([
        ...registeredNonBareWorktreePaths(canonical),
        ...managedMarkers.map((managedMarker) => managedMarker.worktreePath),
      ]);
      const selectedKey = selectedHeadRef.toLowerCase();
      const branchUsers = [...candidatePaths].filter((candidatePath) =>
        resolvedWorktreeHeadRef(candidatePath)?.toLowerCase() === selectedKey);
      if (branchUsers.length !== 1 || branchUsers[0] !== canonical) {
        throw new Error("workspace scellé : branche worktree partagée entre worktrees");
      }
    }
    markerProof = `file:${createHash("sha256").update(pointer).digest("hex")}`;
  }
  return createHash("sha256")
    .update([canonical, gitDir, commonDir, markerProof].join("\0"))
    .digest("hex");
}

/**
 * Frontière publique utilisée avant toute mutation Git hôte post-cage
 * (freeze/commit/deploy). Elle revalide la configuration et toutes les
 * métadonnées qui pourraient rediriger une écriture trusted.
 */
export function assertTrustedHostGitMutationBoundary(
  worktreePath: string,
  managedRootHint?: string,
): string {
  const canonical = realpathSync(resolve(worktreePath));
  assertSafeLocalGitConfig(canonical);
  return captureGitIdentity(canonical, managedRootHint);
}

/**
 * Valide toute la racine gérée avant une mutation qui peut créer ou retirer
 * un git-dir. Un pointeur `.git` vers une cible future/dangling doit être
 * refusé AVANT `git worktree add`, et chaque marqueur existant doit encore
 * prouver son identité complète et l'unicité de son git-dir.
 */
export function assertManagedWorktreeRootIntegrity(managedRootPath: string): void {
  const rawRoot = resolve(managedRootPath);
  const info = lstatSync(rawRoot);
  if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(rawRoot) !== rawRoot) {
    throw new Error("workspace scellé : racine de worktrees non fiable");
  }
  const markers = scanManagedWorktreeMarkers(rawRoot);
  const seenGitDirs = new Set<string>();
  for (const marker of markers) {
    if (seenGitDirs.has(marker.gitDir)) {
      throw new Error("workspace scellé : git-dir partagé ou aliasé entre worktrees");
    }
    seenGitDirs.add(marker.gitDir);
    assertSafeLocalGitConfig(marker.worktreePath);
    captureGitIdentity(marker.worktreePath, rawRoot);
  }
}

interface HeadTreeEntry {
  mode: "100644" | "100755" | "120000";
  oid: string;
  size: number;
  path: string;
}

function sealedTreeNodeCount(paths: readonly string[]): number {
  const directories = new Set<string>([""]);
  for (const path of paths) {
    const segments = path.split(/[\\/]+/);
    for (let index = 1; index < segments.length; index += 1) {
      directories.add(segments.slice(0, index).join("/"));
    }
  }
  return paths.length + directories.size;
}

export function assertSealedTreeNodeBudget(paths: readonly string[]): void {
  if (sealedTreeNodeCount(paths) > SEALED_TREE_NODE_LIMIT) {
    throw new Error(
      `workspace scellé : arbre dépasse ${SEALED_TREE_NODE_LIMIT} fichiers et répertoires`,
    );
  }
}

function readAndValidateHeadTree(worktreePath: string, treeish: string): HeadTreeEntry[] {
  if (!/^[0-9a-f]{40,64}$/.test(treeish)) {
    throw new Error("workspace scellé : SHA arbre source invalide");
  }
  const raw = runGit(worktreePath, ["ls-tree", "-r", "-z", "--long", treeish]);
  const decoded = raw.toString("utf8");
  if (!Buffer.from(decoded, "utf8").equals(raw)) {
    throw new Error("workspace scellé : nom Git non UTF-8 non supporté");
  }
  const entries: HeadTreeEntry[] = [];
  let total = 0;
  for (const record of decoded.split("\0").filter(Boolean)) {
    const tab = record.indexOf("\t");
    const header = tab < 0 ? [] : record.slice(0, tab).trim().split(/\s+/);
    const path = tab < 0 ? "" : record.slice(tab + 1);
    if (header.length !== 4 || header[1] !== "blob" ||
        !/^(?:100644|100755|120000)$/.test(header[0]) ||
        !/^[0-9a-f]{40,64}$/.test(header[2]) ||
        !/^\d+$/.test(header[3]) || !path) {
      throw new Error("workspace scellé : arbre HEAD contient une entrée non supportée");
    }
    if (/[\u0000-\u001f\u007f]/u.test(path) || path.startsWith("/") ||
        path.split(/[\\/]+/).some((part) =>
          part === ".." || part.toLowerCase() === ".git")) {
      throw new Error("workspace scellé : chemin source interdit");
    }
    const size = Number(header[3]);
    if (!Number.isSafeInteger(size) || size < 0 || size > SOURCE_FILE_LIMIT_BYTES) {
      throw new Error("workspace scellé : fichier source individuel trop volumineux");
    }
    const entry: HeadTreeEntry = {
      mode: header[0] as HeadTreeEntry["mode"],
      oid: header[2]!,
      size,
      path,
    };
    if (entry.mode === "120000") {
      const targetRaw = readVerifiedGitBlob(worktreePath, entry.oid, entry.size);
      const target = targetRaw.toString("utf8");
      if (!Buffer.from(target, "utf8").equals(targetRaw) || target.startsWith("/") ||
          /[\u0000-\u001f\u007f]/u.test(target)) {
        throw new Error("workspace scellé : cible symlink source invalide");
      }
      const canonical = realpathSync(resolve(worktreePath));
      const resolvedTarget = resolve(canonical, dirname(entry.path), target);
      if (!isWithin(resolvedTarget, canonical)) {
        throw new Error("workspace scellé : symlink source hors worktree");
      }
    }
    entries.push(entry);
    total += size;
  }
  if (entries.length > SOURCE_ENTRY_LIMIT) {
    throw new Error(`workspace scellé : source dépasse ${SOURCE_ENTRY_LIMIT} entrées`);
  }
  assertSealedTreeNodeBudget(entries.map((entry) => entry.path));
  if (total > SOURCE_LIMIT_BYTES) {
    throw new Error("workspace scellé : source suivie dépasse 96 Mio");
  }
  return entries;
}

function gitBlobOid(bytes: Buffer, objectFormat: "sha1" | "sha256"): string {
  return createHash(objectFormat)
    .update(`blob ${bytes.length}\0`, "utf8")
    .update(bytes)
    .digest("hex");
}

function gitObjectFormat(worktreePath: string): "sha1" | "sha256" {
  const value = runGit(worktreePath, ["rev-parse", "--show-object-format"])
    .toString("utf8").trim();
  if (value !== "sha1" && value !== "sha256") {
    throw new Error("workspace scellé : format d'objet Git non supporté");
  }
  return value;
}

function readVerifiedGitBlob(
  worktreePath: string,
  oid: string,
  expectedSize: number,
  extraEnv?: Record<string, string>,
): Buffer {
  if (extraEnv === undefined) extraEnv = {};
  let objectFormat: "sha1" | "sha256" | null = null;
  if (oid.length === 40) objectFormat = "sha1";
  if (oid.length === 64) objectFormat = "sha256";
  if (!objectFormat || !/^[0-9a-f]+$/.test(oid) || !Number.isSafeInteger(expectedSize) || expectedSize < 0) {
    throw new Error("workspace scellé : identité blob Git invalide");
  }
  const bytes = runGit(worktreePath, ["cat-file", "blob", oid], undefined, extraEnv);
  if (bytes.length !== expectedSize || gitBlobOid(bytes, objectFormat) !== oid) {
    throw new Error("workspace scellé : contenu blob Git différent de son OID");
  }
  return bytes;
}

function assertTrackedWorktreeMatchesHead(
  worktreePath: string,
  entries: readonly HeadTreeEntry[],
): void {
  const objectFormat = gitObjectFormat(worktreePath);
  const canonical = realpathSync(resolve(worktreePath));
  for (const entry of entries) {
    const absolute = resolve(canonical, entry.path);
    if (!isWithin(absolute, canonical)) throw new Error("workspace scellé : source hors worktree");
    const info = lstatSync(absolute);
    let bytes: Buffer;
    if (entry.mode === "120000") {
      if (!info.isSymbolicLink()) throw new Error("workspace scellé : symlink HEAD différent du worktree");
      bytes = readlinkSync(absolute, { encoding: "buffer" });
    } else {
      if (info.isSymbolicLink() || !info.isFile() || info.size !== entry.size) {
        throw new Error("workspace scellé : fichier HEAD différent du worktree");
      }
      const executable = (info.mode & 0o111) !== 0;
      if (executable !== (entry.mode === "100755")) {
        throw new Error("workspace scellé : mode exécutable différent de HEAD");
      }
      bytes = readFileSync(absolute);
    }
    if (bytes.length !== entry.size || gitBlobOid(bytes, objectFormat) !== entry.oid) {
      throw new Error("workspace scellé : contenu suivi différent de HEAD");
    }
  }
}

function assertCleanBase(
  worktreePath: string,
  expectedSha?: string,
  expectedIdentity?: string,
): { head: string; identity: string } {
  assertSafeLocalGitConfig(worktreePath);
  const top = realpathSync(runGit(worktreePath, ["rev-parse", "--show-toplevel"]).toString("utf8").trim());
  const canonical = realpathSync(resolve(worktreePath));
  if (top !== canonical) throw new Error("workspace scellé : top-level Git incohérent");
  const identity = captureGitIdentity(canonical);
  if (expectedIdentity && identity !== expectedIdentity) {
    throw new Error("workspace scellé : identité Git modifiée depuis le lancement");
  }
  const head = runGit(worktreePath, ["rev-parse", "HEAD"]).toString("utf8").trim();
  if (!/^[0-9a-f]{40,64}$/.test(head) || (expectedSha && head !== expectedSha)) {
    throw new Error("workspace scellé : HEAD différent de la base attendue");
  }
  // `rev-parse`, `ls-tree` et même `cat-file` ne constituent pas une preuve
  // d'identité si un fichier objet a été placé sous le mauvais nom. fsck
  // re-hashe le commit, les trees et blobs atteignables avant que la moindre
  // source soit remise à la cage.
  runGit(worktreePath, ["fsck", "--strict", "--full", "--no-dangling", "--no-reflogs", head]);
  const replaceRef = runGit(worktreePath, [
    "for-each-ref", "--format=%(refname)", "refs/replace/",
  ]).toString("utf8").trim();
  if (replaceRef) throw new Error("workspace scellé : refs/replace interdites");
  assertNoCheckoutTransforms(worktreePath);
  const headTree = readAndValidateHeadTree(worktreePath, head);
  assertTrackedWorktreeMatchesHead(worktreePath, headTree);
  const indexFlags = decodeUtf8Strict(
    runGit(worktreePath, ["ls-files", "-v", "-z"]),
    "drapeaux index Git",
  ).split("\0").filter(Boolean);
  const exceptional = indexFlags.find((entry) => !entry.startsWith("H "));
  if (exceptional) {
    throw new Error("workspace scellé : assume-unchanged/skip-worktree interdits");
  }
  if (runGit(worktreePath, ["status", "--porcelain=v1"]).toString("utf8").trim()) {
    throw new Error("workspace scellé : worktree hôte non propre avant import");
  }
  return { head, identity };
}

function isRecoverableSandboxWorktree(worktreePath: string): boolean {
  const canonical = realpathSync(resolve(worktreePath));
  const roots = [
    resolve(process.cwd(), "data", "sandboxes"),
    resolve(process.env.BOBY_WORKTREE_DIR?.trim() || "/var/lib/boby/worktrees"),
  ];
  return roots.some((root) => {
    try { return isWithin(canonical, realpathSync(root)); } catch { return false; }
  });
}

function parseRecoveryMarker(activeDir: string, expectedRunId: string): SealedRecoveryMarkerV1 {
  const path = join(activeDir, RECOVERY_MARKER);
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 2 || info.size > 4096 ||
      (info.mode & 0o077) !== 0 ||
      (typeof process.getuid === "function" && info.uid !== process.getuid())) {
    throw new Error("workspace scellé : marqueur de récupération non fiable");
  }
  let value: unknown;
  try { value = JSON.parse(readFileSync(path, "utf8")); } catch {
    throw new Error("workspace scellé : marqueur de récupération JSON invalide");
  }
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  if (record.version !== 1 || record.run_id !== expectedRunId ||
      typeof record.worktree_path !== "string" || !record.worktree_path.startsWith("/") ||
      typeof record.base_sha !== "string" || !/^[a-f0-9]{40,64}$/.test(record.base_sha) ||
      typeof record.git_identity !== "string" || !/^[a-f0-9]{64}$/.test(record.git_identity)) {
    throw new Error("workspace scellé : identité de récupération invalide");
  }
  return record as unknown as SealedRecoveryMarkerV1;
}

function pathExistsInTree(worktreePath: string, baseSha: string, path: string): boolean {
  return runGit(worktreePath, ["ls-tree", "-z", baseSha, "--", path]).length > 0;
}

function rollbackSealedWorkspacePaths(
  worktreePath: string,
  baseSha: string,
  gitIdentity: string,
  paths: readonly string[],
): void {
  const canonical = realpathSync(resolve(worktreePath));
  if (captureGitIdentity(canonical) !== gitIdentity) {
    throw new Error("workspace scellé : identité Git modifiée avant rollback");
  }
  const head = runGit(canonical, ["rev-parse", "HEAD"]).toString("utf8").trim();
  if (head !== baseSha) throw new Error("workspace scellé : HEAD modifié avant rollback");
  const additions = paths.filter((path) => !pathExistsInTree(canonical, baseSha, path));
  runGit(canonical, ["reset", "--hard", baseSha]);
  for (const path of additions) {
    const absolute = resolve(canonical, path);
    if (!isWithin(absolute, canonical) || absolute === canonical) {
      throw new Error("workspace scellé : chemin rollback hors worktree");
    }
    if (existsSync(absolute)) {
      const parent = realpathSync(dirname(absolute));
      if (!isWithin(parent, canonical)) throw new Error("workspace scellé : parent rollback hors worktree");
      const info = lstatSync(absolute);
      if (!info.isFile() || info.isSymbolicLink()) {
        throw new Error("workspace scellé : ajout rollback non régulier");
      }
      rmSync(absolute, { force: true });
    }
  }
  assertCleanBase(canonical, baseSha, gitIdentity);
}

/**
 * Récupération boot d'un courier interrompu. Elle n'est autorisée que dans les
 * racines de worktrees isolés Boby ; le dépôt principal n'est jamais reset.
 */
export function recoverOrphanedSealedWorkspaceRoot(configuredRoot: string, expectedRunId: string): void {
  if (!/^[a-f0-9]{32}$/.test(expectedRunId)) throw new Error("workspace scellé : runId recovery invalide");
  const root = resolve(configuredRoot);
  const activeDir = join(root, "active");
  if (!existsSync(activeDir)) return;
  const activeInfo = lstatSync(activeDir);
  if (!activeInfo.isDirectory() || activeInfo.isSymbolicLink() || realpathSync(root) !== root) {
    throw new Error("workspace scellé : courier recovery non fiable");
  }
  const marker = parseRecoveryMarker(activeDir, expectedRunId);
  const canonicalWorktree = realpathSync(resolve(marker.worktree_path));
  if (canonicalWorktree !== marker.worktree_path || !isRecoverableSandboxWorktree(canonicalWorktree)) {
    throw new Error("workspace scellé : worktree recovery hors racines isolées");
  }
  const patchPath = join(activeDir, "patch");
  const status = runGit(canonicalWorktree, ["status", "--porcelain=v1"]).toString("utf8").trim();
  let paths: string[] = [];
  if (existsSync(patchPath) && lstatSync(patchPath).isFile() && statSync(patchPath).size > 0) {
    const patch = readFileSync(patchPath);
    if (patch.length > PATCH_LIMIT_BYTES) throw new Error("workspace scellé : patch recovery trop grand");
    paths = patchPaths(patch, canonicalWorktree);
  } else if (status) {
    throw new Error("workspace scellé : mutation sans patch récupérable");
  }
  rollbackSealedWorkspacePaths(
    canonicalWorktree,
    marker.base_sha,
    marker.git_identity,
    paths,
  );
  rmSync(activeDir, { recursive: true, force: true });
  if (existsSync(activeDir)) throw new Error("workspace scellé : suppression recovery non prouvée");
}

function createCourier(path: string): void {
  const fd = openSync(path, "wx", 0o600);
  closeSync(fd);
  chmodSync(path, 0o600);
}

function tarField(target: Buffer, offset: number, length: number, value: Buffer | string): void {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8");
  if (bytes.length > length) throw new Error("workspace scellé : champ tar trop long");
  bytes.copy(target, offset);
}

function tarOctal(value: number, width: number): string {
  const encoded = value.toString(8);
  if (encoded.length > width - 1) throw new Error("workspace scellé : valeur tar trop grande");
  return encoded.padStart(width - 1, "0") + "\0";
}

function splitUstarPath(path: string): { name: string; prefix: string } | null {
  if (Buffer.byteLength(path, "utf8") <= 100) return { name: path, prefix: "" };
  for (let index = path.length - 1; index > 0; index -= 1) {
    if (path[index] !== "/") continue;
    const prefix = path.slice(0, index);
    const name = path.slice(index + 1);
    if (name && Buffer.byteLength(name, "utf8") <= 100 && Buffer.byteLength(prefix, "utf8") <= 155) {
      return { name, prefix };
    }
  }
  return null;
}

function paxRecord(key: "path" | "linkpath", value: string): Buffer {
  const body = `${key}=${value}\n`;
  let length = Buffer.byteLength(body, "utf8") + 2;
  for (;;) {
    const record = `${length} ${body}`;
    const actual = Buffer.byteLength(record, "utf8");
    if (actual === length) return Buffer.from(record, "utf8");
    length = actual;
  }
}

interface SealedArchiveProjectionEntry {
  path: string;
  mode: "100644" | "100755" | "120000";
  size: number;
  linkname?: string;
}

function paddedTarBytes(size: number): number {
  return Math.ceil(size / 512) * 512;
}

/** Exact byte count produced by the custom USTAR/PAX writer below. */
export function projectedSealedArchiveBytes(
  entries: readonly SealedArchiveProjectionEntry[],
): number {
  let total = 1024; // two terminating zero blocks
  for (const entry of entries) {
    const split = splitUstarPath(entry.path);
    let linkname = entry.linkname;
    if (linkname === undefined || linkname === null) linkname = "";
    const pax = [
      ...(!split ? [paxRecord("path", entry.path)] : []),
      ...(entry.mode === "120000" && Buffer.byteLength(linkname, "utf8") > 100
        ? [paxRecord("linkpath", linkname)]
        : []),
    ];
    total += 512; // entry header
    if (pax.length > 0) total += 512 + paddedTarBytes(Buffer.concat(pax).length);
    if (entry.mode !== "120000") total += paddedTarBytes(entry.size);
    if (!Number.isSafeInteger(total)) {
      throw new Error("workspace scellé : projection archive source invalide");
    }
  }
  return total;
}

function tarHeader(input: {
  name: string;
  prefix?: string;
  mode: number;
  size: number;
  type: "0" | "2" | "x";
  linkname?: string;
}): Buffer {
  const header = Buffer.alloc(512);
  tarField(header, 0, 100, input.name);
  tarField(header, 100, 8, tarOctal(input.mode, 8));
  tarField(header, 108, 8, tarOctal(0, 8));
  tarField(header, 116, 8, tarOctal(0, 8));
  tarField(header, 124, 12, tarOctal(input.size, 12));
  tarField(header, 136, 12, tarOctal(0, 12));
  header.fill(0x20, 148, 156);
  tarField(header, 156, 1, input.type);
  tarField(header, 157, 100, input.linkname ?? "");
  tarField(header, 257, 6, Buffer.from([0x75, 0x73, 0x74, 0x61, 0x72, 0]));
  tarField(header, 263, 2, "00");
  tarField(header, 345, 155, input.prefix ?? "");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  tarField(header, 148, 8, `${checksum.toString(8).padStart(6, "0")}\0 `);
  return header;
}

export function runBoundedSourceArchive(
  cwd: string,
  archivePath: string,
  baseSha: string,
  limitBytes?: number,
): void {
  if (limitBytes === undefined) limitBytes = SOURCE_ARCHIVE_LIMIT_BYTES;
  if (!Number.isSafeInteger(limitBytes) || limitBytes < 1 || limitBytes > SOURCE_ARCHIVE_LIMIT_BYTES) {
    throw new Error("workspace scellé : plafond archive source invalide");
  }
  const entries = readAndValidateHeadTree(cwd, baseSha);
  const fd = openSync(archivePath, "w", 0o600);
  let written = 0;
  const append = (chunk: Buffer): void => {
    if (written + chunk.length > limitBytes) {
      throw new Error("workspace scellé : archive source dépasserait le plafond durable");
    }
    let offset = 0;
    while (offset < chunk.length) offset += writeSync(fd, chunk, offset, chunk.length - offset);
    written += chunk.length;
  };
  const appendPadded = (chunk: Buffer): void => {
    append(chunk);
    const remainder = chunk.length % 512;
    if (remainder) append(Buffer.alloc(512 - remainder));
  };
  try {
    for (const entry of entries) {
      const split = splitUstarPath(entry.path);
      const linkRaw = entry.mode === "120000"
        ? readVerifiedGitBlob(cwd, entry.oid, entry.size)
        : null;
      const linkname = linkRaw?.toString("utf8") ?? "";
      const pax = [
        ...(!split ? [paxRecord("path", entry.path)] : []),
        ...(linkRaw && Buffer.byteLength(linkname, "utf8") > 100 ? [paxRecord("linkpath", linkname)] : []),
      ];
      if (pax.length > 0) {
        const payload = Buffer.concat(pax);
        append(tarHeader({ name: "PaxHeaders/boby", mode: 0o600, size: payload.length, type: "x" }));
        appendPadded(payload);
      }
      const data = entry.mode === "120000"
        ? Buffer.alloc(0)
        : readVerifiedGitBlob(cwd, entry.oid, entry.size);
      if (data.length !== (entry.mode === "120000" ? 0 : entry.size)) {
        throw new Error("workspace scellé : taille blob source incohérente");
      }
      append(tarHeader({
        name: split?.name ?? "boby-entry",
        prefix: split?.prefix ?? "",
        mode: entry.mode === "100755" ? 0o755 : entry.mode === "120000" ? 0o777 : 0o644,
        size: data.length,
        type: entry.mode === "120000" ? "2" : "0",
        // Some tar readers (notably libarchive/bsdtar) do not apply a PAX
        // linkpath override when the underlying ustar linkname is empty.  The
        // placeholder is never observable when PAX is honoured, but keeps the
        // entry unambiguously a symlink for those readers.
        linkname: linkRaw
          ? Buffer.byteLength(linkname, "utf8") <= 100
            ? linkname
            : "boby-link"
          : "",
      }));
      if (data.length > 0) appendPadded(data);
    }
    append(Buffer.alloc(1024));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function createTrackedSourceArchive(worktreePath: string, archivePath: string, baseSha: string): string {
  const canonical = realpathSync(resolve(worktreePath));
  runBoundedSourceArchive(canonical, archivePath, baseSha);
  const archiveInfo = lstatSync(archivePath);
  if (!archiveInfo.isFile() || archiveInfo.isSymbolicLink() ||
      archiveInfo.size < 1 || archiveInfo.size > SOURCE_ARCHIVE_LIMIT_BYTES) {
    throw new Error("workspace scellé : archive source invalide ou trop volumineuse");
  }
  chmodSync(archivePath, 0o600);
  return createHash("sha256").update(readFileSync(archivePath)).digest("hex");
}

export function prepareSealedWorkspace(
  worktreePath: string,
  configuredRoot: string,
  runId?: string,
): SealedWorkspaceArtifact {
  const canonicalRoot = assertDedicatedRuntimeRoot(configuredRoot, worktreePath, configuredRoot);
  mkdirSync(canonicalRoot, { recursive: true, mode: 0o700 });
  const rootInfo = lstatSync(canonicalRoot);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || realpathSync(canonicalRoot) !== canonicalRoot) {
    throw new Error("workspace scellé : racine artefacts non canonique");
  }
  chmodSync(canonicalRoot, 0o700);
  const rootStat = statSync(canonicalRoot);
  if ((rootStat.mode & 0o077) !== 0 ||
      (typeof process.getuid === "function" && rootStat.uid !== process.getuid())) {
    throw new Error("workspace scellé : permissions racine artefacts non privées");
  }
  const base = assertCleanBase(worktreePath);
  // Verrou atomique + plafond durable : un seul writer peut produire une
  // archive. Un crash laisse au plus 112 Mio et bloque tout nouveau writer
  // jusqu'à réconciliation, au lieu d'accumuler des résidus sur l'ext4 hôte.
  const dir = join(canonicalRoot, "active");
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch {
    throw new Error("workspace scellé : un writer ou résidu non réconcilié existe déjà");
  }
  const patchPath = join(dir, "patch");
  const manifestPath = join(dir, "manifest.json");
  const sourceArchivePath = join(dir, "source.tar");
  try {
    if (runId !== undefined) {
      if (!/^[a-f0-9]{32}$/.test(runId)) throw new Error("workspace scellé : runId invalide");
      const marker = join(dir, ".boby-run-id");
      const markerFd = openSync(marker, "wx", 0o600);
      try {
        writeFileSync(markerFd, `${runId}\n`, "utf8");
        fsyncSync(markerFd);
      } finally {
        closeSync(markerFd);
      }
      const recoveryPath = join(dir, RECOVERY_MARKER);
      const recoveryFd = openSync(recoveryPath, "wx", 0o600);
      const recovery: SealedRecoveryMarkerV1 = {
        version: 1,
        run_id: runId,
        worktree_path: realpathSync(resolve(worktreePath)),
        base_sha: base.head,
        git_identity: base.identity,
      };
      try {
        writeFileSync(recoveryFd, `${JSON.stringify(recovery)}\n`, "utf8");
        fsyncSync(recoveryFd);
      } finally {
        closeSync(recoveryFd);
      }
      const dirFd = openSync(dir, "r");
      try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
    }
    createCourier(patchPath);
    createCourier(manifestPath);
    createCourier(sourceArchivePath);
    const sourceArchiveSha256 = createTrackedSourceArchive(worktreePath, sourceArchivePath, base.head);
    return {
      dir,
      patchPath,
      manifestPath,
      sourceArchivePath,
      sourceArchiveSha256,
      baseSha: base.head,
      gitIdentity: base.identity,
      cleanup() {
        rmSync(dir, { recursive: true, force: true });
        if (existsSync(dir)) throw new Error("workspace scellé : nettoyage artefacts non prouvé");
      },
    };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

interface SealedManifest {
  base_sha: string;
  patch_sha256: string;
  patch_bytes: number;
  agent_exit: number;
  result_entries: number;
  result_bytes: number;
}

function parseManifest(artifact: SealedWorkspaceArtifact): SealedManifest {
  const info = lstatSync(artifact.manifestPath);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 2 || info.size > MANIFEST_LIMIT_BYTES) {
    throw new Error("workspace scellé : manifeste absent ou invalide");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(artifact.manifestPath, "utf8"));
  } catch {
    throw new Error("workspace scellé : manifeste JSON invalide");
  }
  const value = parsed as Record<string, unknown>;
  if (value.version !== 2 || value.base_sha !== artifact.baseSha ||
      typeof value.patch_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(value.patch_sha256) ||
      !Number.isInteger(value.patch_bytes) || Number(value.patch_bytes) < 0 || Number(value.patch_bytes) > PATCH_LIMIT_BYTES ||
      !Number.isInteger(value.agent_exit) || Number(value.agent_exit) < 0 || Number(value.agent_exit) > 255 ||
      !Number.isInteger(value.result_entries) || Number(value.result_entries) < 0 ||
      Number(value.result_entries) > RESULT_ENTRY_LIMIT ||
      !Number.isInteger(value.result_bytes) || Number(value.result_bytes) < 0 ||
      Number(value.result_bytes) > RESULT_TREE_LIMIT_BYTES) {
    throw new Error("workspace scellé : contrat du manifeste invalide");
  }
  return value as unknown as SealedManifest;
}

function decodeUtf8Strict(raw: Buffer, context: string): string {
  const decoded = raw.toString("utf8");
  if (!Buffer.from(decoded, "utf8").equals(raw)) {
    throw new Error(`workspace scellé : ${context} contient un chemin non UTF-8`);
  }
  return decoded;
}

function patchPaths(patch: Buffer, worktreePath: string): string[] {
  const output = runGit(worktreePath, ["apply", "--numstat", "-z", "--binary", "-"], patch);
  const parts = decodeUtf8Strict(output, "numstat patch").split("\0").filter(Boolean);
  const paths: string[] = [];
  for (const part of parts) {
    const fields = part.split("\t");
    const candidate = fields.length >= 3 ? fields.slice(2).join("\t") : part;
    if (!candidate) continue;
    if (/[\u0000-\u001f\u007f]/u.test(candidate) || candidate.startsWith("/") ||
        candidate.split(/[\\/]+/).some((segment) =>
          segment === ".." || segment.toLowerCase() === ".git")) {
      throw new Error("workspace scellé : chemin patch interdit");
    }
    paths.push(candidate);
  }
  return paths;
}

function assertNoTrackedLinkMutation(worktreePath: string, paths: readonly string[]): void {
  const raw = runGit(worktreePath, ["ls-files", "-s", "-z"]);
  const records = decodeUtf8Strict(raw, "index Git").split("\0").filter(Boolean);
  const modes = new Map<string, string>();
  for (const entry of records) {
    const tab = entry.indexOf("\t");
    if (tab < 0) throw new Error("workspace scellé : index Git illisible");
    const header = entry.slice(0, tab).split(" ");
    if (header.length < 3 || !/^[0-7]{6}$/.test(header[0]!)) {
      throw new Error("workspace scellé : mode index Git invalide");
    }
    modes.set(entry.slice(tab + 1), header[0]!);
  }
  const linked = paths.find((path) => modes.get(path) === "120000" || modes.get(path) === "160000");
  if (linked) throw new Error(`workspace scellé : modification symlink/gitlink interdite (${linked})`);
}

function assertBinaryPatchBounds(patchText: string): void {
  let awaitingForwardHeader = false;
  let declaredResultBytes = 0;
  for (const line of patchText.split("\n")) {
    if (line === "GIT binary patch") {
      if (awaitingForwardHeader) {
        throw new Error("workspace scellé : patch binaire Git malformé");
      }
      awaitingForwardHeader = true;
      continue;
    }
    if (!awaitingForwardHeader) continue;
    const match = /^(literal|delta) (\d+)$/.exec(line);
    if (!match) {
      if (line.length === 0) continue;
      throw new Error("workspace scellé : en-tête de patch binaire Git invalide");
    }
    if (match[1] === "delta") {
      throw new Error("workspace scellé : delta binaire Git non supporté dans le courier v2");
    }
    const size = Number(match[2]);
    if (!Number.isSafeInteger(size) || size < 0 || size > RESULT_FILE_LIMIT_BYTES) {
      throw new Error("workspace scellé : résultat binaire déclaré trop volumineux");
    }
    declaredResultBytes += size;
    if (declaredResultBytes > RESULT_TREE_LIMIT_BYTES) {
      throw new Error("workspace scellé : résultats binaires déclarés dépassent 96 Mio");
    }
    awaitingForwardHeader = false;
  }
  if (awaitingForwardHeader) throw new Error("workspace scellé : patch binaire Git incomplet");
}

interface ValidatedTreeEntry {
  mode: "100644" | "100755" | "120000";
  oid: string;
  path: string;
  size: number;
}

function validatePatchedTree(
  artifact: SealedWorkspaceArtifact,
  worktreePath: string,
  patch: Buffer,
  touchedPaths: readonly string[],
  manifest: SealedManifest,
): ValidatedTreeEntry[] {
  const validationDir = join(artifact.dir, "validation");
  const tempIndex = join(validationDir, "index");
  const tempObjects = join(validationDir, "objects");
  mkdirSync(tempObjects, { recursive: true, mode: 0o700 });
  const actualIndexRaw = runGit(worktreePath, ["rev-parse", "--git-path", "index"])
    .toString("utf8").trim();
  const commonObjectsRaw = runGit(worktreePath, ["rev-parse", "--git-path", "objects"])
    .toString("utf8").trim();
  const actualIndex = resolve(worktreePath, actualIndexRaw);
  const commonObjects = realpathSync(resolve(worktreePath, commonObjectsRaw));
  if ([tempIndex, tempObjects, commonObjects].some((value) => value.includes(":"))) {
    throw new Error("workspace scellé : chemin Git incompatible avec la quarantaine objets");
  }
  copyFileSync(actualIndex, tempIndex);
  const quarantineEnv = {
    GIT_INDEX_FILE: tempIndex,
    GIT_OBJECT_DIRECTORY: tempObjects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: commonObjects,
  };
  try {
    runGit(
      worktreePath,
      ["apply", "--cached", "--binary", "--whitespace=nowarn", "-"],
      patch,
      quarantineEnv,
      QUARANTINE_OBJECT_FILE_LIMIT_BYTES,
    );
    const entriesRaw = runGit(worktreePath, ["ls-files", "-s", "-z"], undefined, quarantineEnv);
    const entries = decodeUtf8Strict(entriesRaw, "index résultat").split("\0").filter(Boolean);
    if (entries.length > RESULT_ENTRY_LIMIT) {
      throw new Error("workspace scellé : résultat dépasse 12000 entrées");
    }
    const touched = new Set(touchedPaths);
    const parsed: Array<{ mode: ValidatedTreeEntry["mode"]; oid: string; path: string }> = [];
    for (const entry of entries) {
      const tab = entry.indexOf("\t");
      const header = tab < 0 ? [] : entry.slice(0, tab).split(" ");
      if (tab < 0 || header.length !== 3 || header[2] !== "0" ||
          !/^(?:100644|100755|120000)$/.test(header[0]!) || !/^[0-9a-f]{40,64}$/.test(header[1]!)) {
        throw new Error("workspace scellé : index résultant invalide");
      }
      const path = entry.slice(tab + 1);
      if (touched.has(path) && header[0] === "120000") {
        throw new Error(`workspace scellé : résultat symlink interdit (${path})`);
      }
      parsed.push({ mode: header[0]! as ValidatedTreeEntry["mode"], oid: header[1]!, path });
    }
    assertSealedTreeNodeBudget(parsed.map((entry) => entry.path));
    const uniqueOids = [...new Set(parsed.map((entry) => entry.oid))];
    const batch = runGit(
      worktreePath,
      ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
      Buffer.from(uniqueOids.join("\n") + "\n"),
      quarantineEnv,
    ).toString("utf8").trim().split("\n").filter(Boolean);
    const sizes = new Map<string, number>();
    for (const line of batch) {
      const [oid, type, rawSize, ...extra] = line.split(" ");
      const size = Number(rawSize);
      if (extra.length || !oid || type !== "blob" || !Number.isSafeInteger(size) || size < 0 ||
          size > RESULT_FILE_LIMIT_BYTES) {
        throw new Error("workspace scellé : blob résultat invalide ou trop volumineux");
      }
      sizes.set(oid, size);
    }
    for (const oid of uniqueOids) {
      const size = sizes.get(oid);
      if (size === undefined) throw new Error("workspace scellé : taille blob résultat absente");
      // `cat-file` peut suivre un objet loose falsifié placé sous le nom d'un
      // autre OID. Recalculer l'OID des octets est la preuve, type/taille seuls
      // ne le sont pas.
      readVerifiedGitBlob(worktreePath, oid, size, quarantineEnv);
    }
    let total = 0;
    const archiveProjection: SealedArchiveProjectionEntry[] = [];
    for (const entry of parsed) {
      const size = sizes.get(entry.oid);
      if (size === undefined) throw new Error("workspace scellé : taille blob résultat absente");
      total += size;
      if (total > RESULT_TREE_LIMIT_BYTES) {
        throw new Error("workspace scellé : résultat logique dépasse 96 Mio");
      }
      let linkname: string | undefined;
      if (entry.mode === "120000") {
        const rawTarget = runGit(worktreePath, ["cat-file", "blob", entry.oid], undefined, quarantineEnv);
        linkname = decodeUtf8Strict(rawTarget, "cible symlink résultat");
      }
      archiveProjection.push({
        path: entry.path,
        mode: entry.mode as SealedArchiveProjectionEntry["mode"],
        size,
        linkname,
      });
    }
    if (projectedSealedArchiveBytes(archiveProjection) > SOURCE_ARCHIVE_LIMIT_BYTES) {
      throw new Error("workspace scellé : résultat non ré-archivable sous le plafond de 112 Mio");
    }
    const resultPaths = parsed.map((entry) => entry.path);
    assertNoCheckoutTransforms(worktreePath, resultPaths);
    assertNoCheckoutTransforms(worktreePath, resultPaths, quarantineEnv);
    if (parsed.length !== manifest.result_entries || total !== manifest.result_bytes) {
      throw new Error("workspace scellé : métriques du résultat différentes du manifeste trusted");
    }
    return parsed.map((entry) => ({
      ...entry,
      size: sizes.get(entry.oid)!,
    }));
  } finally {
    rmSync(validationDir, { recursive: true, force: true });
  }
}

function lstatOrNull(path: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function assertAppliedWorktreeMatchesValidatedTree(
  worktreePath: string,
  baseSha: string,
  gitIdentity: string,
  indexPath: string,
  indexSha256: string,
  entries: readonly ValidatedTreeEntry[],
): void {
  const canonical = realpathSync(resolve(worktreePath));
  if (captureGitIdentity(canonical) !== gitIdentity) {
    throw new Error("workspace scellé : identité Git modifiée pendant l'import");
  }
  const head = runGit(canonical, ["rev-parse", "HEAD"]).toString("utf8").trim();
  if (head !== baseSha) throw new Error("workspace scellé : HEAD modifié pendant l'import");
  const indexAfter = createHash("sha256").update(readFileSync(indexPath)).digest("hex");
  if (indexAfter !== indexSha256) {
    throw new Error("workspace scellé : index Git réel modifié pendant l'import");
  }

  const objectFormat = gitObjectFormat(canonical);
  const expected = new Map(entries.map((entry) => [entry.path, entry] as const));
  for (const entry of entries) {
    const absolute = resolve(canonical, entry.path);
    if (!isWithin(absolute, canonical) || absolute === canonical) {
      throw new Error("workspace scellé : résultat physique hors worktree");
    }
    const parent = realpathSync(dirname(absolute));
    if (!isWithin(parent, canonical)) {
      throw new Error("workspace scellé : parent résultat physique hors worktree");
    }
    const info = lstatSync(absolute);
    let bytes: Buffer;
    if (entry.mode === "120000") {
      if (!info.isSymbolicLink()) throw new Error("workspace scellé : symlink résultat différent");
      bytes = readlinkSync(absolute, { encoding: "buffer" });
    } else {
      if (!info.isFile() || info.isSymbolicLink() || info.size !== entry.size) {
        throw new Error("workspace scellé : fichier résultat physique différent");
      }
      const executable = (info.mode & 0o111) !== 0;
      if (executable !== (entry.mode === "100755")) {
        throw new Error("workspace scellé : mode résultat physique différent");
      }
      bytes = readFileSync(absolute);
    }
    if (bytes.length !== entry.size || gitBlobOid(bytes, objectFormat) !== entry.oid) {
      throw new Error("workspace scellé : contenu résultat physique différent");
    }
  }

  // Toute entrée HEAD absente de l'arbre validé doit réellement avoir été
  // supprimée. `lstat` (et non existsSync) détecte aussi un symlink dangling.
  for (const entry of readAndValidateHeadTree(canonical, baseSha)) {
    if (expected.has(entry.path)) continue;
    if (lstatOrNull(resolve(canonical, entry.path)) !== null) {
      throw new Error("workspace scellé : suppression résultat non appliquée");
    }
  }
}

export function importSealedWorkspace(
  artifact: SealedWorkspaceArtifact,
  worktreePath: string,
  expectedAgentExit: number,
): SealedWorkspaceImportResult {
  assertCleanBase(worktreePath, artifact.baseSha, artifact.gitIdentity);
  const manifest = parseManifest(artifact);
  if (manifest.agent_exit !== expectedAgentExit || expectedAgentExit !== 0) {
    throw new Error("workspace scellé : sortie agent non réussie, patch refusé");
  }
  const patchInfo = lstatSync(artifact.patchPath);
  if (!patchInfo.isFile() || patchInfo.isSymbolicLink() || patchInfo.size !== manifest.patch_bytes || patchInfo.size > PATCH_LIMIT_BYTES) {
    throw new Error("workspace scellé : fichier patch invalide");
  }
  const patch = readFileSync(artifact.patchPath);
  const digest = createHash("sha256").update(patch).digest("hex");
  if (digest !== manifest.patch_sha256) throw new Error("workspace scellé : hash patch incohérent");
  if (patch.length === 0) return { patchBytes: 0, patchSha256: digest, changed: false };

  const text = patch.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(patch) ||
      /(?:^|\n)(?:(?:old|new|deleted)(?: file)? mode (?:120000|160000)|index [0-9a-f]+\.\.[0-9a-f]+ (?:120000|160000))(?:\n|$)|Subproject commit /i.test(text)) {
    throw new Error("workspace scellé : symlink/gitlink interdit dans le patch v1");
  }
  assertBinaryPatchBounds(text);
  const paths = patchPaths(patch, worktreePath);
  if (paths.length === 0) throw new Error("workspace scellé : patch non vide sans chemin");
  assertNoTrackedLinkMutation(worktreePath, paths);
  const validatedTree = validatePatchedTree(artifact, worktreePath, patch, paths, manifest);
  const actualIndex = resolve(worktreePath, runGit(worktreePath, ["rev-parse", "--git-path", "index"])
    .toString("utf8").trim());
  const indexSha256 = createHash("sha256").update(readFileSync(actualIndex)).digest("hex");
  runGit(worktreePath, ["apply", "--check", "--binary", "--whitespace=nowarn", "-"], patch);
  try {
    // L'index et l'object store hôte sont des métadonnées partagées entre
    // worktrees. L'import final n'y écrit jamais : la cible a déjà été validée
    // dans un index/object store de quarantaine. Seul le worktree isolé reçoit
    // le patch, puis chaque octet/mode/suppression est reproché ci-dessous.
    runGit(worktreePath, ["apply", "--binary", "--whitespace=nowarn", "-"], patch);
    assertAppliedWorktreeMatchesValidatedTree(
      worktreePath,
      artifact.baseSha,
      artifact.gitIdentity,
      actualIndex,
      indexSha256,
      validatedTree,
    );
  } catch (error) {
    try {
      rollbackSealedWorkspacePaths(worktreePath, artifact.baseSha, artifact.gitIdentity, paths);
    } catch (rollbackError) {
      throw new SealedWorkspaceImportError(
        `workspace scellé : import partiel et rollback non prouvé (${String(rollbackError)})`,
        false,
      );
    }
    throw new SealedWorkspaceImportError(
      `workspace scellé : import refusé, rollback prouvé (${String(error)})`,
      true,
    );
  }
  return { patchBytes: patch.length, patchSha256: digest, changed: true };
}
