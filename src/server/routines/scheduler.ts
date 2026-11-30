// Routines (spec 002) — tick 60 s, exécution des routines échues, livraison
// Telegram + push. Gate global `routines.enabled` (défaut OFF) ; le kill-switch
// d'autonomie saute les runs. Dépendances injectables pour les tests.

import { getSetting, setSetting, insertAuditEvent } from "../db.ts";
import { log } from "../logger.ts";
import { isAutonomyHalted } from "../autonomy/halt.ts";
import { assertWithinBudget, recordAgentCall, estimateCallCostUsd } from "../billing/budget.ts";
import { runChatCouncil, type CouncilAgent, type CouncilResult } from "../telegram/council.ts";
import { notifyInfo, isTelegramReady } from "../telegram/notify.ts";
import { sendPushFireAndForget } from "../push/notify.ts";
import type { PushNotificationPayload } from "../push/types.ts";
import { parseCron, nextRun } from "./cron.ts";
import { getGuardSettings } from "../guard/config.ts";
import type { GuardLevel } from "../guard/run_guard.ts";
import {
  listDue,
  getRoutine,
  setNextRun,
  startRun,
  finishRun,
  getRun,
  setRunCost,
  updateRoutine,
  type Routine,
  type RoutineAction,
  type RoutineRun,
  type RunTrigger,
} from "./store.ts";

export interface SchedulerDeps {
  now: () => Date;
  isHalted: () => boolean;
  runCouncil: (prompt: string, agents: CouncilAgent[]) => Promise<CouncilResult>;
  /** Pose la demande à l'assistant dans sa conversation ; rend sa réponse et le forfait compté. */
  runAssistant: (routine: Routine, action: Extract<RoutineAction, { kind: "assistant_prompt" }>) => Promise<{ text: string; usd: number }>;
  assertWithinBudget: (estimatedUsd: number) => void;
  recordAgentCall: (agent: CouncilAgent, estimatedUsd: number) => void;
  estimateCost: (agent: CouncilAgent) => number;
  telegramReady: () => boolean;
  notifyTelegram: (text: string) => Promise<boolean>;
  sendPush: (payload: PushNotificationPayload) => void;
}

export const defaultDeps: SchedulerDeps = {
  now: () => new Date(),
  isHalted: isAutonomyHalted,
  runCouncil: (prompt, agents) => runChatCouncil(prompt, [], agents),
  // Import différé : l'orchestrateur du chat n'est chargé que si une routine d'assistant tourne.
  runAssistant: async (routine, action) => (await import("../assistants/scheduled.ts")).runAssistantRoutine(routine, action),
  assertWithinBudget,
  recordAgentCall: (agent, usd) => recordAgentCall(agent, "council", usd),
  estimateCost: (agent) => estimateCallCostUsd(agent, "council"),
  telegramReady: isTelegramReady,
  notifyTelegram: notifyInfo,
  sendPush: sendPushFireAndForget,
};

export class RoutineBusyError extends Error {
  constructor(id: string) {
    super(`routine ${id} déjà en cours d'exécution`);
    this.name = "RoutineBusyError";
  }
}

const TICK_MS = 60_000;
const BOOT_DELAY_MS = 15_000;
const TELEGRAM_CHUNK = 3800;

const state: {
  timer: NodeJS.Timeout | null;
  bootTimer: NodeJS.Timeout | null;
  tickRunning: boolean;
  running: Set<string>;
  /** Spec 007 — runs `error` consécutifs par routine (en mémoire ; un `ok` remet à zéro). */
  guardErrors: Map<string, number>;
  /** Spec 007 — routines dont le prochain run est sauté (palier constrained). */
  guardSkipNext: Set<string>;
} = { timer: null, bootTimer: null, tickRunning: false, running: new Set(), guardErrors: new Map(), guardSkipNext: new Set() };

/** Motif persisté sur le run sauté par le garde-fou (gabarit statique). */
export const ROUTINE_GUARD_SKIP_REASON = "garde-fou : palier constrained — run sauté après 3 erreurs consécutives";

/**
 * Spec 007, déclencheur 8 — paliers d'une routine sur ses runs `error`
 * consécutifs : 2 → steering (notification), 3 → constrained (run suivant
 * sauté), 4 → stopped (`enabled=false`, compteur remis à zéro pour qu'une
 * réactivation par Bibi reparte sain). Audité `routine.guard` au changement.
 */
async function routineGuardOnError(routine: Routine, runId: string, deps: SchedulerDeps): Promise<void> {
  if (!getGuardSettings().enabled) return;
  const streak = (state.guardErrors.get(routine.id) ?? 0) + 1;
  state.guardErrors.set(routine.id, streak);
  const level: GuardLevel | null = streak === 2 ? "steering" : streak === 3 ? "constrained" : streak >= 4 ? "stopped" : null;
  if (level === null) return;
  const from: GuardLevel = level === "steering" ? "healthy" : level === "constrained" ? "steering" : "constrained";
  const reason = `${streak} runs en erreur consécutifs`;
  if (level === "constrained") state.guardSkipNext.add(routine.id);
  if (level === "stopped") {
    updateRoutine(routine.id, { enabled: false });
    state.guardErrors.delete(routine.id);
  }
  insertAuditEvent("routine.guard", "system", {
    run_id: runId, routine_id: routine.id, from, to: level, trigger: ["error_streak"], reason, beat: streak,
  });
  const effect = level === "stopped" ? "désactivée" : level === "constrained" ? "prochain run sauté" : "surveillée";
  deps.sendPush({
    title: `Garde-fou boby : routine « ${routine.name} »`,
    body: `${effect} — ${reason}`,
    url: "/",
    tag: `guard-routine-${routine.id}`,
  });
  if ((level === "steering" || level === "stopped") && deps.telegramReady()) {
    await deps.notifyTelegram(`${level === "stopped" ? "⛔" : "⚠️"} Garde-fou boby : routine « ${routine.name} » ${effect} — ${reason}`);
  }
}

export function isRoutinesEnabled(): boolean {
  const v = getSetting("routines.enabled");
  return v === "true" || v === "1";
}

export function setRoutinesEnabled(enabled: boolean): void {
  setSetting("routines.enabled", enabled ? "true" : "false");
  insertAuditEvent("routines.enabled", "user", { enabled });
}

export function computeNextRun(cron: string, tz: string, from: Date): string | null {
  return nextRun(parseCron(cron), from, tz)?.toISOString() ?? null;
}

async function executeAction(routine: Routine, deps: SchedulerDeps, runId: string): Promise<string> {
  const action = routine.action;
  if (action.kind === "notify") return action.text;
  if (action.kind === "assistant_prompt") {
    const { text, usd } = await deps.runAssistant(routine, action);
    setRunCost(runId, usd, "estimated");
    return text;
  }
  // Budget vérifié AVANT le spawn sur la SOMME des estimations (un council à
  // deux agents coûte les deux ; finding Codex P2), puis comptabilisé pour les
  // agents qui ont répondu.
  const estimatedTotal = action.agents.reduce((sum, agent) => sum + deps.estimateCost(agent), 0);
  deps.assertWithinBudget(estimatedTotal);
  // Réservation : le coût estimé est comptabilisé AVANT le premier await. JavaScript
  // est mono-thread : aucune autre routine (planifiée ou manuelle) ne peut passer son
  // propre contrôle entre la vérification et la réservation. Surcompte si un agent
  // échoue ensuite (overcount = safe, même philosophie que billing/budget.ts).
  // Finding Codex #192 : avant, deux routines concurrentes lisaient le même solde.
  for (const agent of action.agents) deps.recordAgentCall(agent, deps.estimateCost(agent));
  // Coût du run = ce forfait compté par boby (aucun coût réel ne remonte du council) : estimé.
  setRunCost(runId, estimatedTotal, "estimated");
  const result = await deps.runCouncil(action.prompt, action.agents);
  const blocks: string[] = [];
  for (const a of result.answers) {
    if (a.error) continue;
    blocks.push(`🧠 ${a.agent.toUpperCase()} (${(a.durationMs / 1000).toFixed(1)}s)\n\n${a.text}`);
  }
  if (blocks.length === 0) {
    const errors = result.answers.map((a) => `${a.agent}: ${a.error ?? "vide"}`).join(" ; ");
    throw new Error(`council sans réponse — ${errors}`);
  }
  return blocks.join("\n\n");
}

async function deliver(routine: Routine, text: string, deps: SchedulerDeps): Promise<void> {
  const header = `⏰ Routine « ${routine.name} »`;
  if (routine.deliverTelegram && deps.telegramReady()) {
    const full = `${header}\n\n${text}`;
    for (let i = 0; i < full.length; i += TELEGRAM_CHUNK) {
      await deps.notifyTelegram(full.slice(i, i + TELEGRAM_CHUNK));
    }
  }
  if (routine.deliverPush) {
    deps.sendPush({
      title: header,
      body: text.slice(0, 180),
      url: "/",
      tag: `routine-${routine.id}`,
    });
  }
}

/** Exécute une routine hors planning ou sur échéance ; une seule exécution à la fois par routine. */
export async function runRoutine(routine: Routine, trigger: RunTrigger, deps: SchedulerDeps = defaultDeps): Promise<RoutineRun> {
  if (state.running.has(routine.id)) throw new RoutineBusyError(routine.id);
  state.running.add(routine.id);
  const run = startRun(routine.id, trigger);
  try {
    if (deps.isHalted()) {
      finishRun(run.id, "skipped", null, "autonomy.halt actif");
      insertAuditEvent("routine.run.skipped", "system", { routine_id: routine.id, run_id: run.id, trigger });
    } else if (state.guardSkipNext.delete(routine.id) && getGuardSettings().enabled) {
      // Spec 007 — palier constrained : UN run sauté, puis nouvel essai.
      finishRun(run.id, "skipped", null, ROUTINE_GUARD_SKIP_REASON);
      insertAuditEvent("routine.run.skipped", "system", { routine_id: routine.id, run_id: run.id, trigger, reason: "guard" });
    } else {
      const output = await executeAction(routine, deps, run.id);
      await deliver(routine, output, deps);
      finishRun(run.id, "ok", output, null);
      insertAuditEvent("routine.run.ok", "system", { routine_id: routine.id, run_id: run.id, trigger, chars: output.length });
      state.guardErrors.delete(routine.id);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    finishRun(run.id, "error", null, message.slice(0, 1000));
    insertAuditEvent("routine.run.error", "system", { routine_id: routine.id, run_id: run.id, trigger, error: message.slice(0, 300) });
    log("error", { msg: "routine.run.error", routine_id: routine.id, error: message.slice(0, 300) });
    try {
      await routineGuardOnError(routine, run.id, deps);
    } catch (guardErr) {
      log("error", { msg: "routine.guard.error", routine_id: routine.id, error: String(guardErr).slice(0, 200) });
    }
  } finally {
    state.running.delete(routine.id);
  }
  return getRun(run.id) as RoutineRun;
}

/**
 * Un tick : exécute en série chaque routine échue. L'échéance suivante est
 * posée AVANT le run pour qu'une exécution lente ne soit pas rejouée au tick
 * suivant. Au plus un run de rattrapage par routine après une coupure.
 */
export async function runDueRoutines(deps: SchedulerDeps = defaultDeps): Promise<string[]> {
  if (!isRoutinesEnabled()) return [];
  const now = deps.now();
  const ran: string[] = [];
  for (const snapshot of listDue(now.toISOString())) {
    // Finding Codex P1 : l'instantané de listDue() peut dater de plusieurs
    // awaits (un council prend des dizaines de secondes). On relit le gate et
    // la routine avant d'agir : désactivation globale → fin du lot ; routine
    // supprimée, suspendue ou replanifiée entre-temps → on passe.
    if (!isRoutinesEnabled()) break;
    const routine = getRoutine(snapshot.id);
    if (!routine || !routine.enabled || routine.nextRunAt !== snapshot.nextRunAt) continue;
    if (state.running.has(routine.id)) continue;
    let next: string | null = null;
    try {
      next = computeNextRun(routine.cron, routine.tz, now);
    } catch (err) {
      log("error", { msg: "routine.cron.invalid", routine_id: routine.id, error: String(err).slice(0, 200) });
    }
    setNextRun(routine.id, next, now.toISOString());
    await runRoutine(routine, "schedule", deps);
    ran.push(routine.id);
  }
  return ran;
}

export function startRoutinesScheduler(): void {
  if (state.timer !== null || state.bootTimer !== null) return;
  log("event", { msg: "routines.scheduler.start", tick_ms: TICK_MS, enabled: isRoutinesEnabled() });
  const safeTick = (): void => {
    if (state.tickRunning) return;
    state.tickRunning = true;
    runDueRoutines()
      .catch((e) => log("error", { msg: "routines.tick.error", error: String(e).slice(0, 200) }))
      .finally(() => {
        state.tickRunning = false;
      });
  };
  state.bootTimer = setTimeout(() => {
    state.bootTimer = null;
    safeTick();
    state.timer = setInterval(safeTick, TICK_MS);
    state.timer.unref?.();
  }, BOOT_DELAY_MS);
  state.bootTimer.unref?.();
}

export function stopRoutinesScheduler(): void {
  if (state.bootTimer) {
    clearTimeout(state.bootTimer);
    state.bootTimer = null;
  }
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
}

export function isRoutineRunning(id: string): boolean {
  return state.running.has(id);
}

export function _resetSchedulerForTest(): void {
  stopRoutinesScheduler();
  state.tickRunning = false;
  state.running.clear();
  state.guardErrors.clear();
  state.guardSkipNext.clear();
}
