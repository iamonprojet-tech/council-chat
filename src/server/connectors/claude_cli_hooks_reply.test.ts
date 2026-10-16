// Spec 008 — connecteur chat Claude + faux CLI : gate ON → `--settings` + BOBY_HOOK_*, hooks reçus
// (kind chat), `result` observé (session_id, coût), run clos à la fin du flux. Aucun vrai `claude`.
import { strict as assert } from "node:assert";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-chat-hooks-"));
const FAKE = join(TMP, "fake-claude.sh");
const RECORD = join(TMP, "record.json");
writeFileSync(
  FAKE,
  "#!/bin/sh\n" +
    `BOBY_FAKE_CLAUDE_RECORD=${JSON.stringify(RECORD)} BOBY_FAKE_SESSION_ID="sess-chat-1" BOBY_FAKE_COST_USD="0.002" ` +
    `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(resolve(import.meta.dirname, "../cli_hooks/test_helpers/fake_claude.cjs"))} "$@"\n`,
);
chmodSync(FAKE, 0o755);
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_DATA_ROOT = join(TMP, "data");
process.env.NODE_ENV = "test";
process.env.CLAUDE_CLI = FAKE;

const { db, setSetting } = await import("../db.ts");
const { ClaudeCliConnector } = await import("./claude-cli.ts");
const { HookBridgeServer } = await import("../cli_hooks/server.ts");
const { _setCliHooksBridgeForTest } = await import("../cli_hooks/bridge.ts");
const { listCliHookEvents } = await import("../cli_hooks/store.ts");
const { db: _db } = await import("../db.ts");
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
  void _db;
  rmSync(TMP, { recursive: true, force: true });
});

async function reply(noTools?: boolean): Promise<string> {
  const connector = new ClaudeCliConnector();
  const handle = await connector.sendMessage({
    conversationId: "c1", prompt: "dis ok", history: [], participants: [], mode: "direct", noTools,
  } as never);
  let text = "";
  for await (const chunk of connector.fetchReply(handle)) text += chunk.delta;
  return text;
}

test("gate OFF : argv sans --settings, env sans BOBY_HOOK_*, aucun run pont", async () => {
  setSetting("cli_hooks.enabled", "false");
  rmSync(RECORD, { force: true });
  const text = await reply();
  assert.equal(text, "ok", "repli sur `result` quand aucun text_delta n'a streamé");
  const rec = JSON.parse(readFileSync(RECORD, "utf8")) as { argv: string[]; hookEnv: Record<string, string> };
  assert.equal(rec.argv.includes("--settings"), false);
  assert.deepEqual(rec.hookEnv, {});
  assert.equal(emitted.length, 0);
});

test("gate ON : --settings en fin d'argv, BOBY_HOOK_* présents, hooks reçus en kind chat, result observé, run clos", async () => {
  setSetting("cli_hooks.enabled", "true");
  rmSync(RECORD, { force: true });
  emitted.length = 0;
  const text = await reply();
  assert.equal(text, "ok");
  const rec = JSON.parse(readFileSync(RECORD, "utf8")) as { argv: string[]; hookEnv: Record<string, string>; hookResults: Array<{ event: string; status: number }> };
  assert.equal(rec.argv.at(-2), "--settings");
  assert.match(rec.argv.at(-1) ?? "", /settings\.json$/);
  assert.match(rec.hookEnv.BOBY_HOOK_RUN, /^chat-[0-9a-f-]{36}$/);
  assert.equal(rec.hookEnv.BOBY_HOOK_SOCK, join(TMP, "b.sock"));
  assert.deepEqual(rec.hookResults.map((h) => [h.event, h.status]), [["SessionStart", 0], ["PreToolUse", 0], ["Stop", 0]]);
  const hooks = emitted.filter((e) => e.type === "cli.hook") as Array<Extract<ServerEvent, { type: "cli.hook" }>>;
  assert.deepEqual(hooks.map((h) => h.event), ["SessionStart", "PreToolUse", "Stop"]);
  assert.equal(hooks[0].kind, "chat");
  assert.deepEqual([...new Set(emitted.filter((e) => e.type.startsWith("cli.")).map((e) => (e as { agent?: string }).agent))], ["claude"], "Bureau v3 : chaque cli.* dit quelle IA agit");
  const runId = hooks[0].runId;
  assert.equal(runId, rec.hookEnv.BOBY_HOOK_RUN);
  const states = emitted.filter((e) => e.type === "cli.state") as Array<Extract<ServerEvent, { type: "cli.state" }>>;
  assert.deepEqual(states.map((s) => s.state), ["started", "working", "stopped", "ended"]);
  const ctx = emitted.filter((e) => e.type === "cli.context").at(-1) as Extract<ServerEvent, { type: "cli.context" }> | undefined;
  assert.equal(ctx?.costUsd, 0.002);
  assert.equal(bridge.snapshot(runId).sessionId, "sess-chat-1");
  assert.equal(bridge.snapshot(runId).state, "ended");
  assert.equal(listCliHookEvents(runId).length, 3);
  setSetting("cli_hooks.enabled", "false");
});

test("pièce jointe (noTools), gate ON : ni --settings ni BOBY_HOOK_*, session non persistée, réglages perso ignorés", async () => {
  setSetting("cli_hooks.enabled", "true");
  rmSync(RECORD, { force: true });
  emitted.length = 0;
  assert.equal(await reply(true), "ok");
  const rec = JSON.parse(readFileSync(RECORD, "utf8")) as { argv: string[]; hookEnv: Record<string, string> };
  assert.equal(rec.argv.includes("--settings"), false);
  assert.deepEqual(rec.hookEnv, {});
  assert.equal(emitted.length, 0);
  for (const flag of ["--no-session-persistence", "--safe-mode", "--strict-mcp-config"]) assert.ok(rec.argv.includes(flag), flag);
  assert.equal(rec.argv[rec.argv.indexOf("--tools") + 1], "");
  setSetting("cli_hooks.enabled", "false");
});
