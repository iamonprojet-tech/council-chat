export interface ActiveEngineExecution {
  controller: AbortController;
  done: Promise<void>;
  /** Dépense $ de la mission relevée juste avant sa sortie du registre de coût. */
  finalCostUsd: number | null;
}

const active = new Set<ActiveEngineExecution>();
// Arrêt ciblé : une mission (engine_runs.id) → son exécution dans CE processus.
const byRun = new Map<string, ActiveEngineExecution>();
let admissionsOpen = true;

export function assertEngineAdmissionsOpen(): void {
  if (!admissionsOpen) throw new Error("moteur en arrêt : admissions fermées");
}

export function beginEngineExecution(signal?: AbortSignal): {
  signal: AbortSignal;
  release: () => void;
  bindRun: (runId: string) => void;
  recordFinalCost: (usd: number) => void;
} {
  assertEngineAdmissionsOpen();
  const controller = new AbortController();
  let finish!: () => void;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  const execution: ActiveEngineExecution = { controller, done, finalCostUsd: null };
  active.add(execution);
  let runId: string | null = null;
  return {
    signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    release: () => {
      if (runId !== null && byRun.get(runId) === execution) byRun.delete(runId);
      if (active.delete(execution)) finish();
    },
    bindRun: (id) => {
      runId = id;
      byRun.set(id, execution);
    },
    recordFinalCost: (usd) => {
      execution.finalCostUsd = usd;
    },
  };
}

export function closeEngineAdmissions(): void {
  admissionsOpen = false;
}

export function cancelAllEngineExecutions(): void {
  for (const execution of active) execution.controller.abort();
}

export function findEngineExecution(runId: string): ActiveEngineExecution | null {
  return byRun.get(runId) ?? null;
}

export function getActiveEngineExecutionCount(): number {
  return active.size;
}

export async function awaitEngineExecutionDrain(): Promise<void> {
  while (active.size > 0) {
    await Promise.all([...active].map((execution) => execution.done));
  }
}
