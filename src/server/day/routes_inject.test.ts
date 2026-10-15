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
const { createPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
const { updateWorkflow, getWorkflow } = await import("../workflows/store.ts");
const getWorkflowConfirm = (id: string): string => getWorkflow(id)!.confirm_id!;
const { db, setSetting } = await import("../db.ts");

/** Confirmation réelle (`tools_pending_confirm`), vivante 15 min ; `expiresInMs` la fait échoir. */
function confirm(user_id: string, expiresInMs?: number): string {
  const c = createPendingConfirm({ user_id, tool_id: "fs.write", args: {}, risk_level: "high", reason: "test" });
  if (expiresInMs !== undefined) {
    db.prepare("UPDATE tools_pending_confirm SET expires_at = ? WHERE id = ?").run(new Date(Date.now() + expiresInMs).toISOString(), c.id);
  }
  return c.id;
}
function waitingRun(user_id: string, conversation_id: string, goal: string, confirmId = confirm(user_id)) {
  const r = agentic.createRun({ user_id, conversation_id, goal, model: "m" });
  agentic.updateRun(r.id, { status: "needs_confirm", confirm_id: confirmId });
  return r;
}
function planToApprove(user_id: string, conversation_id: string, goal: string, confirmId = confirm(user_id)) {
  const m = engine.createEngineRun({ conversation_id, goal, user_id });
  engine.updateEngineRun(m.id, { status: "awaiting_plan_approval", confirm_id: confirmId });
  return m;
}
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
    assert.deepEqual(body.to_validate, { items: [], total: 0, ready: 0, to_renew: 0 });
    for (const block of [body.today, body.todo]) {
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
    agentic.updateRun(paused.id, { status: "needs_confirm", confirm_id: confirm("bibi") });
    const done = agentic.createRun({ user_id: "bibi", conversation_id: conv.id, goal: "Relire la PR", model: "m" });
    agentic.updateRun(done.id, { status: "done", finished_at: new Date().toISOString() });
    const failed = agentic.createRun({ user_id: "bibi", conversation_id: conv.id, goal: "Migrer", model: "m" });
    agentic.updateRun(failed.id, { status: "error", error: "boom" });

    const wf = createWorkflow({ user_id: "bibi", title: "Diagnostiquer la PR #12", goal: "g", dag: [], initial_status: "pending_approval", agent_ids: ["kimi"] });
    createWorkflow({ user_id: "bibi", title: "Planifié", goal: "g", dag: [] });
    const mission = planToApprove("bibi", conv.id, "Refondre l'accueil");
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
    const waiting = waitingRun("masque", conv.id, "En pause");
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

describe("À valider : seulement les décisions humaines, une fois chacune", () => {
  const mine = (userId: string): string[] => buildDay({ userId, now: new Date() }).to_validate.items.map((i) => i.id);

  it("workflow en pause : compté si sa confirmation est vivante, sinon non", () => {
    const pause = (title: string, confirmId: string | null) => {
      const wf = createWorkflow({ user_id: "wfp", title, goal: "g", dag: [], agent_ids: ["kimi"] });
      updateWorkflow(wf.id, { status: "paused", confirm_id: confirmId });
      return wf;
    };
    const live = pause("Classer les factures", confirm("wfp"));
    const stale = pause("Échu", confirm("wfp", -1000));
    const bare = pause("Pause sans confirmation", null);
    const day = buildDay({ userId: "wfp", now: new Date() });
    const item = day.to_validate.items.find((i) => i.id === `workflow:${live.id}`);
    assert.deepEqual(item && { status: item.status, title: item.title, target: item.target, agent_ids: item.agent_ids },
      { status: "paused", title: "Classer les factures", target: { nav: "inbox" }, agent_ids: ["kimi"] });
    // Date de la demande d'étape, pas celle du workflow.
    db.prepare("UPDATE tools_pending_confirm SET created_at = '2026-01-02T00:00:00.000Z' WHERE id = ?").run(getWorkflowConfirm(live.id));
    assert.equal(buildDay({ userId: "wfp", now: new Date() }).to_validate.items.find((i) => i.id === `workflow:${live.id}`)!.at, "2026-01-02T00:00:00.000Z");
    assert.ok(!mine("wfp").includes(`workflow:${stale.id}`));
    assert.ok(!mine("wfp").includes(`workflow:${bare.id}`));
    assert.ok(!mine("autre").includes(`workflow:${live.id}`), "filtre utilisateur");
  });

  it("plan de mission : à décider tant que ni approuvé ni refusé (une demande expirée se réémet), filtré par utilisateur", () => {
    const conv = createConversation("Plans", "direct");
    const live = planToApprove("plan", conv.id, "Vivant");
    const expired = planToApprove("plan", conv.id, "Expiré", confirm("plan", -1000));
    const decided = planToApprove("plan", conv.id, "Déjà approuvé");
    db.prepare("UPDATE tools_pending_confirm SET status = 'approved' WHERE id = ?").run(engine.getEngineRun(decided.id)!.confirm_id);
    const theirs = planToApprove("autre-plan", conv.id, "D'autrui");
    const ids = mine("plan");
    assert.ok(ids.includes(`engine_plan:${live.id}`));
    assert.ok(ids.includes(`engine_plan:${expired.id}`));
    assert.ok(!ids.includes(`engine_plan:${decided.id}`));
    assert.ok(!ids.includes(`engine_plan:${theirs.id}`));
    assert.ok(mine("autre-plan").includes(`engine_plan:${theirs.id}`));
  });

  it("approbation `smoke` (autotest Telegram) jamais comptée", () => {
    const smoke = createApproval({ kind: "smoke", subject: "smoke: test" });
    const gate = createApproval({ kind: "boby.job.gate", subject: "Valider le job" });
    const ids = mine("bibi");
    assert.ok(!ids.includes(`approval:${smoke.id}`));
    assert.ok(ids.includes(`approval:${gate.id}`));
  });

  it("courtier : compté seulement gate allumée, proposition vivante ou à trancher, de l'utilisateur", async () => {
    await import("../broker/schema.ts");
    const effect = db.prepare(`INSERT INTO broker_effects (id, kind, kind_version, payload_json, target_json, account_json, origin_json,
      simulation, render_version, envelope_hash, dedup_key, status, created_at, expires_at) VALUES (?, 'k', 1, '{}', '{}', '{}', ?, 0, 1, 'h', ?, ?, ?, ?)`);
    const now = Date.now();
    const add = (id: string, user: string, status: string, expiresInMs: number) =>
      effect.run(id, JSON.stringify({ user_id: user }), id, status, new Date(now).toISOString(), new Date(now + expiresInMs).toISOString());
    add("fx-live", "fx", "proposee", 3600_000);
    add("fx-echu", "fx", "proposee", -1000);
    add("fx-trancher", "fx", "a_trancher", -1000);
    add("fx-fait", "fx", "approuvee", 3600_000);
    add("fx-autrui", "autre-fx", "proposee", 3600_000);
    setSetting("broker.enabled", "0");
    assert.deepEqual(mine("fx").filter((id) => id.startsWith("broker:")), []);
    setSetting("broker.enabled", "1");
    try {
      const day = buildDay({ userId: "fx", now: new Date() });
      const fx = day.to_validate.items.filter((i) => i.id.startsWith("broker:"));
      assert.deepEqual(fx.map((i) => i.id).sort(), ["broker:fx-live", "broker:fx-trancher"]);
      assert.deepEqual(fx[0]!.target, { nav: "inbox" });
    } finally {
      setSetting("broker.enabled", "0");
    }
  });

  it("le run agentique d'une mission en cours n'attend qu'une fois ; total = liste, sans doublon", () => {
    const conv = createConversation("Mission", "direct");
    const run = waitingRun("dup", conv.id, "Étape de la mission");
    const mission = engine.createEngineRun({ conversation_id: conv.id, goal: "Mission" });
    engine.updateEngineRun(mission.id, { status: "executing", agentic_run_id: run.id });
    const day = buildDay({ userId: "dup", now: new Date() });
    const ids = day.to_validate.items.map((i) => i.id);
    assert.ok(ids.includes(`agentic_run:${run.id}`));
    assert.ok(!ids.includes(`engine_plan:${mission.id}`));
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(day.to_validate.total, ids.length);
  });
});

describe("S.7 : « à renouveler » distinct de « prête à approuver », compté à part", () => {
  const state = (block: { items: DayItem[] }, id: string) => block.items.find((i) => i.id === id)?.state;

  it("plan de mission expiré (marqué ou échu) : à renouveler, pas prêt", () => {
    const conv = createConversation("Plans S.7", "direct");
    const live = planToApprove("s7-plan", conv.id, "Vivant");
    const lazy = planToApprove("s7-plan", conv.id, "Échu", confirm("s7-plan", -1000));
    const marked = planToApprove("s7-plan", conv.id, "Marqué expiré");
    db.prepare("UPDATE tools_pending_confirm SET status = 'expired' WHERE id = ?").run(engine.getEngineRun(marked.id)!.confirm_id);
    const day = buildDay({ userId: "s7-plan", conversationId: conv.id, now: new Date() });
    assert.equal(state(day.to_validate, `engine_plan:${live.id}`), "ready");
    assert.equal(state(day.to_validate, `engine_plan:${lazy.id}`), "to_renew");
    assert.equal(state(day.to_validate, `engine_plan:${marked.id}`), "to_renew");
    assert.deepEqual([day.to_validate.total, day.to_validate.ready, day.to_validate.to_renew], [3, 1, 2]);
  });

  it("run à confirmation expirée : dans « À faire » et « À valider », marqué à renouveler, compté à part", () => {
    const conv = createConversation("Runs S.7", "direct");
    const live = waitingRun("s7-run", conv.id, "Vivante");
    const lazy = waitingRun("s7-run", conv.id, "Échue, pas encore marquée", confirm("s7-run", -1000));
    const marked = waitingRun("s7-run", conv.id, "Marquée expirée");
    db.prepare("UPDATE tools_pending_confirm SET status = 'expired' WHERE id = ?").run(agentic.getRun(marked.id)!.confirm_id);
    const day = buildDay({ userId: "s7-run", conversationId: conv.id, now: new Date() });
    assert.equal(state(day.to_validate, `agentic_run:${live.id}`), "ready");
    for (const r of [lazy, marked]) {
      assert.equal(state(day.to_validate, `agentic_run:${r.id}`), "to_renew");
      assert.equal(state(day.todo, `agentic_run:${r.id}`), "to_renew");
    }
    assert.equal(state(day.todo, `agentic_run:${live.id}`), undefined, "une demande prête n'est pas à faire");
    assert.deepEqual([day.to_validate.total, day.to_validate.ready, day.to_validate.to_renew], [3, 1, 2]);
    assert.equal(day.todo.total, 2);
    assert.deepEqual(buildDay({ userId: "autre", now: new Date() }).todo.items.filter((i) => i.state), [], "filtre utilisateur");
  });

  it("simulation du courtier : jamais comptée", async () => {
    await import("../broker/schema.ts");
    const now = Date.now();
    const add = db.prepare(`INSERT INTO broker_effects (id, kind, kind_version, payload_json, target_json, account_json, origin_json,
      simulation, render_version, envelope_hash, dedup_key, status, created_at, expires_at) VALUES (?, 'k', 1, '{}', '{}', '{}', ?, ?, 1, 'h', ?, 'proposee', ?, ?)`);
    for (const [id, sim] of [["s7-reel", 0], ["s7-simu", 1]] as const) {
      add.run(id, JSON.stringify({ user_id: "s7-fx" }), sim, id, new Date(now).toISOString(), new Date(now + 3600_000).toISOString());
    }
    setSetting("broker.enabled", "1");
    try {
      const tv = buildDay({ userId: "s7-fx", now: new Date() }).to_validate;
      assert.deepEqual(tv.items.filter((i) => i.id.startsWith("broker:")).map((i) => [i.id, i.state]), [["broker:s7-reel", "ready"]]);
    } finally {
      setSetting("broker.enabled", "0");
    }
  });

  it("même nombre partout : compteur, liste d'À valider, « À faire » de Ma journée, route et conversation", async () => {
    const conv = createConversation("Partout", "direct");
    const other = createConversation("Ailleurs", "direct");
    waitingRun("bibi", conv.id, "Prête");
    const run = waitingRun("bibi", conv.id, "À renouveler", confirm("bibi", -1000));
    const plan = planToApprove("bibi", conv.id, "Plan à renouveler", confirm("bibi", -1000));
    waitingRun("bibi", other.id, "Ailleurs, à renouveler", confirm("bibi", -1000));
    for (const url of ["/api/day", `/api/day?conversation_id=${encodeURIComponent(conv.id)}`]) {
      const { to_validate: tv, todo } = (await getDay(url)).json() as { to_validate: { items: DayItem[]; total: number; ready: number; to_renew: number }; todo: { items: DayItem[] } };
      const renew = tv.items.filter((i) => i.state === "to_renew").map((i) => i.id).sort();
      assert.equal(tv.total, tv.items.length, url);
      assert.equal(tv.ready, tv.items.filter((i) => i.state === "ready").length, url);
      assert.equal(tv.to_renew, renew.length, url);
      assert.deepEqual(todo.items.filter((i) => i.state === "to_renew").map((i) => i.id).sort(), renew, url);
    }
    const scoped = (await getDay(`/api/day?conversation_id=${encodeURIComponent(conv.id)}`)).json();
    assert.deepEqual([scoped.to_validate.ready, scoped.to_validate.to_renew], [1, 2]);
    assert.deepEqual(scoped.todo.items.map((i: DayItem) => i.id).sort(), [`agentic_run:${run.id}`, `engine_plan:${plan.id}`].sort());
  });
});
