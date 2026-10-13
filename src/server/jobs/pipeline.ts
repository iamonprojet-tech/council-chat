// Orchestrator pipeline boby v3 S1.
//
// Chaîne les briques T#3 queue (PENDING → PARSED → PREFLIGHT_ESTIMATED),
// T#4 worktree (ROUTED → WORKTREE_READY), T#5 runner (WORKTREE_READY →
// PATCH_READY) en un pipeline auto-avançant.
//
// Architecture :
// - Une boucle qui, à chaque tick, pick le plus vieux job dans chaque
//   état auto-avançable et l'avance.
// - Les états humains restent sous contrôle de l'humain. Le pipeline ne
//   rejoue qu'une décision deploy déjà durable afin de fermer la fenêtre de
//   crash entre l'enregistrement de l'approval et son gel local.
// - Auto-approval optionnel (opts.autoApprove) pour bypass S1 démo.
//
// Pourquoi un seul orchestrator et pas N workers par état :
// - Simplicité S1 : un seul process, une seule boucle, debug trivial.
// - Le passage à N workers par état (S2+) est une refacto mécanique
//   (chaque transition est déjà encapsulée dans une fonction).

import { createJobWorktree, jobWorktreePath, teardownJobWorktree } from "./worktree.ts";
import { detectAgentFromCommand, runAgent, type RunAgentOptions } from "./runner.ts";
import { estimateCallCostUsd } from "../billing/budget.ts";
import { insertAuditEvent } from "../db.ts";
import { getGuardSettings } from "../guard/config.ts";
import { jobCostCap } from "../guard/run_guard.ts";
import {
  freezePatchForApproval,
  frozenPatchReceiptFromPayload,
  readFrozenPatch,
  type FrozenPatch,
} from "./deploy.ts";
import { getApproval } from "../telegram/approvals.ts";
import {
  assertDeployApprovalIdentity,
  assertPlanApprovalIdentity,
  currentDeployApprovalId,
  currentPlanApprovalId,
} from "./telegram-bridge.ts";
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
import { invalidateDegradationCache } from "../health/degradation.ts";
import { expireOpenApprovalsForRef } from "../telegram/approvals.ts";
import {
  QUARANTINE_VIA,
  bumpAdvanceFailure,
  clearAdvanceState,
  getAdvanceState,
  type AdvancePhase,
} from "./quarantine.ts";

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
  /** Backoff RETRY_WAIT (défaut 10 s ; injectable pour tests déterministes). */
  retryBackoffMs?: number;
  /**
   * Horloge injectable (défaut `Date.now`). Rend les backoffs du pipeline
   * pilotables au tick près dans les tests, sans timers réels.
   */
  nowMs?: () => number;
  /**
   * Backoff de base entre deux tentatives d'avancement d'un job
   * AWAITING_DEPLOY_APPROVAL en échec (défaut 30 s). Doublé à chaque échec
   * consécutif, plafonné par `deployAdvanceBackoffMaxMs`.
   */
  deployAdvanceBackoffMs?: number;
  /** Plafond du backoff d'avancement deploy (défaut 5 min). */
  deployAdvanceBackoffMaxMs?: number;
  /**
   * Nombre d'échecs consécutifs tolérés sur un job AWAITING_DEPLOY_APPROVAL
   * avant mise en quarantaine explicite (défaut 5). Borne dure : au-delà, le
   * job quitte l'état auto-avançable et cesse de consommer des ticks.
   */
  maxDeployAdvanceAttempts?: number;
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
   * Le pipeline persiste AWAITING_DEPLOY_APPROVAL et le reçu exact AVANT
   * d'appeler ce hook. L'approval effective reste humaine et ne produit
   * aucun effet distant : elle gèle localement le job.
   */
  onPatchReady?: (
    jobId: string,
    intent: unknown,
    diff: string,
    agentSummary: string,
    frozenPatch: FrozenPatch,
  ) => Promise<FrozenPatch | void> | FrozenPatch | void;
  /** Rejoue localement une approval deploy déjà enregistrée (zéro réseau). */
  onApprovedDeploy?: (jobId: string, approvalId: string) => Promise<void> | void;
}

export interface PipelineHandle {
  start(): void;
  stop(): Promise<void>;
  isRunning(): boolean;
}

export function createPipeline(opts: PipelineOptions): PipelineHandle {
  const pollMs = opts.pollMs ?? 100;
  const retryBackoffMs = opts.retryBackoffMs ?? 10_000;
  if (!Number.isSafeInteger(retryBackoffMs) || retryBackoffMs < 0) {
    throw new Error("retryBackoffMs invalide");
  }
  const nowMs = opts.nowMs ?? Date.now;
  const deployAdvanceBackoffMs = opts.deployAdvanceBackoffMs ?? 30_000;
  const deployAdvanceBackoffMaxMs = opts.deployAdvanceBackoffMaxMs ?? 300_000;
  const maxDeployAdvanceAttempts = opts.maxDeployAdvanceAttempts ?? 5;
  if (!Number.isSafeInteger(deployAdvanceBackoffMs) || deployAdvanceBackoffMs < 1) {
    throw new Error("deployAdvanceBackoffMs invalide");
  }
  if (!Number.isSafeInteger(deployAdvanceBackoffMaxMs) ||
      deployAdvanceBackoffMaxMs < deployAdvanceBackoffMs) {
    throw new Error("deployAdvanceBackoffMaxMs invalide");
  }
  if (!Number.isSafeInteger(maxDeployAdvanceAttempts) || maxDeployAdvanceAttempts < 1) {
    throw new Error("maxDeployAdvanceAttempts invalide");
  }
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
  const planNotificationAttempts = new Map<string, number>();
  const deployNotificationAttempts = new Map<string, number>();
  // Le compteur d'échecs est DURABLE (table `job_advance_state`). En RAM, il
  // n'était une borne qu'à l'intérieur d'un process : chaque redémarrage
  // remettait à zéro, et `maxDeployAdvanceAttempts` ne bornait plus rien
  // (validation contradictoire du 2026-08-20).
  const advanceGuard: AdvanceGuard = {
    nowMs,
    backoffBaseMs: deployAdvanceBackoffMs,
    backoffMaxMs: deployAdvanceBackoffMaxMs,
    maxAttempts: maxDeployAdvanceAttempts,
  };
  const deployDeps: DeployAdvanceDeps = {
    onPatchReady: opts.onPatchReady,
    onApprovedDeploy: opts.onApprovedDeploy,
    onError,
    notifyAttempts: deployNotificationAttempts,
    guard: advanceGuard,
  };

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
      () => advanceAwaitingApproval(
        autoApprove,
        onError,
        opts.onAwaitingApproval,
        planNotificationAttempts,
        nowMs,
      ),
      () => advanceRouted(onError),
      () => advanceWorktreeReady(opts.agentBuilder, onError),
      () => advancePatchReady(opts.onPatchReady, onError, advanceGuard),
      () => advanceAwaitingDeployNotification(deployDeps),
      () => advanceRetryWait(onError, retryBackoffMs),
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
  retryBackoffMs: number,
): Promise<boolean> {
  const job = pickOne("RETRY_WAIT");
  if (!job) return false;
  try {
    const events = listJobEvents(job.id);
    const retryCount = events.filter((event) => event.toState === "RETRY_WAIT").length;
    if (retryCount > 1) {
      appendRunEvent(job.id, "CANCELLED", {
        via: "retry_limit",
        retry_count: retryCount,
        reason: "Une seule nouvelle tentative automatique est autorisée.",
      });
      return true;
    }
    const retryEvent = [...events].reverse().find((e) => e.toState === "RETRY_WAIT");
    if (retryEvent) {
      const elapsed = Date.now() - new Date(retryEvent.createdAt).getTime();
      if (elapsed < retryBackoffMs) {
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
  onAwaitingApproval: PipelineOptions["onAwaitingApproval"],
  attempts: Map<string, number>,
  nowMs: () => number,
): Promise<boolean> {
  const pageSize = 50;
  for (let offset = 0; ; offset += pageSize) {
    const jobs = listJobsByState("AWAITING_APPROVAL", pageSize, offset);
    if (jobs.length === 0) return false;
    for (const job of jobs) {
      let target: JobState | null = null;
      try {
        const approval = getApproval(currentPlanApprovalId(job.id));
        if (approval) {
          assertPlanApprovalIdentity(approval, job.id, job.intent);
          target = approval.status === "approved" ? "ROUTED"
            : approval.status === "rejected" ? "CANCELLED"
            : approval.status === "deferred" || approval.status === "expired"
            ? "FROZEN"
            : null;
        }
        if (target) {
          appendRunEvent(job.id, target, {
            approval_id: approval!.id,
            approval_status: approval!.status,
            reconciled_after_decision: true,
          });
          return true;
        }
        if (autoApprove) {
          appendRunEvent(job.id, "ROUTED", { auto_approved: true });
          return true;
        }
        if (!onAwaitingApproval ||
            (approval && (approval.status !== "pending" || approval.tg_chat_id !== null))) continue;
        const lastAttempt = attempts.get(job.id) ?? 0;
        const attemptAt = nowMs();
        if (attemptAt - lastAttempt < 10_000) continue;
        attempts.set(job.id, attemptAt);
        await onAwaitingApproval(job.id, job.intent);
        return true;
      } catch (err) {
        if (target && silentContention(err, target)) return true;
        onError(err, { state: "AWAITING_APPROVAL", jobId: job.id });
      }
    }
    if (jobs.length < pageSize) return false;
  }
}

async function advanceRouted(
  onError: NonNullable<PipelineOptions["onError"]>,
): Promise<boolean> {
  const job = pickOne("ROUTED");
  if (!job) return false;
  try {
    const wt = createJobWorktree(job.id);
    const previousBaseSha = extractJobBaseSha(job.id);
    const baseSha = previousBaseSha ?? wt.baseSha;
    if (!/^[0-9a-f]{40,64}$/.test(baseSha)) {
      throw new Error("SHA de base du job absent ou invalide");
    }
    // La propreté du worktree est inscrite au ledger : c'est la provenance du
    // patch à venir. `recreated` dit qu'un résidu historique a été détruit, ce
    // qui interdit de le confondre avec une production du run courant.
    appendRunEvent(job.id, "WORKTREE_READY", {
      worktree_path: wt.path,
      branch: wt.branch,
      base_sha: baseSha,
      worktree_clean: wt.clean,
      worktree_recreated: wt.recreated,
      worktree_dirty_before: wt.dirtyBefore,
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
    // Spec 007 (déclencheur 7) — cap $ par job AVANT le spawn : chaque passage
    // en RUNNING vaut une estimation `pipeline` ; au-delà de `guard.job.max_usd`
    // le job est annulé (patron `budget_exceeded`, runner.ts), jamais relancé.
    const guard = getGuardSettings();
    if (guard.enabled) {
      const agent = detectAgentFromCommand(agentOpts.command);
      const runs = listJobEvents(job.id).filter((event) => event.toState === "RUNNING").length;
      const cap = jobCostCap(runs, estimateCallCostUsd(agent, "pipeline"), guard.job_max_usd);
      if (cap.exceeded) {
        const reason = `garde-fou : ${runs + 1} spawns estimés à $${cap.projectedUsd.toFixed(2)} dépassent le cap $${guard.job_max_usd.toFixed(2)} du job`;
        appendRunEvent(job.id, "CANCELLED", {
          via: "guard_cost_cap",
          agent,
          running_transitions: runs,
          projected_usd: cap.projectedUsd,
          cap_usd: guard.job_max_usd,
          reason,
        });
        insertAuditEvent("job.guard", "jobs", {
          run_id: job.id, from: "constrained", to: "stopped", trigger: ["job_cost"], reason, beat: runs + 1,
        });
        return true;
      }
    }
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
  guard: AdvanceGuard,
): Promise<boolean> {
  // Pas de hook = pas de transition (les jobs restent en PATCH_READY,
  // utile pour tests partiels et pour S5+ où on rebrancherait via
  // CLASSROOM_TESTING).
  if (!onPatchReady) return false;
  const job = pickOne("PATCH_READY");
  if (!job) return false;
  // Même garde-fou que sur AWAITING_DEPLOY_APPROVAL. Sans lui, un gel de patch
  // structurellement impossible (index réel divergeant de la base, cas des
  // worktrees historiques `A boby-task.md`) était retenté toutes les 100 ms,
  // chaque tentative relançant `git fsck --strict --full`.
  if (advanceBlocked(job.id, "PATCH_READY", guard)) return false;
  try {
    const worktreePath = jobWorktreePath(job.id);
    const branch = `feat/job-${job.id}`;
    const baseSha = extractJobBaseSha(job.id);
    if (!baseSha) throw new Error("Base immuable du job absente");
    // Fige et commit le contenu exact AVANT conseil et approbation. Le SHA et
    // le hash complet sont ensuite le reçu immuable de la décision humaine.
    const frozenPatch = freezePatchForApproval({
      jobId: job.id,
      worktreePath,
      branch,
      intent: job.intent,
      expectedBaseSha: baseSha,
    });
    const diff = frozenPatch.diff;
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
    // Le reçu et l'état humain sont durables AVANT d'exposer le bouton. Un
    // clic ne peut donc jamais pousser depuis PATCH_READY.
    appendRunEvent(job.id, "AWAITING_DEPLOY_APPROVAL", {
      receipt_version: 2,
      base_sha: frozenPatch.baseSha,
      diff_bytes: frozenPatch.diffBytes,
      diff_sha256: frozenPatch.diffSha256,
      commit_sha: frozenPatch.commitSha,
      tree_sha: frozenPatch.treeSha,
      branch,
      agent_summary: enrichedSummary,
      council_run: councilSummary.length > 0,
      via: "patch_ready_auto_advance",
    });
    clearAdvanceState(job.id, "PATCH_READY");
    invalidateDegradationCache();
    try {
      await onPatchReady(job.id, job.intent, diff, enrichedSummary, frozenPatch);
    } catch (notifyErr) {
      onError(notifyErr, { state: "AWAITING_DEPLOY_APPROVAL", jobId: job.id });
    }
    return true;
  } catch (err) {
    if (silentContention(err, "AWAITING_DEPLOY_APPROVAL")) return true;
    noteAdvanceFailure(
      job.id,
      "PATCH_READY",
      PATCH_FREEZE_ATTEMPTS_EXHAUSTED,
      err,
      guard,
      onError,
    );
    return false;
  }
}

/** Motif structurel : aucun reçu deploy v2 exploitable pour ce job. */
export const DEPLOY_RECEIPT_V2_ABSENT = "deploy_receipt_v2_absent";

/** Motif : la borne d'échecs consécutifs d'avancement deploy a été atteinte. */
export const DEPLOY_ADVANCE_ATTEMPTS_EXHAUSTED = "deploy_advance_attempts_exhausted";

/** Motif : la borne d'échecs consécutifs de gel de patch a été atteinte. */
export const PATCH_FREEZE_ATTEMPTS_EXHAUSTED = "patch_freeze_attempts_exhausted";

/** Paramètres partagés par tous les avancements bornés. */
interface AdvanceGuard {
  nowMs: () => number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  maxAttempts: number;
}

interface DeployAdvanceDeps {
  onPatchReady: PipelineOptions["onPatchReady"];
  onApprovedDeploy: PipelineOptions["onApprovedDeploy"];
  onError: NonNullable<PipelineOptions["onError"]>;
  notifyAttempts: Map<string, number>;
  guard: AdvanceGuard;
}

/**
 * Backoff exponentiel borné. `attempt` vaut 1 au premier échec. Le facteur est
 * plafonné avant la multiplication pour ne jamais produire d'Infinity.
 */
export function deployAdvanceBackoffFor(
  attempt: number,
  baseMs: number,
  maxMs: number,
): number {
  if (attempt <= 1) return Math.min(baseMs, maxMs);
  const exponent = Math.min(attempt - 1, 30);
  return Math.min(maxMs, baseMs * 2 ** exponent);
}

/**
 * True si le job est encore dans sa fenêtre de backoff DURABLE pour cette
 * phase. C'est ce contrôle, et lui seul, qui interdit la boucle rapide : sans
 * lui un job non avançable était repiqué à chaque tick de 100 ms.
 */
function advanceBlocked(jobId: string, phase: AdvancePhase, guard: AdvanceGuard): boolean {
  const state = getAdvanceState(jobId, phase);
  if (!state) return false;
  return guard.nowMs() < state.nextAtMs;
}

/**
 * Sort un job d'un état auto-avançable vers une quarantaine explicite (FROZEN).
 *
 * Invariants tenus ici :
 * - aucun reçu n'est fabriqué, aucun déploiement n'est déclaré réussi ;
 * - la transition est durable (chaîne de hash) et c'est ELLE le signal de
 *   dégradation : il n'y a plus de publication séparée, donc plus de fenêtre
 *   de crash entre « c'est gelé » et « c'est signalé » ;
 * - les approvals encore ouvertes du job sont expirées, sinon leur clavier
 *   inline resterait vivant côté Telegram et un clic les brûlerait sans effet ;
 * - la seule sortie de FROZEN est une reprise humaine (`resumeFrozenJob`).
 */
function quarantineJob(
  jobId: string,
  reason: string,
  extra: Record<string, unknown>,
): void {
  appendRunEvent(jobId, "FROZEN", {
    quarantine: true,
    reason,
    receipt_version_expected: 2,
    via: QUARANTINE_VIA,
    frozen_at: now(),
    ...extra,
  });
  // Après l'écriture durable uniquement : un crash ici laisse le job gelé, donc
  // dégradé au boot suivant (le signal est dérivé), et les approvals restantes
  // sont rattrapées par `reconcileQuarantinedApprovalsAtBoot`.
  expireOpenApprovalsForRef(jobId, reason);
  invalidateDegradationCache();
}

/**
 * Comptabilise un échec d'avancement de façon DURABLE, arme le backoff, et met
 * le job en quarantaine une fois la borne atteinte. Le compteur survit au
 * redémarrage : c'est ce qui fait de `maxAttempts` une borne inter-redémarrages.
 */
function noteAdvanceFailure(
  jobId: string,
  phase: AdvancePhase,
  quarantineReason: string,
  err: unknown,
  guard: AdvanceGuard,
  onError: NonNullable<PipelineOptions["onError"]>,
): void {
  const message = err instanceof Error ? err.message : String(err);
  const attemptsSoFar = (getAdvanceState(jobId, phase)?.attempts ?? 0) + 1;
  const state = bumpAdvanceFailure({
    jobId,
    phase,
    nextAtMs: guard.nowMs() +
      deployAdvanceBackoffFor(attemptsSoFar, guard.backoffBaseMs, guard.backoffMaxMs),
    lastError: message,
    nowIso: now(),
  });
  // Chaque tentative est journalisée : c'est la borne `maxAttempts`, pas le
  // silence, qui empêche le journal d'enfler.
  onError(err, { state: phase, jobId });
  if (state.attempts < guard.maxAttempts) return;
  try {
    quarantineJob(jobId, quarantineReason, {
      failed_attempts: state.attempts,
      phase,
      last_error: message.slice(0, 200),
    });
    clearAdvanceState(jobId, phase);
  } catch (quarantineErr) {
    if (silentContention(quarantineErr, "FROZEN")) {
      clearAdvanceState(jobId, phase);
      return;
    }
    onError(quarantineErr, { state: phase, jobId });
  }
}

/**
 * Traite un seul job AWAITING_DEPLOY_APPROVAL. Renvoie true si le job a
 * effectivement avancé (transition ou notification), false s'il n'y avait rien
 * à faire. Lève sur erreur : l'appelant décide du backoff et de la quarantaine.
 */
async function advanceOneAwaitingDeployJob(
  job: { id: string; intent: unknown },
  deps: DeployAdvanceDeps,
): Promise<boolean> {
  const receiptEvent = [...listJobEvents(job.id)].reverse()
    .find(function isDeployApprovalEvent(event) {
      return event.toState === "AWAITING_DEPLOY_APPROVAL";
    });
  const receipt = frozenPatchReceiptFromPayload(receiptEvent?.payload);
  if (!receipt) {
    // Job historique déposé par une version antérieure : la décision humaine
    // ne peut être liée à aucun diff exact. Aucun reçu n'est fabriqué ; le job
    // est gelé, réversible, et cesse de consommer des ticks.
    quarantineJob(job.id, DEPLOY_RECEIPT_V2_ABSENT, {
      receipt_event_seq: receiptEvent?.seq ?? null,
    });
    deps.notifyAttempts.delete(job.id);
    return true;
  }
  let payload: Record<string, unknown> = {};
  const rawPayload = receiptEvent?.payload;
  if (rawPayload !== null && typeof rawPayload === "object" && !Array.isArray(rawPayload)) {
    payload = rawPayload as Record<string, unknown>;
  }
  const summary = typeof payload.agent_summary === "string"
    ? payload.agent_summary
    : "";
  const approval = getApproval(currentDeployApprovalId(job.id, receipt));
  if (approval) {
    assertDeployApprovalIdentity(
      approval,
      job.id,
      job.intent,
      receipt,
      summary,
    );
  }
  if (approval?.status === "approved") {
    if (!deps.onApprovedDeploy) return false;
    await deps.onApprovedDeploy(job.id, approval.id);
    return true;
  }
  if (
    approval?.status === "rejected" ||
    approval?.status === "deferred" ||
    approval?.status === "expired"
  ) {
    const target = approval.status === "rejected" ? "CANCELLED" : "FROZEN";
    appendRunEvent(job.id, target, {
      approval_id: approval.id,
      approval_status: approval.status,
      reconciled_after_decision: true,
    });
    invalidateDegradationCache();
    return true;
  }
  if (
    !deps.onPatchReady ||
    (approval &&
      (approval.status !== "pending" || approval.tg_chat_id !== null))
  ) {
    return false;
  }
  const lastAttempt = deps.notifyAttempts.get(job.id) ?? 0;
  const attemptAt = deps.guard.nowMs();
  if (attemptAt - lastAttempt < 10_000) return false;
  deps.notifyAttempts.set(job.id, attemptAt);
  const worktreePath = jobWorktreePath(job.id);
  const branch = `feat/job-${job.id}`;
  const frozen = readFrozenPatch(worktreePath, branch, receipt);
  await deps.onPatchReady(job.id, job.intent, frozen.diff, summary, frozen);
  return true;
}

async function advanceAwaitingDeployNotification(
  deps: DeployAdvanceDeps,
): Promise<boolean> {
  const pageSize = 50;
  for (let offset = 0; ; offset += pageSize) {
    const jobs = listJobsByState("AWAITING_DEPLOY_APPROVAL", pageSize, offset);
    if (jobs.length === 0) return false;
    for (const job of jobs) {
      // Un job en échec est écarté tant que son backoff durable court : c'est ce
      // qui interdit la boucle rapide. Les autres jobs de la page restent traités.
      if (advanceBlocked(job.id, "AWAITING_DEPLOY_APPROVAL", deps.guard)) continue;
      try {
        const advanced = await advanceOneAwaitingDeployJob(job, deps);
        // Le compteur n'est effacé que sur un avancement RÉEL. L'effacer aussi
        // quand rien n'a bougé remettait la borne à zéro un tour sur deux, et
        // `maxAttempts` n'était jamais atteint.
        if (advanced) {
          clearAdvanceState(job.id, "AWAITING_DEPLOY_APPROVAL");
          return true;
        }
      } catch (err) {
        if (
          err instanceof IllegalTransitionError &&
          (err.to === "CANCELLED" || err.to === "FROZEN") &&
          silentContention(err, err.to)
        ) return true;
        noteAdvanceFailure(
          job.id,
          "AWAITING_DEPLOY_APPROVAL",
          DEPLOY_ADVANCE_ATTEMPTS_EXHAUSTED,
          err,
          deps.guard,
          deps.onError,
        );
      }
    }
    if (jobs.length < pageSize) return false;
  }
}

function extractJobBaseSha(jobId: string): string | null {
  const bases = listJobEvents(jobId)
    .filter((event) => event.toState === "WORKTREE_READY")
    .map((event) => {
      const payload = event.payload && typeof event.payload === "object"
        ? event.payload as Record<string, unknown>
        : {};
      return typeof payload.base_sha === "string" ? payload.base_sha : "";
    })
    .filter((sha) => /^[0-9a-f]{40,64}$/.test(sha));
  if (bases.length === 0) return null;
  if (bases.some((sha) => sha !== bases[0])) {
    throw new Error("Base immuable du job modifiée entre deux tentatives");
  }
  return bases[0]!;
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
