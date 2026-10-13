// Boucle de long-polling Telegram.
//
// Modèle : appel bloquant `getUpdates(offset, timeout=30s)`. Telegram répond
// dès qu'un update est disponible, ou au bout de 30s avec une liste vide.
// On boucle indéfiniment, en sauvegardant l'offset (last_update_id+1) pour
// ne pas redécompter les messages déjà traités après un restart.
//
// Anti pattern :
//  - PAS de webhook public (S1) : le VPS reste fermé derrière Tailscale
//    + ufw. Pour le webhook il faudrait soit cloudflared, soit ouvrir 443.
//  - PAS de boucle serrée si Telegram error : backoff exponentiel jusqu'à 60s.
//
// L'offset est persisté dans la table `settings` (clé telegram_last_offset).
//
// Les updates ordinaires sont traités en série dans une file que la boucle
// n'attend pas ; /halt et /resume (sans argument) sont traités immédiatement,
// dans leur ordre de réception. Contrepartie assumée :
// l'offset avance à la réception, donc un update encore en file au moment
// d'un crash est perdu (il était rejoué avant, l'offset n'avançant qu'après
// traitement).

import { getSetting, insertAuditEvent, setSetting } from "../db.ts";
import { log } from "../logger.ts";
import { TelegramApiError, TelegramClient } from "./client.ts";
import { handleUpdate, isAutonomyControlUpdate } from "./handlers.ts";

const OFFSET_KEY = "telegram_last_offset";
const MIN_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 60_000;

export interface PollerHandle {
  stop: () => Promise<void>;
  /** Promesse résolue quand la boucle est entièrement terminée. */
  done: Promise<void>;
}

/**
 * Démarre la boucle de long-polling. Retourne un handle stop() qui termine
 * la boucle proprement (abort en cours, attend le prochain await).
 */
export function startPoller(client: TelegramClient): PollerHandle {
  const ac = new AbortController();
  let stopped = false;
  // File SÉRIELLE des updates ordinaires : pas de race entre 2 callbacks sur
  // la même approval. La boucle de polling ne l'attend pas, pour qu'un /halt
  // ou un /resume reçu pendant une commande longue soit appliqué immédiatement.
  let queue: Promise<void> = Promise.resolve();

  const done = (async () => {
    let offset = readOffset();
    let backoffMs = MIN_BACKOFF_MS;
    log("event", { msg: "telegram poller started", offset });

    while (!stopped) {
      try {
        const updates = await client.getUpdates(offset, { signal: ac.signal });
        if (updates.length > 0) {
          for (const u of updates) {
            if (isAutonomyControlUpdate(u)) await handleUpdate(u, client);
            else queue = queue.then(() => handleUpdate(u, client));
            offset = Math.max(offset, u.update_id + 1);
          }
          writeOffset(offset);
        }
        // Cycle OK → reset backoff.
        backoffMs = MIN_BACKOFF_MS;
      } catch (err) {
        if (ac.signal.aborted || stopped) break;
        // Erreur réseau / API : on backoff, on audit, on continue.
        const errMsg = err instanceof Error ? err.message : String(err);
        const code = err instanceof TelegramApiError ? err.statusCode : undefined;
        insertAuditEvent("telegram.poll_error", "system", {
          error: errMsg,
          status_code: code ?? null,
          backoff_ms: backoffMs,
        });
        log("event", {
          msg: "telegram poll error",
          error: errMsg,
          status_code: code,
          backoff_ms: backoffMs,
        });
        await sleepInterruptible(backoffMs, ac.signal);
        backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
      }
    }
    log("event", { msg: "telegram poller stopped", offset });
  })();

  return {
    stop: async () => {
      stopped = true;
      ac.abort();
      await done.catch(() => undefined);
      await queue;
    },
    done,
  };
}

function readOffset(): number {
  const raw = getSetting(OFFSET_KEY);
  const n = raw ? Number(raw) : 0;
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

function writeOffset(offset: number): void {
  setSetting(OFFSET_KEY, String(offset));
}

function sleepInterruptible(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(t);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
