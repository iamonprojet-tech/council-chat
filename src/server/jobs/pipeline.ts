// Orchestrator pipeline boby v3 S1.
//
// Chaîne les briques T#3 queue (PENDING → PARSED → PREFLIGHT_ESTIMATED),
// T#4 worktree (ROUTED → WORKTREE_READY), T#5 runner (WORKTREE_READY →
// PATCH_READY) en un pipeline auto-avançant.
//
// Architecture :
// - Une boucle qui, à chaque tick, pick le plus vieux job dans chaque
//   état auto-avançable et l'avance.
// - Les états "humains" (AWAITING_APPROVAL, AWAITING_DEPLOY_APPROVAL,
//   FROZEN, terminaux) ne sont JAMAIS touchés par le pipeline — c'est
//   l'humain (Telegram bot) qui les fait avancer.
// - Auto-approval optionnel (opts.autoApprove) pour bypass S1 démo.
//
// Pourquoi un seul orchestrator et pas N workers par état :
// - Simplicité S1 : un seul process, une seule boucle, debug trivial.
// - Le passage à N workers par état (S2+) est une refacto mécanique
//   (chaque transition est déjà encapsulée dans une fonction).

import { createJobWorktree, teardownJobWorktree } from "./worktree.ts";
import { runAgent, type RunAgentOptions } from "./runner.ts";
import { readJobDiff } from "./deploy.ts";
import {
  CouncilAlreadyInFlightError,
  formatCouncilForTelegram,
  runCouncilOnDiff,
} from "./council-runner.ts";
import {
  ConcurrencyError,
  appendRunEvent,
  getJob,
  listJobsByState,
  listJobEvents,
} from "./store.ts";
import { IllegalTransitionError, type JobState } from "./state-machine.ts";

export interface PipelineOptions {
  /** Parser d'intent (T#3 queue). */
  parser?: (jobId: string, intent: unknown) => Promise<unknown> | unknown;
  /**
   * Builder qui retourne la commande agent à exécuter pour un job (T#5).
   * Reçoit le job complet, doit retourner les options de runAgent.
   * Si null, le pipeline saute l'étape RUNNING (utile pour tests partiels).
   */
  agentBuilder?: (job: {
    id: string;
    intent: unknown;
  }) => RunAgentOptions | null;
  /**
   * Si true : auto-approve les jobs en AWAITING_APPROVAL (les fait passer
   * direct à ROUTED). Sinon : attend une transition manuelle (Telegram).
   * Pour S1 démo end-to-end on accepte true ; en prod ce sera false.
   */
  autoApprove?: boolean;
  /** Intervalle de poll (défaut 100 ms). */
  pollMs?: number;
  /** Callback erreur. */
  onError?: (err: unknown, ctx: { state: JobState; jobId?: string }) => void;
  /** Cleanup worktree quand le job atteint un état terminal (défaut true). */
  teardownOnTerminal?: boolean;
  /**
   * Hook appelé une seule fois par job quand il entre en AWAITING_APPROVAL.
   * Utilisé par le bridge Telegram pour pousser une approval à Bibi.
   * Si non fourni, autoApprove gère seul l'avancement.
   *
   * IMPORTANT : ne pas faire la transition ROUTED depuis ce hook — c'est
   * la décision humaine (callback Telegram) qui appelle appendRunEvent.
   */
  onAwaitingApproval?: (
    jobId: string,
    intent: unknown,
  ) => Promise<void> | void;
  /**
   * Hook appelé une seule fois par job quand il entre en PATCH_READY
   * (le runner a produit des changements dans le worktree). Le hook
   * reçoit le diff complet (cf deploy.readJobDiff) pour pouvoir le
   * pousser au reviewer humain via Telegram, e-mail, etc.
   *
   * Le pipeline transitionne automatiquement le job en
   * AWAITING_DEPLOY_APPROVAL après le hook — l'approval effective (et
   * la transition AWAITING_DEPLOY_APPROVAL → DONE ou CANCELLED) reste
   * humaine.
   */
  onPatchReady?: (
    jobId: string,
    intent: unknown,
    diff: string,
    agentSummary: string,
  ) => Promise<void> | void;
}

export interface PipelineHandle {
  start(): void;
  stop(): Promise<void>;
  isRunning(): boolean;
}

export function createPipeline(opts: PipelineOptions): PipelineHandle {
  const pollMs = opts.pollMs ?? 100;
  const onError = opts.onError ?? defaultOnError;
  const teardownOnTerminal = opts.teardownOnTerminal ?? true;
  const parser = opts.parser ?? ((_jobId, intent) => ({ raw: intent }));
  const autoApprove = opts.autoApprove ?? false;

  let running = false;
  let stopRequested = false;
  let tickPromise: Promise<void> | null = null;

  // Tracking en mémoire des jobs déjà nettoyés. Évite que cleanupTerminal
  // re-appelle teardownJobWorktree à chaque tick pour les mêmes jobs DONE/
  // CANCELLED/ROLLED_BACK, ce qui causait un spin infini (did=true →
  // pas de sleep → boucle git constante). Audit Codex PR #37 P2.
  // Pour S1 le Set vit en RAM du process ; au restart on rappellera
  // teardownJobWorktree (idempotent) une fois par job terminal puis stop.
  const cleanedJobs = new Set<string>();

  async function loop(): Promise<void> {
    while (!stopRequested) {
      const did = await tickOnce();
      if (!did) {
        await sleep(pollMs);
      }
    }
  }

  async function tickOnce(): Promise<boolean> {
    // Liste des transitions auto, dans l'ordre de priorité.
    // L'ordre matters peu : un job avance d'un état par tick.
    const transitions: Array<() => Promise<boolean>> = [
      () => advancePending(parser, onError),
      () => advanceParsed(parser, onError),
      () => advancePreflight(onError),
      () => advancePlanReady(autoApprove, onError, opts.onAwaitingApproval),
      () => advanceAwaitingApproval(autoApprove, onError),
      () => advanceRouted(onError),
      () => advanceWorktreeReady(opts.agentBuilder, onError),
      () => advancePatchReady(opts.onPatchReady, onError),
      () => advanceRetryWait(onError),
    ];
    if (teardownOnTerminal) {
      transitions.push(() => cleanupTerminal(onError, cleanedJobs));
    }
    let anyDid = false;
    for (const t of transitions) {
      const did = await t();
      if (did) anyDid = true;
    }
    return anyDid;
  }

  return {
    start(): void {
      if (running) return;
      running = true;
      stopRequested = false;
      tickPromise = loop();
    },
    async stop(): Promise<void> {
      stopRequested = true;
      if (tickPromise) {
        await tickPromise;
        tickPromise = null;
      }
      running = false;
    },
    isRunning(): boolean {
      return running && !stopRequested;
    },
  };
}

// --- Transitions individuelles -------------------------------------------

async function advancePending(
  parser: NonNullable<PipelineOptions["parser"]>,
  onError: NonNullable<PipelineOptions["onError"]>,
): Promise<boolean> {
  const job = pickOne("PENDING");
  if (!job) return false;
  try {
    // Audit Codex P2 PR #36 : parser AVANT toute transition. Sinon une
    // erreur du parser laissait le job bloqué en PARSED à jamais (rien
    // ne pick les PARSED, on les saute pour aller à PREFLIGHT_ESTIMATED).
    // Tradeoff : si 2 workers picking le même PENDING parsent en parallèle
    // (race), c'est inefficace mais correct — le 2e perdra à l'appendRunEvent.
    const parsed = await parser(job.id, job.intent);
    appendRunEvent(job.id, "PARSED", { picked_at: now() });
    appendRunEvent(job.id, "PREFLIGHT_ESTIMATED", { parsed });
    return true;
  } catch (err) {
    if (silentContention(err, "PARSED")) return true;
    onError(err, { state: "PENDING", jobId: job.id });
    return false;
  }
}

async function advanceParsed(
  parser: NonNullable<PipelineOptions["parser"]>,
  onError: NonNullable<PipelineOptions["onError"]>,
): Promise<boolean> {
  const job = pickOne("PARSED");
  if (!job) return false;
  try {
    const parsed = await parser(job.id, job.intent);
    appendRunEvent(job.id, "PREFLIGHT_ESTIMATED", { parsed });
    return true;
  } catch (err) {
    if (silentContention(err, "PREFLIGHT_ESTIMATED")) return true;
    onError(err, { state: "PARSED", jobId: job.id });
    return false;
  }
}

async function advanceRetryWait(
  onError: NonNullable<PipelineOptions["onError"]>,
): Promise<boolean> {
  const job = pickOne("RETRY_WAIT");
  if (!job) return false;
  try {
    const events = listJobEvents(job.id);
    const retryEvent = [...events].reverse().find((e) => e.toState === "RETRY_WAIT");
    if (retryEvent) {
      const waitTimeMs = 10_000; // 10 secondes backoff
      const elapsed = Date.now() - new Date(retryEvent.createdAt).getTime();
      if (elapsed < waitTimeMs) {
        return false;
      }
    }
    appendRunEvent(job.id, "ROUTED", { retry_after_backoff: true });
    return true;
  } catch (err) {
    if (silentContention(err, "ROUTED")) return true;
    onError(err, { state: "RETRY_WAIT", jobId: job.id });
    return false;
  }
}

async function advancePreflight(
  onError: NonNullable<PipelineOptions["onError"]>,
): Promise<boolean> {
  const job = pickOne("PREFLIGHT_ESTIMATED");
  if (!job) return false;
  try {
    // S1 = stub : on accepte directement le plan tel quel.
    appendRunEvent(job.id, "PLAN_READY", { plan: "stub-s1" });
    return true;
  } catch (err) {
    if (silentContention(err, "PLAN_READY")) return true;
    onError(err, { state: "PREFLIGHT_ESTIMATED", jobId: job.id });
    return false;
  }
}

async function advancePlanReady(
  autoApprove: boolean,
  onError: NonNullable<PipelineOptions["onError"]>,
  onAwaitingApproval?: NonNullable<PipelineOptions["onAwaitingApproval"]>,
): Promise<boolean> {
  const job = pickOne("PLAN_READY");
  if (!job) return false;
  try {
    appendRunEvent(job.id, "AWAITING_APPROVAL", { auto_approve: autoApprove });
    if (onAwaitingApproval) {
      // Notification non bloquante : si Telegram down, on ne casse pas
      // le pipeline. L'approval reste en DB et Bibi peut l'inspecter
      // via /approvals.
      try {
        await onAwaitingApproval(job.id, job.intent);
      } catch (notifyErr) {
        onError(notifyErr, { state: "AWAITING_APPROVAL", jobId: job.id });
      }
    }
    return true;
  } catch (err) {
    if (silentContention(err, "AWAITING_APPROVAL")) return true;
    onError(err, { state: "PLAN_READY", jobId: job.id });
    return false;
  }
}

async function advanceAwaitingApproval(
  autoApprove: boolean,
  onError: NonNullable<PipelineOptions["onError"]>,
): Promise<boolean> {
  if (!autoApprove) return false;
  const job = pickOne("AWAITING_APPROVAL");
  if (!job) return false;
  try {
    appendRunEvent(job.id, "ROUTED", { auto_approved: true });
    return true;
  } catch (err) {
    if (silentContention(err, "ROUTED")) return true;
    onError(err, { state: "AWAITING_APPROVAL", jobId: job.id });
    return false;
  }
}

async function advanceRouted(
  onError: NonNullable<PipelineOptions["onError"]>,
): Promise<boolean> {
  const job = pickOne("ROUTED");
  if (!job) return false;
  try {
    const wt = createJobWorktree(job.id);
    appendRunEvent(job.id, "WORKTREE_READY", {
      worktree_path: wt.path,
      branch: wt.branch,
    });
    return true;
  } catch (err) {
    if (silentContention(err, "WORKTREE_READY")) return true;
    onError(err, { state: "ROUTED", jobId: job.id });
    return false;
  }
}

async function advanceWorktreeReady(
  agentBuilder: PipelineOptions["agentBuilder"],
  onError: NonNullable<PipelineOptions["onError"]>,
): Promise<boolean> {
  if (!agentBuilder) return false;
  const job = pickOne("WORKTREE_READY");
  if (!job) return false;
  try {
    const agentOpts = agentBuilder({ id: job.id, intent: job.intent });
    if (!agentOpts) return false;
    await runAgent(job.id, agentOpts);
    return true;
  } catch (err) {
    onError(err, { state: "WORKTREE_READY", jobId: job.id });
    return false;
  }
}

async function advancePatchReady(
  onPatchReady: PipelineOptions["onPatchReady"],
  onError: NonNullable<PipelineOptions["onError"]>,
): Promise<boolean> {
  // Pas de hook = pas de transition (les jobs restent en PATCH_READY,
  // utile pour tests partiels et pour S5+ où on rebrancherait via
  // CLASSROOM_TESTING).
  if (!onPatchReady) return false;
  const job = pickOne("PATCH_READY");
  if (!job) return false;
  try {
    const worktreePath = process.env.BOBY_WORKTREE_DIR
      ? `${process.env.BOBY_WORKTREE_DIR}/${job.id}`
      : `/var/lib/boby/worktrees/${job.id}`;
    const diff = readJobDiff(worktreePath);
    const agentSummary = extractAgentSummary(job.id);

    // Council deploy gate : claude + codex auditent le diff en parallèle
    // et rendent un verdict structuré (PASS / WARN / BLOCK + findings).
    // Best-effort : si tout le council foire, on continue avec
    // councilSummary vide et Bibi décide manuellement (le job ne reste
    // pas bloqué).
    //
    // Fix P1.2 (audit codex aprem) : si un council est déjà en cours
    // pour ce job (autre worker, restart au milieu), on skip cette
    // itération du tick et on laisse l'autre worker finir. Le job
    // reste en PATCH_READY le temps que le council en cours rende
    // son verdict — au tick suivant on retombera ici, vérifiera
    // qu'il n'y a plus d'inflight, et procédera normalement.
    let councilSummary = "";
    if (process.env.BOBY_COUNCIL_ENABLED !== "0") {
      try {
        const session = await runCouncilOnDiff(job.id, diff);
        councilSummary = formatCouncilForTelegram(session);
      } catch (councilErr) {
        if (councilErr instanceof CouncilAlreadyInFlightError) {
          // Un autre worker a déjà lancé le council. On laisse le job
          // en PATCH_READY (pas de transition) — il sera repick au
          // tick suivant. Return true pour que le tick continue à
          // bosser sur d'autres états (et ne pas re-attaquer ce job
          // tout de suite dans le même tick).
          return true;
        }
        councilSummary = `🏛 Council : erreur (${councilErr instanceof Error ? councilErr.message.slice(0, 200) : String(councilErr).slice(0, 200)}). Décide manuellement.`;
        onError(councilErr, { state: "PATCH_READY", jobId: job.id });
      }
    }

    const enrichedSummary = councilSummary
      ? `${agentSummary}\n\n${councilSummary}`.trim()
      : agentSummary;
    try {
      await onPatchReady(job.id, job.intent, diff, enrichedSummary);
    } catch (notifyErr) {
      onError(notifyErr, { state: "PATCH_READY", jobId: job.id });
    }
    // Toujours transitionner — sinon on re-spammerait le hook à chaque
    // tick. L'humain prendra la décision après depuis Telegram.
    appendRunEvent(job.id, "AWAITING_DEPLOY_APPROVAL", {
      diff_bytes: diff.length,
      council_run: councilSummary.length > 0,
      via: "patch_ready_auto_advance",
    });
    return true;
  } catch (err) {
    if (silentContention(err, "AWAITING_DEPLOY_APPROVAL")) return true;
    onError(err, { state: "PATCH_READY", jobId: job.id });
    return false;
  }
}

/**
 * Lit le dernier event PATCH_READY du job (déposé par le runner) et
 * extrait `stdout_tail` du payload — c'est le résumé que claude écrit
 * en fin de sortie. Renvoie chaîne vide si introuvable.
 */
function extractAgentSummary(jobId: string): string {
  try {
    const events = listJobEvents(jobId);
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      if (ev?.toState === "PATCH_READY") {
        const payload = ev.payload as Record<string, unknown> | null;
        const tail = payload?.stdout_tail;
        if (typeof tail === "string") return tail;
        return "";
      }
    }
  } catch {
    /* best-effort */
  }
  return "";
}

async function cleanupTerminal(
  onError: NonNullable<PipelineOptions["onError"]>,
  cleanedJobs: Set<string>,
): Promise<boolean> {
  // Pour chaque état terminal, teardown le worktree UNE SEULE FOIS.
  // Sans le Set cleanedJobs, on re-appelait teardownJobWorktree à chaque
  // tick pour les jobs DONE/CANCELLED/ROLLED_BACK → spin infini (audit
  // Codex PR #37 P2).
  let did = false;
  for (const state of ["DONE", "CANCELLED", "ROLLED_BACK"] as const) {
    const jobs = listJobsByState(state, 50);
    for (const job of jobs) {
      if (cleanedJobs.has(job.id)) continue;
      try {
        teardownJobWorktree(job.id);
        cleanedJobs.add(job.id);
        did = true;
      } catch (err) {
        // Marque comme cleaned malgré l'erreur pour ne pas spin dessus
        // non-stop. L'erreur est signalée, l'humain peut investiguer.
        cleanedJobs.add(job.id);
        onError(err, { state, jobId: job.id });
      }
    }
  }
  return did;
}

// --- Helpers --------------------------------------------------------------

function pickOne(state: JobState): { id: string; intent: unknown } | null {
  const jobs = listJobsByState(state, 1);
  return jobs.length === 0 ? null : { id: jobs[0]!.id, intent: jobs[0]!.intent };
}

function silentContention(err: unknown, to: JobState): boolean {
  if (err instanceof ConcurrencyError) return true;
  if (
    err instanceof IllegalTransitionError &&
    err.to === to &&
    err.from !== getExpectedFromForTo(to)
  ) {
    return true;
  }
  return false;
}

function getExpectedFromForTo(to: JobState): JobState | null {
  // Map des "from attendus" pour chaque transition auto-avancée.
  switch (to) {
    case "PARSED": return "PENDING";
    case "PREFLIGHT_ESTIMATED": return "PARSED";
    case "PLAN_READY": return "PREFLIGHT_ESTIMATED";
    case "AWAITING_APPROVAL": return "PLAN_READY";
    case "ROUTED": return "AWAITING_APPROVAL";
    case "WORKTREE_READY": return "ROUTED";
    case "AWAITING_DEPLOY_APPROVAL": return "PATCH_READY";
    default: return null;
  }
}

function now(): string {
  return new Date().toISOString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultOnError(
  err: unknown,
  ctx: { state: JobState; jobId?: string },
): void {
  console.error(
    // nosemgrep: javascript.lang.security.audit.unsafe-formatstring.unsafe-formatstring -- template literal de log interne (état/jobId internes), pas de format string contrôlée par un attaquant.
    `[jobs.pipeline] erreur état=${ctx.state} job=${ctx.jobId ?? "?"}:`,
    err,
  );
}
