export interface ActiveEngineExecution {
  controller: AbortController;
  done: Promise<void>;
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
} {
  assertEngineAdmissionsOpen();
  const controller = new AbortController();
  let finish!: () => void;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  const execution: ActiveEngineExecution = { controller, done };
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
  };
}

export function closeEngineAdmissions(): void {
  admissionsOpen = false;
}

/** Extinction en cours : une mission qui finit en échec maintenant a été coupée (`aborted`). */
export function isEngineShuttingDown(): boolean {
  return !admissionsOpen;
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
