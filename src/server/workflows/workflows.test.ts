// PR-B v0.89.0 — tests workflows : planner heuristic + executor (mock mode) + e2e
// "search → summarize → slack_send".
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-workflows-test.sqlite";
process.env.BOBY_GATEWAY_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.BOBY_WORKFLOWS_MOCK = "1";
process.env.BOBY_WORKFLOWS_DIR = "/tmp/boby-workflows-test";

const planner = await import("./planner.ts");
const store = await import("./store.ts");
const exec = await import("./executor.ts");
const reg = await import("../mcp/gateway/tools_registry.ts");
const confirms = await import("../mcp/gateway/human_confirm.ts");
const { db } = await import("../db.ts");
const disc = await import("./discovery.ts");
const { registerWorkflowsRoutes } = await import("./routes.ts");

beforeEach(() => {
  store._resetForTest();
  reg._resetForTest();
  confirms._resetForTest();
});

function seedTools(): void {
  reg.upsertEntry({
    tool_id: "tavily.search",
    server_id: "tavily",
    description: "Web search",
    category: "search",
    tags: ["search", "web"],
    risk_level: "low",
  });
  reg.upsertEntry({
    tool_id: "boby_local.summarize",
    server_id: "boby_local",
    description: "Summarize text",
    category: "dev",
    risk_level: "low",
  });
  reg.upsertEntry({
    tool_id: "slack.post_message",
    server_id: "slack",
    description: "Post Slack message",
    category: "comms",
    capabilities: ["external_write", "credential_required"],
    risk_level: "medium",
  });
  reg.upsertEntry({
    tool_id: "telegram.send_message",
    server_id: "telegram",
    description: "Telegram send",
    category: "comms",
    capabilities: ["external_write", "credential_required"],
    risk_level: "low",
  });
}

test("planner heuristic decompose 'search→slack' goal (v0.96 retrait fake summarize)", async () => {
  seedTools();
  const p = await planner.planGoal({
    user_id: "bibi",
    goal: "trouve 5 articles sur les LLMs open-source mai 2026 et envoie résumé à Slack",
  });
  assert.equal(p.dag.length, 2);
  assert.equal(p.dag[0].tool_id, "tavily.search");
  assert.equal(p.dag[1].tool_id, "slack.post_message");
  assert.deepEqual(p.dag[1].depends_on, [0]);
  assert.equal(p.used_llm, false);
});

test("planner heuristic single-step pour telegram send", async () => {
  seedTools();
  const p = await planner.planGoal({
    user_id: "bibi",
    goal: "envoie un message Telegram disant bonjour",
  });
  assert.equal(p.dag.length, 1);
  assert.equal(p.dag[0].tool_id, "telegram.send_message");
});

test("planner refuse de promettre un outil présent mais non READY", async () => {
  seedTools();
  reg.setInstallStatus("tavily.search", "pending");
  await assert.rejects(
    planner.planGoal({
      user_id: "bibi",
      goal: "trouve 5 articles sur Boby et envoie le résumé à Slack",
    }),
    /outil\(s\) non disponible\(s\) : tavily\.search/,
  );
});

test("planner refuse un fallback générique sans aucun outil READY", async () => {
  await assert.rejects(
    planner.planGoal({ user_id: "bibi", goal: "analyse ce sujet inédit" }),
    /aucun outil READY/,
  );
});

test("planner ne choisit jamais un outil non-search pour son fallback query", async () => {
  reg.upsertEntry({
    tool_id: "slack.list_channels",
    server_id: "slack",
    description: "liste les canaux",
    category: "comms",
    install_status: "ready",
  });
  await assert.rejects(
    planner.planGoal({ user_id: "bibi", goal: "analyse les canaux disponibles" }),
    /aucun outil READY/,
  );
});

test("route plan renvoie 409 sans créer de workflow quand les outils sont indisponibles", async () => {
  const app = Fastify();
  registerWorkflowsRoutes(app);
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/workflows/plan",
      headers: { "x-boby-user": "bibi" },
      payload: { goal: "génère une image de Boby" },
    });
    assert.equal(response.statusCode, 409);
    assert.equal(response.json().ok, false);
    assert.match(response.json().error, /media\.fal\.flux-2/);
    assert.equal(store.listWorkflows("bibi").length, 0);
  } finally {
    await app.close();
  }
});

test("createWorkflow + listSteps", async () => {
  seedTools();
  const p = await planner.planGoal({
    user_id: "bibi",
    goal: "trouve 5 articles sur boby et envoie à Slack",
  });
  const wf = store.createWorkflow({
    id: p.workflow_id,
    user_id: "bibi",
    title: p.title,
    goal: p.goal,
    dag: p.dag,
    test_mode: true,
  });
  assert.equal(wf.status, "planned");
  assert.equal(wf.current_step, 0);
  assert.equal(wf.test_mode, true);
  const steps = store.listSteps(p.workflow_id);
  assert.equal(steps.length, 2);
  assert.equal(steps[0].tool_id, "tavily.search");
});

test("executor e2e (mock) — workflow done après 2 steps", async () => {
  seedTools();
  const p = await planner.planGoal({
    user_id: "bibi",
    goal: "trouve 5 articles sur Karpathy et envoie résumé à Slack",
    test_mode: true,
  });
  store.createWorkflow({
    id: p.workflow_id,
    user_id: "bibi",
    title: p.title,
    goal: p.goal,
    dag: p.dag,
    test_mode: true,
  });
  const r = await exec.execute(p.workflow_id);
  assert.equal(r.ok, true);
  assert.equal(r.workflow.status, "done");
  const steps = store.listSteps(p.workflow_id);
  assert.ok(steps.every((s) => s.status === "done"));
  // Le résultat du step 0 (mock) doit être propagé dans le step 1
  assert.ok(steps[1].result);
});

test("executor cancels workflow via cancel()", async () => {
  seedTools();
  const p = await planner.planGoal({
    user_id: "bibi",
    goal: "envoie un message Telegram disant test",
  });
  store.createWorkflow({
    id: p.workflow_id,
    user_id: "bibi",
    title: p.title,
    goal: p.goal,
    dag: p.dag,
    test_mode: true,
  });
  assert.equal(exec.cancel(p.workflow_id), true);
  const wf = store.getWorkflow(p.workflow_id);
  assert.equal(wf?.status, "cancelled");
});

test("executor fails sur tool absent + log discovery + suggest candidats", async () => {
  // PAS de seedTools() ici → tavily.search est absent du registry
  reg.upsertEntry({
    tool_id: "fal.flux-2",
    server_id: "fal",
    description: "Flux 2",
    category: "media",
    risk_level: "medium",
  });
  const wf = store.createWorkflow({
    id: "wf-missing",
    user_id: "bibi",
    title: "search test",
    goal: "search",
    dag: [
      {
        index: 0,
        tool_id: "tavily.search",
        args: { query: "test" },
        depends_on: [],
        description: "search",
        requires_confirm: false,
      },
    ],
    test_mode: true,
  });
  const r = await exec.execute(wf.id);
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /tavily.search absent/);
  const final = store.getWorkflow(wf.id);
  assert.equal(final?.status, "failed");
});

test("discovery anti-typosquat détecte name suspect", () => {
  // Seed un tool connu
  reg.upsertEntry({
    tool_id: "slack.post_message",
    server_id: "slack",
    description: "Slack",
    category: "comms",
    risk_level: "medium",
  });
  // Tentative avec un tool très proche (typo)
  const report = disc.handleMissingTool("wf-test", "slack.post_messagex");
  assert.equal(report.typosquat_blocked, true);
  assert.equal(report.typosquat_suspect_against, "slack.post_message");
});

test("discovery laisse passer un tool name distinct", () => {
  reg.upsertEntry({
    tool_id: "slack.post_message",
    server_id: "slack",
    description: "Slack",
    category: "comms",
    risk_level: "medium",
  });
  const report = disc.handleMissingTool("wf-test", "stripe.charge");
  assert.equal(report.typosquat_blocked, false);
});

test("checkpoint en non-test_mode pause workflow + retourne confirm_id", async () => {
  // Tool avec requires_confirm=true via capability "monetary"
  reg.upsertEntry({
    tool_id: "stripe.charge",
    server_id: "stripe",
    description: "Stripe charge",
    category: "business",
    capabilities: ["monetary", "external_write"],
    risk_level: "high",
  });
  const wf = store.createWorkflow({
    id: "wf-paywall",
    user_id: "bibi",
    title: "test",
    goal: "test",
    dag: [
      {
        index: 0,
        tool_id: "stripe.charge",
        args: { amount: 100 },
        depends_on: [],
        description: "charge",
        requires_confirm: true,
      },
    ],
    test_mode: false, // checkpoint actif
  });
  const r = await exec.execute(wf.id);
  assert.equal(r.ok, false);
  assert.ok(r.needs_human);
  assert.ok(r.needs_human!.confirm_id);
  const wf2 = store.getWorkflow(wf.id);
  assert.equal(wf2?.status, "paused");
  assert.ok(wf2?.confirm_id);
});

test("checkpoint en test_mode bypass + workflow done", async () => {
  reg.upsertEntry({
    tool_id: "stripe.charge",
    server_id: "stripe",
    description: "Stripe charge",
    category: "business",
    capabilities: ["monetary", "external_write"],
    risk_level: "high",
  });
  const wf = store.createWorkflow({
    id: "wf-bypass",
    user_id: "bibi",
    title: "test",
    goal: "test",
    dag: [
      {
        index: 0,
        tool_id: "stripe.charge",
        args: { amount: 100 },
        depends_on: [],
        description: "charge",
        requires_confirm: true,
      },
    ],
    test_mode: true, // bypass
  });
  const r = await exec.execute(wf.id);
  assert.equal(r.ok, true);
  assert.equal(r.workflow.status, "done");
});

test("checkpoint repris distingue une décision refusée d'une expiration réelle", async () => {
  reg.upsertEntry({
    tool_id: "stripe.charge",
    server_id: "stripe",
    description: "Stripe charge",
    category: "business",
    capabilities: ["monetary", "external_write"],
    risk_level: "high",
  });

  const createPaused = async (id: string) => {
    const workflow = store.createWorkflow({
      id,
      user_id: "bibi",
      title: "confirmation réelle",
      goal: "tester la décision humaine",
      dag: [{
        index: 0,
        tool_id: "stripe.charge",
        args: { amount: 100 },
        depends_on: [],
        description: "charge",
        requires_confirm: true,
      }],
      test_mode: false,
    });
    const paused = await exec.execute(workflow.id);
    assert.equal(paused.ok, false);
    assert.ok(paused.needs_human?.confirm_id);
    return paused.needs_human!.confirm_id;
  };

  const deniedId = await createPaused("wf-confirm-denied");
  assert.equal(confirms.decideConfirm(deniedId, "bibi", "denied").ok, true);
  const denied = await exec.execute("wf-confirm-denied");
  assert.equal(denied.ok, false);
  assert.equal(denied.error, "validation humaine refusée");
  assert.equal(store.getWorkflow("wf-confirm-denied")?.status, "cancelled");

  const expiredId = await createPaused("wf-confirm-expired");
  const expiredAt = new Date(Date.now() - 60_000).toISOString();
  const changed = db.prepare(
    "UPDATE tools_pending_confirm SET expires_at = ? WHERE id = ? AND status = 'pending'",
  ).run(expiredAt, expiredId);
  assert.equal(changed.changes, 1);
  // S.1 : une validation échue ne détruit plus le workflow ; il reste en pause, à renouveler.
  const expired = await exec.execute("wf-confirm-expired");
  assert.equal(expired.ok, false);
  assert.match(expired.error ?? "", /validation humaine expirée — à renouveler/);
  assert.equal(store.getWorkflow("wf-confirm-expired")?.status, "paused");
});

// Régression (audit 2026-08-21) : un workflow resté « running » après un
// redémarrage était inexécutable À VIE. Son processus est mort, rien ne le
// reprend, et la garde anti-double-dispatch d'execute() (status === "running"
// → no-op ok:true) refuse tout nouvel appel. Le projet lié restait « building »
// pour toujours, reconcileProjectsAtBoot laissant intact un projet dont le
// workflow tourne encore.
test("réconciliation au boot : un workflow running est clos en failed, les autres états intacts", async () => {
  const dag = [
    {
      index: 0,
      tool_id: "tavily.search",
      args: {},
      depends_on: [],
      description: "d",
      requires_confirm: false,
    },
  ];
  store.createWorkflow({ id: "wf-boot-running", user_id: "bibi", title: "t", goal: "g", dag, initial_status: "running" });
  store.createWorkflow({ id: "wf-boot-planned", user_id: "bibi", title: "t", goal: "g", dag, initial_status: "planned" });
  store.createWorkflow({ id: "wf-boot-paused", user_id: "bibi", title: "t", goal: "g", dag, initial_status: "paused" });

  // Avant réconciliation : execute() no-op, le workflow est bloqué.
  const bloque = await exec.execute("wf-boot-running");
  assert.equal(bloque.ok, true, "la garde anti-double-dispatch renvoie ok sans rien lancer");
  assert.equal(store.getWorkflow("wf-boot-running")?.status, "running");

  assert.equal(store.reconcileRunningWorkflowsAtBoot(), 1, "un seul workflow running à clore");

  const clos = store.getWorkflow("wf-boot-running");
  assert.equal(clos?.status, "failed");
  assert.match(String(clos?.error), /redémarrage/);
  assert.ok(clos?.finished_at, "finished_at doit être posé, sinon l'état n'est pas terminal");
  // Les états qu'un redémarrage n'invalide pas ne bougent pas.
  assert.equal(store.getWorkflow("wf-boot-planned")?.status, "planned");
  assert.equal(store.getWorkflow("wf-boot-paused")?.status, "paused");
  // Idempotent : un second boot ne clôt plus rien.
  assert.equal(store.reconcileRunningWorkflowsAtBoot(), 0);
});

// Corollaire du correctif : « Reprendre » ne doit pas prétendre reprendre ce que
// la réconciliation vient de clore. execute() est appelé SANS await par
// resumeProject, donc sans refus en amont la route répondrait 200 « repris »
// avant de basculer le projet en échec de façon asynchrone.
test("réconciliation au boot : « Reprendre » refuse franchement un workflow clos", async () => {
  const lifecycle = await import("../projects/lifecycle.ts");
  const projets = await import("../db.ts");
  const dag = [
    { index: 0, tool_id: "tavily.search", args: {}, depends_on: [], description: "d", requires_confirm: false },
  ];
  store.createWorkflow({ id: "wf-resume-clos", user_id: "bibi", title: "t", goal: "g", dag, initial_status: "running" });
  const projet = projets.createProject("projet-resume", null);
  projets.updateProject(projet.id, { status: "building", last_workflow_id: "wf-resume-clos" });

  assert.equal(store.reconcileRunningWorkflowsAtBoot(), 1);
  // État réel après un boot : reconcileProjectsAtBoot a suivi le workflow en échec.
  projets.updateProject(projet.id, { status: "failed" });

  const res = lifecycle.resumeProject(projet.id);
  assert.equal(res.ok, false, "reprendre un workflow clos ne doit pas répondre ok");
  assert.match(String((res as { error: string }).error), /relance le projet/);
  // Le refus doit être franc : pas de bascule en « building » suivie d'un échec
  // asynchrone, ce que produirait un execute() lancé sans await.
  assert.equal(projets.getProject(projet.id)?.status, "failed", "le projet ne doit pas repasser en building");
});
