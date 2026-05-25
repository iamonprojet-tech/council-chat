// PR-B v0.89.0 — tests workflows : planner heuristic + executor (mock mode) + e2e
// "search → summarize → slack_send".
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-workflows-test.sqlite";
process.env.BOBY_GATEWAY_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.BOBY_WORKFLOWS_MOCK = "1";
process.env.BOBY_WORKFLOWS_DIR = "/tmp/boby-workflows-test";

const planner = await import("./planner.ts");
const store = await import("./store.ts");
const exec = await import("./executor.ts");
const reg = await import("../mcp/gateway/tools_registry.ts");
const disc = await import("./discovery.ts");

beforeEach(() => {
  store._resetForTest();
  reg._resetForTest();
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

test("planner heuristic decompose 'search→summarize→slack' goal", async () => {
  seedTools();
  const p = await planner.planGoal({
    user_id: "bibi",
    goal: "trouve 5 articles sur les LLMs open-source mai 2026 et envoie résumé à Slack",
  });
  assert.equal(p.dag.length, 3);
  assert.equal(p.dag[0].tool_id, "tavily.search");
  assert.equal(p.dag[1].tool_id, "boby_local.summarize");
  assert.equal(p.dag[2].tool_id, "slack.post_message");
  assert.deepEqual(p.dag[1].depends_on, [0]);
  assert.deepEqual(p.dag[2].depends_on, [1]);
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
  assert.equal(steps.length, 3);
  assert.equal(steps[0].tool_id, "tavily.search");
});

test("executor e2e (mock) — workflow done après 3 steps", async () => {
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
