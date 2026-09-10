import { strict as assert } from "node:assert";
import { test } from "node:test";
import { awaitShutdownQuiescence, awaitAllShutdownDrains } from "./security_shutdown.ts";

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

for (const rejected of ["sandbox", "executor"]) {
  test(`une panne ${rejected} attend aussi l'autre drain avant de propager son erreur`, async () => {
    const pending = deferred(); let settled = false; let deadlineCalls = 0;
    const failure = new Error(`panne ${rejected}`);
    const shutdown = awaitShutdownQuiescence({
      securityTaint: true, stopTasks: [],
      awaitSandboxDrain: () => rejected === "sandbox" ? Promise.reject(failure) : pending.promise,
      awaitExecutorDrain: () => rejected === "executor" ? Promise.reject(failure) : pending.promise,
      activeSandboxCount: () => 0, activeExecutorCount: () => 0,
      deadline: async () => { deadlineCalls++; throw new Error("deadline interdite"); },
    });
    const observed = shutdown.then(() => { settled = true; return null; }, (error) => { settled = true; return error; });
    try {
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(settled, false, "une panne n'autorise pas à quitter une autre tâche encore active");
    } finally { pending.resolve(); }
    const error = await observed;
    assert.ok(error instanceof AggregateError); assert.deepEqual(error.errors, [failure]); assert.equal(deadlineCalls, 0);
  });
}

test("les drains imbriqués conservent toutes les erreurs, y compris un lancement synchrone en échec", async () => {
  const pending = deferred(); let settled = false; let invoked = 0;
  const first = new Error("lancement"), second = new Error("persistance");
  const observed = awaitAllShutdownDrains([
    () => { throw first; },
    () => awaitAllShutdownDrains([async () => { throw second; }, () => { invoked++; return pending.promise; }]),
  ]).then(() => { settled = true; return null; }, (error) => { settled = true; return error; });
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(settled, false); assert.equal(invoked, 1);
  } finally { pending.resolve(); }
  const error = await observed;
  assert.ok(error instanceof AggregateError); assert.equal(error.errors[0], first);
  assert.ok(error.errors[1] instanceof AggregateError); assert.deepEqual(error.errors[1].errors, [second]);
  assert.match(String(error), /lancement/); assert.match(String(error), /persistance/);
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
