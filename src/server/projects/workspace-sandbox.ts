// PR5 — Workspace Sandbox Executor : exécute commandes + apply patch
// dans un container Docker rootless dédié.
//
// Contrat de sécurité (audit Bibi PR5) :
//   - mount UNIQUEMENT le repo_path canonique en /workspace:rw
//   - cwd = /workspace
//   - --network=none (V1)
//   - --cap-drop=ALL + --security-opt=no-new-privileges
//   - --read-only (rootfs immuable) + --tmpfs /tmp
//   - --pids-limit + --memory + --cpus
//   - env minimal (PATH, HOME=/tmp, LANG)
//   - JAMAIS de monter /home, /var/lib/boby, /run/secrets, ~/.claude, etc.
//   - JAMAIS de sudo, JAMAIS de docker rootful
//   - timeout dur (kill container)
//   - stdout/stderr cap (truncate)
//
// Aucune commande arbitraire : seules les clés de l'allowlist
// (commands.ts) sont admises. L'argv réelle est résolue ici via
// WORKSPACE_COMMAND_ARGV — impossible d'injecter des flags.

import { execFile, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { StringDecoder } from "node:string_decoder";
import { getSetting } from "../db.ts";
import { WORKSPACE_IMAGE_NAME, getSandboxStatus } from "./guards.ts";
import { makeWriteConfig, setupEgressNet, type EgressHandle, type EgressTarget } from "./egress_net.ts";
import { dataPath } from "../data_root.ts";
import { prepareVerificationInput } from "./verification_input.ts";
import { collectStaticArtifact, type StaticArtifact } from "./static_artifact.ts";
import {
  acquireSandboxLifecycleLease,
  isSandboxLifecycleAbsent,
  strictCleanupSandboxRun,
  SANDBOX_MANAGED_LABEL,
  SANDBOX_OWNER_LABEL_KEY,
  type SandboxLifecycleLease,
} from "../jobs/sandbox_lifecycle.ts";

const execFileP = promisify(execFile);

// Brique 2 — egress de la cage vers la cible d'audit. Dir des configs proxy : DOIT être visible
// du daemon docker rootless. Sous boby.service (PrivateTmp=yes) /tmp est privatisé → on écrit
// dans data/egress-tmp (ReadWritePath du service ET vrai fs). Override via env si besoin.
const EGRESS_CONFIG_DIR =
  process.env.BOBY_EGRESS_CONFIG_DIR ?? dataPath("egress-tmp");

/** Gate Brique 2 (défaut OFF) : l'egress cage→cible n'est actif que si ce setting est vrai. */
function isCageEgressEnabled(): boolean {
  try {
    const s = getSetting("sandbox.cage_egress.enabled");
    return s === "1" || (s ?? "").toLowerCase() === "true";
  } catch {
    return false;
  }
}

/** Argv réelle exécutée dans le container, indexée par commandKey. */
export const WORKSPACE_COMMAND_ARGV: Record<string, readonly string[]> = {
  "git.status": ["git", "status", "--short"],
  "git.diff":   ["git", "diff", "--no-color", "--no-ext-diff"],
  "git.log":    ["git", "log", "--oneline", "-20"],
  "npm.test":   ["npm", "test", "--silent"],
  "npm.build":  ["npm", "run", "build", "--silent"],
  "npm.lint":   ["npm", "run", "lint", "--silent"],
  "make.test":  ["make", "test"],
  "python.pytest": ["python3", "-m", "pytest", "-q"],
};

const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_PATCH_BYTES = 10 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const APPLY_TIMEOUT_MS = 60_000;

// Limites ressources container (audit Bibi : éviter qu'une commande
// rogue mange tout le VPS).
const MEMORY_LIMIT = "512m";
const CPUS_LIMIT = "1.0";
const PIDS_LIMIT = "256";

export interface WorkspaceOutputObservers {
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

export interface SandboxRunResult {
  ok: boolean;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  durationMs: number;
  /** Identité de la copie privée effectivement présentée à la commande de vérification. */
  contentIdentity?: string;
  cancelled?: boolean;
  outputObserverFailed?: boolean;
  staticArtifact?: StaticArtifact;
}

export class SandboxNotReadyError extends Error {
  readonly detail: Record<string, unknown>;
  constructor(reason: string, detail: Record<string, unknown> = {}) {
    super(`workspace sandbox not ready: ${reason}`);
    this.name = "SandboxNotReadyError";
    this.detail = detail;
  }
}

// Deux formes d'endpoint ÉPHÉMÈRE, toutes deux nommées par nonce sous
// /run/user/<uid>/boby-build-test/. Reprises telles quelles de
// `scripts/test-runner-env.mjs` (BUILD_TEST_SOCKET / LIVE_SANDBOX_SOCKET) : le
// dépôt a déjà résolu ce découpage pour ses suites LIVE, on ne réinvente pas un
// second prédicat qui pourrait diverger.
const SOCKET_BUILD_EPHEMERE =
  /^\/run\/user\/(\d+)\/boby-build-test\/[A-Za-z0-9][A-Za-z0-9._-]*\/docker\.sock$/;
const SOCKET_LIVE_EPHEMERE =
  /^\/run\/user\/(\d+)\/boby-build-test\/[A-Za-z0-9][A-Za-z0-9._-]*\/boby-docker\/docker\.sock$/;

/**
 * Le socket est-il un endpoint de test ÉPHÉMÈRE, et lequel ?
 *
 * Remplace un `!host.includes("/boby-docker/")` qui était trop grossier : il
 * rejetait aussi le daemon de test, dont le socket LIVE porte légitimement ce
 * segment (`sandbox_lifecycle` l'EXIGE). Résultat : aucun serveur Boby ne
 * pouvait à la fois armer la frontière du cycle de vie et la cage de
 * vérification — les deux gardes s'excluaient, et MISSION-10 restait
 * indémontrable.
 *
 * Le contrat protégé est inchangé et devient PLUS strict : forme complète
 * imposée, nonce obligatoire, et rejet explicite du daemon de RUNTIME Boby
 * (`/run/user/<uid>/boby-docker/`) comme des sockets partagés.
 */
function endpointTestEphemere(host: string): "build" | "live" | null {
  if (!host.startsWith("unix://")) return null;
  const socket = host.slice("unix://".length);
  const live = SOCKET_LIVE_EPHEMERE.exec(socket);
  const build = SOCKET_BUILD_EPHEMERE.exec(socket);
  const uid = (live ?? build)?.[1];
  if (uid === undefined) return null;
  // Rejets explicites, même si la forme ci-dessus les exclut déjà : un socket
  // partagé ou le daemon de runtime ne doivent jamais dépendre d'une seule
  // expression régulière.
  if (
    socket === "/var/run/docker.sock" ||
    socket === "/run/docker.sock" ||
    socket === `/run/user/${uid}/docker.sock` ||
    socket.startsWith(`/run/user/${uid}/boby-docker/`)
  ) return null;
  return live ? "live" : "build";
}

function isExplicitTestWorkspaceSandboxWired(env?: NodeJS.ProcessEnv): boolean {
  if (env === undefined) env = process.env;
  if (env.NODE_ENV !== "test" || env.BOBY_TEST_WORKSPACE_SANDBOX !== "1") return false;
  const host = env.DOCKER_HOST?.trim() ?? "";
  const forme = endpointTestEphemere(host);
  if (forme === null) return false;
  // L'endpoint doit être DÉCLARÉ par la variable qui lui correspond : on n'arme
  // jamais la cage sur un DOCKER_HOST qui se trouverait avoir la bonne forme
  // sans avoir été posé explicitement par le harnais de test.
  return forme === "build"
    ? env.BOBY_BUILD_DOCKER_HOST?.trim() === host
    : env.BOBY_SANDBOX_TEST_DOCKER_HOST?.trim() === host;
}

/**
 * True si TOUS les pré-requis sandbox sont remplis (Docker rootless +
 * image + wired). Ne lit pas l'opt-in env — c'est l'affaire de
 * assertWriteAllowed.
 */
export function isWorkspaceSandboxReady(): boolean {
  return workspaceSandboxUnreadyReason() === null;
}

/**
 * Raison EXACTE pour laquelle la cage de vérification n'est pas utilisable,
 * ou `null` si elle l'est.
 *
 * Pourquoi ce détail : l'interface affichait « sandbox indisponible (Docker
 * rootless / image manquants) » quelle que soit la cause. Or la cause réelle,
 * en production, est le verrou de code `REAL_WORKSPACE_SANDBOX_WIRED = false`,
 * volontairement posé tant que la frontière causale de l'executor n'est pas
 * migrée. Dire « image manquante » à l'utilisateur l'envoie réparer un
 * environnement qui n'a rien à se reprocher, et masque le fait que la
 * vérification est DÉSACTIVÉE PAR CONCEPTION dans cette version.
 * L'ordre des tests va du plus structurel au plus circonstanciel.
 */
export function workspaceSandboxUnreadyReason(): string | null {
  const s = getSandboxStatus();
  const testWired = isExplicitTestWorkspaceSandboxWired();
  const wired = s.realWorkspaceSandboxWired || testWired;
  if (!wired) {
    return "exécution en cage non câblée dans cette version " +
      "(REAL_WORKSPACE_SANDBOX_WIRED=false) — ce n'est pas un défaut de configuration";
  }
  if (!testWired && !s.lifecycleReady) return "runtime lifecycle non prêt ou identité daemon modifiée";
  if (!s.optIn) return "opt-in sandbox absent (BOBY_SANDBOX_ACTIVE)";
  if (!s.dockerAvailable) return `Docker indisponible${s.dockerReason ? ` : ${s.dockerReason}` : ""}`;
  if (!s.dockerRootless) return "daemon Docker non rootless";
  if (!s.workspaceImageAvailable) return `image ${WORKSPACE_IMAGE_NAME} absente`;
  return null;
}

/** Construit les arguments `docker run` communs à toutes les invocations. */
// egressNetwork (Brique 2) : si fourni, la cage tourne sur CE réseau docker (--internal +
// sidecar proxy, cf egress_net.ts) au lieu de --network=none. DÉFAUT undefined → "none"
// strictement inchangé (zéro régression sur tous les appelants actuels). Gated en amont.
function buildBaseRunArgs(repoPathCanonical: string, extraEnv: string[] = [], egressNetwork?: string): string[] {
  return [
    "run", "--rm",
    `--network=${egressNetwork ?? "none"}`,
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--read-only",
    // Le garde isWorkspaceSandboxReady exige Docker rootless : uid 0 dans
    // la cage est mappé sur l'utilisateur du daemon, jamais sur root host.
    // Cet override conserve l'écriture du bind mount ; l'image reste
    // non-root par défaut pour tout lancement hors du runner.
    "--user=0:0",
    "--tmpfs=/tmp:rw,nosuid,nodev,size=64m",
    "--tmpfs=/run:rw,nosuid,nodev,size=8m",
    `--pids-limit=${PIDS_LIMIT}`,
    `--memory=${MEMORY_LIMIT}`,
    `--cpus=${CPUS_LIMIT}`,
    "--workdir=/workspace",
    // Mount UNIQUEMENT le repo canonique. Aucun autre bind.
    `--mount=type=bind,source=${repoPathCanonical},target=/workspace`,
    // Env minimal.
    "--env", "HOME=/tmp",
    "--env", "LANG=C.UTF-8",
    "--env", "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    ...extraEnv.flatMap((e) => ["--env", e]),
  ];
}

/**
 * Exécute une commande allowlistée dans le container. L'appelant DOIT
 * avoir passé assertWriteAllowed avant (writeEnabled=true et repo
 * canonique). Si la sandbox n'est plus prête (race), throw.
 */
export interface RunInSandboxInput extends WorkspaceOutputObservers {
  repoPathCanonical: string;
  commandKey: string;
  timeoutMs?: number;
  /** Annulation propagée : tue le container (SIGTERM→SIGKILL) sur abort. */
  signal?: AbortSignal;
  /**
   * Brique 2 (gated `sandbox.cage_egress.enabled`) : si fourni ET le gate est ON, la cage tourne
   * sur un réseau egress ne joignant QUE cette cible (sidecar proxy, cf egress_net.ts) au lieu de
   * --network=none. Sinon ignoré → comportement actuel (réseau coupé) inchangé.
   */
  egress?: EgressTarget;
  /** Token pour nommer les ressources egress (défaut : UUID). Idéalement l'id de mission/run. */
  runId?: string;
  /** Vérification : copie privée sous bail, sans écriture de la cage dans le workspace source. */
  verificationInput?: boolean;
  /** Export fixe dist, uniquement npm.build dans une copie attestée. */
  staticArtifact?: boolean;
}

export async function runWorkspaceCommandInSandbox(
  input: RunInSandboxInput,
): Promise<SandboxRunResult> {
  if (input.staticArtifact && (!input.verificationInput || input.commandKey !== "npm.build" || input.egress)) {
    throw new Error("artefact : npm.build privé sans egress requis");
  }
  if (!isWorkspaceSandboxReady()) {
    throw new SandboxNotReadyError("isWorkspaceSandboxReady=false", { ...getSandboxStatus() });
  }
  const argv = WORKSPACE_COMMAND_ARGV[input.commandKey];
  if (!argv) {
    throw new Error(`commandKey hors WORKSPACE_COMMAND_ARGV: ${input.commandKey}`);
  }

  // Egress vers la cible : seulement si fourni ET gate ON (défaut OFF → réseau coupé inchangé).
  const egress = input.egress && isCageEgressEnabled() ? input.egress : undefined;
  let handle: EgressHandle | undefined;
  try {
    let network: string | undefined;
    let extraEnv: string[] = [];
    let labelArgs: string[] = [];
    if (egress) {
      // runId TOUJOURS rendu unique par invocation (+UUID) : 2 runs avec un id de mission
      // partagé ne doivent PAS collisionner (sinon le teardown de l'un GC l'autre — codex P2).
      handle = setupEgressNet(egress, `${input.runId ?? "run"}-${randomUUID()}`, {
        writeConfig: makeWriteConfig(EGRESS_CONFIG_DIR), // PrivateTmp-safe (visible du daemon)
      });
      network = handle.internalNetwork;
      extraEnv = handle.proxyEnv;
      // Tag la cage du label egress → teardown la GC même si runDocker rate son cleanup
      // cidfile (race timeout/abort), sinon cage orpheline + réseau non-rm-able (codex P3).
      labelArgs = ["--label", handle.label];
    }
    const baseArgs = buildBaseRunArgs(input.repoPathCanonical, extraEnv, network);
    const fullArgs = [...baseArgs, ...labelArgs, WORKSPACE_IMAGE_NAME, ...argv];
    return await runDockerSousBail(input.repoPathCanonical, fullArgs, input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      undefined, input.signal, MAX_OUTPUT_BYTES, input.verificationInput ?? false, input, input.staticArtifact ?? false);
  } finally {
    handle?.teardown(); // détruit réseaux+sidecar+config même sur erreur/timeout
  }
}

/**
 * Exécute une commande Docker du workspace SOUS BAIL du cycle de vie commun.
 *
 * C'est la « frontière causale » que le contrat de `REAL_WORKSPACE_SANDBOX_WIRED`
 * exigeait (`guards.ts:12-14`) : jusqu'ici cet exécuteur appelait `runDocker`
 * en direct, donc HORS du journal commun. Un signal, un timeout ou un crash du
 * client Docker laissaient un conteneur dont personne ne pouvait dire s'il
 * avait tourné — c'est précisément ce que le verrou refusait de laisser passer.
 *
 * Sous bail, chaque commande est encadrée par deux lectures du MÊME epoch de
 * daemon dédié ; une issue non concluante « taint » le runtime au lieu d'être
 * silencieusement acceptée. Le conteneur porte l'identité du bail (nom + labels
 * `managed`/`run`/`owner`), et `strictCleanupSandboxRun` PROUVE ensuite sa
 * disparition avant que `markClean()` ne déclare la fin acquise.
 *
 * Un bail par commande : `expectedDockerNames()` n'admet qu'une cage par run, et
 * les points d'entrée enchaînent plusieurs conteneurs successifs.
 */
function racinesRuntime() {
  return {
    journalRoot: process.env.BOBY_SANDBOX_RUNTIME_DIR?.trim() || dataPath("sandbox-runtime"),
    keyRoot: process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR?.trim() || dataPath("sandbox-gw-tmp"),
    resultRoot: process.env.BOBY_SANDBOX_RESULT_DIR?.trim() || dataPath("sandbox-results"),
  };
}

/** Runner Docker SYNCHRONE, requis par `strictCleanupSandboxRun`. */
function runDockerSync(args: string[]) {
  const r = spawnSync("docker", args, {
    encoding: "utf8",
    timeout: 30_000,
    env: {
      PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      HOME: process.env.HOME ?? "/home/ubuntu",
      ...(process.env.DOCKER_HOST ? { DOCKER_HOST: process.env.DOCKER_HOST } : {}),
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? "",
    },
  });
  return {
    status: r.status,
    signal: r.signal,
    error: r.error ?? null,
    timedOut: r.error !== undefined && /ETIMEDOUT|timed? ?out/i.test(String(r.error?.message ?? "")),
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

/** Injecte l'identité du bail dans les arguments d'un `docker run`. */
function identiteDuBail(args: string[], lease: SandboxLifecycleLease): string[] {
  if (args[0] !== "run") return args;
  const out = [...args];
  out.splice(
    1,
    0,
    "--name", `boby-sbox-${lease.runId}`,
    "--label", SANDBOX_MANAGED_LABEL,
    "--label", lease.runLabel,
    "--label", `${SANDBOX_OWNER_LABEL_KEY}=${lease.ownerId}`,
  );
  return out;
}

async function runDockerSousBail(
  worktreePath: string,
  args: string[],
  timeoutMs: number,
  stdinData?: string,
  signal?: AbortSignal,
  maxOutputBytes = MAX_OUTPUT_BYTES,
  verificationInput = false,
  observers: WorkspaceOutputObservers = {},
  exportStatic = false,
): Promise<SandboxRunResult> {
  let lease: SandboxLifecycleLease;
  try {
    lease = acquireSandboxLifecycleLease(signal, { ...racinesRuntime(), worktreePath });
  } catch (e) {
    // Aucun bail possible. Le SEUL cas toléré est la porte de test : elle tourne
    // sur un daemon éphémère nommé par nonce, hors runtime Boby, où le cycle de
    // vie commun n'est pas monté. Partout ailleurs — et donc en PRODUCTION — on
    // refuse plutôt que d'exécuter hors journal.
    // Poste sans cage : même la porte de test reste fermée.
    if (verificationInput || isSandboxLifecycleAbsent() || !isExplicitTestWorkspaceSandboxWired()) {
      throw new SandboxNotReadyError(
        `journal lifecycle indisponible : ${(e as Error).message}`,
        { ...getSandboxStatus() },
      );
    }
    return runDocker(args, timeoutMs, stdinData, signal, maxOutputBytes, undefined, observers);
  }
  // Porteur d'objet : l'affectation a lieu dans une closure, l'analyse de flux de
  // TypeScript ne la suit pas sur une variable simple.
  const observe: { valeur: SandboxRunResult | null } = { valeur: null };
  let input: ReturnType<typeof prepareVerificationInput> | null = null;
  let erreurCorps: unknown = null;
  try {
    lease.bindDaemon(runDockerSync);
    if (verificationInput) {
      input = prepareVerificationInput(worktreePath, racinesRuntime().resultRoot, lease.runId, exportStatic);
      const sourceMount = `--mount=type=bind,source=${worktreePath},target=/workspace`;
      const inputMount = `--mount=type=bind,source=${input.path},target=/workspace`;
      args = args.map((arg) => arg === sourceMount ? inputMount : arg);
    }
    const nommes = identiteDuBail(args, lease);
    await lease.runDockerCommandAsync(nommes, async () => {
      const r = await runDocker(nommes, timeoutMs, stdinData, lease.signal, maxOutputBytes, lease, observers);
      observe.valeur = input ? { ...r, contentIdentity: input.contentIdentity } : r;
      return {
        status: r.exitCode,
        signal: r.signal,
        error: null,
        timedOut: r.timedOut,
        stdout: r.stdout,
        stderr: r.stderr,
      };
    });
    if (observe.valeur === null) erreurCorps = new Error("workspace sandbox : commande non observée");
  } catch (e) {
    erreurCorps = e;
  }

  // Revue indépendante (HIGH `sandbox-cleanup-failure-swallowed`) : la première
  // version avalait l'échec de nettoyage dans un `finally` et renvoyait QUAND
  // MÊME le résultat du conteneur. Un run dont la disparition des ressources
  // n'est PAS prouvée aurait donc pu être enregistré comme test « vérifié » —
  // ce qui annule exactement la frontière causale que ce bail installe.
  // Une disparition non prouvée est désormais un ÉCHEC de l'appel.
  let erreurNettoyage: unknown = null;
  try {
    // Aucune lecture/export de sortie tant que la disparition de la cage n'est pas prouvée.
    strictCleanupSandboxRun(lease.runId, lease.ownerId,
      (cleanupArgs) => lease.runDockerCommand(cleanupArgs, runDockerSync));
    if (erreurCorps === null && observe.valeur?.ok && !lease.signal.aborted && exportStatic && input) {
      try { observe.valeur.staticArtifact = collectStaticArtifact(input.path); }
      catch (error) { erreurCorps = error; }
    }
    input?.cleanup();
    input = null;
    lease.markClean();
  } catch (e) {
    // Sans quiescence, conserver entrée + journal pour la réconciliation ; ne rien publier.
    erreurNettoyage = e;
  }
  lease.release();

  // L'erreur du corps prime : elle explique pourquoi le nettoyage a pu échouer.
  if (erreurCorps !== null) throw erreurCorps;
  if (erreurNettoyage !== null) {
    throw new SandboxNotReadyError(
      "disparition des ressources NON PROUVÉE après exécution : " +
      `${(erreurNettoyage as Error).message}`,
      { ...getSandboxStatus(), runId: lease.runId },
    );
  }
  const result = observe.valeur as SandboxRunResult;
  if (lease.signal.aborted) return { ...result, ok: false, cancelled: true, staticArtifact: undefined };
  return result;
}

/**
 * Capture le patch complet du clone moteur, nouveaux fichiers inclus.
 * `git add` peut déclencher des filtres définis par un dépôt hostile : ces
 * opérations restent donc dans la cage sans réseau ni secrets, jamais l'hôte.
 */
export async function collectWorkspaceDiffInSandbox(
  repoPathCanonical: string,
): Promise<string> {
  if (!isWorkspaceSandboxReady()) {
    throw new SandboxNotReadyError("isWorkspaceSandboxReady=false", { ...getSandboxStatus() });
  }
  const addArgs = [
    ...buildBaseRunArgs(repoPathCanonical),
    WORKSPACE_IMAGE_NAME,
    "git", "-c", "core.hooksPath=/dev/null", "add", "-A",
  ];
  const add = await runDockerSousBail(repoPathCanonical, addArgs, DEFAULT_TIMEOUT_MS);
  if (!add.ok) {
    throw new Error(`collect diff: git add refusé (${add.stderr || add.stdout})`);
  }
  const diffArgs = [
    ...buildBaseRunArgs(repoPathCanonical),
    WORKSPACE_IMAGE_NAME,
    "git", "-c", "core.hooksPath=/dev/null",
    "diff", "--cached", "--binary", "--no-color", "--no-ext-diff", "--no-textconv", "HEAD", "--",
  ];
  const diff = await runDockerSousBail(repoPathCanonical, diffArgs, DEFAULT_TIMEOUT_MS, undefined, undefined, MAX_PATCH_BYTES);
  if (!diff.ok) {
    throw new Error(`collect diff: git diff refusé (${diff.stderr || diff.stdout})`);
  }
  if (diff.stdoutTruncated) {
    throw new Error(`collect diff: patch supérieur à ${MAX_PATCH_BYTES} octets`);
  }
  return diff.stdout;
}

/**
 * Applique un patch dans le container : git apply --check puis apply +
 * add -A + commit. Le patch est passé via un fichier mount-only-rw qui
 * vit dans un tmp host, monté en /tmp/patch.diff RO du container.
 *
 * AUCUN git op sur le host.
 */
export interface ApplyInSandboxInput {
  repoPathCanonical: string;
  patchText: string;
  /** Auteur du commit (format "Name <email>"). */
  author: string;
  /** Message du commit. */
  message: string;
  timeoutMs?: number;
}

export interface ApplyInSandboxResult {
  ok: boolean;
  commitSha: string | null;
  /** Pour debug : stdout/stderr des étapes (check/apply/add/commit/rollback). */
  steps: Array<{ name: string; result: SandboxRunResult }>;
  /** Audit Bibi PR5 fix 2 : true si un rollback a été déclenché (apply partiel). */
  rollbackAttempted: boolean;
  /** True si le rollback (git reset --hard + git clean -fd) a réussi. */
  rollbackOk: boolean;
}

export async function applyPatchInSandbox(
  input: ApplyInSandboxInput,
): Promise<ApplyInSandboxResult> {
  if (!isWorkspaceSandboxReady()) {
    throw new SandboxNotReadyError("isWorkspaceSandboxReady=false", { ...getSandboxStatus() });
  }

  // Le patch est passé via STDIN du container (`git apply -`) au lieu
  // d'un bind mount. Raison : boby.service tourne avec PrivateTmp=true,
  // donc tout fichier sous /tmp/ du service vit dans un mount namespace
  // privé invisible du daemon docker rootless (qui voit le /tmp global).
  // → bind mount fail "bind source path does not exist".
  // Stdin contourne ça proprement, pas de fichier intermédiaire host.
  const steps: Array<{ name: string; result: SandboxRunResult }> = [];
  const timeoutMs = input.timeoutMs ?? APPLY_TIMEOUT_MS;

  /**
   * Rollback DANS le container : `git reset --hard HEAD && git clean -fd`.
   * Appelé si une étape post-apply échoue (add/commit) → évite un repo
   * dirty visible côté host. Best-effort : si le rollback échoue lui aussi,
   * on remonte rollbackOk=false (Bibi doit nettoyer manuellement, signalé).
   */
  async function rollback(reason: string): Promise<{ attempted: true; ok: boolean }> {
    const resetArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      WORKSPACE_IMAGE_NAME,
      "git", "reset", "--hard", "HEAD",
    ];
    const resetRes = await runDockerSousBail(input.repoPathCanonical, resetArgs, Math.min(30_000, timeoutMs));
    steps.push({ name: `git.reset.hard (rollback: ${reason})`, result: resetRes });

    const cleanArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      WORKSPACE_IMAGE_NAME,
      "git", "clean", "-fd",
    ];
    const cleanRes = await runDockerSousBail(input.repoPathCanonical, cleanArgs, Math.min(30_000, timeoutMs));
    steps.push({ name: `git.clean.fd (rollback: ${reason})`, result: cleanRes });

    return { attempted: true, ok: resetRes.ok && cleanRes.ok };
  }

  try {
    // 0. Refuse une cible déjà dirty. Le rollback destructif ci-dessous n'est
    // sûr que si HEAD représente exactement l'état initial.
    const statusArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      WORKSPACE_IMAGE_NAME,
      "git", "-c", "core.hooksPath=/dev/null",
      "status", "--porcelain=v1", "--untracked-files=all",
    ];
    const status = await runDockerSousBail(input.repoPathCanonical, statusArgs, timeoutMs);
    steps.push({ name: "git.status.preflight", result: status });
    if (!status.ok || status.stdout.trim().length > 0) {
      return { ok: false, commitSha: null, steps, rollbackAttempted: false, rollbackOk: false };
    }

    // 1. git apply --check (dry-run, repo non modifié si fail)
    //    `docker run -i` + `git apply --check -` lit le patch depuis stdin.
    const checkArgs = [
      "run", "-i",
      ...buildBaseRunArgs(input.repoPathCanonical).slice(1), // drop "run" duplicate
      WORKSPACE_IMAGE_NAME,
      "git", "apply", "--check", "-",
    ];
    const check = await runDockerSousBail(input.repoPathCanonical, checkArgs, timeoutMs, input.patchText);
    steps.push({ name: "git.apply.check", result: check });
    if (!check.ok) {
      // Aucun apply réel → pas de rollback nécessaire.
      return { ok: false, commitSha: null, steps, rollbackAttempted: false, rollbackOk: false };
    }

    // 2. git apply réel — à partir d'ici le repo PEUT être modifié si fail
    //    en aval → rollback si add/commit échoue.
    const applyArgs = [
      "run", "-i",
      ...buildBaseRunArgs(input.repoPathCanonical).slice(1),
      WORKSPACE_IMAGE_NAME,
      "git", "apply", "-",
    ];
    const applyRes = await runDockerSousBail(input.repoPathCanonical, applyArgs, timeoutMs, input.patchText);
    steps.push({ name: "git.apply", result: applyRes });
    if (!applyRes.ok) {
      // Si apply échoue après --check OK (race / fs issue), on rollback
      // par sécurité au cas où le repo serait partiellement modifié.
      const rb = await rollback("apply-fail-after-check-ok");
      return { ok: false, commitSha: null, steps, rollbackAttempted: rb.attempted, rollbackOk: rb.ok };
    }

    // 3. git add -A
    const addArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      WORKSPACE_IMAGE_NAME,
      "git", "add", "-A",
    ];
    const addRes = await runDockerSousBail(input.repoPathCanonical, addArgs, timeoutMs);
    steps.push({ name: "git.add", result: addRes });
    if (!addRes.ok) {
      // Le repo est dans un état "apply OK, add KO" → repo dirty. Rollback.
      const rb = await rollback("add-fail-after-apply-ok");
      return { ok: false, commitSha: null, steps, rollbackAttempted: rb.attempted, rollbackOk: rb.ok };
    }

    // 4. git commit (auteur + message contrôlés).
    const commitArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      "--env", `GIT_AUTHOR_NAME=${input.author.split("<")[0].trim() || "boby"}`,
      "--env", `GIT_AUTHOR_EMAIL=${extractEmail(input.author)}`,
      "--env", `GIT_COMMITTER_NAME=boby`,
      "--env", `GIT_COMMITTER_EMAIL=boby@local`,
      WORKSPACE_IMAGE_NAME,
      "git", "commit", "-q", "-m", input.message,
    ];
    const commitRes = await runDockerSousBail(input.repoPathCanonical, commitArgs, timeoutMs);
    steps.push({ name: "git.commit", result: commitRes });
    if (!commitRes.ok) {
      // Repo "apply OK, add OK, commit KO" → fichiers stagés mais pas commités.
      // Rollback : git reset --hard HEAD revient à l'état pré-apply ET
      // unstage tout, puis git clean -fd retire les nouveaux fichiers.
      const rb = await rollback("commit-fail-after-add-ok");
      return { ok: false, commitSha: null, steps, rollbackAttempted: rb.attempted, rollbackOk: rb.ok };
    }

    // 5. git rev-parse HEAD pour récupérer le sha
    const revArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      WORKSPACE_IMAGE_NAME,
      "git", "rev-parse", "HEAD",
    ];
    const revRes = await runDockerSousBail(input.repoPathCanonical, revArgs, timeoutMs);
    steps.push({ name: "git.rev_parse_head", result: revRes });
    if (!revRes.ok) {
      // Le commit existe (étape 4 OK) mais on ne peut pas lire HEAD →
      // anomalie. Pas de rollback : on ne veut pas perdre le commit valide.
      return { ok: false, commitSha: null, steps, rollbackAttempted: false, rollbackOk: false };
    }
    const commitSha = revRes.stdout.trim();
    return { ok: true, commitSha, steps, rollbackAttempted: false, rollbackOk: false };
  } catch (err) {
    // Failsafe : si une exception inattendue remonte (réseau docker,
    // OOM client, etc.), on retourne un résultat propre. Pas de
    // ressource à cleanup (plus de tmp file patch).
    throw err;
  }
}

function extractEmail(author: string): string {
  const m = /<([^>]+)>/.exec(author);
  if (m) return m[1];
  // Format "agent-id" sans email → on fabrique un email pseudo local.
  return `${author.replace(/[^a-zA-Z0-9._-]/g, "_")}@boby.local`;
}

/**
 * Spawn `docker run` avec args complets. CRITIQUE (audit Bibi PR5 fix 1) :
 *   - écrit un cidfile (mode 0600) que docker remplit au start du container
 *   - au timeout : lit le CID puis `docker kill --signal=SIGTERM <cid>`
 *     puis SIGKILL après 2s. Tuer juste le process client ne tuait pas
 *     le container côté daemon → leak ressources.
 *   - cleanup garanti (try/finally) du cidfile + dir tmp 0700.
 *
 * Capture stdout/stderr cap 256KB/stream, retourne SandboxRunResult.
 */
function runDocker(
  args: string[],
  timeoutMs: number,
  stdinData?: string,
  signal?: AbortSignal,
  maxOutputBytes = MAX_OUTPUT_BYTES,
  lease?: SandboxLifecycleLease,
  observers: WorkspaceOutputObservers = {},
): Promise<SandboxRunResult> {
  // 1. Allouer le cidfile DANS un tmp dir 0700, fichier qui n'existe pas
  //    encore (docker --cidfile refuse un fichier existant — c'est lui qui
  //    le crée). Le dir est 0700, le fichier sera créé par docker.
  const cidDir = mkdtempSync(join(tmpdir(), "boby-cid-"));
  const cidPath = join(cidDir, "cid");

  // 2. Inject --cidfile juste après "run" pour qu'il s'applique au container.
  //    Si args[0] n'est pas "run", on l'ajoute en tête défensivement.
  const withCid: string[] = (() => {
    if (args[0] === "run") {
      const out = [...args];
      out.splice(1, 0, "--cidfile", cidPath);
      return out;
    }
    return ["--cidfile", cidPath, ...args];
  })();

  const dockerEnv = {
    PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/home/ubuntu/bin",
    HOME: process.env.HOME ?? "/home/ubuntu",
    ...(process.env.DOCKER_HOST ? { DOCKER_HOST: process.env.DOCKER_HOST } : {}),
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? "",
  };

  return new Promise((resolve) => {
    const t0 = Date.now();
    // Si stdinData fourni, on ouvre un pipe stdin (sinon "ignore" pour
    // ne pas leak un fd inutile).
    const child = spawn("docker", withCid, {
      stdio: [stdinData !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
      env: dockerEnv,
    });
    if (stdinData !== undefined && child.stdin) {
      // git apply via stdin exige un patch terminé par "\n", sinon
      // il rejette le format comme "corrupt patch at line N".
      const payload = stdinData.endsWith("\n") ? stdinData : stdinData + "\n";
      child.stdin.on("error", () => {}); // EPIPE : docker a quitté sans lire ; le code de sortie porte l'échec
      child.stdin.write(payload);
      child.stdin.end();
    }

    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    let stdoutBuf = "";
    let stderrBuf = "";
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    let cancelled = false;
    let outputObserverFailed = false;
    let controlFailed = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let killTimer: NodeJS.Timeout | null = null;
    let resolved = false;

    function finish(result: SandboxRunResult): void {
      const stdoutTail = stdoutDecoder.end();
      const stderrTail = stderrDecoder.end();
      if (stdoutTail) { result.stdout += stdoutTail; notify(observers.onStdout, stdoutTail); }
      if (stderrTail) { result.stderr += stderrTail; notify(observers.onStderr, stderrTail); }
      result.outputObserverFailed = outputObserverFailed;
      if (outputObserverFailed) result.ok = false;
      if (resolved) return;
      resolved = true;
      try { signal?.removeEventListener("abort", onAbort); } catch { /* */ }
      // Cleanup garanti du cidfile + dir tmp.
      try { rmSync(cidDir, { recursive: true, force: true }); } catch { /* */ }
      resolve(result);
    }

    function dockerKillContainer(signal: "SIGTERM" | "SIGKILL"): void {
      // Lire le CID du fichier (docker l'écrit dès que le container démarre).
      let cid = "";
      try {
        cid = readFileSync(cidPath, "utf8").trim();
      } catch {
        // cidfile pas encore écrit (container démarrage). Si on peut, on
        // attend brièvement puis ré-essaie une fois.
        return;
      }
      if (!cid || !/^[a-f0-9]{12,}$/.test(cid)) return;
      // signal=SIGTERM ou SIGKILL ciblé au container côté daemon.
      const killArgs = ["kill", "--signal", signal, cid];
      const kill = (commandArgs: string[]) => spawnSync("docker", commandArgs, {
        env: dockerEnv, timeout: 5_000, encoding: "utf8", stdio: "ignore",
      });
      try {
        if (lease) lease.runDockerCommand(killArgs, kill);
        else kill(killArgs);
      } catch { controlFailed = true; } // Le client reste annulable ; le cleanup sous bail tranche ensuite.
    }

    const timer = setTimeout(() => {
      timedOut = true;
      // Tue le container côté daemon (pas juste le client).
      dockerKillContainer("SIGTERM");
      // Backup : tue aussi le process client pour libérer le wait().
      try { child.kill("SIGTERM"); } catch { /* */ }
      killTimer = setTimeout(() => {
        dockerKillContainer("SIGKILL");
        try { child.kill("SIGKILL"); } catch { /* */ }
      }, 2_000);
    }, timeoutMs);

    // Annulation externe (engine run stoppé) : même séquence que le timeout —
    // on tue le CONTAINER côté daemon, pas juste le client (sinon il survit).
    // Corrige la régression d'annulation du verify isolé (audit Codex P2).
    const onAbort = (): void => {
      cancelled = true;
      dockerKillContainer("SIGTERM");
      try { child.kill("SIGTERM"); } catch { /* */ }
      if (!killTimer) {
        killTimer = setTimeout(() => {
          dockerKillContainer("SIGKILL");
          try { child.kill("SIGKILL"); } catch { /* */ }
        }, 2_000);
      }
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }

    const notify = (observer: ((chunk: string) => void) | undefined, text: string): void => {
      try { observer?.(text); } catch { outputObserverFailed = true; }
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      const room = Math.max(0, maxOutputBytes - stdoutBytes);
      const text = stdoutDecoder.write(chunk.subarray(0, room));
      stdoutBuf += text;
      stdoutBytes += Math.min(chunk.length, room);
      if (text) notify(observers.onStdout, text);
      if (chunk.length > room) stdoutTruncated = true;
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const room = Math.max(0, maxOutputBytes - stderrBytes);
      const text = stderrDecoder.write(chunk.subarray(0, room));
      stderrBuf += text;
      stderrBytes += Math.min(chunk.length, room);
      if (text) notify(observers.onStderr, text);
      if (chunk.length > room) stderrTruncated = true;
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      const durationMs = Date.now() - t0;
      finish({
        ok: code === 0 && signal === null && !timedOut && !cancelled && !outputObserverFailed && !controlFailed,
        cancelled,
        outputObserverFailed,
        exitCode: typeof code === "number" ? code : null,
        signal,
        timedOut,
        stdout: stdoutBuf,
        stderr: stderrBuf,
        stdoutTruncated,
        stderrTruncated,
        durationMs,
      });
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      finish({
        ok: false,
        exitCode: null,
        signal: null,
        timedOut: false,
        stdout: stdoutBuf,
        stderr: `docker spawn error: ${err.message}`,
        cancelled,
        outputObserverFailed,
        stdoutTruncated,
        stderrTruncated,
        durationMs: Date.now() - t0,
      });
    });
  });
}

/** Construit le tableau d'args (utile aux tests pour vérifier --cidfile). */
function buildRunArgsWithCidfile(args: string[], cidPath: string): string[] {
  if (args[0] === "run") {
    const out = [...args];
    out.splice(1, 0, "--cidfile", cidPath);
    return out;
  }
  return ["--cidfile", cidPath, ...args];
}

// Exports pour tests.
export const _internals = {
  endpointTestEphemere,
  runDocker,
  buildBaseRunArgs,
  extractEmail,
  buildRunArgsWithCidfile,
  isCageEgressEnabled,
  isExplicitTestWorkspaceSandboxWired,
};
// Re-export du spawn standard pour mocker en tests (DI module-level si besoin).
export { execFileP as _execFileP };
