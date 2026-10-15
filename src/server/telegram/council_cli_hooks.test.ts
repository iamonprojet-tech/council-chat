// Spec 008 — council Telegram + faux CLI : kind council (lecture seule), gate OFF/ON. Aucun vrai `claude`.
import { strict as assert } from "node:assert";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-council-hooks-"));
const FAKE = join(TMP, "fake-claude.sh");
const RECORD = join(TMP, "record.json");
writeFileSync(
  FAKE,
  "#!/bin/sh\n" +
    `BOBY_FAKE_CLAUDE_RECORD=${JSON.stringify(RECORD)} BOBY_FAKE_SESSION_ID="sess-council-1" ` +
    `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(resolve(import.meta.dirname, "../cli_hooks/test_helpers/fake_claude.cjs"))} "$@"\n`,
);
chmodSync(FAKE, 0o755);
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_DATA_ROOT = join(TMP, "data");
process.env.NODE_ENV = "test";
process.env.BOBY_CLAUDE_BIN = FAKE;

const { db, setSetting } = await import("../db.ts");
const { runChatCouncil } = await import("./council.ts");
const { HookBridgeServer } = await import("../cli_hooks/server.ts");
const { _setCliHooksBridgeForTest } = await import("../cli_hooks/bridge.ts");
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
});
after(async () => {
  _setCliHooksBridgeForTest(null);
  await bridge.stop();
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
});

test("gate OFF : --print <prompt> seul, aucun BOBY_HOOK_*, aucun événement", async () => {
  setSetting("cli_hooks.enabled", "false");
  rmSync(RECORD, { force: true });
  const result = await runChatCouncil("question ?", [], ["claude"]);
  assert.equal(result.answers.length, 1);
  assert.equal(result.answers[0].error, undefined);
  const rec = JSON.parse(readFileSync(RECORD, "utf8")) as { argv: string[]; hookEnv: Record<string, string> };
  assert.equal(rec.argv[0], "--print");
  assert.equal(rec.argv.length, 2);
  assert.deepEqual(rec.hookEnv, {});
  assert.equal(emitted.length, 0);
});

test("gate ON + enforce : kind council — le PreToolUse Write du faux CLI est REFUSÉ, le run est clos", async () => {
  setSetting("cli_hooks.enabled", "true");
  setSetting("cli_hooks.enforce", "true");
  rmSync(RECORD, { force: true });
  emitted.length = 0;
  const result = await runChatCouncil("question ?", [], ["claude"]);
  assert.equal(result.answers[0].error, undefined);
  const rec = JSON.parse(readFileSync(RECORD, "utf8")) as { argv: string[]; hookEnv: Record<string, string>; hookResults: Array<{ event: string; stdout: string }> };
  assert.equal(rec.argv[0], "--print");
  assert.equal(rec.argv[2], "--settings", "`--settings` après le prompt positionnel");
  assert.equal(rec.argv.length, 4);
  assert.match(rec.hookEnv.BOBY_HOOK_RUN, /^council-[0-9a-f-]{36}$/);
  const pre = rec.hookResults.find((h) => h.event === "PreToolUse");
  assert.ok(pre);
  const decision = JSON.parse(pre.stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
  assert.equal(decision.hookSpecificOutput.permissionDecision, "deny");
  assert.match(decision.hookSpecificOutput.permissionDecisionReason, /lecture seule \(council\)/);
  const hooks = emitted.filter((e) => e.type === "cli.hook") as Array<Extract<ServerEvent, { type: "cli.hook" }>>;
  assert.equal(hooks[0].kind, "council");
  assert.deepEqual([...new Set(emitted.filter((e) => e.type.startsWith("cli.")).map((e) => (e as { agent?: string }).agent))], ["claude"], "Bureau v3 : chaque cli.* dit quelle IA agit");
  assert.equal(hooks.find((h) => h.event === "PreToolUse")?.decision, "deny");
  assert.equal(bridge.snapshot(rec.hookEnv.BOBY_HOOK_RUN).state, "ended");
  assert.equal(bridge.snapshot(rec.hookEnv.BOBY_HOOK_RUN).deniedCount, 1);
  setSetting("cli_hooks.enforce", "false");
  setSetting("cli_hooks.enabled", "false");
});
