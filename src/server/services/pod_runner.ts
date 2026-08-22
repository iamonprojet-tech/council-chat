// PR-CLASS-INTEGRATION — wrapper SSH pour les opérations distantes sur le pod
// RunPod (training SFT/DPO, restart vLLM avec LoRA, eval local).
//
// Conventions :
//   - Toutes les ops passent par l'alias SSH `runpod-boby` configuré dans
//     ~/.ssh/config (HostName=ssh.runpod.io, IdentityFile=~/.ssh/runpod_pod).
//     Override possible via env `BOBY_POD_SSH_ALIAS`.
//   - Chaque méthode est non-bloquante : retourne un handle qui expose
//     `.stream()` (AsyncIterable<string> ligne par ligne), `.wait()`
//     (Promise<{code,signal}>), et `.cancel()` (SIGTERM puis SIGKILL après 5 s).
//   - Pas de logique métier ici : on exécute des scripts shell existants
//     (classroom/scripts/pod_*.sh) ou des commandes triviales sur le pod.
//   - Pas d'auto-retry : laisser le caller décider (idempotence des scripts
//     non garantie côté pod).
//
// Capture eager : les listeners stdout/stderr sont attachés DÈS le spawn,
// pas à l'appel de stream() — sinon une commande courte (echo ok, pkill)
// fire 'close' avant que le test n'ait branché ses listeners, et la
// promise du for-await ne résout jamais.

import { spawn, type ChildProcess } from "node:child_process";
import { scrubbedEnv } from "./env_scrub.ts";

export interface PodRunHandle {
  /** Code de sortie + signal du process SSH (résolu à la fin). */
  wait: () => Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /** Lignes stdout+stderr fusionnées (interleavées dans l'ordre d'arrivée). */
  stream: () => AsyncIterable<string>;
  /** Demande l'arrêt (SIGTERM puis SIGKILL après 5 s). */
  cancel: () => void;
  /** PID local du process SSH (utile pour les tests / logs). */
  pid: number | undefined;
}

export interface PodRunnerOptions {
  /** Alias SSH (défaut : env BOBY_POD_SSH_ALIAS ou "runpod-boby"). */
  sshAlias?: string;
  /** Chemin du repo local (défaut : cwd). Utilisé pour résoudre les scripts. */
  repoRoot?: string;
  /** Si fourni, redirigé en variable d'env vers le process (pour tests). */
  env?: NodeJS.ProcessEnv;
  /** Override de la commande ssh (utile en test pour pointer vers `bash` local). */
  sshBin?: string;
  /**
   * Délai avant le SIGKILL de secours de `cancel()` (défaut 5 s). Couture de test :
   * la règle maison est « unitaires < 200 ms » (AGENTS.md), inatteignable en
   * attendant 5 s la mort d'un enfant qui ignore SIGTERM.
   */
  killGraceMs?: number;
}

function resolveAlias(opts: PodRunnerOptions): string {
  return opts.sshAlias ?? opts.env?.BOBY_POD_SSH_ALIAS ?? process.env.BOBY_POD_SSH_ALIAS ?? "runpod-boby";
}

/** Capture eager : accumule les lignes dès le spawn dans un buffer interne. */
interface EagerCapture {
  lines: string[];
  ended: boolean;
  waiters: Array<(v: IteratorResult<string>) => void>;
  err: Error | null;
}

function attachEagerCapture(child: ChildProcess): EagerCapture {
  const cap: EagerCapture = { lines: [], ended: false, waiters: [], err: null };
  const stdout = child.stdout;
  const stderr = child.stderr;
  if (!stdout || !stderr) {
    cap.ended = true;
    return cap;
  }
  const buf = { stdout: "", stderr: "" };
  const emitLines = (key: "stdout" | "stderr", chunk: string): void => {
    buf[key] += chunk;
    let idx = buf[key].indexOf("\n");
    while (idx >= 0) {
      const line = buf[key].slice(0, idx);
      buf[key] = buf[key].slice(idx + 1);
      const w = cap.waiters.shift();
      if (w) w({ value: line, done: false });
      else cap.lines.push(line);
      idx = buf[key].indexOf("\n");
    }
  };
  stdout.setEncoding("utf8");
  stderr.setEncoding("utf8");
  stdout.on("data", (c: string) => emitLines("stdout", c));
  stderr.on("data", (c: string) => emitLines("stderr", c));

  const finalize = (): void => {
    if (cap.ended) return;
    if (buf.stdout) emitLines("stdout", "\n");
    if (buf.stderr) emitLines("stderr", "\n");
    cap.ended = true;
    while (cap.waiters.length > 0) {
      const w = cap.waiters.shift()!;
      w({ value: undefined as unknown as string, done: true });
    }
  };
  child.on("close", finalize);
  child.on("error", (err) => { cap.err = err; finalize(); });
  return cap;
}

function captureIterator(cap: EagerCapture): AsyncIterable<string> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<string> {
      return {
        next(): Promise<IteratorResult<string>> {
          if (cap.err) return Promise.reject(cap.err);
          if (cap.lines.length > 0) {
            return Promise.resolve({ value: cap.lines.shift()!, done: false });
          }
          if (cap.ended) return Promise.resolve({ value: undefined as unknown as string, done: true });
          return new Promise((resolve) => { cap.waiters.push(resolve); });
        },
      };
    },
  };
}

function spawnAndWrap(child: ChildProcess, killGraceMs = 5000): PodRunHandle {
  const cap = attachEagerCapture(child);

  // On capture le résultat dans la closure dès que 'close' fire — comme ça
  // wait() est idempotente même si appelée bien après la fin du process.
  let result: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  const closeWaiters: Array<(v: { code: number | null; signal: NodeJS.Signals | null }) => void> = [];
  child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
    result = { code, signal };
    while (closeWaiters.length > 0) closeWaiters.shift()!(result);
  });

  let killed = false;
  const cancel = (): void => {
    if (killed || child.killed) return;
    killed = true;
    try { child.kill("SIGTERM"); } catch { /* déjà mort */ }
    const t = setTimeout(() => {
      // `child.killed` vaut true dès l'ENVOI du SIGTERM ci-dessus : le tester ici
      // rendait ce SIGKILL de secours inatteignable (mesuré). Seuls exitCode et
      // signalCode, tous deux nuls tant que l'enfant vit, disent la mort.
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill("SIGKILL"); } catch { /* idem */ }
      }
    }, killGraceMs);
    t.unref();
  };
  const wait = (): Promise<{ code: number | null; signal: NodeJS.Signals | null }> => {
    if (result) return Promise.resolve(result);
    return new Promise((resolve) => { closeWaiters.push(resolve); });
  };
  return {
    wait,
    stream: () => captureIterator(cap),
    cancel,
    pid: child.pid,
  };
}

function spawnSsh(
  alias: string,
  remoteCommand: string,
  opts: PodRunnerOptions,
): PodRunHandle {
  const sshBin = opts.sshBin ?? "ssh";
  // ssh: alias + cmd. bash (test mode): -c cmd.
  const args = sshBin === "ssh" ? [alias, remoteCommand] : ["-c", remoteCommand];
  // Audit Codex v0.97.2 : scrub des creds adapter (E2B_API_KEY etc.) avant
  // de passer process.env au SSH spawn — évite la fuite via env vers le pod.
  const scrubbedBase = scrubbedEnv(opts.env ?? {});
  const envRecord: Record<string, string> = {};
  for (const [k, v] of Object.entries(scrubbedBase)) {
    if (typeof v === "string") envRecord[k] = v;
  }
  const child = spawn(sshBin, args, {
    env: envRecord,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return spawnAndWrap(child, opts.killGraceMs);
}

/**
 * Jeu de caractères CLOS pour un chemin d'adapter distant : lettres, chiffres,
 * et `. _ - / +`. Tout le reste — apostrophe, guillemet, espace, `$`, backtick,
 * `;`, `&`, `|`, saut de ligne, octet nul — est refusé. On n'échappe pas ce
 * qu'on peut refuser.
 */
const CHEMIN_ADAPTER_ADMIS = /^\/[A-Za-z0-9._+\-/]*$/;

/** Refuse un chemin d'adapter qui n'est pas absolu ou sort du jeu admis. */
export function validerCheminAdapter(chemin: string): string {
  if (!CHEMIN_ADAPTER_ADMIS.test(chemin)) {
    throw new Error(
      "adapterPath refusé : chemin absolu attendu, caractères admis [A-Za-z0-9._+-/]",
    );
  }
  // Le SEGMENT `..`, pas la sous-chaîne : `/workspace/adapters/lora..v2` est un
  // nom de dossier légitime et ne remonte nulle part. Un chemin qui remonte, lui,
  // n'a aucun usage ici et sert à viser autre chose que ce qu'on croit.
  if (chemin.split("/").includes("..")) {
    throw new Error("adapterPath refusé : segment « .. » interdit");
  }
  return chemin;
}

/**
 * Citation POSIX : la valeur est entourée d'apostrophes et chaque apostrophe
 * interne devient `'\''`. Ceinture derrière `validerCheminAdapter` — qui refuse
 * déjà l'apostrophe — pour que la fonction reste sûre si le jeu admis s'élargit
 * un jour.
 */
export function citerPourShell(valeur: string): string {
  return `'${valeur.replaceAll("'", "'\\''")}'`;
}

// --- API publique ---------------------------------------------------------

export class PodRunner {
  private readonly opts: PodRunnerOptions;
  constructor(opts: PodRunnerOptions = {}) {
    this.opts = opts;
  }

  /** Vérif rapide : `echo ok` distant. Throw si SSH KO. */
  async ping(): Promise<boolean> {
    const handle = spawnSsh(resolveAlias(this.opts), "echo ok", this.opts);
    const { code } = await handle.wait();
    return code === 0;
  }

  /** Arrête le serveur vLLM courant (si tourne). Idempotent. */
  stopVllm(): PodRunHandle {
    return spawnSsh(
      resolveAlias(this.opts),
      "pkill -f 'vllm.entrypoints.openai.api_server' || true",
      this.opts,
    );
  }

  /**
   * Redémarre vLLM avec l'adapter LoRA fusionné (script pod_restart_vllm_lora.sh).
   *
   * `adapterPath` était interpolé tel quel dans la commande envoyée au shell
   * DISTANT, entre deux apostrophes littérales. Une simple apostrophe dans le
   * chemin fermait donc la citation : `/tmp/a'; curl … | sh; echo '` s'exécutait
   * sur le pod. Latent et non exploitable au 2026-08-22 (aucun appelant de production :
   * `grep -rn "restartVllm(" src/` ne renvoie que la définition et son test), mais
   * c'est de la surface d'API armée en attente d'être rebranchée.
   *
   * Corrigé dans cet ordre : d'abord un refus sur la FORME — chemin absolu, jeu de
   * caractères clos — puis une citation POSIX correcte en ceinture. La validation
   * est la défense ; la citation ne rattrape que ce qu'on aurait mal inventorié.
   *
   * Pourquoi pas de « vrais arguments » : `spawnSsh` fait bien
   * `spawn("ssh", [alias, commande])` sans shell LOCAL, mais `ssh` remet toujours
   * sa chaîne à un shell DISTANT. Il n'existe pas d'argv distant à remplir ; la
   * seule frontière possible est donc celle-ci.
   */
  restartVllm(opts: { adapterPath?: string } = {}): PodRunHandle {
    const env =
      opts.adapterPath === undefined
        ? ""
        : ` BOBY_LORA_PATH=${citerPourShell(validerCheminAdapter(opts.adapterPath))}`;
    return spawnSsh(
      resolveAlias(this.opts),
      `${env} bash /workspace/classroom/scripts/pod_restart_vllm_lora.sh`,
      this.opts,
    );
  }

  /** Lance le training SFT distant. Long (heures). */
  trainSft(): PodRunHandle {
    return spawnSsh(
      resolveAlias(this.opts),
      "bash /workspace/classroom/scripts/pod_train_sft.sh",
      this.opts,
    );
  }

  /** Lance le training DPO distant. Long (heures). */
  trainDpo(): PodRunHandle {
    return spawnSsh(
      resolveAlias(this.opts),
      "bash /workspace/classroom/scripts/pod_train_dpo.sh",
      this.opts,
    );
  }

  /** Eval comparatif local (sur le pod) — exécute `eval_compare.py` distant. */
  evalLocal(holdoutPath: string, reportPath: string): PodRunHandle {
    const safeHold = holdoutPath.replace(/'/g, "'\\''");
    const safeReport = reportPath.replace(/'/g, "'\\''");
    return spawnSsh(
      resolveAlias(this.opts),
      `python3 /workspace/classroom/scripts/eval_compare.py --holdout '${safeHold}' --report '${safeReport}'`,
      this.opts,
    );
  }

  /**
   * Pousse l'arborescence classroom locale vers /workspace/classroom sur le pod
   * (utilise le script existant push_classroom_to_pod.sh — rsync sous le capot).
   * On execute le script LOCALEMENT : c'est lui qui ouvre la connexion SSH.
   */
  pushClassroom(): PodRunHandle {
    const alias = resolveAlias(this.opts);
    const repoRoot = this.opts.repoRoot ?? process.cwd();
    const child = spawn("bash", [`${repoRoot}/classroom/scripts/push_classroom_to_pod.sh`, alias], {
      env: scrubbedEnv(this.opts.env ?? {}),
      stdio: ["ignore", "pipe", "pipe"],
    });
    return spawnAndWrap(child, this.opts.killGraceMs);
  }
}
