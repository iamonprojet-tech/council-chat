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
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** Profils de sandbox supportés. S1 = saas-test uniquement. */
export type SandboxProfile = "saas-test" | "asset-render" | "hostile-cyber";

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
  if (!/^[a-zA-Z0-9_./:@-]+$/.test(image)) {
    throw new Error(`buildDockerArgs: imageTag invalide "${image}"`);
  }

  const args: string[] = [
    "run",
    "--rm",
    "--network=none",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--read-only",
    "--tmpfs", "/tmp:rw,size=64m,mode=1777",
    `--memory=${mem}`,
    `--cpus=${cpu}`,
    "--pids-limit=256",
    "--user", "1000:1000",
    "-v", `${worktreeAbs}:${WORKSPACE}:rw`,
    "-w", WORKSPACE,
  ];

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

  // cidfile : on récupère le container ID écrit par Docker au démarrage,
  // pour pouvoir le `docker kill` au timeout. Sans ça, tuer le client
  // local laisse le container en vie côté daemon (fuite ressources).
  const cidDir = mkdtempSync(join(tmpdir(), "boby-sandbox-cid-"));
  const cidPath = join(cidDir, "cid");

  const dockerArgs = buildDockerArgs(opts);
  // Insère --cidfile juste après "run" pour rester en tête.
  dockerArgs.splice(1, 0, "--cidfile", cidPath);

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // Construction commande effective (avec ou sans sudo).
  const execCmd = availability.useSudo ? "sudo" : dockerBin;
  const execArgs = availability.useSudo ? ["-n", dockerBin, ...dockerArgs] : dockerArgs;

  const invocation = `${execCmd} ${execArgs.map(quoteArg).join(" ")}`;

  const result = await new Promise<SandboxRunResult>((resolvePromise) => {
    const child = spawn(execCmd, execArgs, {
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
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
