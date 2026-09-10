export interface ShutdownQuiescenceOptions {
  securityTaint: boolean;
  stopTasks: Promise<unknown>[];
  awaitSandboxDrain: () => Promise<void>;
  awaitExecutorDrain: () => Promise<void>;
  activeSandboxCount: () => number;
  activeExecutorCount: () => number;
  deadline: () => Promise<never>;
}

/** Une erreur de persistance n'autorise pas à abandonner les autres tâches actives. */
export async function awaitAllShutdownDrains(drains: Array<() => Promise<unknown>>): Promise<void> {
  const results = await Promise.allSettled(drains.map((drain) => Promise.resolve().then(drain)));
  const errors = results.filter((result) => result.status === "rejected").map((result) => result.reason);
  if (errors.length) throw new AggregateError(errors, `shutdown: échec après attente de tous les drains : ${errors.map((error) => String(error).slice(0, 1000)).join("; ").slice(0, 2000)}`);
}

/**
 * Une taint Docker ne peut jamais transformer une deadline en preuve d'extinction.
 * Dans ce cas, le processus attend réellement les deux drains à zéro avant de sortir.
 */
export async function awaitShutdownQuiescence(options: ShutdownQuiescenceOptions): Promise<void> {
  const shutdownWork = Promise.allSettled(options.stopTasks).then(async () => {
    await awaitAllShutdownDrains([options.awaitSandboxDrain, options.awaitExecutorDrain]);
    if (options.activeSandboxCount() !== 0 || options.activeExecutorCount() !== 0) {
      throw new Error("shutdown: runs encore actifs après drain");
    }
  });

  if (options.securityTaint) {
    await shutdownWork;
    return;
  }
  await Promise.race([shutdownWork, options.deadline()]);
}
