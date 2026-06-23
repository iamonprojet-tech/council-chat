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
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

import { makeWriteKey, setupSandboxGateway, type SandboxGatewayHandle } from "./sandbox_gateway.ts";

/** Profils de sandbox supportés. S1 = saas-test uniquement. */
export type SandboxProfile = "saas-test" | "asset-render" | "hostile-cyber";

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
    /** Base dir VISIBLE du daemon pour écrire le fichier-clé (PrivateTmp). */
    keyDir?: string;
    /**
     * Provider de l'upstream : "anthropic" (défaut, claude → ANTHROPIC_BASE_URL,
     * x-api-key) ou "openai" (codex → OPENAI_BASE_URL, Bearer). Pilote les vars
     * d'env injectées dans la cage ET le strip défensif des credentials entrants.
     */
    provider?: "anthropic" | "openai";
  };
}

export interface SandboxRunResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  /** Commande Docker complète exécutée (utile pour audit/debug). */
  invocation: string;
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
    `--network=${network}`,
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--read-only",
    "--tmpfs", "/tmp:rw,size=64m,mode=1777",
    `--memory=${mem}`,
    `--cpus=${cpu}`,
    "--pids-limit=256",
  ];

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

  args.push(
    "-v", `${worktreeAbs}:${WORKSPACE}:rw`,
    "-w", WORKSPACE,
  );

  // --- Mount du .git "vrai" pour git worktrees (audit Codex P2) -----------
  // Les worktrees Git ont un `.git` qui est un fichier "gitdir: /path/to/.git/worktrees/<id>".
  // Sans mount du dir parent, `git status` dans le container échoue car
  // le path absolu pointé par gitdir n'existe pas côté container.
  const gitdirMount = resolveGitdirMount(opts.gitdirMount, worktreeAbs);
  if (gitdirMount) {
    // Read-only volontairement : l'agent n'a pas à écrire dans le repo
    // principal. Si un commit est nécessaire, il sera fait côté host
    // après review.
    args.push("-v", `${gitdirMount}:${gitdirMount}:ro`);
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
      args.push("-e", `${k}=${v}`);
    }
  }

  args.push(image, opts.command, ...opts.args);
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

export function isDockerAvailable(opts: { noSudo?: boolean; dockerBin?: string } = {}): DockerAvailability {
  const bin = opts.dockerBin ?? "docker";
  const direct = spawnSync(bin, ["version", "--format", "{{.Server.Version}}"], {
    encoding: "utf8",
    timeout: 3000,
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
  const dockerBin = opts.dockerBin ?? "docker";
  const availability = isDockerAvailable({
    dockerBin,
    noSudo: opts.noSudo,
  });
  if (!availability.available) {
    throw new Error(
      `runInSandbox: Docker indisponible (${availability.reason ?? "raison inconnue"})`,
    );
  }

  // Câblage egress souverain (P0 brique 4) : monte la topologie cage+gateway si
  // demandé. La cage tourne alors sur le réseau --internal et reçoit
  // ANTHROPIC_BASE_URL→gateway + une clé FACTICE (token run) ; la vraie clé reste
  // dans le sidecar. teardown garanti en `finally`.
  let gwHandle: SandboxGatewayHandle | null = null;
  let effectiveOpts = opts;
  if (opts.egressGateway) {
    const provider = opts.egressGateway.provider ?? "anthropic";
    // P0 (audit Codex) : le fichier-clé NE DOIT PAS atterrir sous le worktree
    // (monté RW dans la cage), sinon la cage verrait la vraie clé.
    if (opts.egressGateway.keyDir) {
      assertKeyDirOutsideWorktree(opts.egressGateway.keyDir, opts.worktreePath);
    }
    gwHandle = setupSandboxGateway({
      apiKey: opts.egressGateway.apiKey,
      runId: randomBytes(8).toString("hex"),
      maxRequests: opts.egressGateway.maxRequests,
      provider,
      deps: opts.egressGateway.keyDir ? { writeKey: makeWriteKey(opts.egressGateway.keyDir) } : undefined,
    });
    effectiveOpts = {
      ...opts,
      network: gwHandle.internalNetwork,
      label: gwHandle.label,
      // Env cage : strip provider-AGNOSTIQUE des credentials (jamais une vraie clé d'un
      // provider quelconque dans la cage) + injection URL gateway + token factice selon
      // le provider. Pure & testée — cf buildCageEnv.
      env: buildCageEnv(provider, opts.env, gwHandle.baseUrl, gwHandle.runToken),
    };
  }

  try {
  // cidfile : on récupère le container ID écrit par Docker au démarrage,
  // pour pouvoir le `docker kill` au timeout. Sans ça, tuer le client
  // local laisse le container en vie côté daemon (fuite ressources).
  const cidDir = mkdtempSync(join(tmpdir(), "boby-sandbox-cid-"));
  const cidPath = join(cidDir, "cid");

  const dockerArgs = buildDockerArgs(effectiveOpts);
  // Insère --cidfile juste après "run" pour rester en tête.
  dockerArgs.splice(1, 0, "--cidfile", cidPath);

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // Construction commande effective (avec ou sans sudo).
  const execCmd = availability.useSudo ? "sudo" : dockerBin;
  const execArgs = availability.useSudo ? ["-n", dockerBin, ...dockerArgs] : dockerArgs;

  const invocation = `${execCmd} ${execArgs.map(quoteArg).join(" ")}`;

  const result = await new Promise<SandboxRunResult>((resolvePromise) => {
    const child = spawn(execCmd, execArgs, {
      stdio: [effectiveOpts.stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
      detached: true,
    });
    if (effectiveOpts.stdin !== undefined && child.stdin) {
      // Écrit le prompt sur stdin puis ferme (claude -p sans arg lit stdin).
      // Listener 'error' OBLIGATOIRE avant write : si le container ferme stdin
      // (exit immédiat), un EPIPE async sans listener crasherait le process (Codex P2).
      child.stdin.on("error", () => { /* EPIPE : container a fermé stdin, on ignore */ });
      try {
        child.stdin.write(effectiveOpts.stdin);
        child.stdin.end();
      } catch {
        /* le container peut avoir déjà fermé stdin */
      }
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let resolved = false;

    const killGroup = (signal: "SIGTERM" | "SIGKILL") => {
      try {
        if (child.pid !== undefined) {
          process.kill(-child.pid, signal);
        }
      } catch {
        /* déjà mort */
      }
    };

    /** Tue le container Docker via son CID si cidfile a été écrit. */
    const killContainer = (signal: "SIGTERM" | "SIGKILL") => {
      let cid: string | null = null;
      try {
        cid = readFileSync(cidPath, "utf8").trim();
      } catch {
        /* cidfile pas encore écrit → pas de container à tuer */
      }
      if (!cid) return;
      const killArgs = availability.useSudo
        ? ["-n", dockerBin, "kill", `--signal=${signal}`, cid]
        : ["kill", `--signal=${signal}`, cid];
      const killBin = availability.useSudo ? "sudo" : dockerBin;
      spawnSync(killBin, killArgs, { timeout: 3000 });
    };

    const timer: NodeJS.Timeout = setTimeout(() => {
      timedOut = true;
      // Tue le container côté daemon ET le client local (process group).
      killContainer("SIGTERM");
      killGroup("SIGTERM");
      setTimeout(() => {
        if (!resolved) {
          killContainer("SIGKILL");
          killGroup("SIGKILL");
        }
      }, 1000);
    }, timeoutMs);

    const finish = (result: Omit<SandboxRunResult, "invocation">) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      resolvePromise({ ...result, invocation });
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (stdout.length > MEM_CAP) stdout = stdout.slice(-STDOUT_CAP);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > MEM_CAP) stderr = stderr.slice(-STDOUT_CAP);
    });
    child.on("error", (err) => {
      stderr += `\n[docker-sandbox] spawn error: ${(err as Error).message}\n`;
      finish({ exitCode: null, signal: null, timedOut, stdout, stderr });
    });
    child.on("exit", (code, signal) => {
      finish({ exitCode: code, signal, timedOut, stdout, stderr });
    });
  });

  // Cleanup du cidDir (best-effort, jamais throw).
  try {
    rmSync(cidDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  return result;
  } finally {
    // Teardown garanti de la topologie gateway (réseaux + sidecar + fichier-clé).
    try { gwHandle?.teardown(); } catch { /* best-effort */ }
  }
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

export function assertKeyDirOutsideWorktree(keyDir: string, worktreePath: string): void {
  const wtReal = realpathSync(resolve(worktreePath));
  const kd = resolve(keyDir);
  const kdReal = existsSync(kd) ? realpathSync(kd) : kd;
  if (kdReal === wtReal || kdReal.startsWith(wtReal + sep)) {
    throw new Error(
      "egressGateway.keyDir ne doit pas être sous le worktree (la cage y verrait la vraie clé)",
    );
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
}

export function toSpawnResult(r: SandboxRunResult): SpawnResultLike {
  return {
    exitCode: r.exitCode,
    signal: r.signal,
    timedOut: r.timedOut,
    stdout: r.stdout,
    stderr: r.stderr,
  };
}

/**
 * Helper pour l'agent runner : transforme une commande "directe" agent
 * (ex: { command: "claude", args: ["-p", "..."] }) en une commande
 * équivalente exécutée via `docker run ...` dans la sandbox.
 *
 * Usage attendu dans `agentBuilder` :
 *
 *   const inner = { command: "claude", args: ["-p", intent], timeoutMs };
 *   if (sandboxEnabled) {
 *     return wrapAgentForSandbox(inner, { worktreePath, profile: "saas-test" });
 *   }
 *   return inner;
 *
 * Retourne le shape { command, args, timeoutMs, env } compatible avec
 * `runAgent` (cf `./runner.ts`). L'agent runner croit lancer "docker",
 * ce qui est bien ce qu'on veut (toute l'isolation est dans Docker).
 *
 * IMPORTANT : `runAgent` exécute la commande retournée avec `cwd =
 * worktreePath`, mais ce cwd ne change rien pour `docker run` côté
 * host. Le bind-mount à /workspace dans le container est piloté par
 * les flags Docker, pas par cwd.
 */
export interface WrapForSandboxOptions {
  /** Chemin host du worktree (sera bind-mounté à /workspace dans le container). */
  worktreePath: string;
  /** Profil sandbox. Default "saas-test". */
  profile?: SandboxProfile;
  /** Image override (utile pour tests / staging). */
  imageTag?: string;
  /** Cap mémoire ("1g" par défaut). */
  memoryLimit?: string;
  /** Cap CPU ("1" par défaut). */
  cpuLimit?: string;
  /** Force l'utilisation de sudo devant docker (le runner doit accepter). */
  useSudo?: boolean;
}

export interface WrappedAgentCommand {
  command: string;
  args: string[];
  timeoutMs?: number;
  env?: Record<string, string>;
}

export function wrapAgentForSandbox(
  inner: {
    command: string;
    args: readonly string[];
    timeoutMs?: number;
    env?: Record<string, string>;
  },
  sandboxOpts: WrapForSandboxOptions,
): WrappedAgentCommand {
  const dockerArgs = buildDockerArgs({
    worktreePath: sandboxOpts.worktreePath,
    profile: sandboxOpts.profile,
    imageTag: sandboxOpts.imageTag,
    memoryLimit: sandboxOpts.memoryLimit,
    cpuLimit: sandboxOpts.cpuLimit,
    env: inner.env,
    command: inner.command,
    args: inner.args,
  });
  if (sandboxOpts.useSudo) {
    return {
      command: "sudo",
      args: ["-n", "docker", ...dockerArgs],
      timeoutMs: inner.timeoutMs,
      // env volontairement absent : le runner host n'a pas besoin d'env
      // perso, et tout ce qu'on voulait passer à l'agent est déjà
      // baked dans buildDockerArgs via les flags -e.
    };
  }
  return {
    command: "docker",
    args: dockerArgs,
    timeoutMs: inner.timeoutMs,
  };
}
