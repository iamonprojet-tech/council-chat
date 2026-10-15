// Sandbox Docker pour l'agent runner (T#S2 boby v3).
//
// Pourquoi : sur main, agentBuilder lance un STUB qui crée un fichier
// boby-task.md. Si on active un vrai agent IA (claude/codex/agy) sans
// isolation, on a une arbitrary-code-exec via prompt Telegram → tout
// le VPS est compromis. Ce module enveloppe l'exécution dans un
// container Docker isolé.
//
// Architecture verrouillée (cf AGENTS.md, INFRA_ARCHITECTURE_v1) :
//   - Docker rootless souhaité, fallback à docker normal si pas dispo.
//   - `--network=none` → zero outbound.
//   - `--cap-drop=ALL` + `--security-opt=no-new-privileges`.
//   - mémoire/CPU caps explicites.
//   - tmpfs /tmp en RW, rootfs read-only.
//   - Bind mount UNIQUE : le worktree en /workspace (RW).
//   - User non-root (UID 1000) qui matche le owner du worktree host.
//   - tini PID 1 (fourni par l'image) → reap propre.
//
// 3 profils prévus : saas-test, asset-render, hostile-cyber. S1 livre
// uniquement saas-test ; les autres viendront avec leur Dockerfile.
//
// Le module expose :
//   - `runInSandbox(opts)` → shape de retour identique à spawnWithTimeout
//     du runner, donc drop-in replacement.
//   - `isDockerAvailable()` → utile pour les tests + le toggle env
//     BOBY_ENABLE_SANDBOX (refuse de démarrer si Docker absent).
//   - `buildDockerArgs(opts)` → exporté pour tests unitaires sans
//     toucher Docker.

import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  makeWriteKey,
  setupSandboxGateway,
  type CmdRunner,
  type SandboxGatewayHandle,
} from "./sandbox_gateway.ts";
import {
  acquireSandboxLifecycleLease,
  initializeSandboxLifecycleRuntime,
  isSandboxLifecycleAbsent,
  SANDBOX_ABSENT_MESSAGE,
  SANDBOX_MANAGED_LABEL,
  strictCleanupSandboxRun,
  type SandboxLifecycleLease,
} from "./sandbox_lifecycle.ts";
import {
  normalizeSpawnSyncResult,
  type DockerCommandResult,
  type DockerTransportUnknownKind,
} from "./docker_transport.ts";
import {
  assertDedicatedRuntimeRoot,
  importSealedWorkspace,
  prepareSealedWorkspace,
  SealedWorkspaceImportError,
  type SealedWorkspaceArtifact,
} from "./sealed_workspace.ts";
import { dataPath } from "../data_root.ts";

/** Profils de sandbox supportés. S1 = saas-test uniquement. */
export type SandboxProfile = "saas-test" | "asset-render" | "hostile-cyber";
// BOBY_HOOK_TOKEN (spec 008) : jeton par run du pont hooks, transmis au client Docker
// par son env (`-e CLÉ` sans valeur) pour ne jamais figurer dans l'argv `docker run`.
const CAGE_AUTH_ENV_KEYS = new Set(["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "BOBY_AUTH_GATEWAY_TOKEN", "BOBY_HOOK_TOKEN"]);

/** Liste runtime des profils valides (pour validation des inputs externes). */
const VALID_PROFILES: readonly SandboxProfile[] = [
  "saas-test",
  "asset-render",
  "hostile-cyber",
];

export interface SandboxRunOptions {
  /** Profil → choisit l'image Docker. S1 = "saas-test" only. */
  profile?: SandboxProfile;
  /** Chemin host du worktree à monter en RW dans le container. */
  worktreePath: string;
  /** Mode du bind `/workspace` : écriture agent, lecture seule reviewer. */
  workspaceMode?: "rw" | "ro";
  /**
   * Interne au runner : courier de patch d'un workspace RW scellé. Les appels
   * produit ne le fournissent jamais eux-mêmes ; `runInSandbox` le crée dans
   * une racine 0700 dédiée puis l'efface après import vérifié.
   */
  sealedWorkspace?: {
    sourceArchivePath: string;
    sourceArchiveSha256: string;
    patchPath: string;
    manifestPath: string;
    baseSha: string;
  };
  /** Commande à exécuter dans le container (binaire). */
  command: string;
  /** Args de la commande. */
  args: readonly string[];
  /** Timeout dur en ms (default 5 min). Tué après timeout. */
  timeoutMs?: number;
  /** Env vars passées DANS le container (whitelist explicite). */
  env?: Record<string, string>;
  /**
   * Si présent, écrit dans le stdin du container (`docker run -i`). Sert à passer
   * le prompt agent SANS le mettre en argv (qui serait loggé dans l'audit — fuite
   * d'input externe, audit Codex). claude `-p` sans prompt-arg lit le stdin.
   */
  stdin?: string;
  /** Tag de l'image Docker (override pour tests). */
  imageTag?: string;
  /** Cap mémoire (Docker syntax, ex "1g"). Default "1g". */
  memoryLimit?: string;
  /** Cap CPU (ex "1" pour 1 core). Default "1". */
  cpuLimit?: string;
  /** Binaire docker (override pour tests). Default "docker". */
  dockerBin?: string;
  /** Si true, n'utilise PAS sudo même si docker n'est accessible que via sudo. */
  noSudo?: boolean;
  /** Refuse toute exécution si le daemon n'est pas explicitement rootless. */
  requireRootless?: boolean;
  /** Annulation coopérative : tue le container et le client Docker. */
  signal?: AbortSignal;
  /** Streaming borné vers l'appelant ; les buffers complets restent capés. */
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  /**
   * UID:GID à utiliser pour `--user` dans le container. Par défaut, on
   * lit le owner du `worktreePath` côté host et on le passe au container
   * pour que les écritures dans /workspace aient les bonnes perms.
   *
   * Cas particulier rootless (audit Codex P1) : en Docker rootless, le
   * mapping userns fait que `container UID 0 == host service user`, donc
   * pour que les écritures atterrissent en owner-host correct, il faut
   * passer `--user 0:0` (root DANS le container, mais c'est en réalité
   * le user host non-priv via le mapping).
   *
   * Valeurs spéciales :
   *   - "auto" (default) : stat() le worktreePath et utilise son owner.
   *   - "host" : alias pour "auto".
   *   - "rootless" : "0:0" (root dans le namespace user du container).
   *   - "1000:1000" / "uid:gid" : valeur littérale (legacy).
   *   - null : ne pas passer --user (Docker choisit le user par défaut
   *     défini dans l'image, ici UID 1000 pour saas-test).
   */
  user?: "auto" | "host" | "rootless" | string | null;
  /**
   * Chemin host du `.git` (souvent un dir ; pour les git worktrees, le
   * `.git` du worktree est un FICHIER pointant vers `<repo>/.git/worktrees/<id>`).
   * Si fourni, monte ce path en read-only dans le container pour que
   * `git status` / `git diff` fonctionnent (audit Codex P2).
   *
   * Par défaut : auto-détection si `worktreePath/.git` est un fichier
   * gitdir → on remonte le dir parent du gitdir cible.
   */
  gitdirMount?: string | null;
  /**
   * Réseau Docker de la cage. Défaut "none" (zéro sortie). Le câblage gateway
   * (cf egressGateway) le remplace par le réseau --internal de la topologie.
   * Validé strictement (anti-injection de flag).
   */
  network?: string;
  /** Label docker apposé sur la cage (GC par label de la topologie gateway). */
  label?: string;
  /** Identité interne de la lease lifecycle ; jamais fournie par un caller. */
  runtimeRunId?: string;
  /** Owner persistant interne de l'instance Boby ; jamais fourni par un caller. */
  runtimeOwnerId?: string;
  /** Nom déterministe interne de la cage, lié à runtimeRunId. */
  cageName?: string;
  /**
   * Câblage egress souverain (P0 brique 4). Si présent, runInSandbox monte la
   * topologie cage+gateway (cf sandbox_gateway.ts) : la cage tourne sur le réseau
   * --internal et reçoit ANTHROPIC_BASE_URL→gateway + une clé FACTICE (= token run) ;
   * la VRAIE clé reste dans le sidecar gateway, jamais dans la cage.
   */
  egressGateway?: {
    /** Vraie clé du provider (va au gateway, jamais à la cage). */
    apiKey: string;
    /** Quota requêtes du gateway. Défaut 0 = illimité. */
    maxRequests?: number;
    /** Racine dédiée, canonique et VISIBLE du daemon pour le fichier-clé. */
    keyDir: string;
    /**
     * Provider de l'upstream : "anthropic" (défaut, claude → ANTHROPIC_BASE_URL,
     * x-api-key) ou "openai" (codex → OPENAI_BASE_URL, Bearer). Pilote les vars
     * d'env injectées dans la cage ET le strip défensif des credentials entrants.
     */
    provider?: "anthropic" | "openai";
  };
  /**
   * Spec 008 — pont hooks CLI : bind-monte le socket Unix du pont sur
   * /run/boby/hooks.sock et le dossier run (shim + settings) sur /run/boby/shim (RO).
   * Un socket Unix bind-monté ne dépend pas du réseau de la cage (--internal / none).
   */
  hookBridge?: { socketPath: string; shimDir: string };
}

export interface SandboxRunResult {
  exitCode: number | null;
  signal: string | null;
  error: Error | null;
  timedOut: boolean;
  cancelled: boolean;
  transportUnknown: boolean;
  transportUnknownKind: DockerTransportUnknownKind | null;
  stdout: string;
  stderr: string;
  /** Commande Docker complète exécutée (utile pour audit/debug). */
  invocation: string;
  /** Preuve issue du courier scellé ; undefined pour un workspace RO. */
  workspaceChanged?: boolean;
}

/** Env minimal du client Docker : aucune clé fournisseur n'atteint son process. */
export function dockerClientEnv(source?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (source === undefined) source = process.env;
  return {
    PATH: source.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    HOME: source.HOME ?? "/home/ubuntu",
    ...(source.DOCKER_HOST ? { DOCKER_HOST: source.DOCKER_HOST } : {}),
    ...(source.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: source.XDG_RUNTIME_DIR } : {}),
  };
}

export function securityOptionsAreRootless(raw: string): boolean {
  try {
    const values = JSON.parse(raw);
    return Array.isArray(values) && values.some((value) =>
      value === "rootless" || value === "name=rootless");
  } catch {
    return false;
  }
}

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const STDOUT_CAP = 64 * 1024;
const MEM_CAP = STDOUT_CAP * 2;

const PROFILE_IMAGES: Record<SandboxProfile, string> = {
  "saas-test": "boby/sandbox-saas-test:latest",
  "asset-render": "boby/sandbox-asset-render:latest",
  "hostile-cyber": "boby/sandbox-hostile-cyber:latest",
};

/** Workspace mount path inside container. */
const WORKSPACE = "/workspace";
/** Spec 008 — chemins du pont hooks vus depuis la cage (alignés sur cli_hooks/server.ts). */
export const HOOK_BRIDGE_CAGE_SOCKET = "/run/boby/hooks.sock";
export const HOOK_BRIDGE_CAGE_SHIM_DIR = "/run/boby/shim";

/**
 * Construit la liste d'arguments Docker (sans le binaire `docker` lui-même).
 * Exporté pour tester sans toucher Docker.
 *
 * Sécurité :
 *   - `--network=none` : zero outbound, agent ne peut pas exfiltrer ni
 *     télécharger de payload.
 *   - `--cap-drop=ALL` : zero capability Linux (pas de ptrace, pas de
 *     mount, etc.).
 *   - `--security-opt=no-new-privileges` : un binaire setuid dans le
 *     container ne peut pas escalader.
 *   - `--read-only` : rootfs immuable, écritures uniquement dans
 *     /workspace (bind mount) et /tmp (tmpfs).
 *   - `--tmpfs /tmp:rw,size=64m,mode=1777` : scratch space sain.
 *   - `--user 1000:1000` : pas root dans le container.
 *   - `--rm` : container détruit après run, pas de trace persistante.
 *   - `--memory` + `--cpus` : caps explicites contre déni de service.
 *   - `--pids-limit` : limite forks pour éviter fork bomb.
 */
export function buildDockerArgs(opts: SandboxRunOptions): string[] {
  // Audit agy P2 : valider le profil AVANT le fallback imageTag. Sinon un
  // caller peut passer profile: "unknown" + imageTag: "foo" et bypass la
  // protection (le check `!image` ne fire pas car imageTag fourni).
  if (opts.profile !== undefined && !VALID_PROFILES.includes(opts.profile)) {
    throw new Error(
      `buildDockerArgs: profile invalide "${opts.profile}" (attendu: ${VALID_PROFILES.join("|")})`,
    );
  }
  const profile = opts.profile ?? "saas-test";
  const image = opts.imageTag ?? PROFILE_IMAGES[profile];
  if (!image) {
    throw new Error(`buildDockerArgs: profile inconnu "${profile}"`);
  }

  // Refuse les chemins relatifs : ils dépendraient de cwd côté host, ce
  // qui est imprévisible quand le runner est appelé depuis un service
  // systemd vs depuis les tests. On exige un absolu explicite.
  if (!opts.worktreePath.startsWith("/")) {
    throw new Error(
      `buildDockerArgs: worktreePath doit être absolu (${opts.worktreePath})`,
    );
  }
  const worktreeAbs = resolve(opts.worktreePath);
  // Anti-traversal trivial : refuse les chemins qui contiennent ":" qui
  // casserait la syntaxe -v host:container:opts.
  if (worktreeAbs.includes(":")) {
    throw new Error(`buildDockerArgs: worktreePath ne doit pas contenir ":" (${worktreeAbs})`);
  }

  const mem = opts.memoryLimit ?? "1g";
  const cpu = opts.cpuLimit ?? "1";
  // Valide strictement le format Docker pour memory/cpu — sinon un
  // caller malveillant pourrait injecter " --privileged" dans la cmd.
  if (!/^[0-9]+(\.[0-9]+)?[bkmg]?$/i.test(mem)) {
    throw new Error(`buildDockerArgs: memoryLimit invalide "${mem}"`);
  }
  if (!/^[0-9]+(\.[0-9]+)?$/.test(cpu)) {
    throw new Error(`buildDockerArgs: cpuLimit invalide "${cpu}"`);
  }
  // Valide l'imageTag pour éviter injection de flags via le tag.
  // SECURITY (audit Codex P2 nuit 22-mai) : rejeter aussi les tags qui
  // commencent par "-" — la regex courante les accepterait, et Docker
  // les parse comme des flags (`docker run ... --privileged` au lieu
  // d'image name).
  if (!/^[a-zA-Z0-9_./:@-]+$/.test(image) || image.startsWith("-")) {
    throw new Error(`buildDockerArgs: imageTag invalide "${image}"`);
  }

  // Réseau : "none" par défaut (zéro sortie). Le câblage gateway passe le réseau
  // --internal de la topologie. Validation stricte anti-injection de flag.
  const network = opts.network ?? "none";
  if (!/^[a-zA-Z0-9_.-]+$/.test(network) || network.startsWith("-")) {
    throw new Error(`buildDockerArgs: network invalide "${network}"`);
  }

  const args: string[] = [
    "run",
    "--rm",
    "--pull=never",
    "--log-driver=none",
    "--label", SANDBOX_MANAGED_LABEL,
    `--network=${network}`,
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--read-only",
    "--tmpfs", "/tmp:rw,nosuid,nodev,exec,size=64m,nr_inodes=8000,mode=1777",
    `--memory=${mem}`,
    `--memory-swap=${mem}`,
    `--cpus=${cpu}`,
    "--pids-limit=256",
    // A 32 MiB incompressible blob needs a little more than 32 MiB as a loose
    // Git object.  The logical result/file contract remains strictly 32 MiB.
    "--ulimit=fsize=34603008:34603008",
  ];

  if (opts.runtimeRunId !== undefined) {
    if (!/^[a-f0-9]{32}$/.test(opts.runtimeRunId)) {
      throw new Error("buildDockerArgs: runtimeRunId invalide");
    }
    args.push("--label", `boby.sandbox.run=${opts.runtimeRunId}`);
  }
  if (opts.runtimeOwnerId !== undefined) {
    if (!/^[a-f0-9]{32}$/.test(opts.runtimeOwnerId)) {
      throw new Error("buildDockerArgs: runtimeOwnerId invalide");
    }
    args.push(
      "--label", `boby.sandbox.owner=${opts.runtimeOwnerId}`,
      "--label", "boby.sandbox.kind=cage",
    );
  }
  if (opts.cageName !== undefined) {
    if (!/^boby-sbox-[a-f0-9]{32}$/.test(opts.cageName)) {
      throw new Error("buildDockerArgs: cageName invalide");
    }
    args.push("--name", opts.cageName);
  }

  // -i : garde stdin ouvert pour pouvoir y écrire le prompt (anti-fuite argv/audit).
  if (opts.stdin !== undefined) {
    args.push("-i");
  }

  // Label (GC par label de la topologie gateway).
  if (opts.label) {
    if (!/^[a-zA-Z0-9_.=-]+$/.test(opts.label)) {
      throw new Error(`buildDockerArgs: label invalide "${opts.label}"`);
    }
    args.push("--label", opts.label);
  }

  // --- Choix du user (audit Codex P1) -------------------------------------
  // En rootless Docker, container UID 0 ↔ host service user (qui owns
  // le worktree). En rootful, container UID == host UID directement.
  // On lit l'owner du worktree par défaut, mais on accepte un override
  // explicite via opts.user pour cas d'install non-standard.
  const userSpec = resolveUserSpec(opts.user, worktreeAbs);
  if (userSpec !== null) {
    if (!/^[0-9]+(:[0-9]+)?$/.test(userSpec)) {
      throw new Error(`buildDockerArgs: user invalide "${userSpec}" (attendu uid ou uid:gid)`);
    }
    args.push("--user", userSpec);
  }

  const workspaceMode = opts.workspaceMode ?? "rw";
  if (workspaceMode !== "rw" && workspaceMode !== "ro") {
    throw new Error(`buildDockerArgs: workspaceMode invalide "${String(workspaceMode)}"`);
  }
  if (workspaceMode === "rw" && userSpec !== "0:0") {
    throw new Error("buildDockerArgs: superviseur RW exige le user rootless 0:0");
  }
  const sealed = opts.sealedWorkspace;
  if (workspaceMode === "rw") {
    if (!sealed || !/^[0-9a-f]{40,64}$/.test(sealed.baseSha) ||
        !/^[0-9a-f]{64}$/.test(sealed.sourceArchiveSha256)) {
      throw new Error("buildDockerArgs: workspace RW exige un courier scellé");
    }
    for (const outputPath of [sealed.sourceArchivePath, sealed.patchPath, sealed.manifestPath]) {
      const outputInfo = lstatSync(outputPath);
      if (resolve(outputPath) !== outputPath || !outputInfo.isFile() || outputInfo.isSymbolicLink()) {
        throw new Error("buildDockerArgs: courier scellé invalide");
      }
    }
    args.push(
      "--cap-add=CHOWN",
      "--cap-add=SETUID",
      "--cap-add=SETGID",
      "--cap-add=SETPCAP",
      "--cap-add=KILL",
      // sealed_workspace borne l'arbre à 25k nœuds logiques. 50k garde une
      // marge dure pour .git, les temporaires et le travail courant de l'agent.
      "--tmpfs", `${WORKSPACE}:rw,exec,nosuid,nodev,size=256m,nr_inodes=50000,mode=0755`,
      // Baseline (jusqu'à 96 MiB) + objets résultat + patch temporaire vivent
      // ensemble ici. 128 MiB/12k inodes est mathématiquement insuffisant à la
      // frontière autorisée ; 256 MiB/50k couvre arbres+blobs sous le contrat
      // structurel de 25k avec une marge fixe.
      "--tmpfs", "/control:rw,nosuid,nodev,size=256m,nr_inodes=50000,mode=0700",
      "-v", `${sealed.sourceArchivePath}:/run/boby-source.tar:ro`,
      "-v", `${sealed.patchPath}:/run/boby-workspace.patch:rw`,
      "-v", `${sealed.manifestPath}:/run/boby-workspace-manifest.json:rw`,
      "-w", WORKSPACE,
    );
  } else {
    if (sealed) throw new Error("buildDockerArgs: courier interdit en lecture seule");
    args.push("-v", `${worktreeAbs}:${WORKSPACE}:ro`, "-w", WORKSPACE);
  }

  // Le worktree est RW, mais son pointeur `.git` doit rester immuable. Sans
  // ce remount, un agent pouvait remplacer le fichier par un `gitdir:` vers
  // un chemin hôte, puis faire suivre ce pointeur aux opérations Git post-run.
  const dotGit = join(worktreeAbs, ".git");
  if (workspaceMode === "ro") {
    try {
      if (statSync(dotGit).isFile()) {
        args.push("-v", `${dotGit}:${WORKSPACE}/.git:ro`);
      }
    } catch {
      // Un dossier normal `.git` reste couvert par le mount worktree. Les vrais
      // worktrees Git ont un fichier ; l'executor vérifiera ce prérequis.
    }
  }

  // --- Mount du .git "vrai" pour git worktrees (audit Codex P2) -----------
  // Les worktrees Git ont un `.git` qui est un fichier "gitdir: /path/to/.git/worktrees/<id>".
  // Sans mount du dir parent, `git status` dans le container échoue car
  // le path absolu pointé par gitdir n'existe pas côté container.
  const gitdirMount = workspaceMode === "ro"
    ? resolveGitdirMount(opts.gitdirMount, worktreeAbs)
    : null;
  if (gitdirMount) {
    // Read-only volontairement : l'agent n'a pas à écrire dans le repo
    // principal. Si un commit est nécessaire, il sera fait côté host
    // après review.
    args.push("-v", `${gitdirMount}:${gitdirMount}:ro`);
  }

  // Spec 008 — pont hooks CLI : socket du pont + dossier run (shim/settings) en RO.
  if (opts.hookBridge) {
    for (const [label, p] of [["socketPath", opts.hookBridge.socketPath], ["shimDir", opts.hookBridge.shimDir]] as const) {
      if (!p.startsWith("/") || resolve(p) !== p || p.includes(":") || /[\r\n\0]/.test(p)) {
        throw new Error(`buildDockerArgs: hookBridge.${label} invalide`);
      }
    }
    args.push(
      "-v", `${opts.hookBridge.socketPath}:${HOOK_BRIDGE_CAGE_SOCKET}`,
      "-v", `${opts.hookBridge.shimDir}:${HOOK_BRIDGE_CAGE_SHIM_DIR}:ro`,
    );
  }

  // Whitelist d'env vars (jamais le PATH host, jamais les secrets).
  // L'agent doit recevoir uniquement ce qu'on liste explicitement.
  if (opts.env) {
    for (const [k, v] of Object.entries(opts.env)) {
      if (!/^[A-Z_][A-Z0-9_]*$/i.test(k)) {
        throw new Error(`buildDockerArgs: env key invalide "${k}"`);
      }
      // Refuse les newlines / NULs dans la valeur — pourraient être
      // interprétés par docker run comme une nouvelle directive.
      if (/[\r\n\0]/.test(v)) {
        throw new Error(`buildDockerArgs: env value contient un caractère interdit pour "${k}"`);
      }
      args.push("-e", CAGE_AUTH_ENV_KEYS.has(k) ? k : `${k}=${v}`);
    }
  }

  args.push(
    image,
    ...(workspaceMode === "rw" ? ["/usr/local/bin/boby-workspace-supervisor"] : []),
    opts.command,
    ...opts.args,
  );
  return args;
}

/**
 * Détecte si `docker` est utilisable (binaire présent + daemon répond
 * via `docker version`). Idempotent, sans side effect.
 *
 * Cherche d'abord `docker` direct ; si la commande existe mais le
 * daemon refuse (perm denied), retombe sur `sudo docker` UNE FOIS.
 */
export interface DockerAvailability {
  available: boolean;
  binary: string | null; // ex "docker" ou "sudo docker"
  useSudo: boolean;
  reason?: string;
}

export function isDockerAvailable(opts?: {
  noSudo?: boolean;
  dockerBin?: string;
  sourceEnv?: NodeJS.ProcessEnv;
}): DockerAvailability {
  if (opts === undefined) opts = {};
  const bin = opts.dockerBin ?? "docker";
  const env = dockerClientEnv(opts.sourceEnv);
  const direct = spawnSync(bin, ["version", "--format", "{{.Server.Version}}"], {
    encoding: "utf8",
    timeout: 3000,
    env,
  });
  if (direct.status === 0) {
    return { available: true, binary: bin, useSudo: false };
  }
  // Si le binaire n'existe pas du tout, error.code === "ENOENT".
  if (direct.error && (direct.error as NodeJS.ErrnoException).code === "ENOENT") {
    return {
      available: false,
      binary: null,
      useSudo: false,
      reason: `binaire "${bin}" introuvable dans PATH`,
    };
  }
  if (opts.noSudo) {
    return {
      available: false,
      binary: null,
      useSudo: false,
      reason: `${bin} présent mais daemon inaccessible (sudo désactivé)`,
    };
  }
  // Tentative via sudo (non-interactive : -n échoue si pas de NOPASSWD).
  const viaSudo = spawnSync("sudo", ["-n", bin, "version", "--format", "{{.Server.Version}}"], {
    encoding: "utf8",
    timeout: 3000,
    env,
  });
  if (viaSudo.status === 0) {
    return { available: true, binary: bin, useSudo: true };
  }
  return {
    available: false,
    binary: null,
    useSudo: false,
    reason: viaSudo.stderr?.trim() || direct.stderr?.trim() || "docker daemon injoignable",
  };
}

export function isDockerRootless(opts?: { dockerBin?: string; sourceEnv?: NodeJS.ProcessEnv }): boolean {
  if (opts === undefined) opts = {};
  const bin = opts.dockerBin ?? "docker";
  const result = spawnSync(bin, ["info", "--format", "{{json .SecurityOptions}}"], {
    encoding: "utf8",
    timeout: 5000,
    env: dockerClientEnv(opts.sourceEnv),
  });
  if (result.status !== 0) return false;
  let securityOptions = result.stdout;
  if (securityOptions === undefined || securityOptions === null) securityOptions = "";
  return securityOptionsAreRootless(securityOptions);
}

/**
 * Lance la commande dans la sandbox Docker. Behaviour aligné sur
 * `spawnWithTimeout` du runner :
 *   - timeout dur (SIGTERM puis SIGKILL après 1s).
 *   - capture stdout/stderr avec cap mémoire à 2x STDOUT_CAP en RAM.
 *   - retourne { exitCode, signal, timedOut, stdout, stderr }.
 *
 * Le `docker run --rm` propage l'exit code du process container, donc
 * exitCode reflète celui de la commande agent — sauf si Docker lui-même
 * échoue (image absente, daemon down) → exitCode 125/126/127, distinct
 * des codes agent typiques.
 */
export async function runInSandbox(opts: SandboxRunOptions): Promise<SandboxRunResult> {
  // Avant toute commande Docker : sans cage, rien ne s'exécute, et le motif est celui de l'utilisateur.
  if (isSandboxLifecycleAbsent()) throw new Error(SANDBOX_ABSENT_MESSAGE);
  const initialAvailability = isDockerAvailable({
    dockerBin: opts.dockerBin ?? "docker",
    // Le relais exige le client direct : sudo filtre son environnement privé.
    noSudo: opts.noSudo || Boolean(opts.egressGateway),
    sourceEnv: process.env,
  });
  if (!initialAvailability.available) {
    let unavailable = initialAvailability.reason;
    if (unavailable === undefined || unavailable === null) unavailable = "raison inconnue";
    throw new Error(`runInSandbox: Docker indisponible (${unavailable})`);
  }
  const trustedResultRoot = process.env.BOBY_SANDBOX_RESULT_DIR?.trim() ||
    dataPath("sandbox-results");
  const trustedKeyRoot = process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR?.trim() ||
    dataPath("sandbox-gw-tmp");
  const trustedJournalRoot = process.env.BOBY_SANDBOX_RUNTIME_DIR?.trim() ||
    dataPath("sandbox-runtime");
  const initialized = await initializeSandboxLifecycleRuntime({
    dockerBin: opts.dockerBin ?? "docker",
    journalRoot: trustedJournalRoot,
    keyRoot: trustedKeyRoot,
    resultRoot: trustedResultRoot,
  });
  if (!initialized.clean) {
    throw new Error(`runInSandbox: runtime indisponible (${initialized.reason ?? "réconciliation non prouvée"})`);
  }
  const lease = acquireSandboxLifecycleLease(opts.signal, {
    journalRoot: trustedJournalRoot,
    keyRoot: trustedKeyRoot,
    resultRoot: trustedResultRoot,
    worktreePath: opts.worktreePath,
  });
  try {
    return await runInSandboxLeased({
      ...opts,
      signal: lease.signal,
      runtimeRunId: lease.runId,
      runtimeOwnerId: lease.ownerId,
      cageName: `boby-sbox-${lease.runId}`,
    }, lease);
  } finally {
    lease.release();
  }
}

async function runInSandboxLeased(
  opts: SandboxRunOptions,
  lease: SandboxLifecycleLease,
): Promise<SandboxRunResult> {
  const trustedResultRoot = process.env.BOBY_SANDBOX_RESULT_DIR?.trim() ||
    dataPath("sandbox-results");
  const trustedKeyRoot = process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR?.trim() ||
    dataPath("sandbox-gw-tmp");
  if (opts.signal?.aborted) {
    throw new Error("runInSandbox: exécution annulée avant création de ressources Docker");
  }
  if (opts.sealedWorkspace) {
    throw new Error("runInSandbox: courier scellé réservé au runtime de confiance");
  }
  const dockerBin = opts.dockerBin ?? "docker";
  const availability = isDockerAvailable({
    dockerBin,
    noSudo: opts.noSudo || Boolean(opts.egressGateway),
    sourceEnv: process.env,
  });
  if (!availability.available) {
    throw new Error(
      `runInSandbox: Docker indisponible (${availability.reason ?? "raison inconnue"})`,
    );
  }
  if (opts.requireRootless && (availability.useSudo || !isDockerRootless({ dockerBin, sourceEnv: process.env }))) {
    throw new Error("runInSandbox: daemon Docker rootless requis");
  }

  let gwHandle: SandboxGatewayHandle | null = null;
  let sealedArtifact: SealedWorkspaceArtifact | null = null;
  let dockerRunner: CmdRunner | null = null;
  let resourcesProvenGone = false;
  let localFilesProven = true;
  let transportTainted = false;
  let effectiveOpts = opts;
  try {
    const clientEnv = dockerClientEnv(process.env);
    const observeDockerCommand = (result: DockerCommandResult): DockerCommandResult => {
      if (result.transportUnknown) {
        transportTainted = true;
        let taintKind = result.transportUnknownKind;
        if (taintKind === undefined || taintKind === null) taintKind = "docker-command-unknown";
        lease.taint({
          kind: taintKind,
          status: result.status,
          signal: result.signal,
          error: result.error?.message ?? null,
        });
      }
      return result;
    };
    const rawDockerRunner = (_bin: string, args: string[], timeout?: number, gatewayToken?: string) => {
      if (timeout === undefined) timeout = 15_000;
      let command = dockerBin;
      let commandArgs = args;
      if (availability.useSudo) { command = "sudo"; commandArgs = ["-n", dockerBin, ...args]; }
      const commandResult = spawnSync(command, commandArgs, {
        encoding: "utf8",
        timeout,
        env: gatewayToken === undefined ? clientEnv : { ...clientEnv, BOBY_AUTH_GATEWAY_TOKEN: gatewayToken },
      });
      return normalizeSpawnSyncResult(commandResult);
    };
    lease.bindDaemon((args) => rawDockerRunner("docker", args));
    dockerRunner = (_bin: string, args: string[], timeout?: number, gatewayToken?: string) => {
      if (timeout === undefined) timeout = 15_000;
      return observeDockerCommand(lease.runDockerCommand(
        args,
        (guardedArgs) => rawDockerRunner("docker", guardedArgs, timeout, gatewayToken),
      ));
    };
    const workspaceMode = opts.workspaceMode ?? "rw";
    if (workspaceMode === "rw") {
      sealedArtifact = prepareSealedWorkspace(opts.worktreePath, trustedResultRoot, lease.runId);
      effectiveOpts = {
        ...effectiveOpts,
        sealedWorkspace: {
          sourceArchivePath: sealedArtifact.sourceArchivePath,
          sourceArchiveSha256: sealedArtifact.sourceArchiveSha256,
          patchPath: sealedArtifact.patchPath,
          manifestPath: sealedArtifact.manifestPath,
          baseSha: sealedArtifact.baseSha,
        },
        env: {
          ...(effectiveOpts.env ?? {}),
          BOBY_BASE_SHA: sealedArtifact.baseSha,
          BOBY_SOURCE_SHA256: sealedArtifact.sourceArchiveSha256,
        },
      };
    }

    // Câblage egress souverain : la cage reçoit seulement un token factice ;
    // la vraie clé reste dans le sidecar, hors des deux workspaces.
    if (opts.egressGateway) {
      const provider = opts.egressGateway.provider ?? "anthropic";
      const canonicalKeyDir = assertKeyDirOutsideWorktree(
        opts.egressGateway.keyDir,
        opts.worktreePath,
        trustedKeyRoot,
      );
      gwHandle = setupSandboxGateway({
        apiKey: opts.egressGateway.apiKey,
        runId: lease.runId,
        ownerId: lease.ownerId,
        runLabel: lease.runLabel,
        maxRequests: opts.egressGateway.maxRequests,
        provider,
        deps: {
          run: dockerRunner,
          writeKey: makeWriteKey(canonicalKeyDir, lease.runId),
        },
      });
      effectiveOpts = {
        ...effectiveOpts,
        network: gwHandle.internalNetwork,
        label: gwHandle.label,
        env: buildCageEnv(provider, effectiveOpts.env, gwHandle.baseUrl, gwHandle.runToken),
      };
    }

    if (effectiveOpts.signal?.aborted) {
      throw new Error("runInSandbox: exécution annulée avant lancement de la cage");
    }

    // cidfile : identifie la cage côté daemon afin que timeout/annulation tuent
    // aussi le conteneur, pas seulement le client Docker local.
    const cidDir = mkdtempSync(join(tmpdir(), "boby-sandbox-cid-"));
    const cidPath = join(cidDir, "cid");
    let result: SandboxRunResult;
    try {
      const dockerArgs = buildDockerArgs(effectiveOpts);
      dockerArgs.splice(1, 0, "--cidfile", cidPath);
      const timeoutMs = effectiveOpts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
      let execCmd = dockerBin;
      let execArgs = dockerArgs;
      if (availability.useSudo) { execCmd = "sudo"; execArgs = ["-n", dockerBin, ...dockerArgs]; }
      const invocation = `${execCmd} ${execArgs.map(quoteArg).join(" ")}`;
      // Seules ces valeurs d'auth sont transmises au client Docker. Les autres
      // variables de cage ne doivent pas modifier l'environnement du client hôte.
      const cageClientEnv = dockerClientEnv(process.env);
      for (const key of CAGE_AUTH_ENV_KEYS) {
        const value = effectiveOpts.env?.[key];
        if (value !== undefined) cageClientEnv[key] = value;
      }

      let cancellationRequested = false;
      let executionTimedOut = false;
      const observation = await lease.runDockerCommandAsync(dockerArgs, () =>
        new Promise((resolvePromise) => {
        const child = spawn(execCmd, execArgs, {
          stdio: [effectiveOpts.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
          detached: true,
          env: cageClientEnv,
        });
        if (effectiveOpts.stdin !== undefined && child.stdin) {
          child.stdin.on("error", () => { /* EPIPE : container déjà fermé */ });
          try {
            child.stdin.write(effectiveOpts.stdin);
            child.stdin.end();
          } catch {
            /* container déjà fermé */
          }
        }
        let stdout = "";
        let stderr = "";
        let resolved = false;
        let stopRequested = false;
        const escalationTimers: NodeJS.Timeout[] = [];

        const killGroup = (signal: "SIGTERM" | "SIGKILL") => {
          try {
            if (child.pid !== undefined) process.kill(-child.pid, signal);
          } catch {
            /* déjà mort */
          }
        };
        const killContainer = (signal: "SIGTERM" | "SIGKILL") => {
          let cid = "";
          try { cid = readFileSync(cidPath, "utf8").trim(); } catch { /* pas encore créé */ }
          if (!cid) return;
          dockerRunner!("docker", ["kill", `--signal=${signal}`, cid], 3000);
        };
        const stopContainerFirst = () => {
          if (stopRequested) return;
          stopRequested = true;
          killContainer("SIGTERM");
          escalationTimers.push(setTimeout(() => {
            if (!resolved) {
              killContainer("SIGKILL");
              // Le client Docker garde une seconde pour observer la mort et
              // rendre un status connu. Le tuer est le dernier recours : son
              // signal taint alors la lease, donc aucun faux succès ne sort.
              escalationTimers.push(setTimeout(() => {
                if (!resolved) killGroup("SIGKILL");
              }, 1000));
            }
          }, 1000));
        };
        const abortRun = () => {
          cancellationRequested = true;
          stopContainerFirst();
        };
        if (effectiveOpts.signal !== undefined && effectiveOpts.signal.aborted) abortRun();
        else effectiveOpts.signal?.addEventListener("abort", abortRun, { once: true });

        const timer: NodeJS.Timeout = setTimeout(() => {
          executionTimedOut = true;
          stopContainerFirst();
        }, timeoutMs);

        const finish = (partial: {
          exitCode: number | null;
          signal: NodeJS.Signals | string | null;
          error: Error | null;
          timedOut: boolean;
          stdout: string;
          stderr: string;
        }) => {
          if (resolved) return;
          resolved = true;
          clearTimeout(timer);
          for (const escalationTimer of escalationTimers) clearTimeout(escalationTimer);
          effectiveOpts.signal?.removeEventListener("abort", abortRun);
          resolvePromise({
            status: partial.exitCode,
            signal: partial.signal,
            error: partial.error,
            stdout: partial.stdout,
            stderr: partial.stderr,
          });
        };
        child.stdout?.on("data", (chunk: Buffer) => {
          const text = chunk.toString("utf8");
          stdout += text;
          if (stdout.length > MEM_CAP) stdout = stdout.slice(-STDOUT_CAP);
          try { effectiveOpts.onStdout?.(text); } catch { /* observateur seulement */ }
        });
        child.stderr?.on("data", (chunk: Buffer) => {
          const text = chunk.toString("utf8");
          stderr += text;
          if (stderr.length > MEM_CAP) stderr = stderr.slice(-STDOUT_CAP);
          try { effectiveOpts.onStderr?.(text); } catch { /* observateur seulement */ }
        });
        child.on("error", (err) => {
          stderr += `\n[docker-sandbox] spawn error: ${(err as Error).message}\n`;
          finish({ exitCode: null, signal: null, error: err as Error, timedOut: executionTimedOut, stdout, stderr });
        });
        child.on("exit", (code, signal) => {
          finish({ exitCode: code, signal, error: null, timedOut: executionTimedOut, stdout, stderr });
        });
        }),
      );
      observeDockerCommand(observation);
      result = {
        exitCode: observation.status,
        signal: observation.signal,
        error: observation.error,
        timedOut: executionTimedOut,
        cancelled: cancellationRequested,
        stdout: observation.stdout,
        stderr: observation.stderr,
        invocation,
        transportUnknown: observation.transportUnknown,
        transportUnknownKind: observation.transportUnknownKind,
      };
    } finally {
      rmSync(cidDir, { recursive: true, force: true });
    }

    // Le courier n'est importé qu'après extinction de la cage ET preuve de
    // teardown du gateway. Une erreur de teardown signifie zéro écriture hôte.
    strictCleanupSandboxRun(lease.runId, lease.ownerId, (args) => dockerRunner!("docker", args));
    resourcesProvenGone = true;
    if (gwHandle) {
      gwHandle.teardown();
      gwHandle = null;
    }
    if (effectiveOpts.signal?.aborted) result = { ...result, cancelled: true };
    if (sealedArtifact && sandboxResultMayImport(result)) {
      try {
        const imported = importSealedWorkspace(sealedArtifact, opts.worktreePath, 0);
        result = { ...result, workspaceChanged: imported.changed };
      } catch (error) {
        if (!(error instanceof SealedWorkspaceImportError) || !error.rollbackProven) {
          localFilesProven = false;
        }
        throw error;
      }
    }
    return result;
  } finally {
    if (dockerRunner && !resourcesProvenGone) {
      strictCleanupSandboxRun(lease.runId, lease.ownerId, (args) => dockerRunner!("docker", args));
      resourcesProvenGone = true;
    }
    if (resourcesProvenGone && gwHandle) {
      gwHandle.teardown();
      gwHandle = null;
    }
    if (resourcesProvenGone && !gwHandle && localFilesProven && !transportTainted) {
      sealedArtifact?.cleanup();
      lease.markClean();
    }
  }
}

/** Un résultat ambigu ne peut jamais franchir la frontière d'import hôte. */
export function sandboxResultMayImport(result: SandboxRunResult): boolean {
  return result.exitCode === 0 &&
    result.signal === null &&
    result.error === null &&
    !result.timedOut &&
    !result.cancelled &&
    !result.transportUnknown;
}

/**
 * Résout l'argument `--user` Docker selon opts.user et l'owner du worktree.
 *   - null → retourne null (pas de --user, image default).
 *   - "rootless" → "0:0" (root dans userns du container).
 *   - "auto" / "host" / undefined → stat() le worktree, retourne UID:GID host.
 *   - sinon → valeur littérale.
 *
 * Si stat() échoue (worktree pas encore créé) on retombe sur null pour
 * laisser l'image définir le user par défaut au lieu de crasher.
 */
/**
 * Garde P0 (audit Codex) : refuse un keyDir égal ou SOUS le worktree. Le worktree
 * est bind-monté RW dans la cage (/workspace) ; un fichier-clé écrit dedans serait
 * lisible par l'agent → fuite de la vraie clé. Résout les symlinks (realpath).
 */
/**
 * Préfixes de CREDENTIALS provider strippés de l'env cage (défense-en-profondeur).
 * Couvre les vraies clés API connues. EXCLUT volontairement CLAUDE_/CODEX_ : ce sont
 * des namespaces de CONFIG (ex CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC), pas des secrets
 * — les clés correspondantes sont ANTHROPIC_/OPENAI_, déjà couvertes.
 */
const CAGE_CRED_STRIP =
  /^(ANTHROPIC|OPENAI|GEMINI|GOOGLE|MOONSHOT|KIMI|GROK|XAI|OPENROUTER|COHERE|MISTRAL|DEEPSEEK|PERPLEXITY|TAVILY)_/i;

/**
 * Construit l'env de la cage pour le câblage egress souverain (PURE, testable). Retire
 * TOUT credential provider connu de l'env entrant (la cage ne doit jamais voir une vraie
 * clé, quel que soit le provider — même si un caller en passe une par mégarde), puis
 * injecte l'URL gateway + le token FACTICE selon le provider. La config non-secrète
 * (HOME, CLAUDE_CODE_*, BOBY_JOB_ID…) est préservée.
 */
export function buildCageEnv(
  provider: "anthropic" | "openai",
  inEnv: Record<string, string> | undefined,
  baseUrl: string,
  runToken: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(inEnv ?? {})) {
    if (CAGE_CRED_STRIP.test(k)) continue;
    out[k] = v;
  }
  // factice : le gateway authentifie ce token puis injecte la vraie clé vers l'upstream.
  if (provider === "openai") {
    out.OPENAI_BASE_URL = baseUrl;
    out.OPENAI_API_KEY = runToken;
  } else {
    out.ANTHROPIC_BASE_URL = baseUrl;
    out.ANTHROPIC_API_KEY = runToken;
  }
  return out;
}

/**
 * Valide le répertoire de clés AVANT toute création de fichier.
 *
 * `keyDir` doit être exactement la racine dédiée configurée. Les deux chemins
 * sont canonisés depuis leur ancêtre existant le plus profond : cela ferme les
 * alias `/tmp` et les symlinks placés dans un parent d'un dossier encore absent.
 * La racine dédiée est en outre interdite sous n'importe quelle racine de
 * worktrees connue, pas seulement sous le worktree du run courant.
 *
 * Retourne le chemin canonique à transmettre à `makeWriteKey` afin que la
 * création suivante ne réutilise jamais l'alias lexical contrôlé.
 */
export function assertKeyDirOutsideWorktree(
  keyDir: string,
  worktreePath: string,
  trustedKeyRoot?: string,
): string {
  if (trustedKeyRoot === undefined) trustedKeyRoot = keyDir;
  try {
    return assertDedicatedRuntimeRoot(keyDir, worktreePath, trustedKeyRoot);
  } catch (error) {
    let message = String(error);
    if (error instanceof Error) message = error.message;
    throw new Error(`egressGateway.keyDir refusé : ${message}`);
  }
}

function resolveUserSpec(
  user: SandboxRunOptions["user"],
  worktreeAbs: string,
): string | null {
  if (user === null) return null;
  if (user === "rootless") return "0:0";
  if (user && user !== "auto" && user !== "host") return user;
  // auto / host / undefined : lis l'owner du worktree.
  try {
    const st = statSync(worktreeAbs);
    return `${st.uid}:${st.gid}`;
  } catch {
    return null;
  }
}

/**
 * Auto-détecte le dir parent du gitdir pour les git worktrees.
 *
 * Pour un git worktree, `<worktree>/.git` est un fichier texte du genre :
 *   gitdir: /home/user/repo/.git/worktrees/abc123
 *
 * On extrait ce chemin, on remonte d'un niveau (`/home/user/repo/.git`)
 * et on retourne ce dossier — il contient le `commondir` du repo qui
 * pointe vers `/home/user/repo/.git/`, donc en montant ce dir entier
 * en RO, le container peut résoudre toute la chaîne.
 *
 * Si l'utilisateur passe `opts.gitdirMount` explicitement (ou null), on
 * respecte. Si `.git` est déjà un dir (pas un worktree, repo normal),
 * pas besoin de mount additionnel : il est déjà dans le bind /workspace.
 */
function resolveGitdirMount(
  override: SandboxRunOptions["gitdirMount"],
  _worktreeAbs: string,
): string | null {
  // SECURITY (audit Gemini P1 nuit 22-mai) : NE PAS auto-détecter le
  // gitdir en lisant le contenu de `${worktreeAbs}/.git`. Ce fichier est
  // dans le worktree qui est monté RW dans le container ; un agent
  // compromis peut l'écraser pour pointer vers /root/.doppler/secrets
  // ou ~/.ssh/, et au prochain run on bind-mount silencieusement ce
  // dossier sensible RO dans la sandbox → exfil de credentials.
  //
  // RÈGLE : seul un composant trusted (worktree.ts ou son appelant, qui
  // connaît BOBY_REPO_ROOT non-attaqué) peut passer `gitdirMount` en
  // explicite. Auto-détection retirée.
  if (override === null || override === undefined) return null;
  if (!override.startsWith("/")) {
    throw new Error(`buildDockerArgs: gitdirMount doit être absolu (${override})`);
  }
  if (override.includes(":")) {
    throw new Error(`buildDockerArgs: gitdirMount ne doit pas contenir ":" (${override})`);
  }
  return override;
}

/** Échappe un arg pour log/audit (jamais exécuté via shell, juste joli). */
function quoteArg(a: string): string {
  if (/^[A-Za-z0-9_/.:=,@%+-]+$/.test(a)) return a;
  return `'${a.replace(/'/g, `'"'"'`)}'`;
}

/** Pour l'agent runner : convertit un résultat sandbox en shape SpawnResult. */
export interface SpawnResultLike {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  workspaceChanged?: boolean;
}

export function toSpawnResult(r: SandboxRunResult): SpawnResultLike {
  return {
    exitCode: r.exitCode,
    signal: r.signal,
    timedOut: r.timedOut,
    stdout: r.stdout,
    stderr: r.stderr,
    workspaceChanged: r.workspaceChanged,
  };
}
