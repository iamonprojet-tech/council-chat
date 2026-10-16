// Temps réel : les stores diffusent leurs transitions (emit injecté, aucune socket).

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? join(mkdtempSync(join(tmpdir(), "boby-live-")), "test.sqlite");

const live = await import("./live.ts");
const agentic = await import("./agentic/store.ts");
const workflows = await import("./workflows/store.ts");
const routines = await import("./routines/store.ts");
const engine = await import("./engine/store.ts");
const approvals = await import("./telegram/approvals.ts");
process.env.BOBY_GATEWAY_KEY = process.env.BOBY_GATEWAY_KEY ?? "ab".repeat(32); // clé factice de test
const confirms = await import("./mcp/gateway/human_confirm.ts");
import type { ServerEvent } from "./protocol.ts";

let got: ServerEvent[] = [];
let off = (): void => {};
beforeEach(() => {
  got = [];
  off();
  off = live.addLiveEmit((e) => got.push(e));
});
const types = (): string[] => got.map((e) => e.type);
const CHANGED = { type: "to_validate.changed" };

test("run agentique : création, changement de statut, pause et reprise", () => {
  const r = agentic.createRun({ user_id: "bibi", conversation_id: "c", goal: "g", model: "m" });
  assert.deepEqual(got, [{ type: "agentic.run", runId: r.id, status: "running" }]);
  got = [];
  agentic.updateRun(r.id, { iterations: 2 });
  agentic.updateRun(r.id, { status: "running" });
  assert.deepEqual(got, [], "aucun changement de statut : rien n'est diffusé");
  agentic.updateRun(r.id, { status: "needs_confirm" });
  assert.deepEqual(got, [{ type: "agentic.run", runId: r.id, status: "needs_confirm" }, CHANGED]);
  got = [];
  agentic.updateRun(r.id, { status: "needs_confirm", confirm_id: "c2" });
  assert.deepEqual(got, [{ type: "agentic.run", runId: r.id, status: "needs_confirm" }, CHANGED], "nouvelle confirmation au même statut");
  got = [];
  agentic.updateRun(r.id, { status: "done" });
  assert.deepEqual(got, [{ type: "agentic.run", runId: r.id, status: "done" }, CHANGED]);
  got = [];
  agentic.updateRun(r.id, { status: "error" });
  assert.deepEqual(types(), ["agentic.run"], "ni avant ni après en attente : À valider inchangé");

  // Transitions conditionnelles hors updateRun (reprise réclamée, arrêt) : diffusées seulement si appliquées.
  const p = agentic.createRun({ user_id: "bibi", conversation_id: "c", goal: "g", model: "m" });
  agentic.updateRun(p.id, { status: "needs_confirm", confirm_id: "cp" });
  got = [];
  assert.equal(agentic.claimPausedRun(p.id, "autre"), false);
  assert.deepEqual(got, []);
  assert.equal(agentic.claimPausedRun(p.id, "cp"), true);
  assert.deepEqual(got, [{ type: "agentic.run", runId: p.id, status: "running" }, CHANGED]);
  agentic.updateRun(p.id, { status: "needs_confirm", confirm_id: "cp2" });
  got = [];
  assert.equal(agentic.abortRunIfStatus(p.id, "running", "x"), false);
  assert.deepEqual(got, []);
  assert.equal(agentic.abortRunIfStatus(p.id, "needs_confirm", "arrêt"), true);
  assert.deepEqual(got, [{ type: "agentic.run", runId: p.id, status: "aborted" }, CHANGED]);
});

test("workflow créé en attente d'accord : ses IA voyagent avec l'événement (bureau, avant toute relecture)", () => {
  const wf = workflows.createWorkflow({ user_id: "bibi", title: "t", goal: "g", dag: [], initial_status: "pending_approval", agent_ids: ["kimi"] });
  assert.deepEqual(got[0], { type: "workflow.update", workflowId: wf.id, status: "pending_approval", agentIds: ["kimi"] });
});

test("workflow : proposition, pause, fin, expiration", () => {
  const dag = [{ index: 0, tool_id: "x.y", args: {}, depends_on: [], description: "d", requires_confirm: false }];
  const wf = workflows.createWorkflow({ user_id: "bibi", title: "t", goal: "g", dag, initial_status: "pending_approval" });
  assert.deepEqual(got, [{ type: "workflow.update", workflowId: wf.id, status: "pending_approval" }, CHANGED]);
  got = [];
  workflows.updateWorkflow(wf.id, { cost_usd: 0.1 });
  workflows.updateWorkflow(wf.id, { status: "pending_approval" });
  assert.deepEqual(got, []);
  workflows.updateWorkflow(wf.id, { current_step: 1 });
  assert.deepEqual(got, [{ type: "workflow.update", workflowId: wf.id, status: "pending_approval" }, CHANGED], "étape courante affichée");
  got = [];
  workflows.updateWorkflow("inconnu", { current_step: 1 });
  assert.deepEqual(got, []);
  workflows.updateWorkflow(wf.id, { status: "paused" });
  workflows.updateWorkflow(wf.id, { status: "paused", current_step: 1, confirm_id: "cf2" });
  assert.deepEqual(types(), ["workflow.update", "to_validate.changed", "workflow.update", "to_validate.changed"],
    "proposition → étape en pause, puis nouvelle étape à confirmer au même statut");
  got = [];
  workflows.updateWorkflow(wf.id, { status: "done" });
  assert.deepEqual(got, [{ type: "workflow.update", workflowId: wf.id, status: "done" }, CHANGED]);
  got = [];
  workflows.updateWorkflow(wf.id, { status: "cancelled" });
  workflows.updateWorkflow(wf.id, { status: "done", current_step: 2 });
  assert.deepEqual(types(), ["workflow.update"], "un workflow arrêté le reste : l'écriture ignorée n'est pas diffusée");

  const planned = workflows.createWorkflow({ user_id: "bibi", title: "t", goal: "g", dag: [] });
  assert.equal(got.at(-1)?.type, "workflow.update");
  assert.deepEqual(got.at(-1), { type: "workflow.update", workflowId: planned.id, status: "planned" });

  const old = workflows.createWorkflow({
    user_id: "bibi", title: "t", goal: "g", dag: [], initial_status: "pending_approval", expires_at: "2000-01-01T00:00:00.000Z",
  });
  got = [];
  assert.equal(workflows.expireOldProposals(), 1);
  assert.deepEqual(got, [{ type: "workflow.update", workflowId: old.id, status: "expired" }, CHANGED]);
});

test("routine : début puis fin d'exécution", () => {
  const routine = routines.createRoutine({
    name: "r", cron: "0 8 * * *", tz: "Europe/Paris", action: { kind: "notify", text: "x" },
    deliverTelegram: false, deliverPush: false, enabled: true, nextRunAt: null,
  });
  const run = routines.startRun(routine.id, "manual");
  routines.finishRun(run.id, "ok", "fait", null);
  assert.deepEqual(got, [
    { type: "routine.run", routineId: routine.id, runId: run.id, status: "running" },
    { type: "routine.run", routineId: routine.id, runId: run.id, status: "ok" },
  ]);
  got = [];
  assert.equal(routines.finishRun("inconnu", "ok", null, null), null);
  assert.deepEqual(got, []);
});

test("mission : attente d'accord du plan, entrée et sortie", () => {
  const r = engine.createEngineRun({ conversation_id: "c", goal: "g" });
  const run = (status: string) => ({ type: "engine.run", runId: r.id, status });
  engine.updateEngineRun(r.id, { status: "planning" });
  assert.deepEqual(got, [run("planning")]);
  got = [];
  engine.updateEngineRun(r.id, { status: "awaiting_plan_approval" });
  engine.updateEngineRun(r.id, { phase: "plan" });
  engine.updateEngineRun(r.id, { status: "awaiting_plan_approval" });
  engine.updateEngineRun(r.id, { status: "awaiting_plan_approval", confirm_id: "k2" });
  engine.updateEngineRun(r.id, { status: "executing" });
  assert.deepEqual(got, [run("awaiting_plan_approval"), CHANGED, run("awaiting_plan_approval"), CHANGED, run("executing"), CHANGED]);
});

test("mission : arrêt conditionnel diffusé seulement s'il s'applique", () => {
  const r = engine.createEngineRun({ conversation_id: "c", goal: "g" });
  engine.updateEngineRun(r.id, { status: "awaiting_plan_approval" });
  got = [];
  assert.equal(engine.abortEngineRunIfStatus(r.id, "executing", "arrêt"), false);
  assert.deepEqual(got, [], "statut différent : rien n'est écrit ni diffusé");
  assert.equal(engine.abortEngineRunIfStatus(r.id, "awaiting_plan_approval", "arrêt"), true);
  assert.deepEqual(got, [{ type: "engine.run", runId: r.id, status: "aborted" }, CHANGED]);
  got = [];
  const e = engine.createEngineRun({ conversation_id: "c", goal: "g" });
  engine.updateEngineRun(e.id, { status: "executing" });
  got = [];
  assert.equal(engine.abortEngineRunIfStatus(e.id, "executing", "arrêt"), true);
  assert.deepEqual(got, [{ type: "engine.run", runId: e.id, status: "aborted" }], "hors attente d'accord : À valider n'est pas touché");
});

test("approvals : création, décision, réponse, expirations", () => {
  const a = approvals.createApproval({ kind: "work_order", subject: "s" });
  assert.deepEqual(got, [CHANGED]);
  assert.equal(approvals.decideApproval(a.id, "approve", { actor: "t" }), true);
  assert.equal(approvals.decideApproval(a.id, "approve", { actor: "t" }), false);
  assert.equal(got.length, 2, "une décision déjà prise ne diffuse rien");
  got = [];
  const q = approvals.createApproval({ kind: "question", subject: "q" });
  assert.equal(approvals.answerApproval(q.id, "oui", { actor: "t" }), true);
  assert.equal(approvals.answerApproval(q.id, "non", { actor: "t" }), false);
  assert.equal(got.length, 2);
  got = [];
  approvals.createApproval({ kind: "question", subject: "q2" });
  approvals.createApproval({ kind: "work_order", ref_id: "job-1", subject: "s2" });
  approvals.createApproval({ kind: "deploy", subject: "s3" });
  got = [];
  assert.equal(approvals.expireOldApprovalsOfKind("question", 0, Date.now() + 1000).length, 1);
  assert.equal(approvals.expireOpenApprovalsForRef("job-1", "test").length, 1);
  assert.equal(approvals.expireOldApprovals(-1000), 1);
  assert.deepEqual(got, [CHANGED, CHANGED, CHANGED]);
  got = [];
  assert.equal(approvals.expireOldApprovals(-1000), 0);
  assert.deepEqual(approvals.expireOldApprovalsOfKind("question", 0, Date.now() + 1000), []);
  assert.deepEqual(approvals.expireOpenApprovalsForRef("job-1", "test"), []);
  assert.deepEqual(got, [], "rien à expirer : rien n'est diffusé");
});

test("plusieurs instances : chacune reçoit, un débranchement n'affecte que la sienne", () => {
  const other: ServerEvent[] = [];
  const offOther = live.addLiveEmit((e) => other.push(e));
  live.emitLive({ type: "to_validate.changed" });
  offOther();
  live.emitLive({ type: "to_validate.changed" });
  assert.deepEqual([got.length, other.length], [2, 1]);
});

test("confirmation d'outil décidée : elle quitte « À valider » tout de suite", () => {
  const c = confirms.createPendingConfirm({ user_id: "bibi", tool_id: "fs.write", args: {}, risk_level: "low", reason: "test" });
  assert.equal(confirms.decideConfirm(c.id, "bibi", "approved").ok, true);
  assert.equal(confirms.decideConfirm(c.id, "bibi", "approved").ok, false);
  assert.deepEqual(got, [CHANGED]);
});
