// POST /api/agentic/runs/:id/stop — arrêt réel d'un run agentique : en vol via
// le registre (signal), en pause (validation refusée, plus de reprise), orphelin.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, it } from "node:test";
import Fastify from "fastify";

// Base jetable propre au fichier : les suites du dossier tournent en parallèle.
const TMP = mkdtempSync(join(tmpdir(), "boby-agentic-stop-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_DATA_ROOT = process.env.BOBY_DATA_ROOT ?? TMP;
process.env.BOBY_GATEWAY_KEY = process.env.BOBY_GATEWAY_KEY ?? "a".repeat(64);

const { registerAgenticRoutes } = await import("./routes.ts");
const store = await import("./store.ts");
const { runAgenticLoop, resumeAgenticLoop } = await import("./loop.ts");
const { dbRecorder } = await import("./run_recorder.ts");
const { isRunActive } = await import("./active_runs.ts");
const hc = await import("../mcp/gateway/human_confirm.ts");
const { upsertEntry } = await import("../mcp/gateway/tools_registry.ts");
const { _setStopWaitForTest } = await import("../stop_report.ts");

type Driver = Parameters<typeof runAgenticLoop>[0]["driver"];
type Resp = Awaited<ReturnType<Driver["complete"]>>;

async function withApp<T>(fn: (app: ReturnType<typeof Fastify>) => Promise<T>): Promise<T> {
  const app = Fastify({ logger: false });
  registerAgenticRoutes(app);
  await app.ready();
  try {
    return await fn(app);
  } finally {
    await app.close();
  }
}

function stopReq(app: ReturnType<typeof Fastify>, id: string, user = "bibi") {
  return app.inject({ method: "POST", url: `/api/agentic/runs/${id}/stop`, headers: { "x-boby-user": user } });
}

function newRun(): string {
  return store.createRun({ user_id: "bibi", conversation_id: `agentic:${Math.random()}`, goal: "veille", model: "mock-driver" }).id;
}

const searchCall: Resp = {
  content: "", thinking: "", finish_reason: "tool_calls",
  tool_calls: [{ id: "c1", name: "tavily__search", arguments: JSON.stringify({ args: { query: "prix" } }) }],
};
const bundle = { specs: [{ type: "function" as const, function: { name: "tavily__search", description: "", parameters: {} } }], reverseMap: new Map([["tavily__search", "tavily.search"]]) };

/** 1er tour : un appel d'outil ; 2e tour : attend l'abort du signal. */
class WaitingDriver {
  readonly model = "mock-driver";
  turns = 0;
  waiting!: Promise<void>;
  private markWaiting!: () => void;
  constructor() { this.waiting = new Promise((r) => { this.markWaiting = r; }); }
  async complete(_m: unknown, _t: unknown, signal?: AbortSignal): Promise<Resp> {
    if (this.turns++ === 0) return searchCall;
    this.markWaiting();
    return new Promise((_, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  }
}

beforeEach(() => {
  store._resetForTest();
  upsertEntry({ tool_id: "tavily.search", server_id: "tavily", description: "Web search", risk_level: "low" });
});

describe("POST /api/agentic/runs/:id/stop", () => {
  it("arrête un run en vol via le registre et rend le compte rendu commun", async () => {
    const id = newRun();
    const driver = new WaitingDriver();
    const loop = runAgenticLoop({
      goal: "veille", user_id: "bibi", conversation_id: store.getRun(id)!.conversation_id, driver,
      toolSpecs: bundle, dispatch: async () => ({ ok: true, data: { prix: 3 } }), recorder: dbRecorder(id),
    });
    await driver.waiting;
    assert.equal(isRunActive(id), true);
    await withApp(async (app) => {
      const res = await stopReq(app, id);
      assert.equal(res.statusCode, 200);
      const body = res.json();
      assert.equal(body.ok, true);
      assert.equal(body.kind, "agentic_run");
      assert.equal(body.id, id);
      assert.equal(body.status, "aborted");
      assert.equal(body.confirmed, true);
      // Coût cumulé estimé par la boucle (un tour modèle facturé), pas inventé.
      assert.equal(typeof body.cost_usd, "number");
      assert.ok(body.cost_usd > 0);
      assert.equal(body.done_actions.length, 1);
      assert.equal(body.done_actions[0].label, "tavily.search");
      assert.equal(body.done_actions[0].ok, true);
      assert.equal(typeof body.done_actions[0].at, "string");
    });
    assert.equal((await loop).status, "aborted");
    assert.equal(isRunActive(id), false);
  });

  it("202 si l'outil en vol dépasse le délai, puis arrêt à la frontière suivante", async () => {
    const id = newRun();
    let release!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>((r) => { markStarted = r; });
    const gate = new Promise<void>((r) => { release = r; });
    let turns = 0;
    const driver = { model: "mock-driver", complete: async (): Promise<Resp> => {
      turns++;
      return searchCall;
    } };
    const loop = runAgenticLoop({
      goal: "veille", user_id: "bibi", conversation_id: store.getRun(id)!.conversation_id, driver,
      toolSpecs: bundle, recorder: dbRecorder(id),
      dispatch: async () => { markStarted(); await gate; return { ok: true, data: {} }; },
    });
    await started;
    _setStopWaitForTest(20);
    await withApp(async (app) => {
      const res = await stopReq(app, id);
      _setStopWaitForTest(null);
      assert.equal(res.statusCode, 202);
      const body = res.json();
      assert.equal(body.confirmed, false);
      assert.equal(body.status, "running");
      // Coût du premier tour déjà persisté par la boucle.
      assert.equal(typeof body.cost_usd, "number");
    });
    release();
    assert.equal((await loop).status, "aborted");
    assert.equal(turns, 1, "aucun nouveau tour modèle après l'arrêt");
    assert.equal(store.getRun(id)?.status, "aborted");
  });

  it("run en pause : arrêt atomique, validation refusée, l'accord ne reprend plus rien", async () => {
    const id = newRun();
    const pending = hc.createPendingConfirm({
      user_id: "bibi", tool_id: "tavily.search", args: {}, risk_level: "high", reason: "checkpoint",
    });
    store.updateRun(id, {
      status: "needs_confirm", confirm_id: pending.id, pending_tool_id: "tavily.search",
      pending: { queue: [{ id: "c2", name: "tavily__search", arguments: "{}" }], iteration: 2, total_tool_calls: 2, cost_usd: 0.12 },
      cost_usd: 0.12, cost_kind: "estimated",
    });
    store.appendEvent(id, { iteration: 1, fn_name: "tavily__search", tool_id: "tavily.search", args: {}, ok: false, error: "HTTP 500", result_preview: "error: HTTP 500" });
    store.appendEvent(id, { iteration: 1, fn_name: "tavily__search", tool_id: "tavily.search", args: {}, ok: false, blocked_by_safety: true, error: "BLOCKED" });
    store.appendApprovalReceipt(id, { iteration: 1, tool_id: "tavily.search", decision: "approved" });
    await withApp(async (app) => {
      const res = await stopReq(app, id);
      assert.equal(res.statusCode, 200);
      const body = res.json();
      assert.equal(body.status, "aborted");
      assert.equal(body.confirmed, true);
      assert.equal(body.cost_usd, 0.12);
      assert.deepEqual(body.done_actions.map((a: { label: string; ok: boolean }) => [a.label, a.ok]), [["tavily.search", false]]);
      const run = store.getRun(id)!;
      assert.equal(run.pending, null);
      assert.equal(run.confirm_id, null);
      assert.equal(hc.getPendingConfirm(pending.id)?.status, "denied");
      const approve = await app.inject({
        method: "POST", url: `/api/agentic/runs/${id}/approve`,
        headers: { "x-boby-user": "bibi" }, payload: { decision: "approved" },
      });
      assert.equal(approve.statusCode, 400);
      assert.equal(store.getRun(id)?.status, "aborted");
    });
  });

  it("run en pause dont l'accord a déjà été donné ailleurs : accord révoqué", async () => {
    const id = newRun();
    const pending = hc.createPendingConfirm({
      user_id: "bibi", tool_id: "tavily.search", args: {}, risk_level: "high", reason: "checkpoint",
    });
    assert.equal(hc.decideConfirm(pending.id, "bibi", "approved").ok, true);
    store.updateRun(id, {
      status: "needs_confirm", confirm_id: pending.id, pending_tool_id: "tavily.search",
      pending: { queue: [{ id: "c2", name: "tavily__search", arguments: "{}" }], iteration: 1, total_tool_calls: 1 },
    });
    await withApp(async (app) => {
      assert.equal((await stopReq(app, id)).statusCode, 200);
    });
    assert.equal(hc.getPendingConfirm(pending.id)?.status, "denied");
    assert.equal(hc.consumeApprovedConfirm(pending.id, "bibi").ok, false);
  });

  it("arrêt pendant la reprise après accord (run réclamé, boucle en vol)", async () => {
    const id = newRun();
    const pending = hc.createPendingConfirm({
      user_id: "bibi", tool_id: "tavily.search", args: {}, risk_level: "high", reason: "checkpoint",
    });
    store.updateRun(id, {
      status: "needs_confirm", confirm_id: pending.id, pending_tool_id: "tavily.search",
      pending: { queue: [{ id: "c2", name: "tavily__search", arguments: "{}" }], iteration: 1, total_tool_calls: 1 },
    });
    assert.equal(hc.decideConfirm(pending.id, "bibi", "denied").ok, true);
    assert.equal(store.claimPausedRun(id, pending.id), true);
    const driver = new WaitingDriver();
    driver.turns = 1; // attend l'arrêt dès le premier tour de la reprise
    const run = store.getRun(id)!;
    const loop = resumeAgenticLoop({
      user_id: "bibi", conversation_id: run.conversation_id, driver, messages: run.messages,
      pending: run.pending!, headDecision: "denied", toolSpecs: bundle, recorder: dbRecorder(id),
    });
    await driver.waiting;
    await withApp(async (app) => {
      const res = await stopReq(app, id);
      assert.equal(res.statusCode, 200);
      assert.equal(res.json().status, "aborted");
    });
    assert.equal((await loop).status, "aborted");
  });

  it("un outil qui revient en échec terminal après l'arrêt : le run finit « aborted »", async () => {
    const id = newRun();
    let release!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>((r) => { markStarted = r; });
    const gate = new Promise<void>((r) => { release = r; });
    const driver = { model: "mock-driver", complete: async (): Promise<Resp> => searchCall };
    const loop = runAgenticLoop({
      goal: "veille", user_id: "bibi", conversation_id: store.getRun(id)!.conversation_id, driver,
      toolSpecs: bundle, recorder: dbRecorder(id),
      dispatch: async () => { markStarted(); await gate; return { ok: false, terminal: true, error: "refus de frontière" }; },
    });
    await started;
    await withApp(async (app) => {
      const pending = stopReq(app, id);
      setTimeout(release, 20);
      const res = await pending;
      assert.equal(res.statusCode, 200);
      assert.equal(res.json().status, "aborted");
    });
    assert.equal((await loop).status, "aborted");
  });

  it("run `running` orphelin : arrêté avec une erreur explicite", async () => {
    const id = newRun();
    await withApp(async (app) => {
      const res = await stopReq(app, id);
      assert.equal(res.statusCode, 200);
      const body = res.json();
      assert.equal(body.status, "aborted");
      assert.equal(body.confirmed, true);
      assert.equal(body.cost_usd, null);
      assert.deepEqual(body.done_actions, []);
    });
    assert.match(store.getRun(id)?.error ?? "", /aucune exécution en cours trouvée/);
  });

  it("409 si déjà terminé, 403 autre utilisateur, 404 inconnu", async () => {
    const id = newRun();
    store.updateRun(id, { status: "done" });
    await withApp(async (app) => {
      const done = await stopReq(app, id);
      assert.equal(done.statusCode, 409);
      assert.deepEqual(done.json(), { ok: false, error: "run déjà terminé", status: "done" });
      assert.equal((await stopReq(app, id, "intrus")).statusCode, 403);
      assert.equal((await stopReq(app, "absent")).statusCode, 404);
    });
  });

  it("le signal de l'appelant reste effectif et le run sort du registre", async () => {
    const id = newRun();
    const caller = new AbortController();
    const driver = new WaitingDriver();
    const loop = runAgenticLoop({
      goal: "veille", user_id: "bibi", conversation_id: store.getRun(id)!.conversation_id, driver,
      toolSpecs: bundle, dispatch: async () => ({ ok: true, data: {} }), recorder: dbRecorder(id), signal: caller.signal,
    });
    await driver.waiting;
    caller.abort();
    assert.equal((await loop).status, "aborted");
    assert.equal(isRunActive(id), false);
  });

  it("un modèle qui conclut malgré l'arrêt ne termine pas le run en succès", async () => {
    const id = newRun();
    let release!: () => void;
    let markWaiting!: () => void;
    const waiting = new Promise<void>((r) => { markWaiting = r; });
    const gate = new Promise<void>((r) => { release = r; });
    const driver = { model: "mock-driver", complete: async (): Promise<Resp> => {
      markWaiting();
      await gate; // ignore le signal
      return { content: "fini", thinking: "", tool_calls: [], finish_reason: "stop" };
    } };
    const loop = runAgenticLoop({
      goal: "veille", user_id: "bibi", conversation_id: store.getRun(id)!.conversation_id, driver,
      toolSpecs: bundle, recorder: dbRecorder(id), dispatch: async () => ({ ok: true, data: {} }),
    });
    await waiting;
    await withApp(async (app) => {
      const pending = stopReq(app, id);
      setTimeout(release, 20);
      const res = await pending;
      assert.equal(res.statusCode, 200);
      assert.equal(res.json().status, "aborted");
    });
    assert.equal((await loop).status, "aborted");
  });

  it("un modèle qui répond malgré l'arrêt ne fait partir aucun outil", async () => {
    const id = newRun();
    let release!: () => void;
    let markWaiting!: () => void;
    const waiting = new Promise<void>((r) => { markWaiting = r; });
    const gate = new Promise<void>((r) => { release = r; });
    const driver = { model: "mock-driver", complete: async (): Promise<Resp> => {
      markWaiting();
      await gate; // ignore le signal
      return searchCall;
    } };
    let dispatched = 0;
    const loop = runAgenticLoop({
      goal: "veille", user_id: "bibi", conversation_id: store.getRun(id)!.conversation_id, driver,
      toolSpecs: bundle, recorder: dbRecorder(id), dispatch: async () => { dispatched++; return { ok: true, data: {} }; },
    });
    await waiting;
    await withApp(async (app) => {
      const pending = stopReq(app, id);
      setTimeout(release, 20);
      const res = await pending;
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.json().done_actions, []);
    });
    assert.equal((await loop).status, "aborted");
    assert.equal(dispatched, 0);
  });
});
