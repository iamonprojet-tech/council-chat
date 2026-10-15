// Registre en mémoire des runs agentiques qui tournent DANS CE PROCESSUS.
//
// Seul moyen d'arrêter réellement un run en vol : son AbortController. Un run
// `running` en base mais absent d'ici n'a plus d'exécution (processus redémarré)
// — la route d'arrêt le clôt alors directement. Aucun import : loop.ts l'utilise
// sans cycle.

interface ActiveRun {
  controller: AbortController;
  /** Résolu à la sortie de la boucle avec le coût cumulé estimé du run. */
  settled: Promise<number>;
}

const active = new Map<string, ActiveRun>();

/**
 * Inscrit `run_id` et renvoie le signal à donner à la boucle (signal de
 * l'appelant combiné à celui du registre) et la fonction de sortie.
 */
export function trackActiveRun(
  run_id: string | undefined,
  callerSignal: AbortSignal | undefined,
): { signal: AbortSignal | undefined; release: (costUsd: number) => void } {
  if (!run_id) return { signal: callerSignal, release: () => undefined };
  const controller = new AbortController();
  let resolve!: (costUsd: number) => void;
  const entry: ActiveRun = { controller, settled: new Promise<number>((r) => { resolve = r; }) };
  active.set(run_id, entry);
  return {
    signal: callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal,
    release: (costUsd) => {
      if (active.get(run_id) === entry) active.delete(run_id);
      resolve(costUsd);
    },
  };
}

/** Demande l'arrêt ; renvoie la fin de la boucle, ou null si rien ne tourne ici. */
export function abortActiveRun(run_id: string): Promise<number> | null {
  const entry = active.get(run_id);
  if (!entry) return null;
  entry.controller.abort();
  return entry.settled;
}

export function isRunActive(run_id: string): boolean {
  return active.has(run_id);
}
