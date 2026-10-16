// PR-HEALTH-MONITOR v0.89.3 — stratégies de repair auto.
//
// 2 stratégies MVP :
//  - Stratégie A — boby-local DOWN (timeout / ECONNREFUSED)
//      → sudo -n /bin/systemctl restart boby-vllm-tunnel
//      → NOPASSWD via /etc/sudoers.d/boby OK,
//      MAIS systemd boby.service a `NoNewPrivileges=true` qui empêche
//      sudo d'escalader. Validation e2e 25-mai a montré :
//        sudo: The "no new privileges" flag is set, which prevent it
//      Détection DOWN et appel sudo OK, exécution réelle bloquée par
//      systemd. Décision Bibi requise :
//        a) drop NoNewPrivileges (perte de défense en profondeur)
//        b) path-unit systemd helper (refusé par classifier sans accord)
//        c) restart manuel via runbook (status quo, monitoring seul)
//      Le repair tente quand même : si NoNewPrivileges est retiré
//      plus tard, ça marche tout seul.
//  - Stratégie B — CLI process mort (claude / codex / gemini / kimi)
//      → noop (le connector re-spawn à la prochaine demande via process.ts)
//
// Pour les API connectors (deepseek_api, grok_api, mistral_api, qwen_api,
// minimax, glm_api) : PAS de repair auto. Le retry exp backoff est déjà
// dans openrouter_base + perf_mode.
//
// Limite : max 3 tentatives / connector / heure.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { log } from "../logger.ts";
import { insertAuditEvent } from "../db.ts";
import { resetBreaker } from "./circuit_breaker.ts";

const execFileAsync = promisify(execFile);

const MAX_ATTEMPTS_PER_HOUR = 3;
const HOUR_MS = 60 * 60 * 1000;

// Compteur in-memory : connector_id → [timestamps des tentatives dans la dernière heure]
const attempts = new Map<string, number[]>();

export interface RepairResult {
  attempted: boolean;
  strategy: "tunnel-restart" | "cli-noop" | "none";
  success: boolean;
  reason: string;
}

function recordAttempt(connectorId: string): boolean {
  const now = Date.now();
  const arr = (attempts.get(connectorId) ?? []).filter((t) => now - t < HOUR_MS);
  if (arr.length >= MAX_ATTEMPTS_PER_HOUR) {
    attempts.set(connectorId, arr);
    return false;
  }
  arr.push(now);
  attempts.set(connectorId, arr);
  return true;
}

export function getRepairAttempts(connectorId: string): number {
  const now = Date.now();
  const arr = (attempts.get(connectorId) ?? []).filter((t) => now - t < HOUR_MS);
  attempts.set(connectorId, arr);
  return arr.length;
}

/** Tente le repair selon le connector_id. Pas d'attente caller-side : on resolve avec le résultat. */
export async function repairConnector(connectorId: string): Promise<RepairResult> {
  // boby-local : restart du tunnel SSH systemd
  if (connectorId === "boby-local") {
    if (!recordAttempt(connectorId)) {
      return {
        attempted: false,
        strategy: "tunnel-restart",
        success: false,
        reason: `rate limit (>=${MAX_ATTEMPTS_PER_HOUR}/h)`,
      };
    }
    try {
      await execFileAsync("sudo", ["-n", "/bin/systemctl", "restart", "boby-vllm-tunnel"], {
        timeout: 20_000,
      });
      log("event", {
        msg: "health.repair.tunnel_restart",
        connector_id: connectorId,
        ok: true,
      });
      insertAuditEvent("health.repair", "system", {
        connector_id: connectorId,
        strategy: "tunnel-restart",
        ok: true,
      });
      // Laisse le tunnel se rétablir avant le prochain healthcheck.
      await new Promise((r) => setTimeout(r, 15_000));
      return {
        attempted: true,
        strategy: "tunnel-restart",
        success: true,
        reason: "systemctl restart boby-vllm-tunnel OK",
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log("event", {
        msg: "health.repair.tunnel_restart.failed",
        connector_id: connectorId,
        error: msg.slice(0, 200),
      });
      insertAuditEvent("health.repair", "system", {
        connector_id: connectorId,
        strategy: "tunnel-restart",
        ok: false,
        error: msg.slice(0, 200),
      });
      return {
        attempted: true,
        strategy: "tunnel-restart",
        success: false,
        reason: msg.slice(0, 120),
      };
    }
  }

  // PR-V099 Phase 2 — Repair vraiment actif pour CLI et API connectors :
  // on reset le circuit breaker pour autoriser une nouvelle tentative.
  // Le prochain appel sert de probe ; s'il succeed le breaker se ferme
  // (2 succès consécutifs en half-open), sinon il se ré-ouvre.
  if (
    [
      "claude",
      "codex",
      "gemini",
      "kimi",
      "opencode",
      "deepseek_api",
      "grok_api",
      "mistral_api",
      "qwen_api",
      "minimax",
      "glm_api",
      "perplexity_chat",
    ].includes(connectorId)
  ) {
    if (!recordAttempt(connectorId)) {
      return {
        attempted: false,
        strategy: "cli-noop",
        success: false,
        reason: `rate limit (>=${MAX_ATTEMPTS_PER_HOUR}/h)`,
      };
    }
    // Reset le breaker : prochain appel tente direct (pas de cooldown).
    resetBreaker(connectorId);
    return {
      attempted: true,
      strategy: "cli-noop",
      success: true,
      reason: "Circuit breaker reset — prochain appel = probe live",
    };
  }

  // Connecteur inconnu
  return {
    attempted: false,
    strategy: "none",
    success: false,
    reason: `connector "${connectorId}" inconnu`,
  };
}
