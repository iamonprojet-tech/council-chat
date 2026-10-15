// Compte rendu commun des routes d'arrêt (workflow et run agentique).
// 200 = arrêt confirmé (statut relu terminal, plus rien ne tourne ici) ;
// 202 = arrêt demandé, pas encore confirmé dans le délai : relire la ressource.

export interface DoneAction {
  label: string;
  at: string | null;
  ok: boolean;
}

export interface StopReport {
  ok: true;
  kind: "workflow" | "agentic_run" | "mission";
  id: string;
  status: string;
  confirmed: boolean;
  /** Ce qui a réellement été exécuté (jamais les refus). */
  done_actions: DoneAction[];
  /** null : coût non mesuré. */
  cost_usd: number | null;
}

/** Attente maximale de la prochaine frontière d'arrêt. */
let stopWaitMs = 5000;

/** Test seulement : raccourcit l'attente (null = valeur par défaut). */
export function _setStopWaitForTest(ms: number | null): void {
  stopWaitMs = ms ?? 5000;
}

/** `p` s'il se résout dans le délai, sinon undefined (le minuteur est libéré). */
export async function waitAtMost<T>(p: Promise<T>, ms = stopWaitMs): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}
