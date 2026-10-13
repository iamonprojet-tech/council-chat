// PR-HEALTH-MONITOR v0.89.3 — boucle périodique de santé connectors.
//
// Objectif : jamais plus 9h de boby-local mute sans détection (incident 25 mai).
//
// Flow par cycle (default 60s, override HEALTH_CHECK_INTERVAL_MS) :
//   1. Pour chaque connector enabled (hors mock/hideFromCouncil), appel healthCheck()
//      avec timeout dur 10s, ou 25s pour Gemini derrière le proxy US.
//      Latence mesurée.
//   2. Persist dans connector_health_log (status ok|degraded|down).
//   3. Détecte transitions (recovery) → telegram alert.
//   4. Si >=2 cycles DOWN consécutifs → trigger repair.
//   5. Si >=5 cycles DOWN → telegram alert (rate-limited 1×/connector/30min).
//   6. Toutes les heures : pruneConnectorHealth() (retention 7j).
//
// Le module est singleton-friendly : startHealthMonitor() est idempotent.

import {
  insertConnectorHealth,
  consecutiveDownCount,
  pruneConnectorHealth,
  getSetting,
} from "../db.ts";
import { log } from "../logger.ts";
import { connectorInfo, listConnectors, isEnabled } from "../connectors/registry.ts";
import type { Connector } from "../connectors/types.ts";
import { notifyInfo, isTelegramReady } from "../telegram/notify.ts";
import { repairConnector, getRepairAttempts } from "./repair.ts";

const DEFAULT_INTERVAL_MS = 60_000;
const DEFAULT_HEALTH_TIMEOUT_MS = 10_000;
const GEMINI_HEALTH_TIMEOUT_MS = 25_000;
const REPAIR_THRESHOLD_CYCLES = 2;
const ALERT_THRESHOLD_CYCLES = 5;
const ALERT_RATE_LIMIT_MS = 30 * 60 * 1000;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;

interface MonitorState {
  timer: NodeJS.Timeout | null;
  pruneTimer: NodeJS.Timeout | null;
  lastAlertAt: Map<string, number>;
  lastStatus: Map<string, "ok" | "degraded" | "down">;
  cycleCount: number;
}

const state: MonitorState = {
  timer: null,
  pruneTimer: null,
  lastAlertAt: new Map(),
  lastStatus: new Map(),
  cycleCount: 0,
};

function settingBool(key: string, defaultVal: boolean): boolean {
  const s = getSetting(key);
  if (s === null) return defaultVal;
  return s === "1" || s === "true";
}

function settingInt(key: string, defaultVal: number): number {
  const s = getSetting(key);
  if (s === null) return defaultVal;
  const n = parseInt(s, 10);
  return Number.isFinite(n) && n > 0 ? n : defaultVal;
}

export function isHealthMonitorEnabled(): boolean {
  return settingBool("health_monitor.enabled", true);
}

export function isAutoRepairEnabled(): boolean {
  return settingBool("health_monitor.auto_repair", true);
}

export function getCheckIntervalMs(): number {
  // env override d'abord (debug), puis settings DB, puis défaut
  const envMs = parseInt(process.env.HEALTH_CHECK_INTERVAL_MS ?? "", 10);
  if (Number.isFinite(envMs) && envMs >= 5_000) return envMs;
  const settingSec = settingInt("health_monitor.interval_seconds", 60);
  return settingSec * 1000;
}

export function healthCheckTimeoutMsFor(c: Pick<Connector, "id">): number {
  return c.id === "gemini" ? GEMINI_HEALTH_TIMEOUT_MS : DEFAULT_HEALTH_TIMEOUT_MS;
}

export async function checkConnectorForMonitor(c: Connector): Promise<{
  status: "ok" | "degraded" | "down";
  latency_ms: number;
  error: string | null;
}> {
  const t0 = Date.now();
  let timer: NodeJS.Timeout | null = null;
  try {
    const result = await Promise.race([
      connectorInfo(c, true).then((info) => info.health),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("healthCheck timeout")),
          healthCheckTimeoutMsFor(c),
        );
      }),
    ]);
    const latency = Date.now() - t0;
    if (
      result?.ok &&
      result.available === true &&
      result.authenticated === true &&
      result.inference_tested === true &&
      result.failed !== true
    ) {
      return { status: "ok", latency_ms: latency, error: null };
    }
    if (
      result?.available === true &&
      result.inference_tested !== true &&
      result.failed !== true
    ) {
      return {
        status: "degraded",
        latency_ms: latency,
        error: "disponible, inférence non testée",
      };
    }
    return {
      status: "down",
      latency_ms: latency,
      error: result?.detail?.slice(0, 200) ?? "down",
    };
  } catch (err) {
    const latency = Date.now() - t0;
    const msg = err instanceof Error ? err.message : String(err);
    return { status: "down", latency_ms: latency, error: msg.slice(0, 200) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function maybeAlert(
  connectorId: string,
  kind: "down" | "recovery",
  msg: string,
): Promise<void> {
  if (!isTelegramReady()) return;
  const now = Date.now();
  const last = state.lastAlertAt.get(`${connectorId}:${kind}`) ?? 0;
  if (now - last < ALERT_RATE_LIMIT_MS) return;
  state.lastAlertAt.set(`${connectorId}:${kind}`, now);
  // best-effort, on n'await pas l'erreur
  notifyInfo(msg).catch((e) =>
    log("event", { msg: "health.alert.failed", error: String(e).slice(0, 200) }),
  );
}

async function runCycle(): Promise<void> {
  state.cycleCount++;
  const connectors = listConnectors().filter(
    (c) => isEnabled(c) && !c.hideFromCouncil,
  );

  for (const c of connectors) {
    const r = await checkConnectorForMonitor(c);
    insertConnectorHealth({
      connector_id: c.id,
      status: r.status,
      latency_ms: r.latency_ms,
      error: r.error,
    });

    const prev = state.lastStatus.get(c.id);
    state.lastStatus.set(c.id, r.status);

    // Recovery
    if (prev === "down" && r.status === "ok") {
      await maybeAlert(
        c.id,
        "recovery",
        `[health] ${c.displayName} (${c.id}) back online (latence ${r.latency_ms}ms)`,
      );
      log("event", {
        msg: "health.recovery",
        connector_id: c.id,
        latency_ms: r.latency_ms,
      });
      continue;
    }

    if (r.status === "down") {
      const consecutive = consecutiveDownCount(c.id);
      log("event", {
        msg: "health.down",
        connector_id: c.id,
        consecutive,
        error: r.error,
      });

      // Repair après 2 cycles down
      if (consecutive >= REPAIR_THRESHOLD_CYCLES && isAutoRepairEnabled()) {
        const result = await repairConnector(c.id);
        log("event", {
          msg: "health.repair.outcome",
          connector_id: c.id,
          ...result,
        });
      }

      // Alert après 5 cycles down (rate-limited)
      if (consecutive >= ALERT_THRESHOLD_CYCLES) {
        const minutes = Math.ceil((consecutive * getCheckIntervalMs()) / 60_000);
        const err = (r.error ?? "?").slice(0, 50);
        await maybeAlert(
          c.id,
          "down",
          `[health] ${c.displayName} (${c.id}) DOWN depuis ${minutes}m. Last err: ${err}`,
        );
      }
    }
  }
}

export function startHealthMonitor(): void {
  if (state.timer !== null) {
    log("event", { msg: "health.monitor.already_running" });
    return;
  }
  if (!isHealthMonitorEnabled()) {
    log("event", { msg: "health.monitor.disabled_by_setting" });
    return;
  }
  const interval = getCheckIntervalMs();
  log("event", {
    msg: "health.monitor.start",
    interval_ms: interval,
    auto_repair: isAutoRepairEnabled(),
  });

  // Premier tick après 5s (laisse le boot finir), puis interval
  setTimeout(() => {
    runCycle().catch((e) =>
      log("event", { msg: "health.cycle.error", error: String(e).slice(0, 200) }),
    );
    state.timer = setInterval(() => {
      runCycle().catch((e) =>
        log("event", { msg: "health.cycle.error", error: String(e).slice(0, 200) }),
      );
    }, interval);
    if (state.timer.unref) state.timer.unref();
  }, 5_000);

  state.pruneTimer = setInterval(() => {
    try {
      const n = pruneConnectorHealth(7);
      if (n > 0) log("event", { msg: "health.prune", deleted: n });
    } catch (e) {
      log("event", { msg: "health.prune.error", error: String(e).slice(0, 200) });
    }
  }, PRUNE_INTERVAL_MS);
  if (state.pruneTimer.unref) state.pruneTimer.unref();
}

export function stopHealthMonitor(): void {
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
  if (state.pruneTimer) {
    clearInterval(state.pruneTimer);
    state.pruneTimer = null;
  }
}

/** Pour tests / endpoint /api/health/connectors. */
export function getRepairAttemptsFor(connectorId: string): number {
  return getRepairAttempts(connectorId);
}

/** Force un cycle immédiat (debug / e2e test). */
export async function runHealthCycleNow(): Promise<void> {
  await runCycle();
}
