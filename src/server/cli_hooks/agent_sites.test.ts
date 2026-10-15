// Bureau v3 — sites `registerCliRun` sans test de pont dédié : conseil sur diff (jobs)
// et driver agentique CLI. Faux CLI : chaque événement `cli.*` dit quelle IA agit ;
// le run agentique CLI porte en plus le run agentique piloté (`parentRunId`).
import { strict as assert } from "node:assert";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-hk-sites-"));
const FAKE = join(TMP, "fake-claude.sh");
writeFileSync(
  FAKE,
  `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(resolve(import.meta.dirname, "test_helpers/fake_claude.cjs"))} "$@"\n`,
);
chmodSync(FAKE, 0o755);
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_DATA_ROOT = join(TMP, "data");
process.env.NODE_ENV = "test";
process.env.BOBY_CLAUDE_BIN = FAKE;
delete process.env.SANDBOX_EGRESS_ENABLED;

const { db, setSetting } = await import("../db.ts");
const { HookBridgeServer } = await import("./server.ts");
const { _setCliHooksBridgeForTest } = await import("./bridge.ts");
const { auditDiff } = await import("../jobs/council-runner.ts");
const { ClaudeCliToolDriver } = await import("../agentic/cli_driver.ts");
type ServerEvent = import("../protocol.ts").ServerEvent;

const emitted: ServerEvent[] = [];
const bridge = new HookBridgeServer({
  emit: (e) => { emitted.push(e); },
  runsRoot: join(TMP, "runs"),
  policy: { isHalted: () => false, dailyCostUsd: () => 0, dailyBudgetUsd: () => 0 },
});

before(async () => {
  await bridge.start(join(TMP, "b.sock"));
  _setCliHooksBridgeForTest(bridge);
  setSetting("cli_hooks.enabled", "true");
});
after(async () => {
  setSetting("cli_hooks.enabled", "false");
  _setCliHooksBridgeForTest(null);
  await bridge.stop();
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
});

function cliEvents(): Array<{ type: string; runId: string; agent?: string; parentRunId?: string }> {
  return emitted.filter((e) => e.type.startsWith("cli.")) as Array<{ type: string; runId: string; agent?: string; parentRunId?: string }>;
}

test("conseil sur diff (jobs/council-runner) : cli.hook, cli.state et cli.context portent agent=claude", async () => {
  emitted.length = 0;
  await auditDiff("claude", "diff --git a/x b/x");
  const events = cliEvents();
  assert.deepEqual([...new Set(events.map((e) => e.type))].sort(), ["cli.hook", "cli.state"]);
  assert.match(events[0].runId, /^council-/);
  assert.equal(events.every((e) => e.agent === "claude" && e.parentRunId === undefined), true);
});

test("driver agentique CLI : agent=claude et parentRunId = run agentique piloté ; absent hors boucle", async () => {
  const driver = new ClaudeCliToolDriver({ cli: FAKE });
  const tools = [{ type: "function" as const, function: { name: "t__a", description: "", parameters: {} } }];
  emitted.length = 0;
  await driver.complete([{ role: "user", content: "bonjour" }], tools, undefined, "run-parent-1");
  const events = cliEvents();
  assert.deepEqual([...new Set(events.map((e) => e.type))].sort(), ["cli.context", "cli.hook", "cli.state"]);
  assert.match(events[0].runId, /^agentic-/);
  assert.equal(events.every((e) => e.agent === "claude" && e.parentRunId === "run-parent-1"), true);

  // Routeur cerveau (sans outils ni run) : l'IA reste connue, pas de run parent inventé.
  emitted.length = 0;
  await driver.complete([{ role: "user", content: "bonjour" }], []);
  assert.ok(cliEvents().length > 0);
  assert.equal(cliEvents().every((e) => e.agent === "claude" && !("parentRunId" in e)), true);
});
