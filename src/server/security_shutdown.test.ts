import { strict as assert } from "node:assert";
import { test } from "node:test";
import { awaitShutdownQuiescence } from "./security_shutdown.ts";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test("une taint sécurité attend sandbox et executor à zéro sans armer la deadline", async () => {
  const sandbox = deferred();
  const executor = deferred();
  let sandboxCount = 1;
  let executorCount = 1;
  let deadlineCalls = 0;
  let settled = false;

  const shutdown = awaitShutdownQuiescence({
    securityTaint: true,
    stopTasks: [Promise.resolve()],
    awaitSandboxDrain: () => sandbox.promise,
    awaitExecutorDrain: () => executor.promise,
    activeSandboxCount: () => sandboxCount,
    activeExecutorCount: () => executorCount,
    deadline: async () => { deadlineCalls += 1; throw new Error("deadline"); },
  }).then(() => { settled = true; });

  await Promise.resolve();
  assert.equal(settled, false);
  sandboxCount = 0;
  sandbox.resolve();
  await Promise.resolve();
  assert.equal(settled, false);
  executorCount = 0;
  executor.resolve();
  await shutdown;
  assert.equal(settled, true);
  assert.equal(deadlineCalls, 0);
});

test("le shutdown normal conserve sa deadline", async () => {
  const never = new Promise<void>(() => {});
  await assert.rejects(
    awaitShutdownQuiescence({
      securityTaint: false,
      stopTasks: [],
      awaitSandboxDrain: () => never,
      awaitExecutorDrain: async () => {},
      activeSandboxCount: () => 0,
      activeExecutorCount: () => 0,
      deadline: async () => { throw new Error("deadline"); },
    }),
    /deadline/,
  );
});

test("un compteur non nul après les drains interdit la sortie propre", async () => {
  await assert.rejects(
    awaitShutdownQuiescence({
      securityTaint: true,
      stopTasks: [Promise.reject(new Error("stop best-effort"))],
      awaitSandboxDrain: async () => {},
      awaitExecutorDrain: async () => {},
      activeSandboxCount: () => 1,
      activeExecutorCount: () => 0,
      deadline: async () => { throw new Error("inatteignable"); },
    }),
    /runs encore actifs/,
  );
});
