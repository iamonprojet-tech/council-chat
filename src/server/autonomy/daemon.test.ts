// PR-ROCKET v0.95.0 — Tests daemon autonomy (basique : signal → workflow).

import { test } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-autonomy-test.sqlite";
process.env.BOBY_GATEWAY_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.BOBY_WORKFLOWS_DIR = "/tmp/boby-autonomy-test";

const store = await import("../workflows/store.ts");
const reg = await import("../mcp/gateway/tools_registry.ts");
const daemon = await import("./daemon.ts");

test("autonomy: runCycle ne crash pas même si aucun scanner ne produit de signal", async () => {
  store._resetForTest();
  reg._resetForTest();
  const report = await daemon.runCycleNow();
  assert.equal(Array.isArray(report.signals), true);
  assert.equal(Array.isArray(report.proposedWorkflowIds), true);
  assert.ok(report.durationMs >= 0);
});

test("autonomy: getDaemonStatus retourne enabled=false par défaut", () => {
  const s = daemon.getDaemonStatus();
  assert.equal(typeof s.enabled, "boolean");
  assert.equal(s.enabled, false, "default OPT-IN");
});
