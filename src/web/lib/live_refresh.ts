// Temps réel côté client : ce qu'un événement serveur change, et la relecture
// regroupée qu'il déclenche (une seule à la fois, jamais de rafale).
import type { ServerEvent } from "./types.ts";

/** Les tâches en cours (runs, missions, workflows), les routines, le contenu d'« À valider ». */
export type LiveTopic = "tasks" | "routines" | "to_validate";

export function liveTopic(e: ServerEvent): LiveTopic | null {
  switch (e.type) {
    case "agentic.run":
    case "workflow.update":
    case "engine.run":
    case "engine.phase":
      return "tasks";
    case "routine.run":
      return "routines";
    case "to_validate.changed":
      return "to_validate";
    case "mission.updated": // un projet prêt (ou accepté) change « À valider » ; le serveur n'émet pas to_validate.changed pour lui
      return e.mission.state === "ready" || e.mission.state === "done" ? "to_validate" : null;
    default:
      return null;
  }
}

/** Écart minimal entre deux relectures d'un même regroupement : borne le budget de 240 requêtes/min/session. */
export const LIVE_GAP_MS = 3_000;

/** Relecture regroupée ; `stop()` au démontage annule la relecture différée en attente. */
export type Coalesced = (() => void) & { stop: () => void };

/**
 * Relecture regroupée : une seule en cours, et au plus une toutes les `gapMs` ;
 * les demandes arrivées pendant sont fondues en une relecture, lancée à la fin
 * de l'écart (la dernière demande est donc toujours suivie d'une relecture).
 */
export function coalesce(run: () => Promise<unknown>, gapMs = LIVE_GAP_MS): Coalesced {
  let busy = false;
  let again = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const go = (): void => {
    if (stopped) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    const done = (): void => {
      if (stopped) return;
      timer = setTimeout(() => {
        busy = false;
        if (!again) return;
        again = false;
        go();
      }, gapMs);
    };
    run().then(done, done);
  };
  return Object.assign(go, {
    stop: (): void => {
      stopped = true;
      clearTimeout(timer);
    },
  });
}
