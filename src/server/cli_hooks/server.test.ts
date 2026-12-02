// Spec 008 — HookBridgeServer : jeton, bornes, séquence, redaction, états, budget, cycle de vie.
import { randomBytes } from "node:crypto";
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-hb-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_DATA_ROOT = join(TMP, "data");

const { db } = await import("../db.ts");
const { HookBridgeServer, MAX_EVENTS_PER_RUN, CAGE_SOCKET_PATH, CAGE_SHIM_DIR, gcOrphanRunDirs } = await import("./server.ts");
const { getCliHookRun, listCliHookEvents, getExecutorRunCliSessionId } = await import("./store.ts");
const { createConversation, insertWorkOrder, decideWorkOrder, consumeAndCreateRun } = await import("../db.ts");
type ServerEvent = import("../protocol.ts").ServerEvent;
type PolicyDeps = import("./policy.ts").PolicyDeps;

const SOCK = join(TMP, "b.sock");
const RUNS = join(TMP, "runs");
const emitted: ServerEvent[] = [];
const audits: Array<{ kind: string; payload: Record<string, unknown> }> = [];
const pushes: Array<{ tag: string }> = [];
const costs: Array<[string, string, number, boolean]> = [];
const costTimes: Array<string | undefined> = [];
const policy: PolicyDeps = {
  isHalted: () => false,
  dailyCostUsd: () => 0,
  dailyBudgetUsd: () => 0,
  detect: () => ({ level: "none", hits: [] }),
};
let tick = 0;
const bridge = new HookBridgeServer({
  emit: (e) => { emitted.push(e); },
  now: () => new Date(1_760_000_000_000 + (tick++) * 1000),
  policy,
  loopCap: () => 8,
  pushWaiting: (p) => { pushes.push({ tag: p.tag }); },
  audit: (kind, _actor, payload) => { audits.push({ kind, payload }); },
  recordCost: (agent, kind, usd, counted, at) => { costs.push([agent, kind, usd, counted]); costTimes.push(at); },
  runsRoot: RUNS,
  nodePath: "/usr/bin/node",
});

before(async () => { await bridge.start(SOCK); });
after(async () => {
  await bridge.stop();
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
});

function frame(runId: string, token: string, hook: Record<string, unknown>): string {
  return JSON.stringify({ v: 1, run_id: runId, token, hook });
}
/** Une trame REJETÉE reçoit une réponse distincte de `{}` (= allow) : le shim la convertit en deny (enforce, PreToolUse). */
function rejectedReason(response: string): string {
  const parsed = JSON.parse(response) as { boby_rejected?: unknown; reason?: unknown };
  assert.equal(parsed.boby_rejected, true, `réponse de rejet attendue, reçu ${response}`);
  assert.equal("hookSpecificOutput" in parsed, false);
  return String(parsed.reason);
}
function reset(): void { emitted.length = 0; audits.length = 0; pushes.length = 0; costs.length = 0; costTimes.length = 0; }
function ofType<T extends ServerEvent["type"]>(type: T): Array<Extract<ServerEvent, { type: T }>> {
  return emitted.filter((e) => e.type === type) as Array<Extract<ServerEvent, { type: T }>>;
}

test("registerRun : dossier run lisible par l'agent 65532 de la cage (0755, shim 0555, settings 0444) sous runs/ 0700, jeton haché en base, poignée complète", () => {
  const h = bridge.registerRun({ runId: "run-reg", kind: "executor", enforce: false });
  const dir = join(RUNS, "run-reg");
  // Cage RW : workspace-supervisor.sh lance l'agent en UID 65532 (setpriv), pas en root du userns.
  // Le dossier run est bind-monté tel quel : ses bits « autres » doivent permettre lecture +
  // traversée. Aucun secret dedans (le jeton ne voyage qu'en env) ; l'isolation hôte tient
  // par le parent runs/ qui reste 0700.
  assert.equal(statSync(RUNS).mode & 0o777, 0o700, "runs/ reste 0700 côté hôte");
  assert.equal(statSync(dir).mode & 0o777, 0o755);
  assert.equal(statSync(join(dir, "shim.cjs")).mode & 0o777, 0o555);
  assert.equal(statSync(join(dir, "settings.json")).mode & 0o777, 0o444);
  assert.equal(statSync(join(dir, "settings.cage.json")).mode & 0o777, 0o444);
  for (const f of ["shim.cjs", "settings.json", "settings.cage.json"]) {
    assert.equal(readFileSync(join(dir, f), "utf8").includes(h.host.env.BOBY_HOOK_TOKEN), false, `${f} ne contient pas le jeton`);
  }
  const host = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as { hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>> };
  assert.equal(host.hooks.SessionStart[0].hooks[0].command, `/usr/bin/node ${join(dir, "shim.cjs")}`);
  const cage = JSON.parse(readFileSync(join(dir, "settings.cage.json"), "utf8")) as { hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>> };
  assert.equal(cage.hooks.SessionStart[0].hooks[0].command, `node ${CAGE_SHIM_DIR}/shim.cjs`);
  assert.deepEqual(h.host.args, ["--settings", join(dir, "settings.json")]);
  assert.deepEqual(Object.keys(h.host.env).sort(), ["BOBY_HOOK_RUN", "BOBY_HOOK_SOCK", "BOBY_HOOK_TOKEN"]);
  assert.equal(h.host.env.BOBY_HOOK_SOCK, SOCK);
  assert.equal(h.host.env.BOBY_HOOK_RUN, "run-reg");
  assert.equal(h.host.env.BOBY_HOOK_TOKEN.length, 64);
  assert.deepEqual(h.cage.args, ["--settings", `${CAGE_SHIM_DIR}/settings.cage.json`]);
  assert.equal(h.cage.env.BOBY_HOOK_SOCK, CAGE_SOCKET_PATH);
  assert.equal(h.cage.env.BOBY_HOOK_TOKEN, h.host.env.BOBY_HOOK_TOKEN);
  assert.deepEqual(h.cage.mount, { socketPath: SOCK, shimDir: dir });
  const row = db.prepare("SELECT token_sha256 FROM cli_hook_runs WHERE run_id = 'run-reg'").get() as { token_sha256: string };
  assert.equal(row.token_sha256.length, 64);
  assert.notEqual(row.token_sha256, h.host.env.BOBY_HOOK_TOKEN);
  assert.throws(() => bridge.registerRun({ runId: "run-reg", kind: "executor", enforce: false }), /déjà enregistré/);
  assert.throws(() => bridge.registerRun({ runId: "bad id!", kind: "executor", enforce: false }), /runId invalide/);
  assert.throws(() => bridge.registerRun({ runId: "k", kind: "nope" as never, enforce: false }), /kind invalide/);
  assert.equal(bridge.isActive("run-reg"), true);
  h.finish(0);
  assert.equal(bridge.isActive("run-reg"), false);
  assert.equal(existsSync(dir), false, "dossier run supprimé à la fin");
});

test("trames : jeton faux, run inconnu, run terminé → ignorées, rejected_frames++, aucun WS, réponse de REJET (jamais {})", () => {
  reset();
  const before = bridge.rejectedFrames;
  const h = bridge.registerRun({ runId: "run-rej", kind: "job", enforce: true });
  assert.match(rejectedReason(bridge.handleFrame(frame("run-rej", "mauvais-jeton", { hook_event_name: "SessionStart" }))), /run ou jeton/);
  assert.match(rejectedReason(bridge.handleFrame(frame("run-inconnu", h.host.env.BOBY_HOOK_TOKEN, { hook_event_name: "SessionStart" }))), /run ou jeton/);
  assert.match(rejectedReason(bridge.handleFrame("pas du json")), /JSON invalide/);
  assert.match(rejectedReason(bridge.handleFrame(frame("run-rej", h.host.env.BOBY_HOOK_TOKEN, { hook_event_name: "Inconnu" }))), /hook_event_name/);
  h.finish(0);
  reset();
  assert.match(rejectedReason(bridge.handleFrame(frame("run-rej", h.host.env.BOBY_HOOK_TOKEN, { hook_event_name: "PreToolUse", tool_name: "Bash" }))), /run ou jeton/);
  assert.equal(bridge.rejectedFrames, before + 5);
  assert.deepEqual(ofType("cli.hook"), []);
  assert.equal(getCliHookRun("run-rej")?.event_count, 0);
});

test("enforce : un PreToolUse dont tool_input > 64 Kio ne reçoit pas {} (= allow) mais un REJET que le shim convertit en deny", () => {
  // Revue Codex PR #196 (P1) : avec `{}`, une grosse édition contournait le kill-switch,
  // la lecture seule (council/chat/reviewer) et le détecteur ASI01, même en enforce.
  reset();
  const before = bridge.rejectedFrames;
  const h = bridge.registerRun({ runId: "run-big", kind: "council", enforce: true });
  const tok = h.host.env.BOBY_HOOK_TOKEN;
  const small = JSON.parse(bridge.handleFrame(frame("run-big", tok, {
    hook_event_name: "PreToolUse", session_id: "s", tool_name: "Write", tool_input: { file_path: "a", content: "x" },
  }))) as { hookSpecificOutput: Record<string, string> };
  assert.equal(small.hookSpecificOutput.permissionDecision, "deny", "petit Write : policy lecture seule");
  const big = bridge.handleFrame(frame("run-big", tok, {
    hook_event_name: "PreToolUse", session_id: "s", tool_name: "Write", tool_input: { file_path: "a", content: "x".repeat(65_537) },
  }));
  assert.notEqual(big, "{}", "gros Write : jamais une autorisation implicite");
  assert.match(rejectedReason(big), /tool_input > 64 Kio/);
  assert.equal(bridge.rejectedFrames, before + 1);
  assert.equal(ofType("cli.hook").length, 1, "la trame rejetée n'entre pas dans la timeline");
  h.finish(0);
});

test("trames : seq strictement croissant, décision allow sur PreToolUse, états émis, push unique en attente", () => {
  reset();
  const h = bridge.registerRun({ runId: "run-seq", kind: "executor", enforce: false });
  const tok = h.host.env.BOBY_HOOK_TOKEN;
  const send = (hook: Record<string, unknown>) => bridge.handleFrame(frame("run-seq", tok, hook));
  assert.equal(send({ hook_event_name: "SessionStart", session_id: "sess-A" }), "{}");
  assert.equal(send({ hook_event_name: "UserPromptSubmit", session_id: "sess-A" }), "{}");
  assert.equal(send({ hook_event_name: "PreToolUse", session_id: "sess-A", tool_name: "Read", tool_use_id: "toolu_1", tool_input: { file_path: "a" } }), "{}");
  assert.equal(send({ hook_event_name: "PostToolUse", session_id: "sess-A", tool_name: "Read", tool_use_id: "toolu_1", tool_response: "ok" }), "{}");
  assert.equal(send({ hook_event_name: "Notification", session_id: "sess-A", notification_type: "permission_prompt" }), "{}");
  assert.equal(send({ hook_event_name: "Notification", session_id: "sess-A", notification_type: "permission_prompt" }), "{}");
  assert.equal(send({ hook_event_name: "Stop", session_id: "sess-A" }), "{}");
  assert.equal(send({ hook_event_name: "SessionEnd", session_id: "sess-A" }), "{}");
  const hooks = ofType("cli.hook");
  assert.deepEqual(hooks.map((e) => e.seq), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(hooks.map((e) => e.event), ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Notification", "Notification", "Stop", "SessionEnd"]);
  assert.equal(hooks[2].toolName, "Read");
  assert.equal(hooks[2].toolUseId, "toolu_1");
  assert.equal(hooks[2].decision, "allow");
  assert.equal(hooks[3].decision, undefined);
  assert.equal(hooks[2].kind, "executor");
  assert.ok(hooks.every((e, i) => i === 0 || e.ts > hooks[i - 1].ts), "horodatages injectés croissants");
  assert.deepEqual(ofType("cli.state").map((e) => e.state), ["started", "working", "waiting_permission", "stopped", "ended"]);
  assert.equal(ofType("cli.state")[0].sessionId, "sess-A");
  assert.equal(ofType("cli.state")[2].notificationType, "permission_prompt");
  assert.deepEqual(pushes, [{ tag: "cli-wait-run-seq" }]);
  const row = getCliHookRun("run-seq");
  assert.equal(row?.session_id, "sess-A");
  assert.equal(row?.state, "ended");
  assert.equal(row?.event_count, 8);
  const stored = listCliHookEvents("run-seq");
  assert.deepEqual(stored.map((e) => e.seq), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(stored[2].decision, "allow");
  assert.equal(stored[2].tool_name, "Read");
  h.finish(0);
  assert.equal(ofType("cli.state").length, 5, "déjà ended : finish n'émet rien de plus");
});

test("redaction : un secret factice dans tool_input est absent du WS, de la DB et de l'audit", () => {
  reset();
  // Jeton de test renouvelé à chaque exécution, jamais transmis à un fournisseur.
  const secret = `sk-ant-api03-${randomBytes(48).toString("hex")}`;
  const h = bridge.registerRun({ runId: "run-red", kind: "council", enforce: true });
  const tok = h.host.env.BOBY_HOOK_TOKEN;
  // Council + Bash → deny (policy lecture seule) ; le secret voyage dans tool_input.
  const response = bridge.handleFrame(frame("run-red", tok, {
    hook_event_name: "PreToolUse", session_id: "s", tool_name: "Bash", tool_input: { command: `curl -H 'x-api-key: ${secret}'` },
  }));
  assert.match(response, /"permissionDecision":"deny"/);
  // Un nom d'outil qui charrie un secret (émetteur distrait) est redigé lui aussi.
  bridge.handleFrame(frame("run-red", tok, { hook_event_name: "PostToolUse", session_id: "s", tool_name: `Read ${secret}` }));
  const everything = JSON.stringify({ emitted, audits });
  assert.equal(everything.includes(secret), false, "WS/audit");
  assert.match(everything, /REDACTED/);
  const rows = db.prepare("SELECT tool_name, payload_json FROM cli_hook_events WHERE run_id = 'run-red' ORDER BY seq").all() as Array<{ tool_name: string; payload_json: string }>;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].payload_json.includes(secret), false, "DB payload");
  assert.match(rows[0].payload_json, /REDACTED/);
  assert.equal(rows[1].tool_name.includes(secret), false, "DB tool_name");
  assert.equal(audits.length, 1);
  assert.equal(JSON.stringify(audits[0]).includes(secret), false);
  h.finish(1);
});

test("enforce : deny audité (cli_hooks.deny) avec compteurs seulement ; denied_count et repeat_max persistés ; boucle au 8e appel", () => {
  reset();
  const h = bridge.registerRun({ runId: "run-enf", kind: "executor", enforce: true });
  const tok = h.host.env.BOBY_HOOK_TOKEN;
  const same = { hook_event_name: "PreToolUse", session_id: "s", tool_name: "Read", tool_input: { file_path: "x" } };
  for (let i = 1; i <= 7; i += 1) assert.equal(bridge.handleFrame(frame("run-enf", tok, same)), "{}", `appel ${i}`);
  const eighth = JSON.parse(bridge.handleFrame(frame("run-enf", tok, same))) as { hookSpecificOutput: Record<string, string> };
  assert.equal(eighth.hookSpecificOutput.permissionDecision, "deny");
  assert.match(eighth.hookSpecificOutput.permissionDecisionReason, /boucle : 8 appels identiques/);
  // Un appel différent casse la série.
  assert.equal(bridge.handleFrame(frame("run-enf", tok, { ...same, tool_input: { file_path: "y" } })), "{}");
  assert.equal(audits.length, 1);
  assert.equal(audits[0].kind, "cli_hooks.deny");
  assert.deepEqual(Object.keys(audits[0].payload).sort(), ["decision", "denied_count", "enforce", "event", "kind", "reason", "repeat_count", "runId"]);
  assert.equal(audits[0].payload.repeat_count, 8);
  assert.equal(audits[0].payload.denied_count, 1);
  const row = getCliHookRun("run-enf");
  assert.equal(row?.denied_count, 1);
  assert.equal(row?.repeat_max, 8);
  const denied = ofType("cli.hook").filter((e) => e.decision === "deny");
  assert.equal(denied.length, 1);
  assert.match(denied[0].reason ?? "", /boucle/);
  h.finish(0);
});

test("enforce : halt → continue:false à toute frontière (audit halt_stop) ; budget → budget_stop", () => {
  reset();
  const h = bridge.registerRun({ runId: "run-halt", kind: "job", enforce: true });
  const tok = h.host.env.BOBY_HOOK_TOKEN;
  policy.isHalted = () => true;
  try {
    const stop = JSON.parse(bridge.handleFrame(frame("run-halt", tok, { hook_event_name: "UserPromptSubmit", session_id: "s" }))) as Record<string, unknown>;
    assert.equal(stop.continue, false);
    assert.equal(audits.at(-1)?.kind, "cli_hooks.halt_stop");
    // Observabilité : la même trame sur un run NON enforce passe en {}.
    const obs = bridge.registerRun({ runId: "run-obs", kind: "job", enforce: false });
    assert.equal(bridge.handleFrame(frame("run-obs", obs.host.env.BOBY_HOOK_TOKEN, { hook_event_name: "UserPromptSubmit" })), "{}");
    obs.finish(0);
  } finally {
    policy.isHalted = () => false;
  }
  policy.dailyBudgetUsd = () => 5;
  policy.dailyCostUsd = () => 5;
  try {
    const stop = JSON.parse(bridge.handleFrame(frame("run-halt", tok, { hook_event_name: "PreToolUse", tool_name: "Read" }))) as Record<string, unknown>;
    assert.equal(stop.continue, false);
    assert.equal((stop.hookSpecificOutput as Record<string, string>).permissionDecision, "deny");
    assert.equal(audits.at(-1)?.kind, "cli_hooks.budget_stop");
  } finally {
    policy.dailyBudgetUsd = () => 0;
    policy.dailyCostUsd = () => 0;
  }
  h.finish(null);
});

test("Status : jauge émise (cli.context), aucune ligne de timeline ; result : session_id, coût réel, budget delta, executor_runs", () => {
  reset();
  const conv = createConversation("hooks", "direct");
  const wo = insertWorkOrder(conv.id, {
    project_name: "p", project_path: "/tmp/p", goal: "g", executor: "claude-code", tasks: [], constraints: [],
    files_to_create: [], files_to_modify: [], acceptance_criteria: [], risk_level: "low", requires_human_approval: true,
  });
  assert.ok(decideWorkOrder(wo.id, "approved"));
  const run = consumeAndCreateRun(wo.id, "claude-code", "/tmp/p");
  assert.ok(run);
  const h = bridge.registerRun({ runId: run.id, kind: "executor", enforce: false, billing: { agent: "claude", kind: "pipeline", estimatedUsd: 0.05 } });
  const tok = h.host.env.BOBY_HOOK_TOKEN;
  assert.equal(bridge.handleFrame(frame(run.id, tok, {
    hook_event_name: "Status", session_id: "sess-ctx",
    cost: { total_cost_usd: 0.2 },
    context_window: { context_window_size: 200_000, used_percentage: 30, current_usage: { input_tokens: 60_000 } },
  })), "{}");
  assert.deepEqual(ofType("cli.context"), [{ type: "cli.context", runId: run.id, usedTokens: 60_000, windowSize: 200_000, usedPct: 30, costUsd: 0.2 }]);
  assert.deepEqual(ofType("cli.hook"), []);
  assert.equal(getCliHookRun(run.id)?.context_used, 60_000);
  assert.equal(getCliHookRun(run.id)?.event_count, 0);
  // Payload statusLine invalide : ignoré, pas de WS.
  assert.equal(bridge.handleFrame(frame(run.id, tok, { hook_event_name: "Status", context_window: { context_window_size: 0 } })), "{}");
  assert.equal(ofType("cli.context").length, 1);

  h.observeOutput([
    '{"type":"assistant","message":{"content":[]}}',
    "ligne texte",
    JSON.stringify({ type: "result", session_id: "sess-final", total_cost_usd: 0.12, is_error: false, usage: { input_tokens: 1000, output_tokens: 50 } }),
    "",
  ].join("\n"));
  assert.deepEqual(costs, [["claude", "pipeline", 0.07, true]]);
  assert.deepEqual(costTimes, [getCliHookRun(run.id)?.started_at], "la correction porte l'heure de son estimation");
  const row = getCliHookRun(run.id);
  assert.equal(row?.session_id, "sess-final");
  assert.equal(row?.cost_usd, 0.12);
  assert.equal(row?.tokens_in, 1000);
  assert.equal(row?.tokens_out, 50);
  assert.equal(getExecutorRunCliSessionId(run.id), "sess-final");
  assert.equal(ofType("cli.context").at(-1)?.costUsd, 0.12);
  // Un second `result` ne refacture pas ; une statusLine tardive n'écrase pas le coût facturé.
  h.observeOutputLine(JSON.stringify({ type: "result", total_cost_usd: 0.99 }));
  assert.equal(costs.length, 1);
  bridge.handleFrame(frame(run.id, tok, { hook_event_name: "Status", cost: { total_cost_usd: 0.3 }, context_window: { context_window_size: 200_000, used_percentage: 40 } }));
  assert.equal(h.snapshot().costUsd, 0.99);
  assert.deepEqual(h.snapshot(), { runId: run.id, kind: "executor", state: "registered", sessionId: "sess-final", costUsd: 0.99, deniedCount: 0 });
  h.finish(0);
  assert.equal(h.snapshot().state, "ended");
  assert.equal(getCliHookRun(run.id)?.exit_code, 0);
  assert.equal(bridge.snapshot("jamais-vu").sessionId, null);
});

test("result sans trame Status : la jauge se rabat sur result.usage (jetons, fenêtre inconnue = 0)", () => {
  reset();
  const h = bridge.registerRun({ runId: "run-fallback", kind: "chat", enforce: false });
  h.observeOutputLine(JSON.stringify({
    type: "result", session_id: "s", total_cost_usd: 0.01,
    usage: { input_tokens: 2, cache_creation_input_tokens: 26_467, cache_read_input_tokens: 10_584, output_tokens: 57 },
  }));
  assert.deepEqual(ofType("cli.context"), [{ type: "cli.context", runId: "run-fallback", usedTokens: 37_053, windowSize: 0, usedPct: 0, costUsd: 0.01 }]);
  assert.equal(getCliHookRun("run-fallback")?.context_used, 37_053);
  assert.equal(getCliHookRun("run-fallback")?.context_size, null);
  h.finish(0);
  // Une trame Status antérieure reste prioritaire : le result ne l'écrase pas.
  const h2 = bridge.registerRun({ runId: "run-fallback-2", kind: "chat", enforce: false });
  bridge.handleFrame(frame("run-fallback-2", h2.host.env.BOBY_HOOK_TOKEN, {
    hook_event_name: "Status", context_window: { context_window_size: 200_000, used_percentage: 10 },
  }));
  h2.observeOutputLine(JSON.stringify({ type: "result", usage: { input_tokens: 999_999 } }));
  assert.equal(ofType("cli.context").at(-1)?.windowSize, 200_000);
  assert.equal(ofType("cli.context").at(-1)?.usedTokens, 20_000);
  h2.finish(0);
});

test("result sans estimation préalable (executor) : coût réel compté une fois (count+1)", () => {
  reset();
  const h = bridge.registerRun({ runId: "run-bill", kind: "executor", enforce: false, billing: { agent: "claude", kind: "pipeline" } });
  h.observeOutputLine(JSON.stringify({ type: "result", total_cost_usd: 0.4, session_id: "s" }));
  assert.deepEqual(costs, [["claude", "pipeline", 0.4, false]]);
  h.finish(0);
  // Sans `billing`, rien n'est facturé ; sans coût, rien non plus.
  const h2 = bridge.registerRun({ runId: "run-nobill", kind: "chat", enforce: false });
  h2.observeOutputLine(JSON.stringify({ type: "result", total_cost_usd: 1 }));
  const h3 = bridge.registerRun({ runId: "run-nocost", kind: "job", enforce: false, billing: { agent: "claude", kind: "pipeline", estimatedUsd: 0.05 } });
  h3.observeOutputLine(JSON.stringify({ type: "result", session_id: "s2" }));
  assert.equal(costs.length, 1);
  h2.finish(0);
  h3.finish(0);
});

test("dropped : la 2 001e trame n'est ni stockée ni diffusée, mais reste décidée ; compteur persisté", () => {
  reset();
  const h = bridge.registerRun({ runId: "run-drop", kind: "council", enforce: true });
  const tok = h.host.env.BOBY_HOOK_TOKEN;
  for (let i = 0; i < MAX_EVENTS_PER_RUN; i += 1) {
    bridge.handleFrame(frame("run-drop", tok, { hook_event_name: "PostToolUse", tool_name: "Read" }));
  }
  assert.equal(ofType("cli.hook").length, MAX_EVENTS_PER_RUN);
  const extra = bridge.handleFrame(frame("run-drop", tok, { hook_event_name: "PreToolUse", tool_name: "Write", tool_input: {} }));
  assert.match(extra, /"permissionDecision":"deny"/, "la policy continue de s'appliquer après le plafond");
  assert.equal(ofType("cli.hook").length, MAX_EVENTS_PER_RUN);
  const row = getCliHookRun("run-drop");
  assert.equal(row?.dropped, 1);
  assert.equal(row?.event_count, MAX_EVENTS_PER_RUN + 1);
  assert.equal(listCliHookEvents("run-drop", { after: MAX_EVENTS_PER_RUN - 1 }).length, 1);
  h.finish(0);
});

test("socket : aller-retour réel sur le socket Unix (0666 sous un dossier 0700), une trame par connexion", async () => {
  reset();
  // connect() exige le droit d'écriture sur le socket : l'agent 65532 de la cage RW l'atteint
  // par bind-mount direct ; côté hôte, le dossier parent 0700 reste la barrière.
  assert.equal(statSync(SOCK).mode & 0o777, 0o666);
  assert.equal(statSync(dirname(SOCK)).mode & 0o777, 0o700);
  assert.equal(bridge.listening, true);
  assert.equal(bridge.socketPath, SOCK);
  const h = bridge.registerRun({ runId: "run-sock", kind: "executor", enforce: false });
  const reply = await new Promise<string>((resolve, reject) => {
    const client = connect(SOCK);
    let buf = "";
    client.setEncoding("utf8");
    client.on("connect", () => client.write(`${frame("run-sock", h.host.env.BOBY_HOOK_TOKEN, { hook_event_name: "SessionStart", session_id: "s" })}\n`));
    client.on("data", (d: string) => { buf += d; });
    client.on("close", () => resolve(buf));
    client.on("error", reject);
  });
  assert.equal(reply, "{}\n");
  assert.equal(ofType("cli.state")[0]?.state, "started");
  h.finish(0);
});

test("socket : trame > 256 Kio sans retour ligne → rejetée côté serveur, réponse de REJET (pas {})", async () => {
  const before = bridge.rejectedFrames;
  const reply = await new Promise<string>((resolve, reject) => {
    const client = connect(SOCK);
    let buf = "";
    client.setEncoding("utf8");
    client.on("connect", () => client.write("x".repeat(256 * 1024 + 10)));
    client.on("data", (d: string) => { buf += d; });
    client.on("close", () => resolve(buf));
    client.on("error", reject);
  });
  assert.ok(reply.endsWith("\n"));
  assert.match(rejectedReason(reply), /256 Kio/);
  assert.equal(bridge.rejectedFrames, before + 1);
});

test("socket : erreur interne pendant le traitement → réponse de REJET (fail-closed en enforce), jamais {} ni exception", async () => {
  const faulty = new HookBridgeServer({ emit: () => {}, runsRoot: join(TMP, "runs-err"), policy });
  const sock = join(TMP, "e.sock");
  await faulty.start(sock);
  (faulty as unknown as { handleFrame: () => string }).handleFrame = () => { throw new Error("db fermée"); };
  const before = faulty.rejectedFrames;
  const reply = await new Promise<string>((resolve, reject) => {
    const client = connect(sock);
    let buf = "";
    client.setEncoding("utf8");
    client.on("connect", () => client.write(`${frame("run-x", "t", { hook_event_name: "PreToolUse", tool_name: "Write" })}\n`));
    client.on("data", (d: string) => { buf += d; });
    client.on("close", () => resolve(buf));
    client.on("error", reject);
  });
  assert.match(rejectedReason(reply), /erreur interne du pont/);
  assert.equal(faulty.rejectedFrames, before + 1);
  await faulty.stop();
});

test("start : chemin de socket > 100 octets refusé ; second start refusé ; gc des dossiers orphelins", async () => {
  const other = new HookBridgeServer({ emit: () => {}, runsRoot: join(TMP, "runs2"), policy });
  await assert.rejects(other.start(join(TMP, "x".repeat(120), "s.sock")), /100 octets/);
  await assert.rejects(bridge.start(SOCK), /déjà démarré/);
  const gcRoot = join(TMP, "runs-gc");
  const gcBridge = new HookBridgeServer({ emit: () => {}, runsRoot: gcRoot, policy });
  await gcBridge.start(join(TMP, "g.sock"));
  gcBridge.registerRun({ runId: "run-orphan", kind: "job", enforce: false });
  gcBridge.registerRun({ runId: "run-orphan-2", kind: "job", enforce: false });
  assert.ok(existsSync(join(gcRoot, "run-orphan")));
  assert.equal(gcOrphanRunDirs(gcRoot), 2);
  assert.equal(existsSync(join(gcRoot, "run-orphan")), false);
  assert.equal(existsSync(join(gcRoot, "run-orphan-2")), false);
  assert.equal(gcOrphanRunDirs(join(TMP, "absent")), 0);
  await gcBridge.stop();
});

test("stop : les runs encore actifs passent ended et le socket est retiré ; activeRunCount suit", async () => {
  const other = new HookBridgeServer({ emit: (e) => { emitted.push(e); }, runsRoot: join(TMP, "runs3"), policy });
  const sock = join(TMP, "c.sock");
  await other.start(sock);
  other.registerRun({ runId: "run-live", kind: "agentic", enforce: false });
  assert.equal(other.activeRunCount, 1);
  reset();
  await other.stop();
  assert.equal(other.activeRunCount, 0);
  assert.equal(other.listening, false);
  assert.equal(existsSync(sock), false);
  assert.deepEqual(ofType("cli.state").map((e) => e.state), ["ended"]);
  assert.equal(getCliHookRun("run-live")?.state, "ended");
});
