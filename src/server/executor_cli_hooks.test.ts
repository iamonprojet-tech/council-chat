// Spec 008 — executor hôte + faux CLI : gate OFF = argv/env identiques ; gate ON =
// `--settings` + BOBY_HOOK_*, SessionStart reçu par le pont via le shim, session_id
// persisté depuis `result`, coût réel compté. Aucun vrai `claude` lancé.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";

// Chemin canonique : sous macOS, /var/folders est un lien vers /private/var et la racine des cages exige le chemin réel.
const TMP = realpathSync(mkdtempSync(join(tmpdir(), "boby-exec-hooks-")));
const PROJECT = join(TMP, "project");
mkdirSync(PROJECT, { mode: 0o700 });
const FAKE = join(TMP, "fake-claude.sh");
const RECORD = join(TMP, "record.json");
// L'executor filtre l'env du CLI (safeEnv) : le faux CLI reçoit ses consignes par
// son script d'enveloppe, réécrit avant chaque run, jamais par l'env du serveur.
function writeFakeClaude(opts: { sessionId: string; costUsd: string }): void {
  writeFileSync(
    FAKE,
    "#!/bin/sh\n" +
      `BOBY_FAKE_CLAUDE_RECORD=${JSON.stringify(RECORD)} BOBY_FAKE_SESSION_ID=${JSON.stringify(opts.sessionId)} ` +
      `BOBY_FAKE_COST_USD=${JSON.stringify(opts.costUsd)} ` +
      `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(resolve(import.meta.dirname, "cli_hooks/test_helpers/fake_claude.cjs"))} "$@"\n`,
  );
  chmodSync(FAKE, 0o755);
}
writeFakeClaude({ sessionId: "sess-fake", costUsd: "0.0123" });
// Faux `codex` (exécutant) pour le scénario de contre-revue par claude : lit le prompt, dit ok.
const FAKE_CODEX = join(TMP, "fake-codex.sh");
writeFileSync(FAKE_CODEX, "#!/bin/sh\ncat > /dev/null\necho \"codex ok\"\nexit 0\n");
chmodSync(FAKE_CODEX, 0o755);

process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_DATA_ROOT = join(TMP, "data");
process.env.NODE_ENV = "test";
process.env.CLAUDE_CLI = FAKE;
process.env.CODEX_CLI = FAKE_CODEX;
delete process.env.BOBY_ALLOWED_ROOTS_CONFINEMENT;

const { db, createConversation, insertWorkOrder, decideWorkOrder, setSetting, getRun } = await import("./db.ts");
const { addAllowedRoot, awaitActiveRunsDrain, setAutoVerify, startExecution } = await import("./executor.ts");
const { HookBridgeServer } = await import("./cli_hooks/server.ts");
const { _setCliHooksBridgeForTest } = await import("./cli_hooks/bridge.ts");
const { getCliHookRun, getExecutorRunCliSessionId, listCliHookEvents } = await import("./cli_hooks/store.ts");
type ServerEvent = import("./protocol.ts").ServerEvent;

const emitted: ServerEvent[] = [];
const bridge = new HookBridgeServer({
  emit: (e) => { emitted.push(e); },
  runsRoot: join(TMP, "runs"),
  policy: { isHalted: () => false, dailyCostUsd: () => 0, dailyBudgetUsd: () => 0 },
});

before(async () => {
  await bridge.start(join(TMP, "b.sock"));
  _setCliHooksBridgeForTest(bridge);
  setAutoVerify(false);
  addAllowedRoot(PROJECT);
});

after(async () => {
  _setCliHooksBridgeForTest(null);
  await bridge.stop();
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
});

async function runApprovedWorkOrder(executor: "claude-code" | "codex" = "claude-code"): Promise<string> {
  const conv = createConversation("hooks", "direct");
  const wo = insertWorkOrder(conv.id, {
    project_name: "fixture", project_path: PROJECT, goal: "dire ok", executor,
    tasks: ["répondre"], constraints: [], files_to_create: [], files_to_modify: [],
    acceptance_criteria: ["ok"], risk_level: "low", requires_human_approval: true, isolation: "host",
  });
  assert.ok(decideWorkOrder(wo.id, "approved"));
  emitted.length = 0;
  rmSync(RECORD, { force: true });
  const started = await startExecution(wo.id, (e) => { emitted.push(e); });
  assert.equal(started.ok, true, started.error);
  assert.ok(started.run);
  await awaitActiveRunsDrain();
  for (let i = 0; i < 200; i += 1) {
    const done = emitted.some((e) => e.type === "executor.status" && (e.status === "done" || e.status === "error"));
    if (done) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  return started.run.id;
}

const BASE_ARGS = ["-p", "--permission-mode", "acceptEdits", "--output-format", "stream-json", "--verbose"];

test("gate OFF : argv et env du CLI strictement identiques (ni --settings ni BOBY_HOOK_*), aucun run enregistré", async () => {
  setSetting("cli_hooks.enabled", "false");
  const runId = await runApprovedWorkOrder();
  const rec = JSON.parse(readFileSync(RECORD, "utf8")) as { argv: string[]; hookEnv: Record<string, string> };
  assert.deepEqual(rec.argv, BASE_ARGS);
  assert.deepEqual(rec.hookEnv, {});
  assert.equal(getRun(runId)?.status, "done");
  assert.equal(getCliHookRun(runId), null);
  assert.equal(getExecutorRunCliSessionId(runId), null);
  assert.equal(emitted.some((e) => e.type === "cli.state" || e.type === "cli.hook"), false);
});

test("gate ON : --settings + BOBY_HOOK_* présents, SessionStart/PreToolUse/Stop reçus, session_id persisté, coût réel compté", async () => {
  setSetting("cli_hooks.enabled", "true");
  setSetting("cli_hooks.enforce", "false");
  writeFakeClaude({ sessionId: "sess-exec-42", costUsd: "0.0456" });
  const before = db.prepare("SELECT COALESCE(SUM(count),0) AS c, COALESCE(SUM(estimated_usd),0) AS u FROM daily_agent_calls WHERE agent='claude' AND kind='pipeline'").get() as { c: number; u: number };
  const runId = await runApprovedWorkOrder();
  const rec = JSON.parse(readFileSync(RECORD, "utf8")) as { argv: string[]; hookEnv: Record<string, string>; hookResults: Array<{ event: string; status: number; stdout: string }> };
  assert.deepEqual(rec.argv.slice(0, BASE_ARGS.length), BASE_ARGS);
  assert.equal(rec.argv[BASE_ARGS.length], "--settings");
  assert.match(rec.argv[BASE_ARGS.length + 1], /\/runs\/.+\/settings\.json$/);
  assert.deepEqual(Object.keys(rec.hookEnv).sort(), ["BOBY_HOOK_RUN", "BOBY_HOOK_SOCK", "BOBY_HOOK_TOKEN"]);
  assert.equal(rec.hookEnv.BOBY_HOOK_RUN, runId);
  assert.equal(rec.hookEnv.BOBY_HOOK_SOCK, join(TMP, "b.sock"));
  // Les trois hooks ont tourné avec exit 0 et reçu `{}` du pont (observabilité).
  assert.deepEqual(rec.hookResults.map((h) => [h.event, h.status, h.stdout]), [
    ["SessionStart", 0, "{}\n"], ["PreToolUse", 0, "{}\n"], ["Stop", 0, "{}\n"],
  ]);
  assert.equal(getRun(runId)?.status, "done");
  const states = emitted.filter((e) => e.type === "cli.state").map((e) => (e as { state: string }).state);
  assert.deepEqual(states, ["started", "working", "stopped", "ended"]);
  const hooks = emitted.filter((e) => e.type === "cli.hook") as Array<Extract<ServerEvent, { type: "cli.hook" }>>;
  assert.deepEqual(hooks.map((h) => h.event), ["SessionStart", "PreToolUse", "Stop"]);
  assert.equal(hooks[1].toolName, "Write");
  assert.equal(hooks[1].decision, "allow");
  assert.equal(hooks.every((h) => h.runId === runId && h.kind === "executor"), true);
  assert.deepEqual([...new Set(emitted.filter((e) => e.type.startsWith("cli.")).map((e) => (e as { agent?: string }).agent))], ["claude"], "Bureau v3 : chaque cli.* dit quelle IA agit");
  // Objet court (D5) sur le PreToolUse, WebSocket seulement : aucun champ dédié en base.
  assert.equal(hooks[1].object, "x");
  assert.equal(hooks.filter((h) => h.object !== undefined).length, 1);
  assert.equal(listCliHookEvents(runId).some((ev) => Object.hasOwn(ev, "object") || JSON.stringify(ev.payload ?? {}).includes("\"object\"")), false);
  assert.equal(getExecutorRunCliSessionId(runId), "sess-exec-42");
  const row = getCliHookRun(runId);
  assert.equal(row?.session_id, "sess-exec-42");
  assert.equal(row?.cost_usd, 0.0456);
  assert.equal(row?.state, "ended");
  assert.equal(row?.exit_code, 0);
  assert.equal(listCliHookEvents(runId).length, 3);
  const after1 = db.prepare("SELECT COALESCE(SUM(count),0) AS c, COALESCE(SUM(estimated_usd),0) AS u FROM daily_agent_calls WHERE agent='claude' AND kind='pipeline'").get() as { c: number; u: number };
  assert.equal(after1.c - before.c, 1, "coût réel compté une fois (l'executor n'avait rien pré-compté)");
  assert.ok(Math.abs((after1.u - before.u) - 0.0456) < 1e-9);
  const ctx = emitted.filter((e) => e.type === "cli.context").at(-1) as Extract<ServerEvent, { type: "cli.context" }> | undefined;
  assert.equal(ctx?.costUsd, 0.0456);
  // Le dossier run (shim, settings) est supprimé à la fin.
  assert.throws(() => readFileSync(rec.argv[BASE_ARGS.length + 1]));
});

test("gate ON + enforce : un PreToolUse Write sur un run executor reste autorisé ; les refus ne valent que pour la policy", async () => {
  setSetting("cli_hooks.enabled", "true");
  setSetting("cli_hooks.enforce", "true");
  const runId = await runApprovedWorkOrder();
  const rec = JSON.parse(readFileSync(RECORD, "utf8")) as { argv: string[]; hookResults: Array<{ event: string; stdout: string }> };
  assert.match(rec.argv.join(" "), /--settings/);
  const settings = rec.argv[rec.argv.indexOf("--settings") + 1];
  assert.match(settings, /settings\.json$/);
  assert.deepEqual(rec.hookResults.map((h) => h.stdout), ["{}\n", "{}\n", "{}\n"]);
  assert.equal(getCliHookRun(runId)?.enforce, true);
  assert.equal(getCliHookRun(runId)?.denied_count, 0);
  setSetting("cli_hooks.enforce", "false");
  setSetting("cli_hooks.enabled", "false");
});

test("contre-revue hôte par claude (exécutant codex) : run `<id>-review` kind reviewer, Write refusé en enforce, clos", async () => {
  setSetting("cli_hooks.enabled", "true");
  setSetting("cli_hooks.enforce", "true");
  setAutoVerify(true);
  writeFakeClaude({ sessionId: "sess-review-1", costUsd: "0.002" });
  let runId: string;
  try {
    runId = await runApprovedWorkOrder("codex");
  } finally {
    setAutoVerify(false);
  }
  // Un codex factice a « exécuté » ; le vérificateur claude a été instrumenté comme reviewer.
  const rec = JSON.parse(readFileSync(RECORD, "utf8")) as { argv: string[]; hookEnv: Record<string, string>; hookResults: Array<{ event: string; stdout: string }> };
  assert.deepEqual(rec.argv.slice(0, 3), ["-p", "--output-format", "json"]);
  assert.equal(rec.argv[3], "--settings");
  assert.equal(rec.hookEnv.BOBY_HOOK_RUN, `${runId}-review`);
  const pre = rec.hookResults.find((h) => h.event === "PreToolUse");
  assert.ok(pre);
  assert.match(pre.stdout, /"permissionDecision":"deny"/);
  assert.match(pre.stdout, /lecture seule \(reviewer\)/);
  const review = getCliHookRun(`${runId}-review`);
  assert.equal(review?.kind, "reviewer");
  assert.deepEqual([...new Set(emitted.filter((e) => e.type.startsWith("cli.")).map((e) => (e as { agent?: string }).agent))], ["claude"], "Bureau v3 : chaque cli.* dit quelle IA agit");
  assert.equal(review?.enforce, true);
  assert.equal(review?.denied_count, 1);
  assert.equal(review?.state, "ended");
  assert.equal(review?.session_id, "sess-review-1");
  assert.equal(getCliHookRun(runId), null, "l'exécutant codex n'est pas instrumenté (phase 2)");
  assert.equal(getRun(runId)?.status, "done");
  setSetting("cli_hooks.enforce", "false");
  setSetting("cli_hooks.enabled", "false");
});

test("contre-revue en cage par claude (exécutant codex) : les événements du run `<id>-review` portent agent=claude", async () => {
  const project = join(TMP, "cage-project");
  mkdirSync(project, { mode: 0o700 });
  const git = (...args: string[]): void => {
    assert.equal(spawnSync("git", args, { cwd: project, encoding: "utf8" }).status, 0);
  };
  git("init", "-q");
  git("-c", "user.name=F", "-c", "user.email=f@example.invalid", "commit", "-q", "--allow-empty", "-m", "base");
  addAllowedRoot(project);
  setSetting("cli_hooks.enabled", "true");
  setAutoVerify(true);
  const conv = createConversation("hooks cage", "direct");
  const wo = insertWorkOrder(conv.id, {
    project_name: "fixture", project_path: project, goal: "dire ok", executor: "codex",
    tasks: ["répondre"], constraints: [], files_to_create: [], files_to_modify: [],
    acceptance_criteria: ["ok"], risk_level: "low", requires_human_approval: true, isolation: "sandbox",
  });
  assert.ok(decideWorkOrder(wo.id, "approved"));
  emitted.length = 0;
  const done = { exitCode: 0, signal: null, error: null, timedOut: false, cancelled: false, transportUnknown: false, transportUnknownKind: null, stderr: "", invocation: "fixture" };
  // La cage simulée envoie au pont le SessionStart qu'enverrait le shim monté dans la cage.
  const runCage = async (options: { kind: string; worktreePath: string; hookBridge?: { env: Record<string, string> } }) => {
    if (options.kind === "agent") writeFileSync(join(options.worktreePath, "result.txt"), "ok\n");
    if (options.kind === "reviewer" && options.hookBridge) {
      const env = options.hookBridge.env;
      bridge.handleFrame(JSON.stringify({ v: 1, run_id: env.BOBY_HOOK_RUN, token: env.BOBY_HOOK_TOKEN, hook: { hook_event_name: "SessionStart", session_id: "s-cage" } }));
    }
    return { ...done, stdout: options.kind === "reviewer" ? "VERDICT: PASS\n" : "ok\n", workspaceChanged: options.kind === "agent" };
  };
  const preflightCage = async (executor: string) => ({ ok: true, probes: [{ ok: true, code: "ready", reason: "fixture", executor }] });
  let started;
  try {
    started = await startExecution(wo.id, (e) => { emitted.push(e); }, { preflightCage, runCage } as never);
    assert.equal(started.ok, true, started.error);
    await awaitActiveRunsDrain();
  } finally {
    setAutoVerify(false);
    setSetting("cli_hooks.enabled", "false");
  }
  const review = emitted.filter((e) => e.type.startsWith("cli.")) as Array<{ runId: string; agent?: string }>;
  assert.ok(review.length > 0, "le relecteur en cage a été instrumenté");
  assert.equal(review.every((e) => e.runId === `${started.run?.id}-review` && e.agent === "claude"), true);
});
