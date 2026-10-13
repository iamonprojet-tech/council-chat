interface ActiveEngineExecution {
  controller: AbortController;
  done: Promise<void>;
}

const active = new Set<ActiveEngineExecution>();
let admissionsOpen = true;

export function assertEngineAdmissionsOpen(): void {
  if (!admissionsOpen) throw new Error("moteur en arrêt : admissions fermées");
}

export function beginEngineExecution(signal?: AbortSignal): {
  signal: AbortSignal;
  release: () => void;
} {
  assertEngineAdmissionsOpen();
  const controller = new AbortController();
  let finish!: () => void;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  const execution = { controller, done };
  active.add(execution);
  return {
    signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
    release: () => {
      if (active.delete(execution)) finish();
    },
  };
}

export function closeEngineAdmissions(): void {
  admissionsOpen = false;
}

export function cancelAllEngineExecutions(): void {
  for (const execution of active) execution.controller.abort();
}

export function getActiveEngineExecutionCount(): number {
  return active.size;
}

export async function awaitEngineExecutionDrain(): Promise<void> {
  while (active.size > 0) {
    await Promise.all([...active].map((execution) => execution.done));
  }
}
