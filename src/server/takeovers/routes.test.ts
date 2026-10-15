// « Je le fais moi-même » : chaque type accepté quitte réellement la file de
// l'IA (plus en attente, plus compté par /api/day) ; types exclus 422 ; 409 ;
// une seule prise en charge pour deux demandes simultanées ; échec = rien
// d'enregistré ; « C'est fait » sans résultat inventé.

import "../test_helpers/force_test_db.ts";

import { strict as assert } from "node:assert";
import { beforeEach, describe, it } from "node:test";
import Fastify from "fastify";

process.env.BOBY_GATEWAY_KEY = process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const { registerTakeoverRoutes, TAKEN_REASON } = await import("./routes.ts");
const { db, createConversation } = await import("../db.ts");
const { auditPath } = await import("../workflows/audit_log.ts");
const { readFileSync, existsSync } = await import("node:fs");
const agentic = await import("../agentic/store.ts");
const wfStore = await import("../workflows/store.ts");
const engineStore = await import("../engine/store.ts");
const { createPlanConfirm } = await import("../engine/plan_approval.ts");
const hc = await import("../mcp/gateway/human_confirm.ts");
const { buildDay } = await import("../day/routes.ts");
// Tables lues par /api/day, créées par leurs modules.
await import("../jobs/store.ts");
await import("../routines/store.ts");
await import("../telegram/approvals.ts");

const app = Fastify({ logger: false });
registerTakeoverRoutes(app);
await app.ready();

function take(item_key: unknown, user = "bibi", confirm_id?: unknown) {
  return app.inject({ method: "POST", url: "/api/takeovers", headers: { "x-boby-user": user }, payload: { item_key, confirm_id } });
}

function done(id: string, user = "bibi") {
  return app.inject({ method: "POST", url: `/api/takeovers/${id}/done`, headers: { "x-boby-user": user } });
}

function list(query = "", user = "bibi") {
  return app.inject({ method: "GET", url: `/api/takeovers${query}`, headers: { "x-boby-user": user } });
}

const confirm = () => hc.createPendingConfirm({ user_id: "bibi", tool_id: "gmail.send", args: {}, risk_level: "high", reason: "test" });

/** Demandes « À valider » de /api/day : identifiants et total. */
function toValidate(): { ids: string[]; total: number } {
  const d = buildDay({ userId: "bibi", now: new Date() }).to_validate;
  return { ids: d.items.map((i) => i.id), total: d.total };
}

function pausedRun(user = "bibi"): { id: string; confirmId: string } {
  const id = agentic.createRun({ user_id: user, conversation_id: `c-${Math.random()}`, goal: "Relancer la facture F-118", model: "mock" }).id;
  const c = confirm();
  agentic.updateRun(id, { status: "needs_confirm", confirm_id: c.id, pending_tool_id: "gmail.send" });
  return { id, confirmId: c.id };
}

function proposal(id: string): void {
  wfStore.createWorkflow({ id, user_id: "bibi", title: "Archiver 14 newsletters", goal: "archiver", dag: [], test_mode: true });
  wfStore.updateWorkflow(id, { status: "pending_approval", expires_at: new Date(Date.now() + 3600_000).toISOString() });
}

function missionPlan(): { id: string; confirmId: string } {
  const conv = createConversation("mission", "projet", null);
  const run = engineStore.createEngineRun({ conversation_id: conv.id, goal: "Monter 7 dépendances", project_id: null, test_mode: true });
  const confirmId = createPlanConfirm(engineStore.getEngineRun(run.id)!, "1) lire 2) monter", run.goal, "bibi");
  return { id: run.id, confirmId };
}

const rows = (key: string): string[] =>
  (db.prepare("SELECT status FROM human_takeovers WHERE item_key = ?").all(key) as Array<{ status: string }>).map((r) => r.status);

beforeEach(() => {
  db.exec("DELETE FROM human_takeovers");
  agentic._resetForTest();
  wfStore._resetForTest();
});

describe("POST /api/takeovers — types acceptés", () => {
  it("run agentique en pause : arrêté, validation refusée, plus compté par /api/day", async () => {
    const { id, confirmId } = pausedRun();
    const before = toValidate();
    assert.ok(before.ids.includes(`agentic_run:${id}`));
    const res = await take(`agentic_run:${id}`);
    assert.equal(res.statusCode, 201);
    const t = res.json().takeover;
    assert.deepEqual({ ...t, id: "", taken_at: "" }, {
      id: "", item_key: `agentic_run:${id}`, kind: "agentic_run", source_id: id, title: "Relancer la facture F-118",
      status: "taken", taken_at: "", done_at: null,
    });
    const run = agentic.getRun(id)!;
    assert.equal(run.status, "aborted");
    assert.equal(run.error, TAKEN_REASON);
    assert.equal(hc.getPendingConfirm(confirmId)?.status, "denied");
    const after = toValidate();
    assert.equal(after.ids.includes(`agentic_run:${id}`), false);
    assert.equal(after.total, before.total - 1, "une prise en charge n'est pas une demande à valider");
  });

  it("run agentique dont l'accord est déjà donné mais pas utilisé : l'accord est révoqué", async () => {
    const { id, confirmId } = pausedRun();
    assert.equal(hc.decideConfirm(confirmId, "bibi", "approved").ok, true);
    assert.equal((await take(`agentic_run:${id}`)).statusCode, 201);
    assert.equal(hc.getPendingConfirm(confirmId)?.status, "denied", "plus consommable");
  });

  it("proposition de workflow : arrêtée avec son motif, plus comptée", async () => {
    proposal("wf-prop");
    assert.ok(toValidate().ids.includes("workflow:wf-prop"));
    const res = await take("workflow:wf-prop");
    assert.equal(res.statusCode, 201);
    assert.equal(res.json().takeover.title, "Archiver 14 newsletters");
    const wf = wfStore.getWorkflow("wf-prop")!;
    assert.equal(wf.status, "cancelled");
    assert.equal(wf.error, TAKEN_REASON);
    assert.equal(toValidate().ids.includes("workflow:wf-prop"), false);
  });

  it("workflow en pause sur une étape : arrêté, confirmation refusée", async () => {
    wfStore.createWorkflow({ id: "wf-pause", user_id: "bibi", title: "Classer les factures", goal: "g", dag: [], test_mode: true });
    const c = confirm();
    wfStore.updateWorkflow("wf-pause", { status: "paused", confirm_id: c.id });
    const res = await take("workflow:wf-pause");
    assert.equal(res.statusCode, 201);
    assert.equal(wfStore.getWorkflow("wf-pause")!.status, "cancelled");
    assert.equal(hc.getPendingConfirm(c.id)?.status, "denied");
  });

  it("plan de mission : plan refusé, mission plus en attente ni comptée", async () => {
    const { id, confirmId } = missionPlan();
    assert.ok(toValidate().ids.includes(`engine_plan:${id}`));
    const res = await take(`engine_plan:${id}`);
    assert.equal(res.statusCode, 201);
    const run = engineStore.getEngineRun(id)!;
    assert.notEqual(run.status, "awaiting_plan_approval");
    assert.equal(run.error, TAKEN_REASON);
    assert.equal(hc.getPendingConfirm(confirmId)?.status, "denied");
    assert.equal(toValidate().ids.includes(`engine_plan:${id}`), false);
  });
});

describe("POST /api/takeovers — refus", () => {
  it("question, approbation Telegram, courtier : 422 explicite ; clé illisible ou type inconnu : 400", async () => {
    for (const key of ["question:q1", "approval:a1", "broker:fx1"]) {
      const res = await take(key);
      assert.equal(res.statusCode, 422, key);
      assert.match(res.json().error, /\S/);
    }
    for (const key of [undefined, 42, "", "sans-deux-points", ":x", "workflow:", `workflow:${"x".repeat(300)}`, "job:j1"]) {
      assert.equal((await take(key)).statusCode, 400, String(key));
    }
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM human_takeovers").get() as { n: number }).n, 0);
  });

  it("introuvable 404 ; autre utilisateur 403 ; plus en attente 409 ; déjà pris en charge 409", async () => {
    assert.equal((await take("agentic_run:absent")).statusCode, 404);
    assert.equal((await take("workflow:absent")).statusCode, 404);
    assert.equal((await take("engine_plan:absent")).statusCode, 404);
    const { id } = pausedRun("alice");
    assert.equal((await take(`agentic_run:${id}`)).statusCode, 403);
    assert.equal(agentic.getRun(id)!.status, "needs_confirm", "rien n'a été touché");
    proposal("wf-other");
    assert.equal((await take("workflow:wf-other", "alice")).statusCode, 403);
    const plan = missionPlan();
    assert.equal((await take(`engine_plan:${plan.id}`, "alice")).statusCode, 403);

    const finished = pausedRun();
    agentic.updateRun(finished.id, { status: "done" });
    assert.equal((await take(`agentic_run:${finished.id}`)).statusCode, 409);
    const first = pausedRun();
    assert.equal((await take(`agentic_run:${first.id}`)).statusCode, 201);
    const again = await take(`agentic_run:${first.id}`);
    assert.equal(again.statusCode, 409);
    assert.deepEqual(again.json(), { ok: false, error: "déjà pris en charge", already_taken: true });
    assert.deepEqual(rows(`agentic_run:${first.id}`), ["taken"]);
  });

  it("plan dont la confirmation a expiré : la mission est close comme un refus", async () => {
    const { id, confirmId } = missionPlan();
    db.prepare("UPDATE tools_pending_confirm SET status = 'expired' WHERE id = ?").run(confirmId);
    assert.equal((await take(`engine_plan:${id}`)).statusCode, 201);
    const run = engineStore.getEngineRun(id)!;
    assert.equal(run.status, "error");
    assert.equal(run.error, TAKEN_REASON);
    assert.equal(toValidate().ids.includes(`engine_plan:${id}`), false);
  });

  it("retrait impossible (confirmation de plan déjà décidée) : 409 et rien d'enregistré", async () => {
    const { id, confirmId } = missionPlan();
    db.prepare("UPDATE tools_pending_confirm SET status = 'approved' WHERE id = ?").run(confirmId);
    const res = await take(`engine_plan:${id}`);
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().already_taken, undefined);
    assert.equal(engineStore.getEngineRun(id)!.status, "awaiting_plan_approval");
    assert.deepEqual(rows(`engine_plan:${id}`), []);
  });

  it("enregistrement en échec après le retrait : tout est annulé, la demande reste en attente", async () => {
    const { id, confirmId } = pausedRun();
    db.exec("CREATE TRIGGER takeover_fail BEFORE INSERT ON human_takeovers BEGIN SELECT RAISE(ABORT, 'disque plein'); END");
    try {
      assert.equal((await take(`agentic_run:${id}`)).statusCode, 500);
    } finally {
      db.exec("DROP TRIGGER takeover_fail");
    }
    assert.equal(agentic.getRun(id)!.status, "needs_confirm");
    assert.equal(hc.getPendingConfirm(confirmId)?.status, "pending");
    assert.ok(toValidate().ids.includes(`agentic_run:${id}`));
  });

  it("confirmation affichée remplacée depuis (nouvelle pause) : 409, la nouvelle reste en attente (constat Codex P2)", async () => {
    const { id, confirmId } = pausedRun();
    assert.equal((await take(`agentic_run:${id}`, "bibi", "cf-ancienne")).statusCode, 409);
    assert.equal(agentic.getRun(id)!.status, "needs_confirm");
    assert.equal(hc.getPendingConfirm(confirmId)?.status, "pending");
    assert.deepEqual(rows(`agentic_run:${id}`), []);
    proposal("wf-change");
    assert.equal((await take("workflow:wf-change", "bibi", "cf-etape")).statusCode, 409, "étape affichée, proposition en base");
    assert.equal((await take("workflow:wf-change", "bibi", 42)).statusCode, 400);
    assert.equal((await take("workflow:wf-change", "bibi", "")).statusCode, 201, "proposition affichée, toujours en attente");
    assert.equal((await take(`agentic_run:${id}`, "bibi", confirmId)).statusCode, 201);
    const plan = missionPlan();
    assert.equal((await take(`engine_plan:${plan.id}`, "bibi", "cf-autre")).statusCode, 409);
    assert.equal(engineStore.getEngineRun(plan.id)!.status, "awaiting_plan_approval");
  });

  it("échec après l'annulation du workflow : journal fichier des workflows non écrit (constat Codex P2)", async () => {
    proposal("wf-journal");
    const before = existsSync(auditPath()) ? readFileSync(auditPath(), "utf8") : "";
    db.exec("CREATE TRIGGER motif_fail BEFORE UPDATE OF error ON workflows BEGIN SELECT RAISE(ABORT, 'disque plein'); END");
    try {
      assert.equal((await take("workflow:wf-journal")).statusCode, 500);
    } finally {
      db.exec("DROP TRIGGER motif_fail");
    }
    assert.equal(wfStore.getWorkflow("wf-journal")!.status, "pending_approval");
    assert.equal(existsSync(auditPath()) ? readFileSync(auditPath(), "utf8") : "", before, "aucune annulation défaite dans le journal");
    assert.equal((await take("workflow:wf-journal")).statusCode, 201);
    assert.match(readFileSync(auditPath(), "utf8").slice(before.length), /"workflow_id":"wf-journal","kind":"workflow.cancelled"/);
  });

  it("deux demandes simultanées : un seul effet", async () => {
    proposal("wf-race");
    const [a, b] = await Promise.all([take("workflow:wf-race"), take("workflow:wf-race")]);
    assert.deepEqual([a.statusCode, b.statusCode].sort(), [201, 409]);
    assert.deepEqual(rows("workflow:wf-race"), ["taken"]);
  });
});

describe("GET /api/takeovers et POST /api/takeovers/:id/done", () => {
  it("« C'est fait » : passe à done sans résultat ; idempotent (409) ; propriétaire vérifié", async () => {
    const { id } = pausedRun();
    const t = (await take(`agentic_run:${id}`)).json().takeover;
    proposal("wf-list");
    await take("workflow:wf-list");
    assert.deepEqual((await list("?status=taken")).json().takeovers.map((x: { item_key: string }) => x.item_key).sort(),
      [`agentic_run:${id}`, "workflow:wf-list"].sort());
    assert.deepEqual((await list("", "alice")).json().takeovers, []);
    assert.equal((await list("?status=autre")).statusCode, 400);

    assert.equal((await done("absent")).statusCode, 404);
    assert.equal((await done(t.id, "alice")).statusCode, 403);
    const res = await done(t.id);
    assert.equal(res.statusCode, 200);
    const fini = res.json().takeover;
    assert.equal(fini.status, "done");
    assert.ok(Date.parse(fini.done_at) >= Date.parse(fini.taken_at));
    assert.deepEqual(Object.keys(fini).sort(), ["done_at", "id", "item_key", "kind", "source_id", "status", "taken_at", "title"]);
    assert.equal(agentic.getRun(id)!.status, "aborted", "la source n'est pas réécrite comme faite par l'IA");
    assert.equal((await done(t.id)).statusCode, 409);
    assert.deepEqual((await list("?status=done")).json().takeovers.map((x: { id: string }) => x.id), [t.id]);
    assert.equal((await list()).json().takeovers.length, 2);
  });
});
