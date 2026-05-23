// AH3 (audit auth v0.4) : protection bruteforce sur /api/auth/login.
//
// Le rate-limit générique (RATE_MAX_LOGIN = 8 req/min/IP dans app.ts)
// compte CHAQUE tentative (succès ou échec). Ce tracker-ci compte
// uniquement les ÉCHECS et applique un lockout dur de 5 minutes après
// 5 échecs en 60 secondes. Resets sur succès.
//
// État in-memory, scoppé via closure (cf rateBuckets dans app.ts).

const FAIL_WINDOW_MS = 60_000;
const FAIL_THRESHOLD = 5;
const LOCKOUT_MS = 5 * 60_000;

interface FailureBucket {
  /** Timestamps (ms) des échecs récents dans la fenêtre. */
  failures: number[];
  /** Si défini : timestamp jusqu'auquel l'IP est bloquée. */
  lockedUntil: number;
  /** True si on a déjà émis l'event audit pour ce lockout en cours. */
  alertedThisLockout: boolean;
}

export interface LoginFailureTracker {
  /** True si l'IP est actuellement en lockout. */
  isLocked(ip: string): boolean;
  /** Combien de ms reste avant déblocage. 0 si pas locked. */
  retryAfterMs(ip: string): number;
  /**
   * À appeler après un échec de login. Renvoie le nouvel état :
   * `{ locked: true, justLocked: true }` au moment où le seuil bascule.
   */
  recordFailure(ip: string): {
    locked: boolean;
    justLocked: boolean;
    failuresInWindow: number;
  };
  /** À appeler après un succès de login : reset compteur pour l'IP. */
  recordSuccess(ip: string): void;
  /** Pour TTL / cleanup périodique. */
  prune(): void;
}

export function createLoginFailureTracker(): LoginFailureTracker {
  const buckets = new Map<string, FailureBucket>();

  function getOrCreate(ip: string): FailureBucket {
    let b = buckets.get(ip);
    if (!b) {
      b = { failures: [], lockedUntil: 0, alertedThisLockout: false };
      buckets.set(ip, b);
    }
    return b;
  }

  return {
    isLocked(ip: string): boolean {
      const b = buckets.get(ip);
      if (!b) return false;
      const now = Date.now();
      if (b.lockedUntil > now) return true;
      // Lockout expiré : on remet alertedThisLockout à false pour la prochaine fois.
      if (b.lockedUntil > 0 && b.lockedUntil <= now) {
        b.lockedUntil = 0;
        b.alertedThisLockout = false;
      }
      return false;
    },

    retryAfterMs(ip: string): number {
      const b = buckets.get(ip);
      if (!b) return 0;
      const remaining = b.lockedUntil - Date.now();
      return remaining > 0 ? remaining : 0;
    },

    recordFailure(ip: string) {
      const now = Date.now();
      const b = getOrCreate(ip);
      // Purge des échecs hors fenêtre
      b.failures = b.failures.filter((t) => now - t < FAIL_WINDOW_MS);
      b.failures.push(now);
      const failuresInWindow = b.failures.length;
      const wasLocked = b.lockedUntil > now;
      if (failuresInWindow >= FAIL_THRESHOLD && !wasLocked) {
        b.lockedUntil = now + LOCKOUT_MS;
        const justLocked = !b.alertedThisLockout;
        b.alertedThisLockout = true;
        return { locked: true, justLocked, failuresInWindow };
      }
      return { locked: wasLocked, justLocked: false, failuresInWindow };
    },

    recordSuccess(ip: string) {
      const b = buckets.get(ip);
      if (!b) return;
      b.failures = [];
      b.lockedUntil = 0;
      b.alertedThisLockout = false;
    },

    prune(): void {
      const now = Date.now();
      for (const [ip, b] of buckets) {
        const recentFailures = b.failures.filter((t) => now - t < FAIL_WINDOW_MS);
        const stillLocked = b.lockedUntil > now;
        if (recentFailures.length === 0 && !stillLocked) {
          buckets.delete(ip);
        } else {
          b.failures = recentFailures;
        }
      }
    },
  };
}

// Exports pour tests/diagnostics.
export const AUTH_GUARDS_CONFIG = {
  FAIL_WINDOW_MS,
  FAIL_THRESHOLD,
  LOCKOUT_MS,
};
