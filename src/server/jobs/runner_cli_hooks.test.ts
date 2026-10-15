// Spec 008 — runner jobs + faux CLI : gate OFF = argv/env identiques ; gate ON =
// `--settings` + BOBY_HOOK_*, hooks reçus, cli_session_id/cost_usd dans le payload
// final, coût réel enregistré en delta (sans doubler count). Aucun vrai `claude`.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-runner-hooks-"));
const REPO_ROOT = join(TMP_DIR, "repo");
const WORKTREE_ROOT_RAW = join(TMP_DIR, "worktrees");
mkdirSync(WORKTREE_ROOT_RAW, { recursive: true });
chmodSync(WORKTREE_ROOT_RAW, 0o700);
const WORKTREE_ROOT = realpathSync(WORKTREE_ROOT_RAW);
const FAKE = join(TMP_DIR, "fake-claude.sh");
const RECORD = join(TMP_DIR, "record.json");
// Le runner filtre l'env de l'agent (safeAgentEnv) : le faux CLI reçoit ses consignes
// par son script d'enveloppe, réécrit avant chaque run.
function writeFakeClaude(opts: { sessionId: string; costUsd: string }): void {
  writeFileSync(
    FAKE,
    "#!/bin/sh\n" +
      `BOBY_FAKE_CLAUDE_RECORD=${JSON.stringify(RECORD)} BOBY_FAKE_SESSION_ID=${JSON.stringify(opts.sessionId)} ` +
      `BOBY_FAKE_COST_USD=${JSON.stringify(opts.costUsd)} ` +
      `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(resolve(import.meta.dirname, "../cli_hooks/test_helpers/fake_claude.cjs"))} "$@"\n`,
  );
  chmodSync(FAKE, 0o755);
}
writeFakeClaude({ sessionId: "sess-fake", costUsd: "0.0123" });
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.BOBY_DATA_ROOT = join(TMP_DIR, "data");
process.env.BOBY_REPO_ROOT = REPO_ROOT;
process.env.BOBY_WORKTREE_DIR = WORKTREE_ROOT;
process.env.NODE_ENV = "test";

const { db, setSetting } = await import("../db.ts");
const { appendRunEvent, createJob, getJob, listJobEvents } = await import("./store.ts");
const { createJobWorktree, teardownJobWorktree } = await import("./worktree.ts");
const { runAgent, withCliHooks } = await import("./runner.ts");
type RunAgentOptions = import("./runner.ts").RunAgentOptions;
const { HookBridgeServer } = await import("../cli_hooks/server.ts");
const { _setCliHooksBridgeForTest } = await import("../cli_hooks/bridge.ts");
const { getCliHookRun } = await import("../cli_hooks/store.ts");
const { estimateCallCostUsd } = await import("../billing/budget.ts");
type ServerEvent = import("../protocol.ts").ServerEvent;

const emitted: ServerEvent[] = [];
const bridge = new HookBridgeServer({
  emit: (e) => { emitted.push(e); },
  runsRoot: join(TMP_DIR, "runs"),
  policy: { isHalted: () => false, dailyCostUsd: () => 0, dailyBudgetUsd: () => 0 },
});

before(async () => {
  spawnSync("mkdir", ["-p", REPO_ROOT]);
  spawnSync("git", ["init", "-b", "main", REPO_ROOT]);
  spawnSync("git", ["-C", REPO_ROOT, "config", "user.email", "test@boby.local"]);
  spawnSync("git", ["-C", REPO_ROOT, "config", "user.name", "boby-test"]);
  spawnSync("git", ["-C", REPO_ROOT, "config", "core.ignoreCase", "false"]);
  spawnSync("git", ["-C", REPO_ROOT, "config", "core.fileMode", "true"]);
  writeFileSync(join(REPO_ROOT, "README.md"), "# test repo\n");
  spawnSync("git", ["-C", REPO_ROOT, "add", "README.md"]);
  spawnSync("git", ["-C", REPO_ROOT, "commit", "-m", "init"]);
  await bridge.start(join(TMP_DIR, "b.sock"));
  _setCliHooksBridgeForTest(bridge);
});

after(async () => {
  _setCliHooksBridgeForTest(null);
  await bridge.stop();
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

function setupReadyJob(tag: string): string {
  const { job } = createJob({ tag });
  for (const s of ["PARSED", "PREFLIGHT_ESTIMATED", "PLAN_READY", "AWAITING_APPROVAL", "ROUTED", "WORKTREE_READY"] as const) {
    appendRunEvent(job.id, s);
  }
  createJobWorktree(job.id);
  return job.id;
}

const BASE_ARGS = ["--print", "--dangerously-skip-permissions"];
function claudeOpts(): RunAgentOptions {
  return { command: FAKE, args: BASE_ARGS, env: { HOME: process.env.HOME ?? "/tmp" }, timeoutMs: 20_000, cliHooks: { agent: "claude" } };
}
function dailyClaudePipeline(): { c: number; u: number } {
  return db.prepare("SELECT COALESCE(SUM(count),0) AS c, COALESCE(SUM(estimated_usd),0) AS u FROM daily_agent_calls WHERE agent='claude' AND kind='pipeline'").get() as { c: number; u: number };
}

test("withCliHooks : hôte = args/env du pont + sortie JSON ; cage = variante cage + montages, sans toucher au reste", () => {
  const handle = bridge.registerRun({ runId: "wch", kind: "job", enforce: false });
  const host = withCliHooks({ command: "claude", args: ["--print"], env: { HOME: "/h" } }, handle);
  // `--output-format json` : sans lui `--print` rend du texte et le pont ne verrait jamais le `result`
  // (session_id, coût réel) — revue Codex PR #196 (P2).
  assert.deepEqual(host.args, ["--print", "--settings", handle.host.settingsPath, "--output-format", "json"]);
  assert.deepEqual(host.env, { HOME: "/h", ...handle.host.env });
  assert.equal(host.sandbox, undefined);
  const cage = withCliHooks({ command: "bash", args: ["-c", "x", "bash"], sandbox: { profile: "saas-test" } }, handle);
  assert.deepEqual(cage.args, ["-c", "x", "bash", "--settings", "/run/boby/shim/settings.cage.json", "--output-format", "json"]);
  assert.equal(cage.env?.BOBY_HOOK_SOCK, "/run/boby/hooks.sock");
  assert.deepEqual(cage.sandbox, { profile: "saas-test", hookBridge: handle.cage.mount });
  handle.finish(0);
});

test("gate OFF : argv/env identiques, aucun run pont, payload final sans cli_session_id", async () => {
  setSetting("cli_hooks.enabled", "false");
  const jobId = setupReadyJob("hooks-off");
  rmSync(RECORD, { force: true });
  const res = await runAgent(jobId, claudeOpts());
  assert.equal(res.exitCode, 0);
  const rec = JSON.parse(readFileSync(RECORD, "utf8")) as { argv: string[]; hookEnv: Record<string, string> };
  assert.deepEqual(rec.argv, BASE_ARGS);
  assert.deepEqual(rec.hookEnv, {});
  assert.equal(getCliHookRun(jobId), null);
  const last = listJobEvents(jobId).at(-1);
  assert.ok(last);
  assert.equal("cli_session_id" in (last.payload as Record<string, unknown>), false);
  teardownJobWorktree(jobId);
});

test("gate ON : --settings + --output-format json + BOBY_HOOK_* (run = <jobId>-<tentative>), hooks reçus, cli_session_id/cost_usd persistés, coût réel en delta, stdout_tail = texte final", async () => {
  setSetting("cli_hooks.enabled", "true");
  writeFakeClaude({ sessionId: "sess-job-7", costUsd: "0.09" });
  const jobId = setupReadyJob("hooks-on");
  rmSync(RECORD, { force: true });
  emitted.length = 0;
  const before = dailyClaudePipeline();
  const res = await runAgent(jobId, claudeOpts());
  assert.equal(res.exitCode, 0);
  const rec = JSON.parse(readFileSync(RECORD, "utf8")) as { argv: string[]; hookEnv: Record<string, string>; hookResults: Array<{ event: string; status: number; stdout: string }> };
  assert.deepEqual(rec.argv.slice(0, 2), BASE_ARGS);
  assert.equal(rec.argv[2], "--settings");
  // Revue Codex PR #196 (P2) : `--print` seul rend du texte ; le pont a besoin du `result` JSON.
  assert.deepEqual(rec.argv.slice(-2), ["--output-format", "json"]);
  // Revue Codex PR #196 (P1) : un run id PAR TENTATIVE (le pipeline rejoue un job avec le même jobId).
  const runId = rec.hookEnv.BOBY_HOOK_RUN;
  assert.match(runId, new RegExp(`^${jobId}-[0-9a-f]{8}$`));
  assert.equal(rec.hookEnv.BOBY_HOOK_SOCK, join(TMP_DIR, "b.sock"));
  assert.equal(typeof rec.hookEnv.BOBY_HOOK_TOKEN, "string");
  assert.deepEqual(rec.hookResults.map((h) => [h.event, h.status]), [["SessionStart", 0], ["PreToolUse", 0], ["Stop", 0]]);
  assert.deepEqual(emitted.filter((e) => e.type === "cli.state").map((e) => (e as { state: string }).state), ["started", "working", "stopped", "ended"]);
  assert.deepEqual([...new Set(emitted.filter((e) => e.type.startsWith("cli.")).map((e) => (e as { agent?: string }).agent))], ["claude"], "Bureau v3 : chaque cli.* dit quelle IA agit");
  assert.equal(getCliHookRun(jobId), null, "plus de ligne nommée par le seul jobId");
  const row = getCliHookRun(runId);
  assert.equal(row?.kind, "job");
  assert.equal(row?.session_id, "sess-job-7");
  assert.equal(row?.cost_usd, 0.09);
  assert.equal(row?.state, "ended");
  const events = listJobEvents(jobId);
  const running = events.find((e) => e.toState === "RUNNING");
  assert.equal((running?.payload as Record<string, unknown>).cli_run_id, runId, "lien explicite job → run pont dès RUNNING");
  const last = events.at(-1);
  assert.ok(last);
  const payload = last.payload as Record<string, unknown>;
  assert.equal(payload.cli_run_id, runId);
  assert.equal(payload.cli_session_id, "sess-job-7");
  assert.equal(payload.cost_usd, 0.09);
  // Le texte final (champ `result`) est désempaqueté : stdout_tail reste le résumé lisible, pas l'objet JSON.
  assert.equal(payload.stdout_tail, "ok");
  assert.equal(res.stdout, "ok");
  assert.equal(getJob(jobId)?.currentState, "RETRY_WAIT", "le faux agent ne produit pas de patch");
  // Le runner avait pré-compté l'estimation forfaitaire : count +1 (une fois) et coût = réel, pas estimation + réel.
  const after1 = dailyClaudePipeline();
  assert.equal(after1.c - before.c, 1);
  assert.ok(Math.abs((after1.u - before.u) - 0.09) < 1e-9, `delta ${after1.u - before.u}`);
  assert.equal(estimateCallCostUsd("claude", "pipeline"), 0.05);

  // Rejeu après RETRY_WAIT (même jobId, patron pipeline.ts advanceRetryWait) : la seconde
  // tentative est instrumentée elle aussi, sous un run id distinct ; la première ligne subsiste.
  appendRunEvent(jobId, "ROUTED", { retry_after_backoff: true });
  appendRunEvent(jobId, "WORKTREE_READY");
  rmSync(RECORD, { force: true });
  writeFakeClaude({ sessionId: "sess-job-8", costUsd: "0.02" });
  const res2 = await runAgent(jobId, claudeOpts());
  assert.equal(res2.exitCode, 0);
  const rec2 = JSON.parse(readFileSync(RECORD, "utf8")) as { argv: string[]; hookEnv: Record<string, string> };
  assert.ok(rec2.argv.includes("--settings"), "seconde tentative instrumentée (argv)");
  const runId2 = rec2.hookEnv.BOBY_HOOK_RUN;
  assert.match(runId2, new RegExp(`^${jobId}-[0-9a-f]{8}$`));
  assert.notEqual(runId2, runId);
  assert.equal(getCliHookRun(runId2)?.session_id, "sess-job-8");
  assert.equal(getCliHookRun(runId)?.session_id, "sess-job-7", "historique de la première tentative conservé");
  assert.equal((listJobEvents(jobId).at(-1)?.payload as Record<string, unknown>).cli_run_id, runId2);
  teardownJobWorktree(jobId);
  setSetting("cli_hooks.enabled", "false");
});

test("gate ON mais agent non instrumentable (stub, pas de cliHooks) : rien n'est ajouté", async () => {
  setSetting("cli_hooks.enabled", "true");
  const jobId = setupReadyJob("hooks-stub");
  const res = await runAgent(jobId, { command: "sh", args: ["-c", "env | grep -c BOBY_HOOK_ || true"], timeoutMs: 10_000 });
  assert.equal(res.exitCode, 0);
  assert.equal(res.stdout.trim(), "0");
  assert.equal(getCliHookRun(jobId), null);
  teardownJobWorktree(jobId);
  setSetting("cli_hooks.enabled", "false");
});

test("plafond budgétaire : l'annulation d'un job codex garde agent=codex (le pont ne réécrit pas l'attribution)", async () => {
  const jobId = setupReadyJob("budget-codex");
  process.env.BOBY_DAILY_BUDGET_USD = "0.0000001";
  try {
    await assert.rejects(runAgent(jobId, { command: join(TMP_DIR, "fake-codex"), args: [], env: {}, timeoutMs: 1_000 }));
  } finally {
    delete process.env.BOBY_DAILY_BUDGET_USD;
  }
  const cancelled = listJobEvents(jobId).find((e) => e.toState === "CANCELLED");
  assert.equal((cancelled?.payload as Record<string, unknown>).agent, "codex");
});
