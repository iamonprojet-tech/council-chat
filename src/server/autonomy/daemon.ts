// PR-ROCKET v0.95.0 — Autonomy daemon.
//
// Setinterval périodique (5 min default) qui exécute les scanners en parallèle.
// Chaque Signal détecté est dédup via rate-limit (1× par dedupKey/heure),
// puis transformé en workflow pending_approval + notif Telegram.
//
// Default OPT-IN : setting "autonomy.daemon.enabled" (default false).
// Bibi active manuellement quand il est prêt.

import { getSetting } from "../db.ts";
import { isAutonomyHalted } from "./halt.ts";
import { log } from "../logger.ts";
import { createWorkflow } from "../workflows/store.ts";
import { hashSteps } from "../workflows/proposal.ts";
import { appendAudit } from "../workflows/audit_log.ts";
import { getEntry } from "../mcp/gateway/tools_registry.ts";
import { notifyInfo, isTelegramReady } from "../telegram/notify.ts";
// Fix cross-audit Codex : avant créa workflow, scanner ASI01 le payload des
// steps proposés par le daemon (les scanners injectent eux-mêmes du texte
// dans args.text/etc — risque d'exfil ou de social engineering).
import { detect as detectAsi01 } from "../safety/asi01_detector.ts";
import { scanHealth } from "./scanners/health.ts";
import { scanLogs } from "./scanners/logs.ts";
import { scanPrs } from "./scanners/prs.ts";
import type { CycleReport, DaemonStatus, Signal, SuggestedStep } from "./types.ts";
import { isToolSelectableForAgents } from "../mcp/external/callable.ts";

const DEFAULT_INTERVAL_S = 300;
const NOTIF_RATE_LIMIT_MS = 60 * 60 * 1000;
const PENDING_TTL_MS = 60 * 60 * 1000;

interface DaemonState {
  timer: NodeJS.Timeout | null;
  bootTimer: NodeJS.Timeout | null;   // Fix cross-audit Codex : trackable
  cycleRunning: boolean;              // Fix audit final Gemini : anti-overlap
  lastCycle: CycleReport | null;
  totalCycles: number;
  totalSignals: number;
  totalProposed: number;
  lastNotifAt: Map<string, number>;
  lastSignalAt: Map<string, number>;
}

const state: DaemonState = {
  timer: null,
  bootTimer: null,
  cycleRunning: false,
  lastCycle: null,
  totalCycles: 0,
  totalSignals: 0,
  totalProposed: 0,
  lastNotifAt: new Map(),
  lastSignalAt: new Map(),
};

function settingBool(key: string, def: boolean): boolean {
  const s = getSetting(key);
  if (s === null) return def;
  return s === "1" || s === "true";
}

function settingInt(key: string, def: number): number {
  const s = getSetting(key);
  if (s === null) return def;
  const n = parseInt(s, 10);
  return Number.isFinite(n) && n > 0 ? n : def;
}

export function isDaemonEnabled(): boolean {
  return settingBool("autonomy.daemon.enabled", false);
}

export function getIntervalMs(): number {
  return settingInt("autonomy.daemon.interval_seconds", DEFAULT_INTERVAL_S) * 1000;
}

function notRateLimited(dedupKey: string): boolean {
  const last = state.lastSignalAt.get(dedupKey) ?? 0;
  return Date.now() - last >= NOTIF_RATE_LIMIT_MS;
}

export function unavailableToolsForSignal(signal: Signal): string[] {
  return signal.suggested_workflow.steps.flatMap((step) => {
    const entry = getEntry(step.tool_id);
    return entry && isToolSelectableForAgents(entry)
      ? []
      : [`${step.tool_id} (${entry?.install_status ?? "absent"})`];
  });
}

export async function createProposalFromSignal(signal: Signal): Promise<string | null> {
  // Garde-fou : un signal SANS step exécutable ne doit pas créer un workflow
  // vide (no-op) — ça polluait le panneau Propositions avec des cartes inactionnables.
  if (signal.suggested_workflow.steps.length === 0) {
    log("event", { msg: "autonomy.proposal.no_steps", dedup: signal.dedupKey });
    return null;
  }

  // Validation fail-closed : un tool seulement catalogué ne suffit pas.
  const unavailable = unavailableToolsForSignal(signal);
  if (unavailable.length > 0) {
    log("event", { msg: "autonomy.proposal.unavailable_tools", dedup: signal.dedupKey, unavailable });
    return null;
  }

  // Fix cross-audit Codex : safety hook ASI01 AVANT la création.
  // Évite de propulser un workflow dont le payload (msg Telegram, args)
  // contient un pattern dangereux issu d'un log empoisonné ou d'une PR
  // au titre malveillant. Si level=high → on drop le signal, on alerte.
  const safetyText = `${signal.summary}\n${JSON.stringify(signal.suggested_workflow.steps)}`;
  const asi = detectAsi01(safetyText);
  if (asi.level === "high") {
    log("event", {
      msg: "autonomy.proposal.asi01_blocked",
      dedup: signal.dedupKey,
      hits: asi.hits.map((h) => h.id),
    });
    return null;
  }

  // Conversion vers WorkflowStepSpec (depends_on indices déjà 1-based, on garde tel quel).
  const dag = signal.suggested_workflow.steps.map((s: SuggestedStep) => ({
    index: s.step,
    tool_id: s.tool_id,
    args: s.args,
    depends_on: s.depends_on,
    description: `${signal.suggested_workflow.summary} — step ${s.step}`,
    requires_confirm: getEntry(s.tool_id)?.requires_confirm === true,
  }));

  const proposedSteps = dag.map((d) => ({
    step: d.index,
    tool_id: d.tool_id,
    args: d.args,
    depends_on: d.depends_on,
  }));
  const payload_sha256 = hashSteps(proposedSteps);
  const expiresAt = new Date(Date.now() + PENDING_TTL_MS).toISOString();

  const wf = createWorkflow({
    user_id: "bibi",
    title: signal.suggested_workflow.summary.slice(0, 200),
    goal: signal.suggested_workflow.goal,
    dag,
    initial_status: "pending_approval",
    payload_sha256,
    proposal_message_id: null,
    expires_at: expiresAt,
  });

  appendAudit({
    ts: new Date().toISOString(),
    workflow_id: wf.id,
    kind: "workflow.proposed",
    payload: {
      source: "autonomy_daemon",
      kind: signal.kind,
      severity: signal.severity,
      dedup_key: signal.dedupKey,
      summary: signal.suggested_workflow.summary,
      hash: payload_sha256.slice(0, 8),
    },
  });

  return wf.id;
}

async function maybeNotifyTelegram(signal: Signal, workflowId: string): Promise<void> {
  if (!isTelegramReady()) return;
  const last = state.lastNotifAt.get(signal.dedupKey) ?? 0;
  if (Date.now() - last < NOTIF_RATE_LIMIT_MS) return;
  state.lastNotifAt.set(signal.dedupKey, Date.now());
  const msg = `🤖 boby — ${signal.summary}\nWorkflow proposé id=${workflowId.slice(0, 8)}, approuver dans l'UI.`;
  notifyInfo(msg).catch((e) =>
    log("event", { msg: "autonomy.telegram.failed", error: String(e).slice(0, 200) }),
  );
}

export async function runCycle(): Promise<CycleReport> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  // KILL-SWITCH GLOBAL : si l'autonomie est suspendue, aucun cycle ne tourne
  // (ni scan, ni proposition). Couvre le timer ET le chemin debug runCycleNow.
  if (isAutonomyHalted()) {
    log("event", { msg: "autonomy.cycle.halted" });
    return {
      startedAt,
      durationMs: Date.now() - t0,
      signals: [],
      proposedWorkflowIds: [],
      errors: [{ scanner: "halt", error: 'autonomy.halt actif — cycle non exécuté' }],
    };
  }
  const signals: Signal[] = [];
  const errors: CycleReport["errors"] = [];
  const proposedWorkflowIds: string[] = [];

  // Fix audit final agy : timeout global par scanner pour qu'un I/O bloqué
  // (gh pr list freeze réseau, fs lent) ne tue pas le daemon.
  const SCANNER_TIMEOUT_MS = 30_000;
  function withTimeout<T>(p: Promise<T>, label: string, fallback: T): Promise<T> {
    return Promise.race<T>([
      p,
      new Promise<T>((_, reject) =>
        setTimeout(() => reject(new Error(`${label} timeout >${SCANNER_TIMEOUT_MS}ms`)), SCANNER_TIMEOUT_MS),
      ),
    ]).catch((e) => {
      errors.push({ scanner: label, error: (e as Error).message });
      return fallback;
    });
  }

  // Scanners parallèles, chacun protégé par try/catch + timeout global.
  const tasks: Promise<{ name: string; res: Signal[] }>[] = [
    withTimeout(
      (async () => {
        try {
          return { name: "health", res: scanHealth() };
        } catch (e) {
          errors.push({ scanner: "health", error: (e as Error).message });
          return { name: "health", res: [] };
        }
      })(),
      "health",
      { name: "health", res: [] },
    ),
    withTimeout(
      (async () => {
        try {
          return { name: "logs", res: scanLogs() };
        } catch (e) {
          errors.push({ scanner: "logs", error: (e as Error).message });
          return { name: "logs", res: [] };
        }
      })(),
      "logs",
      { name: "logs", res: [] },
    ),
    withTimeout(
      (async () => {
        try {
          return { name: "prs", res: await scanPrs() };
        } catch (e) {
          errors.push({ scanner: "prs", error: (e as Error).message });
          return { name: "prs", res: [] };
        }
      })(),
      "prs",
      { name: "prs", res: [] },
    ),
  ];

  const results = await Promise.all(tasks);
  for (const r of results) {
    for (const s of r.res) {
      if (!notRateLimited(s.dedupKey)) continue;
      state.lastSignalAt.set(s.dedupKey, Date.now());
      signals.push(s);
    }
  }

  // Re-check halt APRÈS le scan (audit Codex HIGH) : si le kill-switch a été
  // posé PENDANT le cycle en vol, ne crée AUCUNE proposition ni notif —
  // fail-closed en continuation, pas seulement à l'entrée.
  if (isAutonomyHalted()) {
    errors.push({ scanner: "halt", error: 'halt posé pendant le cycle — propositions annulées' });
    log("event", { msg: "autonomy.cycle.halted_midcycle", signals: signals.length });
    state.totalCycles += 1;
    state.totalSignals += signals.length;
    return { startedAt, durationMs: Date.now() - t0, signals, proposedWorkflowIds: [], errors };
  }

  // Proposition de workflows pour chaque signal.
  for (const s of signals) {
    // Re-check halt ENTRE chaque signal (audit Codex HIGH) : un halt posé
    // pendant createProposalFromSignal(s) ne doit pas laisser les signaux
    // suivants créer des propositions/notifs.
    if (isAutonomyHalted()) {
      errors.push({ scanner: "halt", error: 'halt posé pendant les propositions — restantes annulées' });
      log("event", { msg: "autonomy.cycle.halted_midpropose", remaining: signals.length - proposedWorkflowIds.length });
      break;
    }
    const wfId = await createProposalFromSignal(s).catch((e) => {
      errors.push({ scanner: "proposal", error: (e as Error).message });
      return null;
    });
    if (wfId) {
      proposedWorkflowIds.push(wfId);
      // Re-check avant l'effet de bord notif (audit Codex) : halt posé pendant
      // la création ne déclenche pas de Telegram + stoppe les signaux suivants.
      if (isAutonomyHalted()) {
        log("event", { msg: "autonomy.cycle.halted_pre_notify" });
        break;
      }
      await maybeNotifyTelegram(s, wfId);
    }
  }

  state.totalCycles += 1;
  state.totalSignals += signals.length;
  state.totalProposed += proposedWorkflowIds.length;

  const report: CycleReport = {
    startedAt,
    durationMs: Date.now() - t0,
    signals,
    proposedWorkflowIds,
    errors,
  };
  state.lastCycle = report;
  log("event", {
    msg: "autonomy.cycle.done",
    signals: signals.length,
    proposed: proposedWorkflowIds.length,
    errors: errors.length,
    duration_ms: report.durationMs,
  });
  return report;
}

export function startAutonomyDaemon(): void {
  // Fix cross-audit Codex : on guard sur les DEUX timers pour empêcher
  // double-démarrage pendant la fenêtre de boot 10s.
  if (state.timer !== null || state.bootTimer !== null) {
    log("event", { msg: "autonomy.daemon.already_running" });
    return;
  }
  if (!isDaemonEnabled()) {
    log("event", { msg: "autonomy.daemon.disabled_by_setting" });
    return;
  }
  const interval = getIntervalMs();
  log("event", { msg: "autonomy.daemon.start", interval_ms: interval });

  // Premier tick après 10 s pour laisser le boot finir, puis interval.
  // Le bootTimer est tracké pour permettre stopAutonomyDaemon() même
  // pendant la fenêtre 10s initiale (sinon daemon non-stoppable).
  //
  // Fix audit final Gemini : guard anti-overlap. Si runCycle dépasse l'interval
  // (scanner lent, ex: gh CLI bloqué), on ne lance pas un cycle parallèle.
  // Le cycle suivant skip et log "overlap_skipped" pour observabilité.
  const safeRunCycle = (): void => {
    // Kill-switch global : le timer continue de tourner (clear halt = reprise
    // sans restart) mais chaque tick est sauté tant que halt est posé.
    if (isAutonomyHalted()) {
      log("event", { msg: "autonomy.cycle.halted_skip" });
      return;
    }
    if (state.cycleRunning) {
      log("event", { msg: "autonomy.cycle.overlap_skipped" });
      return;
    }
    state.cycleRunning = true;
    runCycle()
      .catch((e) => log("event", { msg: "autonomy.cycle.error", error: String(e).slice(0, 200) }))
      .finally(() => { state.cycleRunning = false; });
  };

  state.bootTimer = setTimeout(() => {
    state.bootTimer = null;
    safeRunCycle();
    state.timer = setInterval(safeRunCycle, interval);
    if (state.timer.unref) state.timer.unref();
  }, 10_000);
  if (state.bootTimer.unref) state.bootTimer.unref();
}

export function stopAutonomyDaemon(): void {
  if (state.bootTimer) {
    clearTimeout(state.bootTimer);
    state.bootTimer = null;
  }
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
}

/** Spec 021 — le démon tourne-t-il dans ce processus (setting lu au seul démarrage) ? */
export function isDaemonRunning(): boolean {
  return state.timer !== null || state.bootTimer !== null;
}

export function getDaemonStatus(): DaemonStatus {
  return {
    enabled: isDaemonEnabled(),
    intervalSeconds: getIntervalMs() / 1000,
    lastCycle: state.lastCycle,
    totalCycles: state.totalCycles,
    totalSignals: state.totalSignals,
    totalProposed: state.totalProposed,
  };
}

/** Force un cycle immédiat (debug / endpoint). */
export async function runCycleNow(): Promise<CycleReport> {
  return runCycle();
}
