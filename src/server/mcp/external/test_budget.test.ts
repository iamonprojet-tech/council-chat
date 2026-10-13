// Audit UI 2026-08-10, P0 #5 — le health-check MCP doit rendre un verdict en
// quelques secondes. Avant, seul le timeout PAR REQUÊTE du client existait
// (30 s) : `connect()` puis `list_tools()` pouvaient cumuler ~60 s, au-delà du
// délai des proxies devant boby — l'UI ne voyait qu'un 502 muet.

import { strict as assert } from "node:assert";
import { test } from "node:test";

const { runWithBudget, runWithBudgetThenCommit, TEST_BUDGET_MS } = await import("./routes.ts");

test("runWithBudget rejette une sonde qui ne répond jamais, dans le budget", async () => {
  const startedAt = Date.now();

  await assert.rejects(
    () => runWithBudget(() => new Promise(() => { /* ne se résout jamais */ }), 120),
    /health-check dépassé après 120 ms/,
  );

  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 1_000, `doit rendre la main vite, observé ${elapsed} ms`);
});

test("runWithBudget borne le TOTAL, pas chaque étape", async () => {
  // Deux étapes de 80 ms sous un budget de 120 ms : chacune tient dans le
  // budget, leur somme non. C'est exactement le cas connect() + list_tools().
  const step = (): Promise<void> => new Promise((r) => setTimeout(r, 80));

  await assert.rejects(
    () => runWithBudget(async () => { await step(); await step(); }, 120),
    /health-check dépassé/,
  );
});

test("runWithBudget laisse passer une sonde rapide", async () => {
  const value = await runWithBudget(async () => "ok", 500);
  assert.equal(value, "ok");
});

test("une sonde résolue après timeout ne peut jamais appliquer sa mutation", async () => {
  let resolveLate!: (value: string) => void;
  let mutations = 0;
  const late = new Promise<string>((resolve) => { resolveLate = resolve; });

  await assert.rejects(
    () => runWithBudgetThenCommit(
      () => late,
      (value) => { mutations += 1; return value; },
      20,
    ),
    /health-check dépassé/,
  );
  resolveLate("late");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(mutations, 0);
});

test("le budget par défaut reste court", () => {
  assert.ok(
    TEST_BUDGET_MS > 0 && TEST_BUDGET_MS <= 15_000,
    `budget par défaut trop long : ${TEST_BUDGET_MS} ms`,
  );
});
