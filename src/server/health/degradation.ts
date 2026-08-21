// Signal de dégradation — DÉRIVÉ de l'état durable, jamais publié.
//
// Historique de la correction (validation contradictoire du 2026-08-20)
// ---------------------------------------------------------------------
// La première version tenait un registre en RAM alimenté par un appel
// `reportDegradation()` placé juste après l'écriture durable `FROZEN`. Ce
// découplage produisait exactement les défauts que la validation a relevés :
// un crash entre les deux laissait un faux vert, un redémarrage reverdissait
// toujours, et une résolution humaine ne reverdissait jamais.
//
// Ici il n'y a plus rien à publier : `degraded` est CALCULÉ à la demande depuis
// `jobs.current_state='FROZEN'` + le payload du dernier event, confronté aux
// acquittements durables. Trois propriétés en découlent mécaniquement :
//
//   * pas de fenêtre de crash — l'écriture de l'event EST le signal ;
//   * un redémarrage ne change rien, puisque rien n'est en mémoire ;
//   * `/resume` fait disparaître le job de `FROZEN`, donc du calcul, donc du
//     signal — sans redémarrage.
//
// Le cache est une optimisation de lecture (`/api/health` est sondé en boucle),
// borné à une seconde et invalidable explicitement après toute transition.

import {
  judgeQuarantines,
  type QuarantineVerdict,
} from "../jobs/quarantine.ts";

/** Durée de vie du cache de lecture. Volontairement très courte. */
export const DEGRADATION_CACHE_MS = 1_000;

/** Portée unique pour l'instant : le pipeline de jobs. */
export const DEGRADATION_SCOPE = "jobs.pipeline";

export interface DegradationEntry {
  /** `jobs.quarantine.<motif>` — stable, exploitable par une alerte. */
  code: string;
  scope: string;
  jobId: string;
  reason: string;
  since: string;
  /** True si un acquittement valide couvre cette quarantaine. */
  acknowledged: boolean;
  /** Expiration de l'acquittement retenu, vide sinon. */
  ackExpiresAt: string;
  /** Pourquoi un acquittement présent n'a pas été retenu. */
  ackRejected: string;
}

export interface DegradationSnapshot {
  degraded: boolean;
  ts: string;
  quarantined: number;
  acknowledged: number;
  unacknowledged: number;
  entries: DegradationEntry[];
}

let cache: { atMs: number; snapshot: DegradationSnapshot } | null = null;

/**
 * À appeler après toute transition qui change la vérité (quarantaine, reprise,
 * acquittement). Sans ça il faudrait attendre l'expiration du cache — ce qui
 * resterait correct, mais rendrait les tests non déterministes.
 */
export function invalidateDegradationCache(): void {
  cache = null;
}

function toEntry(verdict: QuarantineVerdict): DegradationEntry {
  return {
    code: `jobs.quarantine.${verdict.quarantine.reason}`,
    scope: DEGRADATION_SCOPE,
    jobId: verdict.quarantine.jobId,
    reason: verdict.quarantine.reason,
    since: verdict.quarantine.frozenAt,
    acknowledged: verdict.ack !== null,
    ackExpiresAt: verdict.ack ? verdict.ack.expiresAt : "",
    ackRejected: verdict.ackRejected,
  };
}

function computeSnapshot(nowMs: number): DegradationSnapshot {
  const nowIso = new Date(nowMs).toISOString();
  const entries = judgeQuarantines(nowIso).map(toEntry);
  let acknowledged = 0;
  for (const entry of entries) {
    if (entry.acknowledged) acknowledged += 1;
  }
  const unacknowledged = entries.length - acknowledged;
  return {
    degraded: unacknowledged > 0,
    ts: nowIso,
    quarantined: entries.length,
    acknowledged,
    unacknowledged,
    entries,
  };
}

/** Vue complète, calculée depuis la base (cache d'une seconde). */
export function degradationSnapshot(nowMs: number = Date.now()): DegradationSnapshot {
  if (cache && nowMs - cache.atMs >= 0 && nowMs - cache.atMs < DEGRADATION_CACHE_MS) {
    return cache.snapshot;
  }
  const snapshot = computeSnapshot(nowMs);
  cache = { atMs: nowMs, snapshot };
  return snapshot;
}

/**
 * True dès qu'une quarantaine active n'est couverte par aucun acquittement
 * valide. Une quarantaine ATTENDUE et acquittée ne rend pas le système dégradé :
 * c'est ce qui rend la gate de bascule satisfiable sans rien masquer.
 */
export function isDegraded(nowMs: number = Date.now()): boolean {
  return degradationSnapshot(nowMs).degraded;
}
