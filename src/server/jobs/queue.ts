// Queue FIFO consommatrice des jobs PENDING.
//
// Boucle de worker : pick le plus vieux PENDING → tente la transition
// PENDING → PARSED (lock optimiste via appendRunEvent qui détecte la
// concurrence). Si gagné, invoque le parser. Si pas de job, backoff
// exponentiel (jusqu'à un max) pour ne pas hammerer la DB.
//
// Pourquoi pas un vrai pub/sub : SQLite ne supporte pas LISTEN/NOTIFY.
// Polling court (50 ms-2 s) est suffisant pour le débit attendu (mono-user,
// quelques jobs/min max). On garde la dépendance simple : un seul fichier
// SQLite, pas de Redis, pas de RabbitMQ.
//
// Concurrence : on accepte plusieurs workers concurrents. appendRunEvent
// utilise UPDATE ... WHERE current_state = ? qui garantit qu'un seul
// worker gagne la transition PENDING → PARSED ; l'autre se prend une
// ConcurrencyError et passe au job suivant. Pas de double-traitement
// possible.

import { IllegalTransitionError } from "./state-machine.ts";
import {
  ConcurrencyError,
  appendRunEvent,
  listJobsByState,
} from "./store.ts";

/** Parser pluggable. Reçoit le job (intent), peut enrichir le payload PARSED. */
export type IntentParser = (jobId: string, intent: unknown) => Promise<unknown> | unknown;

export interface QueueOptions {
  /** Parser à appeler après la transition vers PARSED. */
  parser: IntentParser;
  /** Intervalle initial entre 2 polls quand la queue est vide (défaut 50 ms). */
  idleStartMs?: number;
  /** Intervalle max après backoff (défaut 2000 ms). */
  idleMaxMs?: number;
  /** Multiplicateur de backoff exponentiel (défaut 2). */
  backoffFactor?: number;
  /** Callback erreur pour observabilité (sinon: console.error). */
  onError?: (err: unknown, context: { jobId?: string }) => void;
}

export interface QueueHandle {
  /** Démarre la boucle (idempotent). */
  start(): void;
  /** Arrête la boucle proprement (attend la fin du tick courant). */
  stop(): Promise<void>;
  /** True si la boucle tourne. */
  isRunning(): boolean;
}

export function createQueueWorker(opts: QueueOptions): QueueHandle {
  const idleStartMs = opts.idleStartMs ?? 50;
  const idleMaxMs = opts.idleMaxMs ?? 2000;
  const backoffFactor = opts.backoffFactor ?? 2;
  const onError = opts.onError ?? defaultOnError;

  let running = false;
  let stopRequested = false;
  let tickPromise: Promise<void> | null = null;
  let currentIdleMs = idleStartMs;

  async function loop(): Promise<void> {
    while (!stopRequested) {
      const handled = await processOne();
      if (handled) {
        // Job traité — reset backoff, on enchaîne tout de suite.
        currentIdleMs = idleStartMs;
      } else {
        // Queue vide ou contention — backoff puis re-poll.
        await sleep(currentIdleMs);
        currentIdleMs = Math.min(
          Math.floor(currentIdleMs * backoffFactor),
          idleMaxMs,
        );
      }
    }
  }

  async function processOne(): Promise<boolean> {
    let jobId: string | undefined;
    try {
      const pending = listJobsByState("PENDING", 1);
      if (pending.length === 0) return false;
      const job = pending[0]!;
      jobId = job.id;
      // SECURITY (audit Codex P2 nuit 22-mai) : parser AVANT toute
      // transition. Sinon une erreur du parser laissait le job bloqué
      // en PARSED — ce worker ne polle que les PENDING. Même fix que
      // pipeline.ts. Tradeoff : 2 workers qui picent le même PENDING
      // parsent en // (correct, perdant prend ConcurrencyError au commit).
      const parsed = await opts.parser(job.id, job.intent);
      appendRunEvent(job.id, "PARSED", { picked_at: new Date().toISOString() });
      appendRunEvent(job.id, "PREFLIGHT_ESTIMATED", { parsed });
      return true;
    } catch (err) {
      if (err instanceof ConcurrencyError) {
        // Un autre worker a piqué le job entre SELECT et UPDATE
        // (même process, race interne via BEGIN IMMEDIATE).
        return true;
      }
      if (
        err instanceof IllegalTransitionError &&
        err.to === "PARSED" &&
        err.from !== "PENDING"
      ) {
        // Multi-process : un autre worker a déjà avancé le job au-delà
        // de PENDING entre notre listJobsByState et notre appendRunEvent.
        // Ce n'est pas un bug, juste de la contention.
        return true;
      }
      onError(err, { jobId });
      // On considère que ce tick a fait quelque chose (éviter de spin sur la
      // même erreur en backoff faible) — mais sans reset complet du backoff.
      return false;
    }
  }

  return {
    start(): void {
      if (running) return;
      running = true;
      stopRequested = false;
      currentIdleMs = idleStartMs;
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultOnError(err: unknown, context: { jobId?: string }): void {
  console.error(
    // nosemgrep: javascript.lang.security.audit.unsafe-formatstring.unsafe-formatstring -- template literal de log interne (jobId interne), pas de format string contrôlée par un attaquant.
    `[jobs.queue] erreur sur job ${context.jobId ?? "inconnu"}:`,
    err,
  );
}
