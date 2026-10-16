// S.1 — étape de workflow en pause dont la confirmation a expiré : réémise à
// l'identique sous un nouvel identifiant, jamais reprise sans accord explicite.

import "../test_helpers/force_test_db.ts";

import { strict as assert } from "node:assert";
import { afterEach, describe, it } from "node:test";
import Fastify from "fastify";

process.env.BOBY_GATEWAY_KEY = process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
delete process.env.BOBY_WORKFLOWS_MOCK;

const { registerWorkflowsRoutes } = await import("./routes.ts");
const store = await import("./store.ts");
const exec = await import("./executor.ts");
const reg = await import("../mcp/gateway/tools_registry.ts");
const hc = await import("../mcp/gateway/human_confirm.ts");
const { db } = await import("../db.ts");

const calls: unknown[] = [];
afterEach(() => { exec._setDispatchForTest(null); calls.length = 0; });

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

/** Workflow réel en pause sur une étape à confirmer (aucun dispatch avant l'accord). */
async function paused(id: string): Promise<string> {
  reg.upsertEntry({
    tool_id: "stripe.charge", server_id: "stripe", description: "Stripe charge",
    category: "business", capabilities: ["monetary", "external_write"], risk_level: "high",
  });
  exec._setDispatchForTest(async (_tool, _server, args) => { calls.push(args); return { ok: true, data: { charged: true } }; });
  store.createWorkflow({
    id, user_id: "bibi", title: "paiement", goal: "payer", test_mode: false,
    dag: [{ index: 0, tool_id: "stripe.charge", args: { amount: 100 }, depends_on: [], description: "charge", requires_confirm: true }],
  });
  const r = await exec.execute(id);
  assert.ok(r.needs_human?.confirm_id);
  return r.needs_human!.confirm_id;
}

const expire = (confirmId: string): void => {
  db.prepare("UPDATE tools_pending_confirm SET expires_at=? WHERE id=?").run("2000-01-01T00:00:00.000Z", confirmId);
};
const post = (app: ReturnType<typeof Fastify>, url: string, payload: Record<string, unknown>, user = "bibi") =>
  app.inject({ method: "POST", url, headers: { "x-boby-user": user }, payload });

describe("POST /api/workflows/:id/reissue-confirm", () => {
  it("expirée → réémise ; l'ancienne reste refusée ; l'étape ne part qu'après l'accord explicite", async () => {
    const old = await paused("wf-reissue");
    expire(old);
    // Une relance après l'échéance ne détruit pas le workflow : il reste à renouveler.
    const after = await exec.execute("wf-reissue");
    assert.match(after.error ?? "", /à renouveler/);
    assert.equal(store.getWorkflow("wf-reissue")?.status, "paused");
    await withApp(async (app) => {
      const shown = (await app.inject({ method: "GET", url: "/api/workflows/wf-reissue", headers: { "x-boby-user": "bibi" } })).json();
      assert.equal(shown.confirm_reissue_available, true);

      const { addLiveEmit } = await import("../live.ts");
      const events: unknown[] = [];
      const unplug = addLiveEmit((e) => { events.push(e); });
      const res = await post(app, "/api/workflows/wf-reissue/reissue-confirm", { confirm_id: old });
      unplug();
      assert.equal(res.statusCode, 200, res.body);
      // Les écrans ouverts relisent la demande renouvelée.
      assert.deepEqual(events, [{ type: "workflow.update", workflowId: "wf-reissue", status: "paused" }, { type: "to_validate.changed" }]);
      const body = res.json();
      assert.equal(body.previous_confirm_id, old);
      const fresh = body.checkpoint.confirm_id as string;
      assert.notEqual(fresh, old);
      assert.equal(body.workflow.confirm_id, fresh);
      assert.equal(body.workflow.status, "paused");
      assert.equal(body.checkpoint.step_index, 0);
      assert.deepEqual(body.checkpoint.pending_action, { tool_id: "stripe.charge", args_json: '{"amount":100}', server: "stripe" });
      assert.equal(body.checkpoint.action_sha256, hc.confirmActionSha256(hc.getPendingConfirm(fresh)!));
      assert.equal(hc.getPendingConfirm(old)?.status, "expired");
      assert.equal(hc.getPendingConfirm(fresh)?.status, "pending");
      assert.equal((await app.inject({ method: "GET", url: "/api/workflows/wf-reissue", headers: { "x-boby-user": "bibi" } })).json().confirm_reissue_available, false);

      // Une relance sans accord ne fait rien partir.
      const relance = await exec.execute("wf-reissue");
      assert.equal(relance.needs_human?.confirm_id, fresh);
      assert.deepEqual(calls, []);

      // L'ancien identifiant ne décide ni ne se réémet plus.
      const stale = await post(app, "/api/workflows/wf-reissue/approve", { decision: "approved", confirm_id: old });
      assert.equal(stale.statusCode, 409, stale.body);
      const twice = await post(app, "/api/workflows/wf-reissue/reissue-confirm", { confirm_id: old });
      assert.equal(twice.statusCode, 409, twice.body);
      assert.equal(twice.json().code, "CONFIRM_STALE");
      assert.equal(hc.getPendingConfirm(fresh)?.status, "pending");
      assert.deepEqual(calls, []);

      const unbound = await post(app, "/api/workflows/wf-reissue/approve", { decision: "approved" });
      assert.equal(unbound.statusCode, 409, unbound.body);
      assert.equal(hc.getPendingConfirm(fresh)?.status, "pending");
      assert.deepEqual(calls, []);

      const ok = await post(app, "/api/workflows/wf-reissue/approve", { decision: "approved", confirm_id: fresh });
      assert.equal(ok.statusCode, 200, ok.body);
      assert.deepEqual(calls, [{ amount: 100 }]);
      assert.equal(store.getWorkflow("wf-reissue")?.status, "done");
    });
  });

  it("encore valable : refusée (409 CONFIRM_NOT_EXPIRED), sans effet", async () => {
    const live = await paused("wf-reissue-live");
    await withApp(async (app) => {
      const res = await post(app, "/api/workflows/wf-reissue-live/reissue-confirm", { confirm_id: live });
      assert.equal(res.statusCode, 409, res.body);
      assert.equal(res.json().code, "CONFIRM_NOT_EXPIRED");
      assert.equal(store.getWorkflow("wf-reissue-live")?.confirm_id, live);
      assert.equal(hc.getPendingConfirm(live)?.status, "pending");
    });
  });

  it("propriétaire, état et décision déjà prise, comme les routes existantes", async () => {
    const old = await paused("wf-reissue-auth");
    expire(old);
    await withApp(async (app) => {
      const url = "/api/workflows/wf-reissue-auth/reissue-confirm";
      assert.equal((await post(app, "/api/workflows/inconnu/reissue-confirm", { confirm_id: old })).statusCode, 404);
      assert.equal((await post(app, url, { confirm_id: old }, "autre")).statusCode, 403);
      const stale = await post(app, url, {});
      assert.equal(stale.statusCode, 409);
      assert.equal(stale.json().code, "CONFIRM_STALE");
      assert.equal(store.getWorkflow("wf-reissue-auth")?.confirm_id, old);

      const denied = await paused("wf-reissue-denied");
      assert.equal(hc.decideConfirm(denied, "bibi", "denied").ok, true);
      const closed = await post(app, "/api/workflows/wf-reissue-denied/reissue-confirm", { confirm_id: denied });
      assert.equal(closed.statusCode, 409, closed.body);
      assert.equal(closed.json().code, "CONFIRM_CLOSED");

      store.updateWorkflow("wf-reissue-auth", { status: "cancelled" });
      const notPaused = await post(app, url, { confirm_id: old });
      assert.equal(notPaused.statusCode, 400);
      assert.equal(notPaused.json().code, "WORKFLOW_NOT_PAUSED");
    });
  });

  it("tâche qui n'attend plus l'ancienne : rien n'est écrit ni notifié (transaction annulée)", async () => {
    const triggers = await import("../push/triggers.ts");
    const { insertPushSubscription } = await import("../db.ts");
    const old = await paused("wf-reissue-race");
    expire(old);
    const sent: string[] = [];
    triggers._resetTriggersForTest();
    triggers._setSenderForTest((p) => { sent.push(p.title); });
    triggers.setPushTriggersEnabled(true);
    insertPushSubscription({ endpoint: "https://push.example.test/s1", p256dh: "p", auth: "a", label: "t", user_agent: "node:test" });
    const count = (): number => (db.prepare("SELECT COUNT(*) AS n FROM tools_pending_confirm").get() as { n: number }).n;
    const before = count();
    const r = hc.reissueExpiredConfirm(old, "bibi", "stripe.charge", () => false);
    assert.equal(r.ok, false);
    assert.equal(!r.ok && r.code, "CONFIRM_STALE");
    assert.equal(count(), before);
    assert.equal(store.getWorkflow("wf-reissue-race")?.confirm_id, old);
    assert.deepEqual(sent, []);
    // Rattachée : notifiée une fois, après validation.
    const ok = hc.reissueExpiredConfirm(old, "bibi", "stripe.charge", (fresh) => store.rebindPausedWorkflowConfirm("wf-reissue-race", old, fresh.id));
    assert.equal(ok.ok, true);
    assert.deepEqual(sent, ["Confirmation demandée"]);
  });
});

describe("S.1 — confirmations antérieures et relais conversation", () => {
  it("confirmation sans signature outil (antérieure) : pas annoncée à renouveler, réémission refusée", async () => {
    const old = await paused("wf-reissue-legacy");
    const row = db.prepare("SELECT args_json FROM tools_pending_confirm WHERE id=?").get(old) as { args_json: string };
    const env = JSON.parse(row.args_json) as Record<string, unknown>;
    delete env.tool_sig;
    db.prepare("UPDATE tools_pending_confirm SET args_json=? WHERE id=?").run(JSON.stringify(env), old);
    expire(old);
    // Non réémissible : la relance l'annule comme avant (pas de pause sans issue).
    const legacy = await exec.execute("wf-reissue-legacy");
    assert.equal(legacy.error, "validation humaine expirée");
    assert.equal(store.getWorkflow("wf-reissue-legacy")?.status, "cancelled");
    await withApp(async (app) => {
      const shown = (await app.inject({ method: "GET", url: "/api/workflows/wf-reissue-legacy", headers: { "x-boby-user": "bibi" } })).json();
      assert.equal(shown.confirm_reissue_available, false);
    });
  });

  it("POST /api/conversations/:id/approve exige aussi le checkpoint affiché pour approuver", async () => {
    const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
    const { createAuthSession, createConversation } = await import("../db.ts");
    const live = await paused("wf-relay");
    const conv = createConversation("relais", "direct");
    const built = await buildApp({ port: 9972 });
    await built.app.ready();
    try {
      const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
      const relay = (payload: Record<string, unknown>) => built.app.inject({
        method: "POST", url: `/api/conversations/${conv.id}/approve`, headers: { cookie }, payload: { workflow_id: "wf-relay", ...payload },
      });
      const unbound = await relay({ decision: "approved" });
      assert.equal(unbound.statusCode, 409, unbound.body);
      assert.equal(hc.getPendingConfirm(live)?.status, "pending");
      assert.deepEqual(calls, []);
      const ok = await relay({ decision: "approved", confirm_id: live });
      assert.equal(ok.statusCode, 200, ok.body);
      assert.deepEqual(calls, [{ amount: 100 }]);
    } finally {
      await built.app.close();
    }
  });
});

describe("GET /api/workflows — confirmation vivante pour le Bureau", () => {
  it("indépendante du plafond À valider, fausse après expiration ou décision et pour une autre personne", async () => {
    const id = "wf-bureau-confirm";
    const confirmId = await paused(id);
    await withApp(async (app) => {
      const rows = async (user = "bibi") => (await app.inject({ method: "GET", url: "/api/workflows?limit=500", headers: { "x-boby-user": user } })).json().workflows;
      assert.equal((await rows()).find((w: { id: string }) => w.id === id).awaiting_confirmation, true);
      assert.equal((await rows("autre")).some((w: { id: string }) => w.id === id), false);
      expire(confirmId);
      assert.equal((await rows()).find((w: { id: string }) => w.id === id).awaiting_confirmation, false);
      db.prepare("UPDATE tools_pending_confirm SET expires_at=?, status='approved' WHERE id=?").run("2099-01-01T00:00:00.000Z", confirmId);
      assert.equal((await rows()).find((w: { id: string }) => w.id === id).awaiting_confirmation, false);
    });
  });
});
