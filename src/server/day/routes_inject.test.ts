// Spec 019 PR 3 — « Ma journée » : GET /api/day agrège les sources existantes.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-day-routes-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_DAILY_BUDGET_USD = "7";

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { createAuthSession, createConversation } = await import("../db.ts");
const { askQuestion } = await import("../questions/store.ts");
const { createApproval } = await import("../telegram/approvals.ts");
const agentic = await import("../agentic/store.ts");
const { createWorkflow } = await import("../workflows/store.ts");
const engine = await import("../engine/store.ts");
const routines = await import("../routines/store.ts");
const { stopRoutinesScheduler } = await import("../routines/scheduler.ts");
const { createJob } = await import("../jobs/store.ts");
const { recordAgentCall } = await import("../billing/budget.ts");
const { buildDay } = await import("./routes.ts");
type DayItem = import("./routes.ts").DayItem;

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  const built = await buildApp({ port: 9982 });
  app = built.app;
  await app.ready();
  stopRoutinesScheduler();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
});
after(async () => {
  stopRoutinesScheduler();
  await app.close();
});

function getDay(url = "/api/day", headers: Record<string, string> = {}) {
  return app.inject({ method: "GET", url, headers: { cookie, ...headers } });
}

const ids = (block: { items: Array<{ id: string }> }) => block.items.map((i) => i.id).sort();

describe("GET /api/day", () => {
  it("401 sans session", async () => {
    const res = await app.inject({ method: "GET", url: "/api/day" });
    assert.equal(res.statusCode, 401);
  });

  it("base vide : trois blocs vides, budget du jour, aucune donnée inventée", async () => {
    const res = await getDay();
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.ok, true);
    for (const block of [body.to_validate, body.today, body.todo]) {
      assert.deepEqual(block, { items: [], total: 0 });
    }
    assert.deepEqual(body.budget, { spent_usd: 0, limit_usd: 7 });
    assert.ok(!Number.isNaN(Date.parse(body.generated_at)));
  });

  it("agrège validations, travaux du jour et travaux à reprendre", async () => {
    const conv = createConversation("Journée", "direct");
    const q = askQuestion({ conversationId: conv.id, question: "Quel ton pour la relance ?", options: [] });
    assert.ok(q.ok);
    const deploy = createApproval({ kind: "deploy", ref_id: "job-1", subject: "Déployer v2" });
    const answered = createApproval({ kind: "deploy", subject: "Déjà décidé" });
    const { decideApproval } = await import("../telegram/approvals.ts");
    decideApproval(answered.id, "approve", { actor: "test" });

    const paused = agentic.createRun({ user_id: "bibi", conversation_id: conv.id, goal: "Corriger la CI", model: "opus",
      driver_identity: { version: 1, provider: "cli", model: "opus", executable: "claude" } });
    agentic.updateRun(paused.id, { status: "needs_confirm" });
    const done = agentic.createRun({ user_id: "bibi", conversation_id: conv.id, goal: "Relire la PR", model: "m" });
    agentic.updateRun(done.id, { status: "done", finished_at: new Date().toISOString() });
    const failed = agentic.createRun({ user_id: "bibi", conversation_id: conv.id, goal: "Migrer", model: "m" });
    agentic.updateRun(failed.id, { status: "error", error: "boom" });

    const wf = createWorkflow({ user_id: "bibi", title: "Diagnostiquer la PR #12", goal: "g", dag: [], initial_status: "pending_approval", agent_ids: ["kimi"] });
    createWorkflow({ user_id: "bibi", title: "Planifié", goal: "g", dag: [] });
    const mission = engine.createEngineRun({ conversation_id: conv.id, goal: "Refondre l'accueil" });
    engine.updateEngineRun(mission.id, { status: "awaiting_plan_approval" });
    engine.addEngineRunAgents(mission.id, ["claude", "gemini"]);

    const routine = routines.createRoutine({
      name: "Point du matin", cron: "0 8 * * *", tz: "Europe/Paris",
      action: { kind: "notify", text: "Bonjour" }, deliverTelegram: false, deliverPush: false,
      enabled: true, nextRunAt: null,
    });
    const okRun = routines.startRun(routine.id, "manual");
    routines.finishRun(okRun.id, "ok", "fait", null);
    const koRun = routines.startRun(routine.id, "schedule");
    routines.finishRun(koRun.id, "error", null, "réseau");
    const { job } = createJob({ intent: "Mettre à jour les dépendances", source: "test" });
    recordAgentCall("claude", "chat", 0.25);

    const body = (await getDay()).json();
    assert.deepEqual(ids(body.to_validate), [
      `agentic_run:${paused.id}`, `approval:${deploy.id}`, `engine_plan:${mission.id}`,
      `question:${q.ok && q.question.id}`, `workflow:${wf.id}`,
    ].sort());
    assert.deepEqual(ids(body.today), [`agentic_run:${done.id}`, `job:${job.id}`, `routine_run:${okRun.id}`].sort());
    assert.deepEqual(ids(body.todo), [`agentic_run:${failed.id}`, `routine_run:${koRun.id}`].sort());
    assert.equal(body.to_validate.total, 5);
    assert.deepEqual(body.budget, { spent_usd: 0.25, limit_usd: 7 });

    const items: DayItem[] = [...body.to_validate.items, ...body.today.items, ...body.todo.items];
    const byId = new Map(items.map((i) => [i.id, i]));
    const get = (id: string): DayItem => {
      const item = byId.get(id);
      assert.ok(item, id);
      return item;
    };
    assert.deepEqual(get(`question:${q.ok && q.question.id}`).target, { nav: "chats", conversation_id: conv.id });
    assert.equal(get(`question:${q.ok && q.question.id}`).title, "Quel ton pour la relance ?");
    assert.deepEqual(get(`engine_plan:${mission.id}`).target, { nav: "engine-runs", conversation_id: conv.id });
    assert.deepEqual(get(`workflow:${wf.id}`).target, { nav: "proposals" });
    assert.deepEqual(get(`approval:${deploy.id}`).target, { nav: "telegram" });
    assert.deepEqual(get(`routine_run:${koRun.id}`).target, { nav: "routines" });
    assert.equal(get(`routine_run:${koRun.id}`).title, "Point du matin");
    assert.equal(get(`job:${job.id}`).title, "Mettre à jour les dépendances");
    assert.equal(get(`agentic_run:${failed.id}`).status, "error");
    // IA connues de la source ; question et approbation n'en connaissent aucune.
    assert.deepEqual(get(`agentic_run:${paused.id}`).agent_ids, ["claude"]);
    assert.deepEqual(get(`engine_plan:${mission.id}`).agent_ids, ["claude", "gemini"]);
    assert.deepEqual(get(`workflow:${wf.id}`).agent_ids, ["kimi"]);
    assert.deepEqual(get(`question:${q.ok && q.question.id}`).agent_ids, []);
    assert.deepEqual(get(`approval:${deploy.id}`).agent_ids, []);
    assert.deepEqual(get(`agentic_run:${failed.id}`).agent_ids, []);
  });

  it("aucune fuite entre conversations ni entre utilisateurs", async () => {
    const a = createConversation("A", "direct");
    const b = createConversation("B", "direct");
    const qa = askQuestion({ conversationId: a.id, question: "Question de A ?", options: [] });
    const qb = askQuestion({ conversationId: b.id, question: "Question de B ?", options: [] });
    assert.ok(qa.ok && qb.ok);
    const runB = agentic.createRun({ user_id: "bibi", conversation_id: b.id, goal: "Run de B", model: "m" });
    const other = agentic.createRun({ user_id: "autre", conversation_id: a.id, goal: "Run d'autrui", model: "m" });
    createWorkflow({ user_id: "autre", title: "Proposition d'autrui", goal: "g", dag: [], initial_status: "pending_approval" });

    const scoped = (await getDay(`/api/day?conversation_id=${encodeURIComponent(a.id)}`)).json();
    const all = [...scoped.to_validate.items, ...scoped.today.items, ...scoped.todo.items];
    assert.deepEqual(all.map((i: { id: string }) => i.id), [`question:${qa.ok && qa.question.id}`]);
    assert.ok(!JSON.stringify(scoped).includes("de B"));

    const global = (await getDay()).json();
    const text = JSON.stringify(global);
    assert.ok(text.includes(`agentic_run:${runB.id}`));
    assert.ok(!text.includes(other.id), "le run d'un autre utilisateur ne fuit pas");
    assert.ok(!text.includes("Proposition d'autrui"));
    for (const item of global.to_validate.items) {
      if (item.id === `question:${qa.ok && qa.question.id}`) assert.equal(item.target.conversation_id, a.id);
      if (item.id === `question:${qb.ok && qb.question.id}`) assert.equal(item.target.conversation_id, b.id);
    }

    const theirs = (await getDay("/api/day", { "x-boby-user": "autre" })).json();
    assert.ok(JSON.stringify(theirs).includes(other.id));
    assert.ok(!JSON.stringify(theirs).includes(runB.id));
  });

  it("400 sur conversation_id vide ou trop long", async () => {
    assert.equal((await getDay("/api/day?conversation_id=")).statusCode, 400);
    assert.equal((await getDay(`/api/day?conversation_id=${"x".repeat(200)}`)).statusCode, 400);
  });
});

describe("buildDay", () => {
  it("ignore ce qui date de plus de 24 h, borne la liste et tronque les titres", () => {
    const conv = createConversation("Bornes", "direct");
    for (let i = 0; i < 25; i++) {
      const r = agentic.createRun({ user_id: "bornes", conversation_id: conv.id, goal: `${"t".repeat(300)}${i}`, model: "m" });
      agentic.updateRun(r.id, { status: "done" });
    }
    const day = buildDay({ userId: "bornes", conversationId: conv.id, now: new Date() });
    assert.equal(day.today.total, 25);
    assert.equal(day.today.items.length, 20);
    assert.ok(day.today.items.every((i) => i.title.length <= 140));
    const later = buildDay({ userId: "bornes", conversationId: conv.id, now: new Date(Date.now() + 25 * 3600_000) });
    assert.equal(later.today.total, 0);
  });

  it("finding Codex P2 : 100 runs récents ne masquent ni une confirmation ni un échec", () => {
    const conv = createConversation("Masquage", "direct");
    const waiting = agentic.createRun({ user_id: "masque", conversation_id: conv.id, goal: "En pause", model: "m" });
    agentic.updateRun(waiting.id, { status: "needs_confirm" });
    const failed = agentic.createRun({ user_id: "masque", conversation_id: conv.id, goal: "Échoué", model: "m" });
    agentic.updateRun(failed.id, { status: "error" });
    for (let i = 0; i < 101; i++) {
      const r = agentic.createRun({ user_id: "masque", conversation_id: conv.id, goal: `ok ${i}`, model: "m" });
      agentic.updateRun(r.id, { status: "done" });
    }
    const day = buildDay({ userId: "masque", conversationId: conv.id, now: new Date() });
    assert.deepEqual(day.to_validate.items.map((i) => i.id), [`agentic_run:${waiting.id}`]);
    assert.deepEqual(day.todo.items.map((i) => i.id), [`agentic_run:${failed.id}`]);
    assert.equal(day.today.total, 101);
    assert.equal(day.today.items.length, 20);
  });
});
