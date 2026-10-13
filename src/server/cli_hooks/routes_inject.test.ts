// Spec 008 — routes /api/cli-hooks/* via app.inject (aucun réseau, base SQLite jetable).
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-clih-routes-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_DATA_ROOT = join(TMP, "data");
process.env.NODE_ENV = "test";

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { createAuthSession, listAuditEvents } = await import("../db.ts");
const { HookBridgeServer } = await import("./server.ts");
const { _setCliHooksBridgeForTest } = await import("./bridge.ts");
const { readCliHooksSettings } = await import("./config.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;
const bridge = new HookBridgeServer({
  emit: () => {},
  runsRoot: join(TMP, "runs"),
  policy: { isHalted: () => false, dailyCostUsd: () => 0, dailyBudgetUsd: () => 0 },
});

before(async () => {
  const built = await buildApp({ port: 9978 });
  app = built.app;
  await app.ready();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
  await bridge.start(join(TMP, "b.sock"));
  _setCliHooksBridgeForTest(bridge);
});

after(async () => {
  _setCliHooksBridgeForTest(null);
  await bridge.stop();
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

function get(url: string) {
  return app.inject({ method: "GET", url, headers: { cookie } });
}
function post(url: string, payload: unknown) {
  return app.inject({ method: "POST", url, headers: { cookie, "content-type": "application/json" }, payload: payload as Record<string, unknown> });
}

test("401 sans session sur toutes les routes du pont", async () => {
  for (const url of ["/api/cli-hooks/status", "/api/cli-hooks/runs/x", "/api/cli-hooks/runs/x/events"]) {
    const r = await app.inject({ method: "GET", url });
    assert.equal(r.statusCode, 401, url);
  }
  const p = await app.inject({ method: "POST", url: "/api/cli-hooks/settings", headers: { "content-type": "application/json" }, payload: { enabled: true } });
  assert.equal(p.statusCode, 401);
  assert.equal(readCliHooksSettings().enabled, false, "rien n'a bougé");
});

test("GET /status : défauts OFF/OFF/8, pont à l'écoute, fail-mode documenté", async () => {
  const r = await get("/api/cli-hooks/status");
  assert.equal(r.statusCode, 200);
  const body = r.json();
  assert.equal(body.ok, true);
  assert.equal(body.enabled, false);
  assert.equal(body.enforce, false);
  assert.equal(body.loop_cap, 8);
  assert.equal(body.listening, true);
  assert.equal(body.active_runs, 0);
  assert.equal(typeof body.rejected_frames, "number");
  assert.deepEqual(body.fail_mode, { observe: "open", enforce: "closed" });
  assert.deepEqual(body.cage, { claude: "shim-mounted", codex: "not-wired" });
});

test("POST /settings : 400 sur corps invalide, aucune écriture", async () => {
  for (const bad of [{ enabled: "oui" }, { enforce: 1 }, { loop_cap: 65 }, { loop_cap: -1 }, { loop_cap: 2.5 }, { autre: true }, [true], "texte"]) {
    const r = await post("/api/cli-hooks/settings", bad);
    assert.equal(r.statusCode, 400, JSON.stringify(bad));
  }
  assert.deepEqual(readCliHooksSettings(), { enabled: false, enforce: false, loop_cap: 8 });
});

test("POST /settings : applique enabled/enforce/loop_cap, audité (cli_hooks.settings), /status reflète", async () => {
  const r = await post("/api/cli-hooks/settings", { enabled: true, enforce: true, loop_cap: 3 });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().enabled, true);
  assert.equal(r.json().enforce, true);
  assert.equal(r.json().loop_cap, 3);
  const status = (await get("/api/cli-hooks/status")).json();
  assert.equal(status.enabled, true);
  assert.equal(status.enforce, true);
  const audit = listAuditEvents(20).find((e) => e.kind === "cli_hooks.settings");
  assert.ok(audit);
  assert.deepEqual(audit.payload, { enabled: true, enforce: true, loop_cap: 3 });
  const back = await post("/api/cli-hooks/settings", { enabled: false, enforce: false, loop_cap: 8 });
  assert.equal(back.json().enabled, false);
  const noop = await post("/api/cli-hooks/settings", {});
  assert.equal(noop.statusCode, 200);
  assert.equal(noop.json().enforce, false);
});

test("GET /runs/:runId : 404 inconnu ou mal formé ; vue sans jeton", async () => {
  assert.equal((await get("/api/cli-hooks/runs/inconnu")).statusCode, 404);
  assert.equal((await get("/api/cli-hooks/runs/%20mal%20forme")).statusCode, 404);
  const h = bridge.registerRun({ runId: "route-run", kind: "executor", enforce: true });
  const r = await get("/api/cli-hooks/runs/route-run");
  assert.equal(r.statusCode, 200);
  const run = r.json().run;
  assert.equal(run.kind, "executor");
  assert.equal(run.enforce, true);
  assert.equal(run.state, "registered");
  assert.equal(run.denied_count, 0);
  assert.equal("token_sha256" in run, false);
  assert.equal(JSON.stringify(r.json()).includes(h.host.env.BOBY_HOOK_TOKEN), false);
  assert.equal((await get("/api/cli-hooks/status")).json().active_runs, 1);
  h.finish(0);
  assert.equal((await get("/api/cli-hooks/runs/route-run")).json().run.state, "ended");
});

test("GET /runs/:runId/events : pagination after/limit, limit ≤ 500, 400 sur paramètres invalides, 404 run inconnu", async () => {
  const h = bridge.registerRun({ runId: "route-events", kind: "job", enforce: false });
  const tok = h.host.env.BOBY_HOOK_TOKEN;
  for (let i = 0; i < 7; i += 1) {
    bridge.handleFrame(JSON.stringify({ v: 1, run_id: "route-events", token: tok, hook: { hook_event_name: "PostToolUse", tool_name: `T${i}` } }));
  }
  const first = await get("/api/cli-hooks/runs/route-events/events?limit=3");
  assert.equal(first.statusCode, 200);
  assert.deepEqual(first.json().events.map((e: { seq: number }) => e.seq), [1, 2, 3]);
  assert.equal(first.json().events[0].tool_name, "T0");
  assert.equal(first.json().events[0].event, "PostToolUse");
  assert.equal(typeof first.json().events[0].payload, "object");
  const next = await get("/api/cli-hooks/runs/route-events/events?after=3&limit=3");
  assert.deepEqual(next.json().events.map((e: { seq: number }) => e.seq), [4, 5, 6]);
  const tail = await get("/api/cli-hooks/runs/route-events/events?after=6");
  assert.deepEqual(tail.json().events.map((e: { seq: number }) => e.seq), [7]);
  const clamped = await get("/api/cli-hooks/runs/route-events/events?limit=9999");
  assert.equal(clamped.json().limit, 500);
  assert.equal(clamped.json().events.length, 7);
  for (const q of ["after=-1", "after=abc", "limit=0", "limit=x"]) {
    assert.equal((await get(`/api/cli-hooks/runs/route-events/events?${q}`)).statusCode, 400, q);
  }
  assert.equal((await get("/api/cli-hooks/runs/inconnu/events")).statusCode, 404);
  h.finish(0);
});
