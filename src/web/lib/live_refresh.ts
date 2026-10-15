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
    default:
      return null;
  }
}

/**
 * Relecture regroupée : une seule en cours ; les demandes arrivées pendant
 * sont fondues en une relecture, lancée à la fin de celle-ci.
 */
export function coalesce(run: () => Promise<unknown>): () => void {
  let busy = false;
  let again = false;
  const go = (): void => {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    const done = (): void => {
      busy = false;
      if (!again) return;
      again = false;
      go();
    };
    run().then(done, done);
  };
  return go;
}
