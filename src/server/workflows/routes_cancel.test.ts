// Arrêt effectif d'un workflow : POST /api/workflows/:id/cancel arrête vraiment
// l'exécution (plus aucune vague après l'arrêt), ne se fait pas écraser par
// l'écriture finale, refuse la validation pendante et rend le compte rendu commun.

import "../test_helpers/force_test_db.ts";

import { strict as assert } from "node:assert";
import { afterEach, beforeEach, describe, it } from "node:test";
import Fastify from "fastify";

process.env.BOBY_GATEWAY_KEY = process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
delete process.env.BOBY_WORKFLOWS_MOCK;

const { registerWorkflowsRoutes } = await import("./routes.ts");
const store = await import("./store.ts");
const exec = await import("./executor.ts");
const reg = await import("../mcp/gateway/tools_registry.ts");
const hc = await import("../mcp/gateway/human_confirm.ts");
const { _setStopWaitForTest } = await import("../stop_report.ts");
type WorkflowStepSpec = import("./types.ts").WorkflowStepSpec;

async function withApp<T>(fn: (app: ReturnType<typeof Fastify>) => Promise<T>): Promise<T> {
  const app = Fastify({ logger: false });
  registerWorkflowsRoutes(app);
  await app.ready();
  try {
    return await fn(app);
  } finally {
    await app.close();
  }
}

function cancelReq(app: ReturnType<typeof Fastify>, id: string, user = "bibi") {
  return app.inject({ method: "POST", url: `/api/workflows/${id}/cancel`, headers: { "x-boby-user": user } });
}

/** Deux vagues : recherche (0) puis recherche dépendante (1). */
function seedTwoWaves(id: string): void {
  reg.upsertEntry({
    tool_id: "tavily.search", server_id: "tavily", description: "Web search",
    category: "search", tags: ["search"], risk_level: "low",
  });
  const dag: WorkflowStepSpec[] = [
    { index: 0, tool_id: "tavily.search", args: { query: "a" }, depends_on: [], description: "Chercher les prix", requires_confirm: false },
    { index: 1, tool_id: "tavily.search", args: { query: "b" }, depends_on: [0], description: "Chercher les avis", requires_confirm: false },
  ];
  store.createWorkflow({ id, user_id: "bibi", title: "veille", goal: "veille", dag, test_mode: false });
}

/** Dispatch simulé qui reste en vol jusqu'à `release()` (puis lève si `fail`). */
function slowDispatch(fail = false): { calls: string[]; started: Promise<void>; release: () => void } {
  const calls: string[] = [];
  let release!: () => void;
  let markStarted!: () => void;
  const started = new Promise<void>((r) => { markStarted = r; });
  const gate = new Promise<void>((r) => { release = r; });
  exec._setDispatchForTest(async (_tool, _server, args) => {
    calls.push(String(args.query));
    markStarted();
    await gate;
    if (fail) throw new Error("intégration en panne");
    return { ok: true, data: { found: args.query } };
  });
  return { calls, started, release };
}

beforeEach(() => {
  store._resetForTest();
  reg._resetForTest();
  hc._resetForTest();
});
afterEach(() => {
  exec._setDispatchForTest(null);
  _setStopWaitForTest(null);
});

describe("POST /api/workflows/:id/cancel — workflow en cours", () => {
  it("arrête à la fin de la vague en cours : la vague suivante ne part jamais", async () => {
    seedTwoWaves("wf-stop-wave");
    const d = slowDispatch();
    const run = exec.execute("wf-stop-wave");
    await d.started;
    await withApp(async (app) => {
      const pending = cancelReq(app, "wf-stop-wave");
      setTimeout(d.release, 50);
      const res = await pending;
      assert.equal(res.statusCode, 200);
      const body = res.json();
      assert.equal(body.ok, true);
      assert.equal(body.kind, "workflow");
      assert.equal(body.id, "wf-stop-wave");
      assert.equal(body.status, "cancelled");
      assert.equal(body.confirmed, true);
      assert.equal(body.cost_usd, null);
      assert.equal(body.done_actions.length, 1);
      assert.equal(body.done_actions[0].label, "Chercher les prix");
      assert.equal(body.done_actions[0].ok, true);
      assert.equal(typeof body.done_actions[0].at, "string");
    });
    const r = await run;
    assert.equal(r.ok, false);
    assert.equal(r.workflow.status, "cancelled");
    assert.deepEqual(d.calls, ["a"], "l'étape 1 n'est jamais partie");
    const steps = store.listSteps("wf-stop-wave");
    assert.equal(steps[0]!.status, "done");
    assert.equal(steps[1]!.status, "pending");
  });

  it("202 si la vague en cours dépasse le délai d'attente ; un nouvel appel confirme ensuite", async () => {
    _setStopWaitForTest(20);
    seedTwoWaves("wf-stop-slow");
    const d = slowDispatch();
    const run = exec.execute("wf-stop-slow");
    await d.started;
    await withApp(async (app) => {
      const res = await cancelReq(app, "wf-stop-slow");
      assert.equal(res.statusCode, 202);
      const body = res.json();
      assert.equal(body.confirmed, false);
      assert.equal(body.status, "cancelled", "statut relu en base");
      assert.deepEqual(body.done_actions, [], "rien n'est encore terminé");
      // Encore en vol : pas de 409, le compte rendu final reste obtenable.
      _setStopWaitForTest(null);
      const again = cancelReq(app, "wf-stop-slow");
      setTimeout(d.release, 20);
      const confirmed = await again;
      assert.equal(confirmed.statusCode, 200);
      assert.equal(confirmed.json().confirmed, true);
      assert.equal(confirmed.json().done_actions.length, 1);
    });
    const r = await run;
    assert.equal(r.workflow.status, "cancelled");
    assert.deepEqual(d.calls, ["a"]);
  });

  it("une exécution qui lève pendant l'arrêt donne quand même le compte rendu", async () => {
    seedTwoWaves("wf-stop-throw");
    const d = slowDispatch(true);
    const run = exec.execute("wf-stop-throw");
    await d.started;
    await withApp(async (app) => {
      const pending = cancelReq(app, "wf-stop-throw");
      setTimeout(d.release, 20);
      const res = await pending;
      assert.equal(res.statusCode, 200);
      assert.equal(res.json().status, "cancelled");
    });
    await assert.rejects(run);
  });

  it("une étape qui lève ne libère pas l'exécution tant qu'une autre étape de la vague tourne", async () => {
    reg.upsertEntry({
      tool_id: "tavily.search", server_id: "tavily", description: "Web search",
      category: "search", tags: ["search"], risk_level: "low",
    });
    store.createWorkflow({
      id: "wf-parallel", user_id: "bibi", title: "veille", goal: "veille", test_mode: false,
      dag: [
        { index: 0, tool_id: "tavily.search", args: { query: "a" }, depends_on: [], description: "A", requires_confirm: false },
        { index: 1, tool_id: "tavily.search", args: { query: "b" }, depends_on: [], description: "B", requires_confirm: false },
      ],
    });
    let release!: () => void;
    let markSlow!: () => void;
    const slowStarted = new Promise<void>((r) => { markSlow = r; });
    const gate = new Promise<void>((r) => { release = r; });
    exec._setDispatchForTest(async (_tool, _server, args) => {
      if (args.query === "a") throw new Error("intégration en panne");
      markSlow();
      await gate;
      return { ok: true, data: {} };
    });
    const run = exec.execute("wf-parallel");
    run.catch(() => undefined);
    await slowStarted;
    _setStopWaitForTest(20);
    await withApp(async (app) => {
      const res = await cancelReq(app, "wf-parallel");
      assert.equal(res.statusCode, 202, "l'étape B tourne encore");
      assert.equal(res.json().confirmed, false);
    });
    release();
    await assert.rejects(run);
    assert.equal(exec.workflowInFlight("wf-parallel"), null);
    const steps = store.listSteps("wf-parallel");
    assert.deepEqual(steps.map((s) => s.status), ["failed", "done"], "l'étape qui a levé est close en échec");
    await withApp(async (app) => {
      const res = await cancelReq(app, "wf-parallel");
      assert.equal(res.statusCode, 409);
    });
  });

  it("un 2e appel pendant l'exécution rend la même exécution (aucune étape relancée)", async () => {
    seedTwoWaves("wf-double");
    const d = slowDispatch();
    const first = exec.execute("wf-double");
    await d.started;
    assert.equal(exec.execute("wf-double"), first);
    d.release();
    assert.equal((await first).workflow.status, "done");
    assert.deepEqual(d.calls, ["a", "b"]);
  });

  it("aucune nouvelle tentative après l'arrêt (étape tentée = échec réel)", async () => {
    seedTwoWaves("wf-stop-retry");
    let calls = 0;
    let markStarted!: () => void;
    let release!: () => void;
    const started = new Promise<void>((r) => { markStarted = r; });
    const gate = new Promise<void>((r) => { release = r; });
    // Erreur transitoire (normalement rejouée après 1 s) rendue APRÈS l'arrêt.
    exec._setDispatchForTest(async () => {
      calls++;
      markStarted();
      await gate;
      return { ok: false, error: "HTTP 503" };
    });
    const run = exec.execute("wf-stop-retry");
    await started;
    await withApp(async (app) => {
      const t0 = Date.now();
      const pending = cancelReq(app, "wf-stop-retry");
      setTimeout(release, 20);
      const res = await pending;
      assert.ok(Date.now() - t0 < 500, "aucune attente de nouvelle tentative");
      assert.equal(res.statusCode, 200);
      const body = res.json();
      assert.deepEqual(body.done_actions.map((a: { label: string; ok: boolean }) => [a.label, a.ok]), [["Chercher les prix", false]]);
    });
    await run;
    assert.equal(calls, 1);
    assert.equal(store.getWorkflow("wf-stop-retry")?.status, "cancelled");
  });

  it("un workflow `running` sans exécution dans ce processus s'arrête immédiatement", async () => {
    seedTwoWaves("wf-stale");
    store.updateWorkflow("wf-stale", { status: "running", cost_usd: 0.5, cost_kind: "real" });
    await withApp(async (app) => {
      const res = await cancelReq(app, "wf-stale");
      assert.equal(res.statusCode, 200);
      const body = res.json();
      assert.equal(body.status, "cancelled");
      assert.equal(body.cost_usd, 0.5, "coût mesuré (nature connue) repris tel quel");
      assert.equal(body.confirmed, true);
      assert.deepEqual(body.done_actions, []);
    });
  });
});

describe("POST /api/workflows/:id/cancel — pause, garde et erreurs", () => {
  it("révoque aussi une validation déjà accordée mais pas encore utilisée", async () => {
    seedTwoWaves("wf-stop-approved");
    const pending = hc.createPendingConfirm({
      user_id: "bibi", tool_id: "tavily.search", args: {}, risk_level: "high", reason: "checkpoint",
    });
    assert.equal(hc.decideConfirm(pending.id, "bibi", "approved").ok, true);
    store.updateWorkflow("wf-stop-approved", { status: "paused", confirm_id: pending.id });
    await withApp(async (app) => {
      assert.equal((await cancelReq(app, "wf-stop-approved")).statusCode, 200);
    });
    assert.equal(hc.getPendingConfirm(pending.id)?.status, "denied");
    assert.equal(hc.consumeApprovedConfirm(pending.id, "bibi").ok, false);
  });

  it("refuse la validation pendante : elle ne peut plus être approuvée", async () => {
    seedTwoWaves("wf-stop-paused");
    const pending = hc.createPendingConfirm({
      user_id: "bibi", tool_id: "tavily.search", args: {}, risk_level: "high", reason: "checkpoint",
    });
    store.updateWorkflow("wf-stop-paused", { status: "paused", confirm_id: pending.id });
    await withApp(async (app) => {
      const res = await cancelReq(app, "wf-stop-paused");
      assert.equal(res.statusCode, 200);
      assert.equal(res.json().confirmed, true);
      assert.equal(hc.getPendingConfirm(pending.id)?.status, "denied");
      const approve = await app.inject({
        method: "POST", url: "/api/workflows/wf-stop-paused/approve",
        headers: { "x-boby-user": "bibi" }, payload: { decision: "approved", confirm_id: pending.id },
      });
      assert.equal(approve.statusCode, 400);
      assert.equal(store.getWorkflow("wf-stop-paused")?.status, "cancelled");
    });
  });

  it("l'écriture finale n'écrase jamais `cancelled`", () => {
    seedTwoWaves("wf-guard");
    store.updateWorkflow("wf-guard", { status: "cancelled" });
    store.updateWorkflow("wf-guard", { status: "done", finished_at: new Date().toISOString() });
    store.updateWorkflow("wf-guard", { status: "failed", error: "x" });
    store.updateWorkflow("wf-guard", { status: "paused", confirm_id: "c" });
    const wf = store.getWorkflow("wf-guard");
    assert.equal(wf?.status, "cancelled");
    assert.equal(wf?.confirm_id, null);
  });

  it("409 si déjà terminé, 403 autre utilisateur, 404 inconnu", async () => {
    seedTwoWaves("wf-done");
    store.updateWorkflow("wf-done", { status: "done" });
    await withApp(async (app) => {
      const done = await cancelReq(app, "wf-done");
      assert.equal(done.statusCode, 409);
      assert.deepEqual(done.json(), { ok: false, error: "workflow déjà terminé", status: "done" });
      assert.equal((await cancelReq(app, "wf-done", "intrus")).statusCode, 403);
      assert.equal((await cancelReq(app, "wf-absent")).statusCode, 404);
    });
  });
});
