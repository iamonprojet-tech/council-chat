export interface ShutdownQuiescenceOptions {
  securityTaint: boolean;
  stopTasks: Promise<unknown>[];
  awaitSandboxDrain: () => Promise<void>;
  awaitExecutorDrain: () => Promise<void>;
  activeSandboxCount: () => number;
  activeExecutorCount: () => number;
  deadline: () => Promise<never>;
}

/**
 * Une taint Docker ne peut jamais transformer une deadline en preuve d'extinction.
 * Dans ce cas, le processus attend réellement les deux drains à zéro avant de sortir.
 */
export async function awaitShutdownQuiescence(options: ShutdownQuiescenceOptions): Promise<void> {
  const shutdownWork = Promise.allSettled(options.stopTasks).then(async () => {
    await Promise.all([
      options.awaitSandboxDrain(),
      options.awaitExecutorDrain(),
    ]);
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
