// Coût par tâche : écrit par entité, exposé par les routes, nul quand rien n'est mesuré.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import Fastify from "fastify";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-task-cost-")), "test.sqlite");

const { createProject, linkProjectWorkflow, backfillPausedRunCosts } = await import("../db.ts");
const agentic = await import("../agentic/store.ts");
const { runAgenticLoop } = await import("../agentic/loop.ts");
const { dbRecorder } = await import("../agentic/run_recorder.ts");
const { createEngineRun } = await import("../engine/store.ts");
const { createWorkflow, getWorkflow, updateWorkflow } = await import("../workflows/store.ts");
const { getProjectStatus } = await import("../projects/lifecycle.ts");
const { registerEngineRoutes } = await import("../engine/routes.ts");
const { registerAgenticRoutes } = await import("../agentic/routes.ts");
const { missionCost, projectCost } = await import("./task_cost.ts");

const app = Fastify({ logger: false });
registerEngineRoutes(app, () => {});
registerAgenticRoutes(app);
after(() => app.close());

type Driver = Parameters<typeof runAgenticLoop>[0]["driver"];
const finalDriver = (identity?: Driver["identity"]): Driver => ({
  model: identity?.model ?? "claude-opus",
  identity,
  complete: async () => ({ content: "fini", thinking: "", tool_calls: [], finish_reason: "stop" }),
});

async function loopRun(driver: Driver, conversation_id = "c"): Promise<string> {
  const run = agentic.createRun({ user_id: "bibi", conversation_id, goal: "g", model: driver.model });
  await runAgenticLoop({
    goal: "g", user_id: "bibi", conversation_id, driver, recorder: dbRecorder(run.id),
    toolSpecs: { specs: [], reverseMap: new Map() },
  });
  return run.id;
}

const setCost = (id: string, usd: number | null, kind: "real" | "estimated" | null): void =>
  agentic.updateRun(id, { cost_usd: usd, cost_kind: kind });
const near = (a: number | null, b: number): void => assert.ok(a !== null && Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

test("run agentique : le coût estimé de la boucle est écrit en fin de run et exposé par la route", async () => {
  const id = await loopRun(finalDriver());
  const run = agentic.getRun(id)!;
  assert.equal(run.cost_kind, "estimated");
  assert.ok(run.cost_usd !== null && run.cost_usd > 0);
  const res = await app.inject({ method: "GET", url: `/api/agentic/runs/${id}` });
  assert.deepEqual([res.json().run.cost_usd, res.json().run.cost_kind], [run.cost_usd, "estimated"]);
});

test("run en cours : le cumul estimé est persisté après chaque tour chiffré", async () => {
  const run = agentic.createRun({ user_id: "bibi", conversation_id: "c", goal: "g", model: "claude-opus" });
  let during: [string, number | null] | null = null;
  let calls = 0;
  const driver: Driver = {
    model: "claude-opus",
    complete: async () => {
      if (calls++ === 0) return { content: "", thinking: "", tool_calls: [{ id: "t1", name: "t__x", arguments: "{}" }], finish_reason: "tool_calls" };
      during = [agentic.getRun(run.id)!.status, agentic.getRun(run.id)!.cost_usd];
      return { content: "fini", thinking: "", tool_calls: [], finish_reason: "stop" };
    },
  };
  await runAgenticLoop({
    goal: "g", user_id: "bibi", conversation_id: "c", driver, recorder: dbRecorder(run.id), test_mode: true,
    toolSpecs: { specs: [{ type: "function", function: { name: "t__x", description: "", parameters: {} } }], reverseMap: new Map([["t__x", "t.x"]]) },
    dispatch: async () => ({ ok: true, data: "ok" }),
  });
  assert.ok(during, "second tour atteint");
  assert.equal(during![0], "running");
  assert.ok(during![1] !== null && during![1] > 0, "coût du premier tour déjà en base pendant le run");
  assert.ok(agentic.getRun(run.id)!.cost_usd! > during![1]!, "cumul final supérieur");
});

test("run agentique simulé, ou dont l'appel modèle échoue : rien de chiffré, donc non mesuré (null)", async () => {
  const id = await loopRun(finalDriver({ version: 1, provider: "simulation", model: "simulation:local" }));
  assert.deepEqual([agentic.getRun(id)!.cost_usd, agentic.getRun(id)!.cost_kind], [null, null]);
  const failing: Driver = { model: "claude-opus", complete: async () => { throw new Error("fournisseur indisponible"); } };
  const failed = agentic.getRun(await loopRun(failing))!;
  assert.deepEqual([failed.status, failed.cost_usd, failed.cost_kind], ["error", null, null]);
});

test("mission : somme de ses runs mesurés (auto-fix compris), estimée ; rien de mesuré → null", async () => {
  const project = createProject("P", null);
  const m = createEngineRun({ conversation_id: "conv", goal: "g", project_id: project.id });
  const a = agentic.createRun({ user_id: "bibi", conversation_id: `engine:${m.id}`, goal: "g", model: "x" });
  const fix = agentic.createRun({ user_id: "bibi", conversation_id: `engine:${m.id}`, goal: "fix", model: "x" });
  agentic.createRun({ user_id: "bibi", conversation_id: `engine:${m.id}`, goal: "sans tour", model: "x" });
  assert.deepEqual(missionCost(m.id), { cost_usd: null, cost_kind: null });
  setCost(a.id, 0.01, "estimated");
  setCost(fix.id, 0.02, "real");
  near(missionCost(m.id).cost_usd, 0.03);
  assert.equal(missionCost(m.id).cost_kind, "estimated", "une partie estimée → estimé");

  const res = await app.inject({ method: "GET", url: `/api/engine/runs/${m.id}` });
  near(res.json().run.cost_usd, 0.03);
  assert.equal(res.json().run.cost_kind, "estimated");

  // Projet : ses missions + ses workflows mesurés ; un workflow non mesuré (cost_kind null, cost_usd 0) ne compte pas.
  const wf = createWorkflow({ user_id: "bibi", title: "w", goal: "w", dag: [] });
  linkProjectWorkflow(project.id, wf.id);
  assert.deepEqual([getWorkflow(wf.id)!.cost_usd, getWorkflow(wf.id)!.cost_kind], [0, null]);
  near(getProjectStatus(project.id, "bibi")!.spent_usd, 0.03);
  updateWorkflow(wf.id, { cost_usd: 0.5, cost_kind: "real" });
  near(projectCost(project.id, "bibi").cost_usd, 0.53);
  assert.equal(getProjectStatus(project.id, "bibi")!.spent_kind, "estimated");
});

test("projet : tout réel → réel ; rien de mesuré → null", () => {
  const empty = createProject("Vide", null);
  assert.deepEqual([getProjectStatus(empty.id, "bibi")!.spent_usd, getProjectStatus(empty.id, "bibi")!.spent_kind], [null, null]);
  const m = createEngineRun({ conversation_id: "conv2", goal: "g", project_id: empty.id });
  const r = agentic.createRun({ user_id: "bibi", conversation_id: `engine:${m.id}`, goal: "g", model: "x" });
  setCost(r.id, 0.2, "real");
  assert.deepEqual(projectCost(empty.id, "bibi"), { cost_usd: 0.2, cost_kind: "real" });
});

test("mise à niveau : un run déjà en pause reprend le cumul de son pending_json, une seule fois", () => {
  const pending = (cost: unknown) => ({ queue: [], iteration: 1, total_tool_calls: 0, cost_usd: cost }) as never;
  const paused = agentic.createRun({ user_id: "bibi", conversation_id: "c", goal: "g", model: "x" });
  agentic.updateRun(paused.id, { status: "needs_confirm", pending: pending(0.07) });
  const zero = agentic.createRun({ user_id: "bibi", conversation_id: "c", goal: "g", model: "x" });
  agentic.updateRun(zero.id, { status: "needs_confirm", pending: pending(0) });
  const odd = agentic.createRun({ user_id: "bibi", conversation_id: "c", goal: "g", model: "x" });
  agentic.updateRun(odd.id, { status: "needs_confirm", pending: pending("0.5") });
  backfillPausedRunCosts();
  assert.deepEqual([agentic.getRun(paused.id)!.cost_usd, agentic.getRun(paused.id)!.cost_kind], [0.07, "estimated"]);
  assert.equal(agentic.getRun(zero.id)!.cost_usd, null);
  assert.equal(agentic.getRun(odd.id)!.cost_usd, null);
  setCost(paused.id, 0.09, "estimated");
  backfillPausedRunCosts();
  assert.equal(agentic.getRun(paused.id)!.cost_usd, 0.09, "jamais réécrit");
});
