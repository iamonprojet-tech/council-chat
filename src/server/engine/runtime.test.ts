import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

async function runtime(): Promise<typeof import("./runtime.ts")> {
  return await import(new URL(`./runtime.ts?test=${randomUUID()}`, import.meta.url).href);
}

test("le drain moteur attend la fin effective après annulation", async () => {
  const r = await runtime();
  const first = r.beginEngineExecution();
  const second = r.beginEngineExecution();
  assert.equal(r.getActiveEngineExecutionCount(), 2);
  r.closeEngineAdmissions();
  r.cancelAllEngineExecutions();
  assert.equal(first.signal.aborted, true);
  assert.equal(second.signal.aborted, true);
  let drained = false;
  const drain = r.awaitEngineExecutionDrain().then(() => { drained = true; });
  first.release();
  first.release();
  await Promise.resolve();
  assert.equal(drained, false);
  assert.equal(r.getActiveEngineExecutionCount(), 1);
  second.release();
  await drain;
  assert.equal(drained, true);
  assert.equal(r.getActiveEngineExecutionCount(), 0);
  assert.throws(() => r.beginEngineExecution(), /admissions fermées/);
});

test("fermer les admissions ne force pas l'annulation d'un runtime tainted", async () => {
  const r = await runtime();
  const execution = r.beginEngineExecution();
  r.closeEngineAdmissions();
  assert.equal(execution.signal.aborted, false);
  execution.release();
  await r.awaitEngineExecutionDrain();
});

test("le moteur conserve le signal externe et sait drainer un registre vide", async () => {
  const r = await runtime();
  await r.awaitEngineExecutionDrain();
  const controller = new AbortController();
  const execution = r.beginEngineExecution(controller.signal);
  controller.abort();
  assert.equal(execution.signal.aborted, true);
  execution.release();
  await r.awaitEngineExecutionDrain();
});

test("le registre retrouve une exécution par mission et l'oublie à la sortie", async () => {
  const r = await runtime();
  const execution = r.beginEngineExecution();
  assert.equal(r.findEngineExecution("mission-1"), null);
  execution.bindRun("mission-1");
  const found = r.findEngineExecution("mission-1");
  assert.ok(found);
  found.controller.abort();
  assert.equal(execution.signal.aborted, true, "abort ciblé propagé au signal de l'exécution");
  execution.recordFinalCost(0.25);
  assert.equal(found.finalCostUsd, 0.25);
  execution.release();
  await found.done;
  assert.equal(r.findEngineExecution("mission-1"), null);
});
