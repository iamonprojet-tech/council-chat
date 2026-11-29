import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

import {
  normalizeDockerCommandResult,
  normalizeDockerCommandResultForArgs,
  type DockerCommandResultLike,
  type DockerTransportUnknownKind,
} from "./docker_transport.ts";

export const SANDBOX_MANAGED_LABEL = "boby.sandbox.managed=1";
export const SANDBOX_RUN_LABEL_KEY = "boby.sandbox.run";
export const SANDBOX_OWNER_LABEL_KEY = "boby.sandbox.owner";
export const SANDBOX_KIND_LABEL_KEY = "boby.sandbox.kind";

export type LifecycleState = "ready" | "draining" | "degraded" | "tainted";

interface ActiveRun {
  controller: AbortController;
  done: Promise<void>;
  resolveDone: () => void;
}

interface SandboxRunJournalV2 {
  version: 2;
  run_id: string;
  owner_id: string;
  created_at: string;
  key_root: string;
  result_root: string;
  daemon_id: string | null;
  daemon_epoch: string | null;
  daemon_endpoint_sha256: string;
}

export interface SandboxDockerDaemonEpoch {
  version: 1;
  invocation_id: string;
  engine_id: string;
  docker_root_dir: string;
  endpoint_sha256: string;
}

export interface SandboxDockerDaemonBoundary {
  endpointSha256: string;
  readEpoch: () => SandboxDockerDaemonEpoch;
}

export interface SandboxLifecyclePersistence {
  journalRoot: string;
  keyRoot: string;
  resultRoot: string;
  worktreePath: string;
}

export interface SandboxLifecycleLease {
  runId: string;
  runLabel: string;
  ownerId: string;
  signal: AbortSignal;
  /** Lie durablement le run au daemon AVANT toute ressource locale/Docker. */
  bindDaemon(run: LifecycleDockerRunner): void;
  /** Exécute toute commande Docker entre deux lectures du même epoch dédié. */
  runDockerCommand(args: string[], run: LifecycleDockerRunner): ReturnType<typeof normalizeDockerCommandResult>;
  runDockerCommandAsync(
    args: string[],
    run: () => Promise<DockerCommandResultLike>,
  ): Promise<ReturnType<typeof normalizeDockerCommandResult>>;
  /** Ferme irréversiblement le runtime si l'état du daemon n'est plus causalement connu. */
  taint(reason: SandboxLifecycleTaint): void;
  /** Marque la fin comme intégralement prouvée (Docker, clé et courier absents). */
  markClean(): void;
  release(): void;
}

export interface SandboxLifecycleTaint {
  kind: DockerTransportUnknownKind;
  status: number | null;
  signal: NodeJS.Signals | string | null;
  error: string | null;
}

export type SandboxLifecycleTaintEvent = SandboxLifecycleTaint & { runId: string };

let state: LifecycleState = "ready";
const active = new Map<string, ActiveRun>();
let runtimeLockFd: number | null = null;
let runtimeLockRoot: string | null = null;
let runtimeInitialized = false;
let runtimeInitPromise: Promise<SandboxResidueProbeResult> | null = null;
let runtimeIdentity: {
  journalRoot: string;
  keyRoot: string;
  resultRoot: string;
  dockerBin: string;
  endpointSha256: string;
  daemonEpoch: SandboxDockerDaemonEpoch;
  readDaemonEpoch: () => SandboxDockerDaemonEpoch;
} | null = null;
let runtimeTaint: SandboxLifecycleTaintEvent | null = null;
/** Poste sans cage (app Mac) : motif de refus de toute admission, `null` ailleurs. */
let absentReason: string | null = null;
let runtimeTaintHandler: ((event: SandboxLifecycleTaintEvent) => void) | null = null;

export type LifecycleDockerRunner = (args: string[]) => DockerCommandResultLike;

/** Ce que voit l'utilisateur quand une action exige la cage absente de ce poste. */
export const SANDBOX_ABSENT_MESSAGE =
  "Cette action a besoin de l'espace isolé, pas encore disponible sur ce poste";

/**
 * Sans daemon Docker dédié exigé (`BOBY_DOCKER_REQUIRE_DEDICATED=1`, configuration du VPS),
 * la cage n'existe pas sur ce poste : le serveur démarre sans elle et refuse ce qui l'exige.
 * Avant, il fallait en plus `BOBY_SANDBOX_ABSENT=1`, sinon le démarrage du README plantait.
 */
export function sandboxAbsentRequested(env: NodeJS.ProcessEnv): boolean {
  return env.BOBY_DOCKER_REQUIRE_DEDICATED !== "1";
}

/**
 * Marque la cage absente pour toute la vie du processus : aucune initialisation, aucune
 * lease, aucun état « ready » ne peut plus être obtenu. Seulement avant toute initialisation.
 */
export function markSandboxLifecycleAbsent(): void {
  if (runtimeInitialized || runtimeInitPromise || active.size > 0) {
    throw new Error("sandbox lifecycle: absence déclarée après initialisation");
  }
  absentReason = SANDBOX_ABSENT_MESSAGE;
  state = "degraded";
}

export function isSandboxLifecycleAbsent(): boolean {
  return absentReason !== null;
}

export function setSandboxLifecycleTaintHandler(
  handler: ((event: SandboxLifecycleTaintEvent) => void) | null,
): void {
  runtimeTaintHandler = handler;
}

function isWithin(candidate: string, root: string): boolean {
  return candidate === root || candidate.startsWith(root + sep);
}

function canonicalProspectivePath(input: string): string {
  let existing = resolve(input);
  const suffix: string[] = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) throw new Error("sandbox lifecycle: aucun ancêtre canonique");
    suffix.unshift(basename(existing));
    existing = parent;
  }
  return resolve(realpathSync(existing), ...suffix);
}

function assertRuntimeRoot(root: string, expectedBasename: string, worktreePath?: string): string {
  const canonical = canonicalProspectivePath(root);
  if (basename(canonical) !== expectedBasename) {
    throw new Error(`sandbox lifecycle: racine ${expectedBasename} invalide`);
  }
  const broad = [resolve("/"), resolve(homedir()), resolve(tmpdir()), resolve(process.cwd())];
  if (broad.includes(canonical)) throw new Error("sandbox lifecycle: racine runtime trop large");
  if (worktreePath) {
    const worktree = realpathSync(resolve(worktreePath));
    if (isWithin(canonical, worktree) || isWithin(worktree, canonical)) {
      throw new Error("sandbox lifecycle: racine runtime liée au worktree");
    }
  }
  return canonical;
}

function ensurePrivateRoot(root: string, expectedBasename: string, worktreePath?: string): string {
  const canonical = assertRuntimeRoot(root, expectedBasename, worktreePath);
  mkdirSync(canonical, { recursive: true, mode: 0o700 });
  const info = lstatSync(canonical);
  if (!info.isDirectory() || info.isSymbolicLink() || realpathSync(canonical) !== canonical) {
    throw new Error("sandbox lifecycle: racine journal non canonique");
  }
  chmodSync(canonical, 0o700);
  const after = statSync(canonical);
  if ((after.mode & 0o077) !== 0 ||
      (typeof process.getuid === "function" && after.uid !== process.getuid())) {
    throw new Error("sandbox lifecycle: racine journal non privée");
  }
  return canonical;
}

function fsyncDirectory(path: string): void {
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function journalPathFor(root: string, runId: string): string {
  return join(root, `${runId}.json`);
}

function ownerPathFor(root: string): string {
  return join(root, "owner-id");
}

function readOrCreateOwnerId(root: string): string {
  const path = ownerPathFor(root);
  if (!existsSync(path)) {
    const value = randomBytes(16).toString("hex");
    const fd = openSync(path, "wx", 0o600);
    try {
      writeFileSync(fd, `${value}\n`, "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    fsyncDirectory(root);
  }
  const info = lstatSync(path);
  const value = readFileSync(path, "utf8").trim();
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077) !== 0 ||
      (typeof process.getuid === "function" && info.uid !== process.getuid()) ||
      !/^[a-f0-9]{32}$/.test(value)) {
    throw new Error("sandbox lifecycle: owner-id non fiable");
  }
  return value;
}

function endpointSha256(dockerHost: string): string {
  return createHash("sha256").update(dockerHost).digest("hex");
}

function validateDaemonEpoch(value: unknown, expectedEndpointSha256: string): SandboxDockerDaemonEpoch {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  if (record.version !== 1 ||
      typeof record.invocation_id !== "string" || !/^[a-f0-9]{32}$/.test(record.invocation_id) ||
      typeof record.engine_id !== "string" || !/^[a-zA-Z0-9:_.-]{8,128}$/.test(record.engine_id) ||
      typeof record.docker_root_dir !== "string" || !record.docker_root_dir.startsWith("/") ||
      typeof record.endpoint_sha256 !== "string" || record.endpoint_sha256 !== expectedEndpointSha256) {
    throw new Error("sandbox lifecycle: epoch daemon invalide");
  }
  return record as unknown as SandboxDockerDaemonEpoch;
}

function readDaemonEpochFile(path: string, expectedEndpointSha256: string): SandboxDockerDaemonEpoch {
  if (!path.startsWith("/")) throw new Error("sandbox lifecycle: chemin epoch non absolu");
  const canonical = realpathSync(path);
  if (canonical !== resolve(path)) throw new Error("sandbox lifecycle: epoch daemon non canonique");
  const info = lstatSync(canonical);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 2 || info.size > 4096 ||
      (info.mode & 0o077) !== 0 ||
      (typeof process.getuid === "function" && info.uid !== process.getuid())) {
    throw new Error("sandbox lifecycle: fichier epoch non fiable");
  }
  let value: unknown;
  try { value = JSON.parse(readFileSync(canonical, "utf8")); }
  catch { throw new Error("sandbox lifecycle: epoch daemon JSON invalide"); }
  return validateDaemonEpoch(value, expectedEndpointSha256);
}

export function sandboxDockerDaemonBoundaryFromEnv(
  env?: NodeJS.ProcessEnv,
): SandboxDockerDaemonBoundary {
  if (env === undefined) env = process.env;
  if (env.BOBY_DOCKER_REQUIRE_DEDICATED !== "1") {
    throw new Error("sandbox lifecycle: daemon Docker dédié non exigé");
  }
  const dockerHost = env.DOCKER_HOST?.trim() ?? "";
  const expectedSocket = env.BOBY_DOCKER_SOCKET_PATH?.trim() ?? "";
  const epochFile = env.BOBY_DOCKER_EPOCH_FILE?.trim() ?? "";
  const expectedDataRoot = env.BOBY_DOCKER_DATA_ROOT?.trim() ?? "";
  if (!dockerHost.startsWith("unix:///") || !expectedSocket.startsWith("/") ||
      dockerHost !== `unix://${expectedSocket}` || !epochFile.startsWith("/") ||
      !expectedDataRoot.startsWith("/")) {
    throw new Error("sandbox lifecycle: frontière daemon dédié incomplète");
  }
  const uid = typeof process.getuid === "function" ? process.getuid() : -1;
  if (expectedSocket === "/var/run/docker.sock" || expectedSocket === "/run/docker.sock" ||
      expectedSocket === `/run/user/${uid}/docker.sock` || !expectedSocket.includes("/boby-docker/")) {
    throw new Error("sandbox lifecycle: socket Docker partagé interdit");
  }
  const expectedHash = endpointSha256(dockerHost);
  return {
    endpointSha256: expectedHash,
    readEpoch: () => {
      const epoch = readDaemonEpochFile(epochFile, expectedHash);
      if (resolve(epoch.docker_root_dir) !== resolve(expectedDataRoot)) {
        throw new Error("sandbox lifecycle: data-root daemon inattendu");
      }
      return epoch;
    },
  };
}

function resolveDaemonBoundary(boundary?: SandboxDockerDaemonBoundary): SandboxDockerDaemonBoundary {
  if (boundary) {
    if (!/^[a-f0-9]{64}$/.test(boundary.endpointSha256)) {
      throw new Error("sandbox lifecycle: hash endpoint injecté invalide");
    }
    return {
      endpointSha256: boundary.endpointSha256,
      readEpoch: () => validateDaemonEpoch(boundary.readEpoch(), boundary.endpointSha256),
    };
  }
  return sandboxDockerDaemonBoundaryFromEnv();
}

function sameDaemonEpoch(a: SandboxDockerDaemonEpoch, b: SandboxDockerDaemonEpoch): boolean {
  return a.invocation_id === b.invocation_id &&
    a.engine_id === b.engine_id &&
    a.docker_root_dir === b.docker_root_dir &&
    a.endpoint_sha256 === b.endpoint_sha256;
}

function dockerDaemonId(run: LifecycleDockerRunner): string {
  const raw = checkedDocker(run, ["info", "--format", "{{json .ID}}"], "identité daemon").trim();
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error("sandbox lifecycle: identité daemon non JSON"); }
  if (typeof value !== "string" || !/^[a-zA-Z0-9:_.-]{8,128}$/.test(value)) {
    throw new Error("sandbox lifecycle: identité daemon invalide");
  }
  return value;
}

function unknownEpochResult(error: Error): ReturnType<typeof normalizeDockerCommandResult> {
  return normalizeDockerCommandResult({
    status: null,
    signal: null,
    error: null,
    transportUnknown: true,
    transportUnknownKind: "docker-daemon-epoch-changed",
    stdout: "",
    stderr: error.message,
  });
}

function persistJournal(path: string, journal: SandboxRunJournalV2): void {
  const root = dirname(path);
  const temporary = join(root, `.${journal.run_id}.${randomBytes(8).toString("hex")}.tmp`);
  const fd = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(fd, `${JSON.stringify(journal)}\n`, "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, path);
  chmodSync(path, 0o600);
  fsyncDirectory(root);
}

function writeRunJournal(runId: string, persistence: SandboxLifecyclePersistence): {
  path: string;
  journal: SandboxRunJournalV2;
} {
  const root = ensurePrivateRoot(persistence.journalRoot, "sandbox-runtime", persistence.worktreePath);
  const ownerId = readOrCreateOwnerId(root);
  const keyRoot = assertRuntimeRoot(persistence.keyRoot, "sandbox-gw-tmp", persistence.worktreePath);
  const resultRoot = assertRuntimeRoot(persistence.resultRoot, "sandbox-results", persistence.worktreePath);
  if (!runtimeIdentity) throw new Error("sandbox lifecycle: identité daemon absente");
  const journal: SandboxRunJournalV2 = {
    version: 2,
    run_id: runId,
    owner_id: ownerId,
    created_at: new Date().toISOString(),
    key_root: keyRoot,
    result_root: resultRoot,
    daemon_id: null,
    daemon_epoch: null,
    daemon_endpoint_sha256: runtimeIdentity.endpointSha256,
  };
  const path = journalPathFor(root, runId);
  persistJournal(path, journal);
  return { path, journal };
}

function exactKeyDir(journal: SandboxRunJournalV2): string {
  return join(journal.key_root, `sgw-${journal.run_id}`);
}

function assertNoRunFileResidue(journal: SandboxRunJournalV2): void {
  if (existsSync(exactKeyDir(journal))) {
    throw new Error("sandbox lifecycle: fichier-clé du run encore présent");
  }
  const activeDir = join(journal.result_root, "active");
  if (existsSync(activeDir)) {
    const marker = join(activeDir, ".boby-run-id");
    if (!existsSync(marker) || readFileSync(marker, "utf8").trim() === journal.run_id) {
      throw new Error("sandbox lifecycle: courier du run encore présent");
    }
  }
}

function removeJournal(path: string): void {
  rmSync(path, { force: true });
  if (existsSync(path)) throw new Error("sandbox lifecycle: suppression journal non prouvée");
  fsyncDirectory(dirname(path));
}

/**
 * flock(2) non bloquant sur le fd 3 hérité : le verrou suit la description de fichier ouverte,
 * donc il reste détenu par ce processus après la sortie de l'outil. macOS n'a pas flock(1) :
 * le même appel passe par le perl du système.
 */
export function runtimeLockCommand(platform: NodeJS.Platform): [string, string[]] {
  if (platform === "darwin") {
    return ["/usr/bin/perl", ["-MFcntl=:flock", "-e", "open(my $f, '<&=', 3) or exit 2; flock($f, LOCK_EX | LOCK_NB) or exit 1"]];
  }
  return ["/usr/bin/flock", ["-n", "3"]];
}

function acquireRuntimeLock(journalRoot: string): void {
  if (runtimeLockFd !== null) {
    if (runtimeLockRoot !== journalRoot) throw new Error("sandbox lifecycle: racine lock modifiée");
    return;
  }
  const lockPath = join(journalRoot, "runtime.lock");
  const lockFd = openSync(
    lockPath,
    fsConstants.O_CREAT | fsConstants.O_RDWR | fsConstants.O_NOFOLLOW,
    0o600,
  );
  try {
    fchmodSync(lockFd, 0o600);
    const lockInfo = fstatSync(lockFd);
    if (!lockInfo.isFile() || (lockInfo.mode & 0o077) !== 0 ||
        (typeof process.getuid === "function" && lockInfo.uid !== process.getuid())) {
      throw new Error("sandbox lifecycle: fichier lock non fiable");
    }
    const [lockBin, lockArgs] = runtimeLockCommand(process.platform);
    const locked = spawnSync(lockBin, lockArgs, {
      stdio: ["ignore", "pipe", "pipe", lockFd],
      encoding: "utf8",
      timeout: 5_000,
      env: { PATH: "/usr/bin:/bin", HOME: "/nonexistent-boby-sandbox-runtime" },
    });
    if (locked.status !== 0) {
      throw new Error(`sandbox lifecycle: verrou déjà détenu (${locked.stderr?.trim() || String(locked.status)})`);
    }
    runtimeLockFd = lockFd;
    runtimeLockRoot = journalRoot;
  } catch (error) {
    closeSync(lockFd);
    throw error;
  }
}

export function acquireSandboxLifecycleLease(
  external?: AbortSignal,
  persistence?: SandboxLifecyclePersistence,
): SandboxLifecycleLease {
  if (absentReason) throw new Error(absentReason);
  if (state !== "ready") throw new Error(`sandbox lifecycle indisponible (${state})`);
  if (external?.aborted) throw new Error("sandbox lifecycle: exécution déjà annulée");
  if (persistence) {
    const requestedRoot = assertRuntimeRoot(persistence.journalRoot, "sandbox-runtime", persistence.worktreePath);
    const requestedKeyRoot = assertRuntimeRoot(persistence.keyRoot, "sandbox-gw-tmp", persistence.worktreePath);
    const requestedResultRoot = assertRuntimeRoot(persistence.resultRoot, "sandbox-results", persistence.worktreePath);
    if (!runtimeInitialized || runtimeLockFd === null || runtimeLockRoot !== requestedRoot ||
        !runtimeIdentity || runtimeIdentity.journalRoot !== requestedRoot ||
        runtimeIdentity.keyRoot !== requestedKeyRoot || runtimeIdentity.resultRoot !== requestedResultRoot) {
      throw new Error("sandbox lifecycle: runtime non initialisé ou verrou absent");
    }
  }
  const runId = randomBytes(16).toString("hex");
  const persisted = persistence ? writeRunJournal(runId, persistence) : null;
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort(external?.reason);
  external?.addEventListener("abort", onExternalAbort, { once: true });
  let resolveDone!: () => void;
  const done = new Promise<void>((resolvePromise) => { resolveDone = resolvePromise; });
  active.set(runId, { controller, done, resolveDone });
  let released = false;
  let clean = false;
  let localTaint: SandboxLifecycleTaint | null = null;
  let boundEpoch: SandboxDockerDaemonEpoch | null = null;
  const applyTaint = (reason: SandboxLifecycleTaint): void => {
    if (released) throw new Error("sandbox lifecycle: lease déjà libérée");
    if (localTaint) return;
    localTaint = { ...reason };
    state = "tainted";
    if (!runtimeTaint) {
      runtimeTaint = { runId, ...reason };
      try {
        runtimeTaintHandler?.(runtimeTaint);
      } catch {
        // La fermeture est déjà matérialisée par state=tainted + journal.
        // Un observateur ne peut jamais réouvrir ni masquer cet état.
      }
    }
    controller.abort(new Error(`transport Docker inconnu (${reason.kind})`));
  };
  return {
    runId,
    runLabel: `${SANDBOX_RUN_LABEL_KEY}=${runId}`,
    ownerId: persisted?.journal.owner_id ?? "0".repeat(32),
    signal: controller.signal,
    bindDaemon(run: LifecycleDockerRunner): void {
      if (released) throw new Error("sandbox lifecycle: lease déjà libérée");
      if (!persisted) return;
      if (!runtimeIdentity) throw new Error("sandbox lifecycle: identité runtime absente");
      let before: SandboxDockerDaemonEpoch;
      try {
        before = runtimeIdentity.readDaemonEpoch();
      } catch (error) {
        const result = unknownEpochResult(error as Error);
        applyTaint({
          kind: result.transportUnknownKind!, status: result.status,
          signal: result.signal, error: result.stderr,
        });
        throw new Error(`sandbox lifecycle: liaison daemon sans epoch (${result.stderr})`);
      }
      if (!sameDaemonEpoch(before, runtimeIdentity.daemonEpoch)) {
        const result = unknownEpochResult(new Error("epoch changé avant liaison"));
        applyTaint({
          kind: result.transportUnknownKind!, status: result.status,
          signal: result.signal, error: result.stderr,
        });
        throw new Error("sandbox lifecycle: daemon changé avant liaison");
      }
      const id = dockerDaemonId(run);
      let after: SandboxDockerDaemonEpoch;
      try { after = runtimeIdentity.readDaemonEpoch(); }
      catch (error) {
        const result = unknownEpochResult(error as Error);
        applyTaint({
          kind: result.transportUnknownKind!, status: result.status,
          signal: result.signal, error: result.stderr,
        });
        throw new Error(`sandbox lifecycle: liaison daemon sans preuve finale (${result.stderr})`);
      }
      if (!sameDaemonEpoch(before, after) || id !== after.engine_id) {
        const result = unknownEpochResult(new Error("epoch/engine changé pendant liaison"));
        applyTaint({
          kind: result.transportUnknownKind!, status: result.status,
          signal: result.signal, error: result.stderr,
        });
        throw new Error("sandbox lifecycle: daemon changé pendant la liaison");
      }
      if (persisted.journal.daemon_id !== null && persisted.journal.daemon_id !== id) {
        throw new Error("sandbox lifecycle: daemon changé pendant le run");
      }
      boundEpoch = after;
      persisted.journal.daemon_id = id;
      persisted.journal.daemon_epoch = after.invocation_id;
      persisted.journal.daemon_endpoint_sha256 = after.endpoint_sha256;
      persistJournal(persisted.path, persisted.journal);
    },
    runDockerCommand(args: string[], run: LifecycleDockerRunner): ReturnType<typeof normalizeDockerCommandResult> {
      if (released) throw new Error("sandbox lifecycle: lease déjà libérée");
      if (!persisted || !runtimeIdentity || !boundEpoch) {
        throw new Error("sandbox lifecycle: commande Docker avant liaison daemon");
      }
      if (localTaint) return unknownEpochResult(new Error(`lease déjà tainted (${localTaint.kind})`));
      let before: SandboxDockerDaemonEpoch;
      try { before = runtimeIdentity.readDaemonEpoch(); }
      catch (error) {
        const result = unknownEpochResult(error as Error);
        applyTaint({ kind: result.transportUnknownKind!, status: result.status, signal: result.signal, error: result.stderr });
        return result;
      }
      if (!sameDaemonEpoch(before, boundEpoch)) {
        const result = unknownEpochResult(new Error("epoch changé avant commande Docker"));
        applyTaint({ kind: result.transportUnknownKind!, status: result.status, signal: result.signal, error: result.stderr });
        return result;
      }
      let result: ReturnType<typeof normalizeDockerCommandResult>;
      try {
        result = normalizeDockerCommandResultForArgs(args, run(args));
      } catch (error) {
        result = normalizeDockerCommandResultForArgs(args, { status: null, error: error as Error });
      }
      let after: SandboxDockerDaemonEpoch | null = null;
      try { after = runtimeIdentity.readDaemonEpoch(); } catch { /* inconnu ci-dessous */ }
      if (!after || !sameDaemonEpoch(before, after)) {
        result = unknownEpochResult(new Error("epoch absent ou changé après commande Docker"));
      }
      if (result.transportUnknown) {
        applyTaint({
          kind: transportKindOf(result),
          status: result.status,
          signal: result.signal,
          error: (result.error?.message ?? result.stderr) || null,
        });
      }
      return result;
    },
    async runDockerCommandAsync(
      args: string[],
      run: () => Promise<DockerCommandResultLike>,
    ): Promise<ReturnType<typeof normalizeDockerCommandResult>> {
      if (released) throw new Error("sandbox lifecycle: lease déjà libérée");
      if (!persisted || !runtimeIdentity || !boundEpoch) {
        throw new Error("sandbox lifecycle: commande Docker avant liaison daemon");
      }
      if (localTaint) return unknownEpochResult(new Error(`lease déjà tainted (${localTaint.kind})`));
      let before: SandboxDockerDaemonEpoch;
      try { before = runtimeIdentity.readDaemonEpoch(); }
      catch (error) {
        const result = unknownEpochResult(error as Error);
        applyTaint({ kind: result.transportUnknownKind!, status: result.status, signal: result.signal, error: result.stderr });
        return result;
      }
      if (!sameDaemonEpoch(before, boundEpoch)) {
        const result = unknownEpochResult(new Error("epoch changé avant commande Docker"));
        applyTaint({ kind: result.transportUnknownKind!, status: result.status, signal: result.signal, error: result.stderr });
        return result;
      }
      let result: ReturnType<typeof normalizeDockerCommandResult>;
      try {
        result = normalizeDockerCommandResultForArgs(args, await run());
      } catch (error) {
        result = normalizeDockerCommandResultForArgs(args, { status: null, error: error as Error });
      }
      let after: SandboxDockerDaemonEpoch | null = null;
      try { after = runtimeIdentity.readDaemonEpoch(); } catch { /* inconnu ci-dessous */ }
      if (!after || !sameDaemonEpoch(before, after)) {
        result = unknownEpochResult(new Error("epoch absent ou changé après commande Docker"));
      }
      if (result.transportUnknown) {
        applyTaint({
          kind: transportKindOf(result),
          status: result.status,
          signal: result.signal,
          error: (result.error?.message ?? result.stderr) || null,
        });
      }
      return result;
    },
    taint(reason: SandboxLifecycleTaint): void {
      applyTaint(reason);
    },
    markClean(): void {
      if (released) throw new Error("sandbox lifecycle: lease déjà libérée");
      if (localTaint) {
        throw new Error(`sandbox lifecycle: transport Docker inconnu (${localTaint.kind})`);
      }
      if (persisted) {
        assertNoRunFileResidue(persisted.journal);
        removeJournal(persisted.path);
      }
      clean = true;
    },
    release(): void {
      if (released) return;
      released = true;
      external?.removeEventListener("abort", onExternalAbort);
      const item = active.get(runId);
      active.delete(runId);
      item?.resolveDone();
      // Une erreur de teardown ne doit jamais laisser le runtime accepter un
      // autre run : l'ancien conteneur/sidecar pourrait encore vivre et garder
      // sa clé montée. Seule une preuve explicite permet de rester disponible.
      if (!clean && state !== "tainted") state = "degraded";
    },
  };
}

export interface SandboxLifecycleDrainDecision {
  cancelActive: boolean;
}

export function beginSandboxLifecycleDrain(): SandboxLifecycleDrainDecision {
  const cancelActive = state !== "tainted";
  if (cancelActive) {
    state = "draining";
    for (const item of active.values()) item.controller.abort(new Error("arrêt du runtime sandbox"));
  }
  return { cancelActive };
}

export async function awaitSandboxLifecycleDrain(): Promise<void> {
  await Promise.allSettled([...active.values()].map((item) => item.done));
}

export function getSandboxLifecycleState(): LifecycleState {
  return state;
}

/** Lecture seule : aucune admission avant boot, après fermeture ou dérive du daemon. */
export function isSandboxLifecycleReady(): boolean {
  if (absentReason || state !== "ready" || !runtimeInitialized || runtimeLockFd === null || !runtimeIdentity) {
    return false;
  }
  if (endpointSha256(process.env.DOCKER_HOST ?? "") !== runtimeIdentity.endpointSha256) {
    return false;
  }
  try {
    return sameDaemonEpoch(runtimeIdentity.readDaemonEpoch(), runtimeIdentity.daemonEpoch);
  } catch {
    return false;
  }
}

export function getSandboxLifecycleActiveCount(): number {
  return active.size;
}

/** Genre de transport inconnu ; l'absence de précision reste une commande. */
function transportKindOf(
  result: { transportUnknownKind?: DockerTransportUnknownKind | null },
): DockerTransportUnknownKind {
  const kind = result.transportUnknownKind;
  if (kind === undefined || kind === null) return "docker-command-unknown";
  return kind;
}

export function degradeSandboxLifecycle(): void {
  if (active.size > 0) throw new Error("sandbox lifecycle: dégradation avec run actif");
  state = "degraded";
}

function defaultDockerRunner(dockerBin?: string): LifecycleDockerRunner {
  if (dockerBin === undefined) dockerBin = "docker";
  return (args: string[]) => {
    const result = spawnSync(dockerBin, args, {
      encoding: "utf8",
      timeout: 15_000,
      env: {
        PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        HOME: process.env.HOME ?? "/home/ubuntu",
        ...(process.env.DOCKER_HOST ? { DOCKER_HOST: process.env.DOCKER_HOST } : {}),
        ...(process.env.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR } : {}),
      },
    });
    return normalizeDockerCommandResult({
      status: result.status,
      signal: result.signal,
      error: result.error,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    });
  };
}

function gatewaySuffix(runId: string): string {
  return `${runId.slice(0, 16)}-${createHash("sha256").update(runId).digest("hex").slice(0, 8)}`;
}

function expectedDockerNames(runId: string): {
  containers: Map<string, "cage" | "gateway">;
  networks: Map<string, "net-int" | "net-ext">;
} {
  const suffix = gatewaySuffix(runId);
  return {
    containers: new Map([
      [`boby-sbox-${runId}`, "cage"],
      [`boby-sgw-${suffix}-gw`, "gateway"],
    ]),
    networks: new Map([
      [`boby-sgw-${suffix}-int`, "net-int"],
      [`boby-sgw-${suffix}-ext`, "net-ext"],
    ]),
  };
}

function checkedDocker(run: LifecycleDockerRunner, args: string[], step: string): string {
  const result = normalizeDockerCommandResultForArgs(args, run(args));
  if (result.transportUnknown) {
    throw new Error(`sandbox lifecycle: ${step} sans preuve causale (${result.transportUnknownKind})`);
  }
  if (result.status !== 0) {
    throw new Error(`sandbox lifecycle: ${step} a échoué (${(result.stderr || result.stdout || String(result.status)).trim()})`);
  }
  return result.stdout;
}

function epochGuardedDockerRunner(
  run: LifecycleDockerRunner,
  boundary: SandboxDockerDaemonBoundary,
  expected: SandboxDockerDaemonEpoch,
): LifecycleDockerRunner {
  return (args) => {
    let before: SandboxDockerDaemonEpoch;
    try { before = boundary.readEpoch(); }
    catch (error) { return unknownEpochResult(error as Error); }
    if (!sameDaemonEpoch(before, expected)) {
      return unknownEpochResult(new Error("epoch changé avant commande Docker"));
    }
    let result: ReturnType<typeof normalizeDockerCommandResult>;
    try { result = normalizeDockerCommandResultForArgs(args, run(args)); }
    catch (error) {
      result = normalizeDockerCommandResultForArgs(args, { status: null, error: error as Error });
    }
    let after: SandboxDockerDaemonEpoch | null = null;
    try { after = boundary.readEpoch(); } catch { /* inconnu ci-dessous */ }
    return after && sameDaemonEpoch(before, after)
      ? result
      : unknownEpochResult(new Error("epoch absent ou changé après commande Docker"));
  };
}

function dockerIds(raw: string): string[] {
  const ids = raw.split(/\s+/).filter(Boolean);
  if (ids.some((id) => !/^[a-f0-9]{12,64}$/i.test(id))) {
    throw new Error("sandbox lifecycle: identifiant Docker invalide");
  }
  return ids;
}

function inspectOwnedResource(
  run: LifecycleDockerRunner,
  kind: "container" | "network",
  id: string,
  runId: string,
  ownerId: string,
  allowedNames: Map<string, string>,
): void {
  const raw = checkedDocker(
    run,
    kind === "container" ? ["inspect", id] : ["network", "inspect", id],
    `inspection ${kind}`,
  );
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error("sandbox lifecycle: inspect Docker non JSON"); }
  const item = Array.isArray(value) ? value[0] : null;
  if (!item || typeof item !== "object") throw new Error("sandbox lifecycle: inspect Docker vide");
  const record = item as Record<string, unknown>;
  const rawName = typeof record.Name === "string" ? record.Name : "";
  const name = rawName.startsWith("/") ? rawName.slice(1) : rawName;
  const labelsValue = kind === "container"
    ? (record.Config as Record<string, unknown> | undefined)?.Labels
    : record.Labels;
  const labels = labelsValue && typeof labelsValue === "object"
    ? labelsValue as Record<string, unknown>
    : {};
  const expectedKind = allowedNames.get(name);
  if (!expectedKind || labels["boby.sandbox.managed"] !== "1" ||
      labels[SANDBOX_RUN_LABEL_KEY] !== runId ||
      labels[SANDBOX_OWNER_LABEL_KEY] !== ownerId ||
      labels[SANDBOX_KIND_LABEL_KEY] !== expectedKind) {
    throw new Error(`sandbox lifecycle: identité ${kind} non prouvée`);
  }
}

function listOwnedDockerResources(
  run: LifecycleDockerRunner,
  runId: string,
  ownerId: string,
): { containers: string[]; networks: string[] } {
  const filters = [
    "--filter", "label=boby.sandbox.managed=1",
    "--filter", `label=${SANDBOX_RUN_LABEL_KEY}=${runId}`,
    "--filter", `label=${SANDBOX_OWNER_LABEL_KEY}=${ownerId}`,
  ];
  return {
    containers: dockerIds(checkedDocker(run, ["ps", "-aq", ...filters], "liste conteneurs")),
    networks: dockerIds(checkedDocker(run, ["network", "ls", "-q", ...filters], "liste réseaux")),
  };
}

/**
 * Supprime exclusivement les ressources dont le journal donne le runId et dont
 * nom + deux labels Boby sont prouvés par inspect. Les deux observations
 * réduisent une course pendant un teardown NORMAL ; elles ne constituent pas
 * un fence causal après SIGKILL face à un handler Docker déjà accepté.
 */
/** Attente active bornée : le teardown strict ne doit rien céder à l'event loop. */
function busyWaitSleep(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) { /* quiescence bornée */ }
}

export function strictCleanupSandboxRun(
  runId: string,
  ownerId: string,
  run: LifecycleDockerRunner,
  sleep?: (ms: number) => void,
): void {
  if (sleep === undefined) sleep = busyWaitSleep;
  if (!/^[a-f0-9]{32}$/.test(runId)) throw new Error("sandbox lifecycle: runId invalide");
  if (!/^[a-f0-9]{32}$/.test(ownerId)) throw new Error("sandbox lifecycle: ownerId invalide");
  const names = expectedDockerNames(runId);
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const current = listOwnedDockerResources(run, runId, ownerId);
      for (const id of current.containers) inspectOwnedResource(run, "container", id, runId, ownerId, names.containers);
      for (const id of current.networks) inspectOwnedResource(run, "network", id, runId, ownerId, names.networks);
      if (current.containers.length) {
        checkedDocker(run, ["rm", "-f", ...current.containers], "suppression conteneurs");
      }
      if (current.networks.length) {
        checkedDocker(run, ["network", "rm", ...current.networks], "suppression réseaux");
      }
      const first = listOwnedDockerResources(run, runId, ownerId);
      if (first.containers.length || first.networks.length) {
        throw new Error("sandbox lifecycle: ressources Docker encore présentes");
      }
      sleep(250);
      const second = listOwnedDockerResources(run, runId, ownerId);
      if (second.containers.length === 0 && second.networks.length === 0) return;
      throw new Error("sandbox lifecycle: création Docker tardive détectée");
    } catch (error) {
      if (/sans preuve causale/.test((error as Error).message)) throw error;
      lastError = error as Error;
    }
    if (attempt === 0) sleep(250);
  }
  if (lastError !== null) throw lastError;
  throw new Error("sandbox lifecycle: nettoyage Docker non prouvé");
}

function parseRunJournal(path: string, expectedRoot: string, keyRoot: string, resultRoot: string): SandboxRunJournalV2 {
  const info = lstatSync(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size < 2 || info.size > 4096 ||
      (info.mode & 0o077) !== 0 ||
      (typeof process.getuid === "function" && info.uid !== process.getuid())) {
    throw new Error("sandbox lifecycle: journal non fiable");
  }
  let value: unknown;
  try { value = JSON.parse(readFileSync(path, "utf8")); } catch { throw new Error("sandbox lifecycle: journal JSON invalide"); }
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const runId = basename(path, ".json");
  if (record.version !== 2 || record.run_id !== runId || !/^[a-f0-9]{32}$/.test(runId) ||
      typeof record.owner_id !== "string" || !/^[a-f0-9]{32}$/.test(record.owner_id) ||
      typeof record.created_at !== "string" || !Number.isFinite(Date.parse(record.created_at)) ||
      record.key_root !== keyRoot || record.result_root !== resultRoot || dirname(path) !== expectedRoot ||
      (record.daemon_id !== null && (typeof record.daemon_id !== "string" ||
        !/^[a-zA-Z0-9:_.-]{8,128}$/.test(record.daemon_id))) ||
      (record.daemon_epoch !== null && (typeof record.daemon_epoch !== "string" ||
        !/^[a-f0-9]{32}$/.test(record.daemon_epoch))) ||
      (record.daemon_id === null) !== (record.daemon_epoch === null) ||
      typeof record.daemon_endpoint_sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(record.daemon_endpoint_sha256)) {
    throw new Error("sandbox lifecycle: identité journal invalide");
  }
  return record as unknown as SandboxRunJournalV2;
}

function removeReconciledLocalResidues(journal: SandboxRunJournalV2): void {
  const keyDir = exactKeyDir(journal);
  if (existsSync(keyDir)) {
    const keyInfo = lstatSync(keyDir);
    if (!keyInfo.isDirectory() || keyInfo.isSymbolicLink() ||
        !isWithin(realpathSync(keyDir), realpathSync(journal.key_root))) {
      throw new Error("sandbox lifecycle: répertoire-clé non fiable");
    }
    rmSync(keyDir, { recursive: true, force: true });
    if (existsSync(keyDir)) throw new Error("sandbox lifecycle: suppression clé non prouvée");
    fsyncDirectory(journal.key_root);
  }
  const activeDir = join(journal.result_root, "active");
  if (existsSync(activeDir)) {
    const marker = join(activeDir, ".boby-run-id");
    if (existsSync(marker)) {
      const markerInfo = lstatSync(marker);
      if (!markerInfo.isFile() || markerInfo.isSymbolicLink() || markerInfo.size > 128) {
        throw new Error("sandbox lifecycle: marker active non fiable");
      }
      if (readFileSync(marker, "utf8").trim() === journal.run_id) {
        const activeInfo = lstatSync(activeDir);
        if (!activeInfo.isDirectory() || activeInfo.isSymbolicLink() ||
            !isWithin(realpathSync(activeDir), realpathSync(journal.result_root))) {
          throw new Error("sandbox lifecycle: courier actif non fiable");
        }
        rmSync(activeDir, { recursive: true, force: true });
        if (existsSync(activeDir)) throw new Error("sandbox lifecycle: suppression courier non prouvée");
        fsyncDirectory(journal.result_root);
      }
    }
  }
}

export function reconcileSandboxLifecycleResidues(opts: {
  run?: LifecycleDockerRunner;
  dockerBin?: string;
  daemon?: SandboxDockerDaemonBoundary;
  expectedEpoch?: SandboxDockerDaemonEpoch;
  journalRoot: string;
  keyRoot: string;
  resultRoot: string;
  sleep?: (ms: number) => void;
}): SandboxResidueProbeResult {
  if (active.size > 0) throw new Error("sandbox lifecycle: reconcile avec run actif");
  try {
    const journalRoot = ensurePrivateRoot(opts.journalRoot, "sandbox-runtime");
    const keyRoot = assertRuntimeRoot(opts.keyRoot, "sandbox-gw-tmp");
    const resultRoot = assertRuntimeRoot(opts.resultRoot, "sandbox-results");
    const boundary = resolveDaemonBoundary(opts.daemon);
    const currentEpoch = boundary.readEpoch();
    if (opts.expectedEpoch && !sameDaemonEpoch(currentEpoch, opts.expectedEpoch)) {
      throw new Error("sandbox lifecycle: epoch changé avant réconciliation");
    }
    const run = epochGuardedDockerRunner(
      opts.run ?? defaultDockerRunner(opts.dockerBin),
      boundary,
      currentEpoch,
    );
    if (dockerDaemonId(run) !== currentEpoch.engine_id) {
      throw new Error("sandbox lifecycle: engine courant différent de l'epoch");
    }
    const ownerId = readOrCreateOwnerId(journalRoot);
    const names = readdirSync(journalRoot).filter((name) => name !== "owner-id" && name !== "runtime.lock");
    if (names.some((name) => !/^[a-f0-9]{32}\.json$/.test(name))) {
      throw new Error("sandbox lifecycle: entrée inconnue dans le journal");
    }
    const journals = names.sort().map((name) => {
      const path = join(journalRoot, name);
      const journal = parseRunJournal(path, journalRoot, keyRoot, resultRoot);
      if (journal.owner_id !== ownerId) throw new Error("sandbox lifecycle: owner journal différent");
      if (journal.daemon_endpoint_sha256 !== boundary.endpointSha256) {
        throw new Error("sandbox lifecycle: endpoint Docker différent du journal");
      }
      return { path, journal };
    });
    // Valider TOUS les epochs avant toute mutation. Un journal lié au même
    // epoch reste causalement ambigu. Un epoch différent est la preuve publiée
    // seulement après extinction du PID namespace de l'ancien daemon dédié.
    const unfenced = journals.find(({ journal }) =>
      journal.daemon_epoch !== null && journal.daemon_epoch === currentEpoch.invocation_id);
    if (unfenced) {
      throw new Error(`sandbox lifecycle: run ${unfenced.journal.run_id} lié à l'epoch actif — reset requis`);
    }
    for (const { path, journal } of journals) {
      if (journal.daemon_epoch !== null) {
        strictCleanupSandboxRun(journal.run_id, journal.owner_id, run, opts.sleep);
        removeReconciledLocalResidues(journal);
      } else {
        const dockerResidue = listOwnedDockerResources(run, journal.run_id, journal.owner_id);
        const keyResidue = existsSync(exactKeyDir(journal));
        const activeDir = join(journal.result_root, "active");
        const activeMarker = join(activeDir, ".boby-run-id");
        let ownsActive = false;
        if (existsSync(activeMarker)) {
          const markerInfo = lstatSync(activeMarker);
          if (!markerInfo.isFile() || markerInfo.isSymbolicLink() || markerInfo.size > 128) {
            throw new Error("sandbox lifecycle: marker active non fiable");
          }
          ownsActive = readFileSync(activeMarker, "utf8").trim() === journal.run_id;
        }
        if (dockerResidue.containers.length || dockerResidue.networks.length || keyResidue || ownsActive) {
          throw new Error("sandbox lifecycle: résidu impossible avant liaison daemon");
        }
      }
      removeJournal(path);
    }
    return probeSandboxLifecycleResidues({
      run,
      journalRoot,
      keyRoot,
      resultRoot,
      daemon: boundary,
    });
  } catch (error) {
    state = "degraded";
    return { clean: false, reason: (error as Error).message };
  }
}

export async function initializeSandboxLifecycleRuntime(opts: {
  run?: LifecycleDockerRunner;
  dockerBin?: string;
  daemon?: SandboxDockerDaemonBoundary;
  journalRoot: string;
  keyRoot: string;
  resultRoot: string;
  sleep?: (ms: number) => void;
}): Promise<SandboxResidueProbeResult> {
  if (absentReason) throw new Error(absentReason);
  const journalRoot = ensurePrivateRoot(opts.journalRoot, "sandbox-runtime");
  const boundary = resolveDaemonBoundary(opts.daemon);
  const daemonEpoch = boundary.readEpoch();
  const guardedRun = epochGuardedDockerRunner(
    opts.run ?? defaultDockerRunner(opts.dockerBin),
    boundary,
    daemonEpoch,
  );
  if (dockerDaemonId(guardedRun) !== daemonEpoch.engine_id) {
    throw new Error("sandbox lifecycle: engine courant différent de l'epoch publié");
  }
  const identity = {
    journalRoot,
    keyRoot: assertRuntimeRoot(opts.keyRoot, "sandbox-gw-tmp"),
    resultRoot: assertRuntimeRoot(opts.resultRoot, "sandbox-results"),
    dockerBin: opts.dockerBin ?? "docker",
    endpointSha256: boundary.endpointSha256,
    daemonEpoch,
    readDaemonEpoch: boundary.readEpoch,
  };
  if (runtimeIdentity && (runtimeIdentity.journalRoot !== identity.journalRoot ||
      runtimeIdentity.keyRoot !== identity.keyRoot ||
      runtimeIdentity.resultRoot !== identity.resultRoot ||
      runtimeIdentity.dockerBin !== identity.dockerBin ||
      runtimeIdentity.endpointSha256 !== identity.endpointSha256 ||
      !sameDaemonEpoch(runtimeIdentity.daemonEpoch, identity.daemonEpoch))) {
    throw new Error("sandbox lifecycle: identité runtime modifiée après initialisation");
  }
  runtimeIdentity = identity;
  if (runtimeInitPromise) {
    const report = await runtimeInitPromise;
    if (runtimeTaint) {
      return { clean: false, reason: `runtime tainted (${runtimeTaint.kind})` };
    }
    return report;
  }
  runtimeInitPromise = Promise.resolve().then(() => {
    // Une contention de lock signifie qu'une autre instance utilise la même DB /
    // les mêmes ressources : elle est fatale au boot, pas un simple mode stub.
    acquireRuntimeLock(journalRoot);
    if (runtimeInitialized) {
      return { clean: state === "ready", ...(state === "ready" ? {} : { reason: `runtime ${state}` }) };
    }
    const report = reconcileSandboxLifecycleResidues({
      ...opts,
      run: opts.run,
      daemon: boundary,
      expectedEpoch: daemonEpoch,
      journalRoot,
    });
    runtimeInitialized = true;
    return report;
  });
  return runtimeInitPromise;
}

export async function releaseSandboxLifecycleRuntimeLock(): Promise<void> {
  if (active.size > 0) throw new Error("sandbox lifecycle: libération lock avec run actif");
  const fd = runtimeLockFd;
  runtimeLockFd = null;
  runtimeLockRoot = null;
  if (fd !== null) closeSync(fd);
  runtimeInitialized = false;
  runtimeInitPromise = null;
  runtimeIdentity = null;
}

export interface SandboxResidueProbeResult {
  clean: boolean;
  reason?: string;
}

/**
 * Probe strictement en lecture seule. Un résidu de crash ferme le runtime ; il
 * n'est jamais supprimé sans journal/identité persistante vérifiable.
 */
export function probeSandboxLifecycleResidues(opts: {
  run?: LifecycleDockerRunner;
  dockerBin?: string;
  daemon?: SandboxDockerDaemonBoundary;
  journalRoot?: string;
  keyRoot: string;
  resultRoot: string;
}): SandboxResidueProbeResult {
  if (active.size > 0) throw new Error("sandbox lifecycle: probe avec run actif");
  // Sans cage, aucun conteneur n'a pu être créé par ce processus : rien à prouver, et
  // surtout aucun retour à « ready ».
  if (absentReason) return { clean: true };
  if (runtimeTaint) {
    return { clean: false, reason: `runtime tainted (${runtimeTaint.kind})` };
  }
  try {
    const boundary = opts.daemon ?? (runtimeIdentity ? {
      endpointSha256: runtimeIdentity.endpointSha256,
      readEpoch: runtimeIdentity.readDaemonEpoch,
    } : resolveDaemonBoundary());
    const expectedEpoch = runtimeIdentity?.daemonEpoch ?? boundary.readEpoch();
    const run = epochGuardedDockerRunner(
      opts.run ?? defaultDockerRunner(opts.dockerBin),
      boundary,
      expectedEpoch,
    );
    if (dockerDaemonId(run) !== expectedEpoch.engine_id) {
      throw new Error("engine courant différent de l'epoch publié");
    }
    for (const filter of [SANDBOX_MANAGED_LABEL, "boby-sandbox-gw"]) {
      for (const args of [
        ["ps", "-aq", "--filter", `label=${filter}`],
        ["network", "ls", "-q", "--filter", `label=${filter}`],
      ]) {
        const result = normalizeDockerCommandResultForArgs(args, run(args));
        if (result.transportUnknown) {
          throw new Error(`transport Docker inconnu (${result.transportUnknownKind})`);
        }
        if (result.status !== 0) throw new Error(result.stderr || `Docker status ${String(result.status)}`);
        if (result.stdout.trim()) throw new Error(`ressource Docker résiduelle (${filter})`);
      }
    }
    if (existsSync(opts.keyRoot) && readdirSync(opts.keyRoot).some((name) => name.startsWith("sgw-"))) {
      throw new Error("fichier-clé résiduel détecté");
    }
    if (existsSync(join(opts.resultRoot, "active"))) {
      throw new Error("courier active résiduel détecté");
    }
    if (opts.journalRoot && existsSync(opts.journalRoot)) {
      const journalEntries = readdirSync(opts.journalRoot)
        .filter((name) => name !== "owner-id" && name !== "runtime.lock");
      if (journalEntries.length > 0) throw new Error("journal sandbox résiduel détecté");
    }
    state = "ready";
    return { clean: true };
  } catch (error) {
    state = "degraded";
    return { clean: false, reason: (error as Error).message };
  }
}

export function resetSandboxLifecycleForTests(): void {
  if (active.size > 0) throw new Error("sandbox lifecycle: reset avec run actif");
  state = "ready";
  runtimeTaint = null;
  runtimeTaintHandler = null;
  absentReason = null;
}
