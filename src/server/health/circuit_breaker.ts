// PR-V099 Phase 2 — Circuit breaker per-connector.
//
// Pattern standard (cf https://www.getmaxim.ai/articles/retries-fallbacks-and-circuit-breakers-in-llm-apps) :
//   - Closed     = traffic passe normalement
//   - Open       = traffic bloqué, cooldown exp (30s, 60s, 120s, 240s, max 600s)
//   - Half-Open  = un seul appel test autorisé après cooldown ; si succès → Closed
//
// Audit 3-IA v0.97.2 a confirmé que sans circuit breaker, un connecteur down
// (Qwen timeout, Kimi crash) est ré-essayé à chaque tour de débat → retry
// storm + UI saturée d'erreurs. Le breaker garde une mémoire courte des
// échecs et coupe le robinet temporairement.
//
// Une seule instance globale (single-user boby = bibi).

export type BreakerState = "closed" | "open" | "half_open";

interface BreakerEntry {
  state: BreakerState;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  openedAt: number | null;
  cooldownMs: number;
  lastError: string | null;
  /** Audit Gemini P2.1 — en half_open, un seul probe autorisé à la fois. */
  probeInFlight: boolean;
}

const FAILURES_TO_OPEN = 3;
const BASE_COOLDOWN_MS = 30_000;
const MAX_COOLDOWN_MS = 600_000;
const SUCCESSES_TO_CLOSE = 2; // 2 succès en half-open → close

const breakers = new Map<string, BreakerEntry>();

function getOrCreate(connectorId: string): BreakerEntry {
  let b = breakers.get(connectorId);
  if (!b) {
    b = {
      state: "closed",
      consecutiveFailures: 0,
      consecutiveSuccesses: 0,
      openedAt: null,
      cooldownMs: BASE_COOLDOWN_MS,
      lastError: null,
      probeInFlight: false,
    };
    breakers.set(connectorId, b);
  }
  return b;
}

/** Renvoie true si on peut appeler le connecteur.
 *
 * Audit Gemini PR-V099 P2.1 (thundering herd) : en half_open, N appels
 * concurrents passaient tous et chacun pouvait recordFailure → cooldown
 * doublé N fois pour un seul incident. Fix : on autorise UN seul appel
 * probe en half_open, les concurrents voient open et attendent. Le 1er
 * appel verrouille (probeInFlight=true) et libère via recordSuccess /
 * recordFailure. */
export function canCall(connectorId: string): boolean {
  const b = getOrCreate(connectorId);
  if (b.state === "closed") return true;
  if (b.state === "half_open") {
    // half_open : autoriser UN seul probe à la fois
    if (b.probeInFlight) return false;
    b.probeInFlight = true;
    return true;
  }
  // open : check si cooldown écoulé
  if (b.openedAt !== null && Date.now() - b.openedAt >= b.cooldownMs) {
    b.state = "half_open";
    b.probeInFlight = true; // ce caller est le probe autorisé
    return true;
  }
  return false;
}

/** À appeler après un succès. Reset failures, ferme le circuit si half_open
 *  après assez de succès consécutifs. */
export function recordSuccess(connectorId: string): void {
  const b = getOrCreate(connectorId);
  b.consecutiveFailures = 0;
  b.lastError = null;
  b.probeInFlight = false; // libère le probe pour permettre le prochain
  if (b.state === "half_open") {
    b.consecutiveSuccesses++;
    if (b.consecutiveSuccesses >= SUCCESSES_TO_CLOSE) {
      b.state = "closed";
      b.consecutiveSuccesses = 0;
      b.cooldownMs = BASE_COOLDOWN_MS; // reset cooldown
      b.openedAt = null;
    }
  } else {
    b.consecutiveSuccesses = 0;
  }
}

/** À appeler après un échec. Ouvre le circuit après N échecs consécutifs.
 *  Cooldown exponentiel si déjà ouvert plusieurs fois. */
export function recordFailure(connectorId: string, err: unknown): void {
  const b = getOrCreate(connectorId);
  b.consecutiveSuccesses = 0;
  b.consecutiveFailures++;
  b.lastError = err instanceof Error ? err.message : String(err);
  b.probeInFlight = false; // libère le probe
  if (b.state === "half_open") {
    // Test fail : on ré-ouvre avec cooldown doublé
    b.state = "open";
    b.cooldownMs = Math.min(b.cooldownMs * 2, MAX_COOLDOWN_MS);
    b.openedAt = Date.now();
  } else if (b.state === "closed" && b.consecutiveFailures >= FAILURES_TO_OPEN) {
    b.state = "open";
    b.openedAt = Date.now();
    // cooldownMs reste à sa valeur courante (base ou exp si déjà passé open)
  }
}

/** État courant du connecteur — utile pour UI Settings/Health. */
export function getBreakerState(connectorId: string): {
  state: BreakerState;
  consecutiveFailures: number;
  lastError: string | null;
  cooldownRemainingMs: number;
} {
  const b = getOrCreate(connectorId);
  let cooldownRemainingMs = 0;
  if (b.state === "open" && b.openedAt !== null) {
    cooldownRemainingMs = Math.max(0, b.cooldownMs - (Date.now() - b.openedAt));
  }
  return {
    state: b.state,
    consecutiveFailures: b.consecutiveFailures,
    lastError: b.lastError,
    cooldownRemainingMs,
  };
}

/** Liste tous les breakers connus — pour endpoint /api/health/connectors. */
export function listBreakers(): Array<{
  id: string;
  state: BreakerState;
  consecutiveFailures: number;
  lastError: string | null;
  cooldownRemainingMs: number;
}> {
  return Array.from(breakers.entries()).map(([id, _b]) => ({
    id,
    ...getBreakerState(id),
  }));
}

/** Force le reset d'un breaker (bouton "Force repair" côté UI). */
export function resetBreaker(connectorId: string): void {
  const b = getOrCreate(connectorId);
  b.state = "closed";
  b.consecutiveFailures = 0;
  b.consecutiveSuccesses = 0;
  b.openedAt = null;
  b.cooldownMs = BASE_COOLDOWN_MS;
  b.lastError = null;
  b.probeInFlight = false;
}

/** Libère uniquement le flag probeInFlight, sans toucher au state ni aux
 *  compteurs. À appeler quand un probe a été interrompu pour une raison
 *  qui ne reflète pas la santé du connecteur (user abort, par exemple).
 *  Audit Gemini Phase 3 P1.2 : sans cette fonction, un user abort en
 *  half_open laissait le verrou bloqué → connecteur stuck à vie. */
export function releaseProbeInFlight(connectorId: string): void {
  const b = getOrCreate(connectorId);
  b.probeInFlight = false;
}

/** Pour les tests : avance manuellement openedAt pour simuler le passage
 *  du temps sans avoir à wait le cooldown réel. */
export function _setOpenedAtForTest(connectorId: string, ts: number | null): void {
  const b = getOrCreate(connectorId);
  b.openedAt = ts;
}

/** Pour les tests : reset complet. */
export function _resetAllForTest(): void {
  breakers.clear();
}

export class CircuitOpenError extends Error {
  readonly connectorId: string;
  readonly cooldownRemainingMs: number;
  constructor(connectorId: string, cooldownRemainingMs: number) {
    super(
      `Connector "${connectorId}" en cooldown (circuit breaker ouvert, retry dans ${Math.ceil(
        cooldownRemainingMs / 1000,
      )}s)`,
    );
    this.connectorId = connectorId;
    this.cooldownRemainingMs = cooldownRemainingMs;
    this.name = "CircuitOpenError";
  }
}
