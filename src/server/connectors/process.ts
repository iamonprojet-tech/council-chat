// Helper de lancement de processus pour les connecteurs Tier 1 (CLI).
import { spawn, type ChildProcess } from "node:child_process";

export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Levée quand l'exécutable est introuvable (CLI non installé / hors PATH). */
export class CliNotFoundError extends Error {
  readonly cmd: string;
  constructor(cmd: string) {
    super(`Commande introuvable : ${cmd}`);
    this.name = "CliNotFoundError";
    this.cmd = cmd;
  }
}

/** Levée quand un CLI dépasse son délai. */
export class CliTimeoutError extends Error {
  constructor(cmd: string, ms: number) {
    super(`Délai dépassé (${ms} ms) pour : ${cmd}`);
    this.name = "CliTimeoutError";
  }
}

export interface RunOptions {
  input?: string;
  cwd?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  /** Un tour atelier ne laisse aucun enfant continuer à écrire après sa collecte. */
  killDescendantsOnExit?: boolean;
}

// Environnement de base partagé par tous les spawns : juste de quoi
// résoudre PATH et locale. AUCUNE variable d'auth provider ici.
const BASE_EXACT = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "TERM", "TMPDIR", "PWD",
]);
const BASE_PREFIX = ["LC_", "XDG_"];
/**
 * Clés API réservées au runner sandboxé (gateway souverain) — JAMAIS passées aux
 * CLI council/executor (qui utilisent leur abo : Max pour claude, ~/.codex pour
 * codex…). Évite que le CLI facture la clé API au lieu de l'abonnement.
 */
export const GATEWAY_ONLY_KEYS = new Set(["ANTHROPIC_API_KEY", "OPENAI_API_KEY"]);

/**
 * Environnement minimal transmis aux processus enfants. Chaque appelant
 * (connecteur, executor) déclare explicitement les variables qu'il
 * autorise à transiter — pas de fuite croisée d'un provider à l'autre.
 *
 * Exemple : safeEnv({ prefixes: ["ANTHROPIC_", "CLAUDE_"] }) pour Claude.
 */
export function safeEnv(opts: {
  exact?: readonly string[];
  prefixes?: readonly string[];
} = {}): NodeJS.ProcessEnv {
  const exact = new Set([...BASE_EXACT, ...(opts.exact ?? [])]);
  const prefixes = [...BASE_PREFIX, ...(opts.prefixes ?? [])];
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    // Clés API RÉSERVÉES au runner sandboxé (gateway souverain) : jamais passées
    // aux CLI council/executor, qui doivent s'authentifier via leur propre auth
    // (abo Max pour claude, ~/.codex pour codex…). Sinon le CLI claude facturerait
    // ANTHROPIC_API_KEY au lieu du Max — même si la clé matche le prefix ANTHROPIC_.
    if (GATEWAY_ONLY_KEYS.has(k)) continue;
    if (exact.has(k) || prefixes.some((p) => k.startsWith(p))) out[k] = v;
  }
  // Certains CLI (kimi via `uv tool install`, autres outils Python user-scope)
  // sont installés dans ~/.local/bin, absent du PATH systemd par défaut.
  // On l'ajoute en queue pour qu'ils soient résolvables sans toucher au unit.
  const home = out.HOME;
  if (home) {
    const userBin = `${home}/.local/bin`;
    const currentPath = out.PATH ?? "";
    const segments = currentPath.split(":");
    if (!segments.includes(userBin)) {
      out.PATH = currentPath ? `${currentPath}:${userBin}` : userBin;
    }
  }
  return out;
}

// Profils d'env par fournisseur — référence centralisée.
export const ENV_PROFILES = {
  claude: { prefixes: ["ANTHROPIC_", "CLAUDE_"] as const },
  codex: { prefixes: ["OPENAI_", "CODEX_"] as const },
  gemini: { prefixes: ["GEMINI_", "GOOGLE_"] as const },
  grok: { prefixes: ["GROK_", "XAI_"] as const },
  kimi: { prefixes: ["KIMI_", "MOONSHOT_"] as const },
  opencode: { prefixes: ["OPENCODE_"] as const },
  ollama: { prefixes: ["OLLAMA_"] as const },
};

/** Tue un processus et son groupe (les enfants éventuels du CLI). */
export function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL"); // -pid = groupe entier (spawn detached)
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* déjà mort */
    }
  }
}

const enfantsVivants = new Set<ChildProcess>();

/** Enregistre un programme d'IA lancé en groupe de processus, pour l'arrêter avec le serveur. */
export function suivreEnfant(child: ChildProcess): void {
  enfantsVivants.add(child);
  child.once("close", () => enfantsVivants.delete(child));
}

/** À l'arrêt du serveur : aucune IA ne continue de tourner (ni ses descendants) une fois Boby fermé. */
export function killAllCliTrees(): void {
  for (const c of enfantsVivants) killTree(c.pid);
}

/** Lance une commande, collecte stdout/stderr, renvoie le résultat complet. */
export function runCli(
  cmd: string,
  args: string[],
  opts: RunOptions = {},
): Promise<CliResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      signal: opts.signal,
      env: opts.env ?? safeEnv(),
      detached: true, // groupe de processus dédié → kill de l'arbre possible
    });
    suivreEnfant(child);
    let aborted = opts.signal?.aborted === true;
    const abortTree = (): void => {
      aborted = true;
      killTree(child.pid);
    };
    if (opts.signal?.aborted) abortTree();
    else opts.signal?.addEventListener("abort", abortTree, { once: true });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killTree(child.pid);
        }, opts.timeoutMs)
      : null;

    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (timer) clearTimeout(timer);
      if (err.code === "ENOENT") reject(new CliNotFoundError(cmd));
      else reject(err);
    });
    child.on("close", (code) => {
      if (opts.killDescendantsOnExit) killTree(child.pid);
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", abortTree);
      if (timedOut) reject(new CliTimeoutError(cmd, opts.timeoutMs ?? 0));
      else if (aborted) {
        reject(
          opts.signal?.reason instanceof Error
            ? opts.signal.reason
            : new Error(`Commande annulée : ${cmd}`),
        );
      } else resolvePromise({ code, stdout, stderr });
    });

    // EPIPE : la CLI s'est fermée sans lire sa demande ; son code de sortie porte l'échec, sans EPIPE non géré (qui arrêterait tout le serveur).
    child.stdin.on("error", () => {});
    if (opts.input !== undefined) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}

/**
 * Variante STREAMING de runCli : lance la commande et *yield* les morceaux de
 * stdout au fil de l'eau (au lieu de tout bufferiser à la fin). Le connecteur
 * parse ces morceaux en incrémental et yield ses propres deltas → l'orchestrateur
 * les pousse en `message.chunk.batch` vers l'UI (streaming live à l'écran).
 * stderr est collecté ; timeout via killTree de l'arbre de process.
 * Lève CliNotFoundError (ENOENT), CliTimeoutError (timeout), ou Error si le
 * process sort en code != 0, même après une sortie partielle.
 */
export async function* runCliStream(
  cmd: string,
  args: string[],
  opts: RunOptions = {},
): AsyncGenerator<string, void, unknown> {
  const child = spawn(cmd, args, {
    cwd: opts.cwd,
    signal: opts.signal,
    env: opts.env ?? safeEnv(),
    detached: true,
  });
  suivreEnfant(child);
  const abortTree = (): void => killTree(child.pid);
  const signal = opts.signal;
  if (signal) {
    if (signal.aborted) abortTree();
    else signal.addEventListener("abort", abortTree, { once: true });
  }
  let stderr = "";
  let timedOut = false;
  let spawnErr: Error | null = null;
  const closePromise = new Promise<number | null>((resolve) => {
    child.once("close", (code) => resolve(code));
  });
  const timer = opts.timeoutMs
    ? setTimeout(() => {
        timedOut = true;
        killTree(child.pid);
      }, opts.timeoutMs)
    : null;
  child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
  child.on("error", (err: NodeJS.ErrnoException) => {
    spawnErr = err.code === "ENOENT" ? new CliNotFoundError(cmd) : err;
  });
  // EPIPE : la CLI s'est fermée sans lire sa demande ; son code de sortie porte l'échec, sans EPIPE non géré (qui arrêterait tout le serveur).
  child.stdin.on("error", () => {});
  if (opts.input !== undefined) child.stdin.end(opts.input);
  else child.stdin.end();
  let stdoutEnded = false;
  try {
    try {
      for await (const buf of child.stdout as AsyncIterable<Buffer>) {
        yield buf.toString();
      }
      stdoutEnded = true; // stdout fermé naturellement → process en fin de vie.
    } finally {
      // Abandon PRÉCOCE du générateur (throw du consumer, abort, .return()) : la
      // boucle sort sans que stdout soit fermé. On tue l'arbre pour ne pas laisser
      // de process orphelin.
      if (!stdoutEnded) killTree(child.pid);
    }
    // stdout fermé : on attend le code de sortie (ou une erreur de spawn).
    const code: number | null = child.exitCode ?? (await closePromise);
    if (spawnErr) throw spawnErr;
    if (timedOut) throw new CliTimeoutError(cmd, opts.timeoutMs!);
    if (code !== 0) {
      throw new Error(`${cmd} a échoué (code ${code}) : ${stderr.slice(0, 300)}`);
    }
  } finally {
    if (opts.killDescendantsOnExit) killTree(child.pid);
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", abortTree);
  }
}

/** Teste la présence d'un CLI via `<cmd> --version`. */
export async function cliAvailable(cmd: string): Promise<boolean> {
  try {
    const r = await runCli(cmd, ["--version"], { timeoutMs: 8000 });
    return r.code === 0;
  } catch {
    return false;
  }
}
