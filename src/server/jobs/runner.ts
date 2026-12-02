// Agent runner basique pour T#5 S1.
//
// Reçoit un job en WORKTREE_READY, l'avance à RUNNING, exécute l'agent
// CLI (claude/codex/...) dans le worktree, capture stdout/stderr,
// puis avance à PATCH_READY si l'agent a produit un patch (changements
// dans git status), sinon RETRY_WAIT.
//
// S1 = basique : spawn nu avec timeout + cwd. Pas de systemd-run, pas de
// bwrap (TODO S2 : sandbox Docker rootless avec systemd-run + cgroup +
// bwrap pour limiter ressources et FS). Pour S1 mono-user sur VPS de
// confiance, c'est acceptable.

import { spawn } from "node:child_process";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

import { runInSandbox, type SandboxProfile } from "./docker-sandbox.ts";
import { GIT_HARDENED_ENV, GIT_HARDENING_ARGS } from "../projects/workspace.ts";
import { detectAgentProfile, safeAgentEnv, type AgentProfile } from "./safe-env.ts";
import {
  ConcurrencyError,
  appendRunEvent,
  getJob,
} from "./store.ts";
import {
  BudgetExceededError,
  assertWithinBudget,
  estimateCallCostUsd,
  recordAgentCall,
  type AgentName,
} from "../billing/budget.ts";
import { registerCliRun } from "../cli_hooks/bridge.ts";
import type { CliRunHandle } from "../cli_hooks/server.ts";
import { claudeResultText } from "../cli_hooks/telemetry.ts";

export interface RunAgentOptions {
  /** Commande de l'agent (binaire). Ex: "claude" / "codex" / "echo" (tests). */
  command: string;
  /** Arguments passés à l'agent. */
  args: readonly string[];
  /** Timeout en ms (défaut 5 min). Au-delà, kill + RETRY_WAIT. */
  timeoutMs?: number;
  /** Variables d'environnement supplémentaires. */
  env?: Record<string, string>;
  /**
   * Si présent, écrit dans le stdin du container sandboxé (`docker run -i`).
   * Sert à passer le prompt agent SANS l'exposer en argv (fuite audit, P1 Codex).
   * Ignoré hors sandbox.
   */
  stdin?: string;
  /** Chemin du worktree (défaut : déduit via BOBY_WORKTREE_DIR/{jobId}). */
  worktreePath?: string;
  /** Marque le stub interne déterministe. Aucun autre appel hôte n'est permis en production. */
  trustedStub?: boolean;
  /**
   * Si présent, l'agent est exécuté DANS un container Docker via
   * `runInSandbox` (network=none, cap-drop ALL, cidfile cleanup au timeout).
   * Sans ça, la commande tourne direct sur l'host avec `spawnWithTimeout`.
   *
   * Fix audit Codex P1 nuit 22-mai : avant, `agentBuilder` ajoutait juste
   * un property `sandbox` aux options qui était silencieusement ignoré
   * par runAgent → le toggle BOBY_ENABLE_SANDBOX log "active" mais la
   * commande tournait quand même sur l'host. Maintenant le routing est
   * effectif via cette option.
   */
  sandbox?: {
    profile?: SandboxProfile;
    /** Force/inhibe le sudo devant docker. Default = auto-détection. */
    noSudo?: boolean;
    /** Override de l'image (tests / dev). */
    imageTag?: string;
    /** Override binaire docker (tests). */
    dockerBin?: string;
    /** Bind-mount RO additionnel pour le gitdir (composant trusted only). */
    gitdirMount?: string | null;
    /**
     * Spec `--user` du container. "auto" (défaut docker-sandbox) = owner du
     * worktree host (correct en Docker rootful). "rootless" = "0:0", REQUIS en
     * Docker rootless : le mapping userns fait container-root == host-user, donc
     * sans ça `/workspace` (bind host) est NON-écrivable. Piloté en prod via
     * BOBY_SANDBOX_USER (cf index.ts).
     */
    user?: string | null;
    /** Exige le daemon rootless ; forcé en production même si absent. */
    requireRootless?: boolean;
    /**
     * Câblage egress souverain (P0 brique 4). Si présent, runInSandbox monte la
     * topologie cage+gateway : la cage joint Anthropic UNIQUEMENT via le gateway,
     * la vraie clé reste dans le sidecar (jamais dans la cage). Cf docker-sandbox.ts.
     */
    egressGateway?: {
      apiKey: string;
      maxRequests?: number;
      keyDir: string;
      /** "anthropic" (défaut, claude) ou "openai" (codex). Cf docker-sandbox.ts. */
      provider?: "anthropic" | "openai";
    };
    /** Spec 008 — montages du pont hooks (posés par le runner, jamais par un builder). */
    hookBridge?: { socketPath: string; shimDir: string };
  };
  /**
   * Spec 008 — l'agent est un `claude` que le pont hooks sait instrumenter : le
   * runner ajoute `--settings` et BOBY_HOOK_* si `cli_hooks.enabled` est ON.
   * Absent (stub, codex) → rien n'est ajouté.
   */
  cliHooks?: { agent: "claude" };
}

/**
 * Spec 008 — argv/env du run complétés par le pont (variante hôte ou cage selon `sandbox`).
 * `--output-format json` : les builders claude tournent `--print` en texte ; sans format
 * structuré le pont ne verrait jamais le `result` (session_id, coût réel). Le texte final
 * est désempaqueté par `claudeResultText` avant d'atteindre les consommateurs (stdout_tail).
 */
export function withCliHooks(opts: RunAgentOptions, hooks: CliRunHandle): RunAgentOptions {
  const injection = opts.sandbox ? hooks.cage : hooks.host;
  return {
    ...opts,
    args: [...opts.args, ...injection.args, "--output-format", "json"],
    env: { ...(opts.env ?? {}), ...injection.env },
    ...(opts.sandbox ? { sandbox: { ...opts.sandbox, hookBridge: hooks.cage.mount } } : {}),
  };
}

export interface RunResult {
  jobId: string;
  finalState: "PATCH_READY" | "RETRY_WAIT";
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
  stdout: string;
  stderr: string;
  patchStat: string | null; // sortie de `git diff --stat` si patch produit, sinon null
  reason: string; // explication de finalState (utile pour logs/debug)
}

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const STDOUT_TAIL_CAP = 64 * 1024; // 64 KB max conservés en mémoire pour le payload

export function isUnsandboxedJobAllowed(
  _opts: Pick<RunAgentOptions, "trustedStub">,
  env?: NodeJS.ProcessEnv,
): boolean {
  if (env === undefined) env = process.env;
  // Aucun processus agent n'est autorisé sur l'hôte en production, même le
  // stub interne. Le stub reste utile aux tests/démos explicites, mais ne doit
  // pas constituer un fallback silencieux quand la cage est indisponible.
  return env.NODE_ENV === "development" || env.NODE_ENV === "test";
}

export async function runAgent(
  jobId: string,
  opts: RunAgentOptions,
): Promise<RunResult> {
  const job = getJob(jobId);
  if (!job) {
    throw new Error(`runAgent: job ${jobId} introuvable`);
  }
  if (job.currentState !== "WORKTREE_READY") {
    throw new Error(
      `runAgent: job ${jobId} doit être en WORKTREE_READY (état actuel: ${job.currentState})`,
    );
  }
  if (!opts.sandbox && !isUnsandboxedJobAllowed(opts)) {
    throw new Error("runAgent: exécution agent hôte interdite — cage rootless obligatoire");
  }

  const worktreePath = opts.worktreePath ?? defaultWorktreePath(jobId);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // Budget cap : refuse le spawn si BOBY_DAILY_BUDGET_USD est dépassé.
  // Le job passe direct en CANCELLED avec une raison explicite — Bibi
  // verra dans /jobs + il peut augmenter le cap via Doppler/env.
  // Détecte l'agent depuis opts.command (best-effort, défaut "claude").
  const agentName = detectAgentFromCommand(opts.command);
  const estimatedUsd = estimateCallCostUsd(agentName, "pipeline");
  try {
    assertWithinBudget(estimatedUsd);
  } catch (err) {
    if (err instanceof BudgetExceededError) {
      appendRunEvent(jobId, "CANCELLED", {
        via: "budget_exceeded",
        agent: agentName,
        daily_total_usd: err.dailyTotalUsd,
        budget_usd: err.budgetUsd,
        would_spend_usd: err.wouldSpendUsd,
        reason: err.message,
      });
      throw err;
    }
    throw err;
  }

  // Spec 008 — pont hooks CLI : enregistré AVANT la transition RUNNING ; null tant
  // que `cli_hooks.enabled` est OFF (argv et env strictement inchangés). Un run id PAR
  // TENTATIVE : le pipeline rejoue un job (RETRY_WAIT → ROUTED) avec le même jobId, or
  // `cli_hook_runs.run_id` est une clé primaire — réutiliser jobId ferait échouer
  // l'enregistrement et la nouvelle tentative partirait sans hooks (revue Codex PR #196).
  // Le lien explicite job → run est `cli_run_id` dans les payloads RUNNING et final.
  const hooks: CliRunHandle | null = opts.cliHooks?.agent === "claude"
    ? registerCliRun({
        runId: `${jobId}-${randomUUID().slice(0, 8)}`,
        kind: "job",
        agent: "claude",
        billing: { agent: agentName, kind: "pipeline", estimatedUsd },
      })
    : null;

  // Verrou : on transitionne WORKTREE_READY → RUNNING. Si concurrent, on
  // laisse l'autre process gérer ce job.
  try {
    appendRunEvent(jobId, "RUNNING", {
      command: opts.command,
      args: opts.args,
      worktree: worktreePath,
      timeout_ms: timeoutMs,
      ...(hooks ? { cli_run_id: hooks.runId } : {}),
    });
  } catch (err) {
    hooks?.finish(null);
    if (err instanceof ConcurrencyError) {
      throw new Error(
        `runAgent: contention sur ${jobId} — un autre worker traite déjà ce job`,
      );
    }
    throw err;
  }

  // Enregistre le call AVANT le spawn — si le spawn crash on a quand
  // même l'estimate compté (conservative). Le risque inverse (compté
  // sans spawn) est plus safe que le risque (spawn sans compté).
  recordAgentCall(agentName, "pipeline", estimatedUsd);

  const start = Date.now();
  const effective = hooks ? withCliHooks(opts, hooks) : opts;
  // Route via Docker sandbox si opts.sandbox présent. Sinon spawn nu host.
  let result: SpawnResult;
  try {
    if (effective.sandbox) result = await runViaSandbox(effective, worktreePath, timeoutMs);
    else result = await spawnWithTimeout(effective, worktreePath, timeoutMs);
  } catch (error) {
    hooks?.finish(null);
    let retryReason = String(error);
    if (error instanceof Error) retryReason = error.message;
    appendRunEvent(jobId, "RETRY_WAIT", {
      via: "runner_exception",
      reason: retryReason,
    });
    throw error;
  }
  const durationMs = Date.now() - start;
  // `result` JSON (session_id, coût réel) puis fin autoritaire du run ; le texte final
  // (champ `result`) remplace l'objet JSON pour les consommateurs du stdout (stdout_tail).
  if (hooks) {
    hooks.observeOutput(result.stdout);
    hooks.finish(result.exitCode);
    const text = claudeResultText(result.stdout);
    if (text !== null) result = { ...result, stdout: text };
  }

  const patchStat = result.exitCode === 0 ? readGitStat(worktreePath) : null;
  // Pour la cage RW, le courier scellé a déjà prouvé l'arbre physique exact.
  // Ne pas redéduire son existence depuis les heuristiques/stat-cache Git du
  // worktree hôte (assume-unchanged, ignores privés, fileMode, etc.).
  const hasPatch = agentResultHasPatch(result, patchStat);

  const finalState: "PATCH_READY" | "RETRY_WAIT" = hasPatch
    ? "PATCH_READY"
    : "RETRY_WAIT";

  const reason = explainOutcome({
    exitCode: result.exitCode,
    signal: result.signal,
    timedOut: result.timedOut,
    hasPatch,
  });

  appendRunEvent(jobId, finalState, {
    exit_code: result.exitCode,
    signal: result.signal,
    timed_out: result.timedOut,
    duration_ms: durationMs,
    patch_stat: patchStat,
    has_patch: hasPatch,
    stdout_tail: tailString(result.stdout, STDOUT_TAIL_CAP),
    stderr_tail: tailString(result.stderr, STDOUT_TAIL_CAP),
    reason,
    // Spec 008 — présents seulement quand le pont a instrumenté ce run.
    ...(hooks ? { cli_run_id: hooks.runId, cli_session_id: hooks.snapshot().sessionId, cost_usd: hooks.snapshot().costUsd } : {}),
  });

  return {
    jobId,
    finalState,
    exitCode: result.exitCode,
    signal: result.signal,
    durationMs,
    stdout: result.stdout,
    stderr: result.stderr,
    patchStat,
    reason,
  };
}

// --- spawn avec timeout ---------------------------------------------------

interface SpawnResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  workspaceChanged?: boolean;
}

export function agentResultHasPatch(
  result: Pick<SpawnResult, "exitCode" | "workspaceChanged">,
  patchStat: string | null,
): boolean {
  return result.exitCode === 0 && (result.workspaceChanged ??
    (patchStat !== null && patchStat.trim().length > 0));
}

/**
 * Route l'exécution via Docker sandbox (runInSandbox a un cidfile cleanup
 * au timeout, network=none, cap-drop ALL, etc.). Le shape de retour est
 * mappé sur SpawnResult pour rester drop-in dans runAgent.
 */
async function runViaSandbox(
  opts: RunAgentOptions,
  worktreePath: string,
  timeoutMs: number,
): Promise<SpawnResult> {
  const sb = opts.sandbox!;
  const relaxedLocalMode = process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";
  const res = await runInSandbox({
    worktreePath,
    command: opts.command,
    args: opts.args,
    timeoutMs,
    env: opts.env,
    stdin: opts.stdin,
    profile: sb.profile,
    noSudo: relaxedLocalMode ? sb.noSudo : true,
    requireRootless: relaxedLocalMode ? sb.requireRootless === true : true,
    workspaceMode: "rw",
    imageTag: sb.imageTag,
    dockerBin: sb.dockerBin,
    gitdirMount: sb.gitdirMount,
    user: relaxedLocalMode ? sb.user : (sb.user ?? "rootless"),
    egressGateway: sb.egressGateway,
    hookBridge: sb.hookBridge,
  });
  return {
    exitCode: res.exitCode,
    signal: res.signal,
    timedOut: res.timedOut,
    stdout: res.stdout,
    stderr: res.stderr,
    workspaceChanged: res.workspaceChanged,
  };
}

function spawnWithTimeout(
  opts: RunAgentOptions,
  cwd: string,
  timeoutMs: number,
): Promise<SpawnResult> {
  return new Promise<SpawnResult>((resolvePromise) => {
    // detached: true → on peut tuer le process group entier (sinon `sh -c
    // "sleep 5"` laisse sleep orphelin et close attend la fermeture des
    // pipes du child orphelin → faux timeout).
    // Brief 1 v0.89.4 — Codex P1 fix: env whitelist par profil agent.
    // AVANT: `{...process.env, ...opts.env}` exposait BOBY_GATEWAY_KEY,
    // DOPPLER_*, OPENROUTER_*, etc. aux agents spawnés. MAINTENANT: seules
    // les variables système (PATH/HOME/locale) + celles du profil agent
    // détecté (claude/codex/gemini/kimi/shell) sont transmises.
    const profile: AgentProfile = detectAgentProfile(opts.command);
    const child = spawn(opts.command, opts.args, {
      cwd,
      env: { ...safeAgentEnv(profile), ...opts.env },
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
          // -pid = process group. Le shell + ses enfants meurent ensemble.
          process.kill(-child.pid, signal);
        }
      } catch {
        // déjà mort
      }
    };

    let timer: NodeJS.Timeout | null = setTimeout(() => {
      timedOut = true;
      killGroup("SIGTERM");
      setTimeout(() => {
        if (!resolved) killGroup("SIGKILL");
      }, 1000);
    }, timeoutMs);

    const finish = (result: SpawnResult) => {
      if (resolved) return;
      resolved = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      resolvePromise(result);
    };

    // Cap inline pour ne pas garder + de 2x STDOUT_TAIL_CAP en mémoire
    // pendant l'exécution. Un agent verbeux/stuck pouvait gonfler la
    // RAM du process pendant tout le timeout (audit Codex P2).
    const memCap = STDOUT_TAIL_CAP * 2;
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (stdout.length > memCap) stdout = stdout.slice(-STDOUT_TAIL_CAP);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > memCap) stderr = stderr.slice(-STDOUT_TAIL_CAP);
    });
    child.on("error", (err) => {
      stderr += `\n[runner] spawn error: ${(err as Error).message}\n`;
      finish({
        exitCode: null,
        signal: null,
        timedOut,
        stdout,
        stderr,
      });
    });
    // 'exit' fire dès que le process child se termine, sans attendre la
    // fermeture des stdio (qui peut traîner si un enfant orphelin garde
    // un pipe ouvert). Les streams stdout/stderr ont déjà été accumulés
    // au fil de l'eau via 'data', donc on ne perd rien.
    child.on("exit", (code, signal) => {
      finish({
        exitCode: code,
        signal,
        timedOut,
        stdout,
        stderr,
      });
    });
  });
}

// --- helpers --------------------------------------------------------------

function defaultWorktreePath(jobId: string): string {
  const root = process.env.BOBY_WORKTREE_DIR ?? "/var/lib/boby/worktrees";
  return resolve(root, jobId);
}

/**
 * Best-effort détection de l'agent depuis le chemin du binaire. Pour
 * le billing : on enregistre comme "claude" ou "codex". Si on ne
 * reconnaît pas (cas tests / agents custom), on assume "claude" par
 * défaut (le plus utilisé en prod).
 */
export function detectAgentFromCommand(command: string): AgentName {
  const lower = command.toLowerCase();
  if (lower.includes("codex")) return "codex";
  return "claude";
}

function readGitStat(worktreePath: string): string | null {
  const res = spawnSync("git", [...GIT_HARDENING_ARGS, "status", "--porcelain=v1"], {
    cwd: worktreePath,
    env: GIT_HARDENED_ENV,
    encoding: "utf8",
  });
  if (res.status !== 0) {
    return null;
  }
  // status --porcelain renvoie vide si pas de changements ; sinon les lignes
  // ?? / M / A / D. On considère "patch produit" si non-vide.
  const porcelain = res.stdout.trim();
  if (porcelain.length === 0) return "";
  // Détail tracké via `git diff --stat HEAD`. Attention : ne couvre PAS
  // les fichiers untracked (??). On concatène donc avec porcelain pour
  // que les nouveaux fichiers apparaissent dans le payload.
  const diffStat = spawnSync("git", [...GIT_HARDENING_ARGS, "diff", "--stat", "--no-ext-diff", "--no-textconv", "HEAD"], {
    cwd: worktreePath,
    env: GIT_HARDENED_ENV,
    encoding: "utf8",
  });
  const tracked = diffStat.status === 0 ? diffStat.stdout.trim() : "";
  const sections: string[] = [];
  if (tracked.length > 0) sections.push(tracked);
  sections.push(porcelain);
  return sections.join("\n");
}

function explainOutcome(o: {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  hasPatch: boolean;
}): string {
  if (o.timedOut) return "timeout — agent killed";
  if (o.exitCode === null && o.signal) return `killed by signal ${o.signal}`;
  if (o.exitCode === null) return "spawn error";
  if (o.exitCode !== 0) return `agent exited with code ${o.exitCode}`;
  if (!o.hasPatch) return "agent exited cleanly but produced no patch";
  return "patch produced";
}

function tailString(s: string, cap: number): string {
  if (s.length <= cap) return s;
  return `[...truncated ${s.length - cap} bytes...]\n${s.slice(-cap)}`;
}
