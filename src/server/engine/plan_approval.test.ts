import { test } from "node:test";
import assert from "node:assert/strict";

// Isolation DB OBLIGATOIRE (incident 5-juin) : un `node --test` direct SANS
// BOBY_DB_PATH écrirait dans la DB PROD (data/council.sqlite). Forcé AVANT tout
// import de db.ts → c'est pourquoi les imports ci-dessous sont dynamiques.
process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-plan-approval-test.sqlite";
// Master key HMAC via env (résolveur canonique env-first) — JAMAIS setSetting,
// qui écrirait la clé de test en DB et, sans isolation, écraserait la clé prod.
process.env.BOBY_GATEWAY_KEY =
  process.env.BOBY_GATEWAY_KEY ?? "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const { createConversation, db } = await import("../db.ts");
const { createEngineRun, getEngineRun, updateEngineRun } = await import("./store.ts");
const { createPlanConfirm, decidePlan, PLAN_CONFIRM_TOOL_ID } = await import("./plan_approval.ts");
const { getPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");

let n = 0;
function mkRun() {
  n++;
  const conversation = createConversation(`conv-plan-${n}`, "projet", null);
  return createEngineRun({ conversation_id: conversation.id, goal: "fais X" });
}

test("createPlanConfirm : met le run en awaiting_plan_approval + pending HMAC", () => {
  const run = mkRun();
  const cid = createPlanConfirm(run, "PLAN: étape 1, étape 2", "fais X", "bibi");
  const updated = getEngineRun(run.id)!;
  assert.equal(updated.status, "awaiting_plan_approval");
  assert.equal(updated.confirm_id, cid);
  const pc = getPendingConfirm(cid);
  assert.ok(pc);
  assert.equal(pc.tool_id, PLAN_CONFIRM_TOOL_ID);
  assert.equal(pc.status, "pending");
});

test("decidePlan approved : extrait le plan signé (à réinjecter en resume)", () => {
  const run = mkRun();
  createPlanConfirm(run, "PLAN APPROUVÉ", "fais X", "bibi");
  const res = decidePlan(getEngineRun(run.id)!, "bibi", "approved");
  assert.equal(res.ok, true);
  assert.equal(res.approvedPlan, "PLAN APPROUVÉ");
});

test("decidePlan denied : marque le run en erreur, pas de plan", () => {
  const run = mkRun();
  createPlanConfirm(run, "PLAN", "fais X", "bibi");
  const res = decidePlan(getEngineRun(run.id)!, "bibi", "denied");
  assert.equal(res.ok, true);
  assert.equal(res.approvedPlan, undefined);
  assert.equal(getEngineRun(run.id)!.status, "error");
});

test("decidePlan : run NON en attente → refus", () => {
  const run = mkRun(); // status 'created'
  const res = decidePlan(run, "bibi", "approved");
  assert.equal(res.ok, false);
  assert.match(res.error!, /en attente/);
});

test("decidePlan : double décision → la 2e échoue (TOCTOU decideConfirm)", () => {
  const run = mkRun();
  createPlanConfirm(run, "PLAN", "fais X", "bibi");
  const snap = getEngineRun(run.id)!;
  assert.equal(decidePlan(snap, "bibi", "approved").ok, true);
  // 2e décision sur le même confirm (snapshot encore 'awaiting') → bloquée.
  assert.equal(decidePlan(snap, "bibi", "approved").ok, false);
  assert.equal(
    getEngineRun(run.id)!.status,
    "awaiting_plan_approval",
    "le rejet idempotent ne doit pas écraser l'état du premier appelant",
  );
});

test("decidePlan : user mismatch → refus (le confirm appartient à bibi)", () => {
  const run = mkRun();
  createPlanConfirm(run, "PLAN", "fais X", "bibi");
  const res = decidePlan(getEngineRun(run.id)!, "intrus", "approved");
  assert.equal(res.ok, false);
});

test("decidePlan : plan altéré en DB → signature HMAC invalide → refus (anti-tampering)", () => {
  const run = mkRun();
  const cid = createPlanConfirm(run, "PLAN ORIGINAL", "fais X", "bibi");
  // Simule un attaquant qui réécrit le plan stocké SANS re-signer.
  const row = db.prepare("SELECT args_json FROM tools_pending_confirm WHERE id=?").get(cid) as { args_json: string };
  const env = JSON.parse(row.args_json) as { args: { plan: string }; sig: string };
  env.args.plan = "PLAN MALVEILLANT — rm -rf /";
  db.prepare("UPDATE tools_pending_confirm SET args_json=? WHERE id=?").run(JSON.stringify(env), cid);
  const res = decidePlan(getEngineRun(run.id)!, "bibi", "approved");
  assert.equal(res.ok, false);
  assert.match(res.error!, /signature|tampering/i);
  // Le confirm n'a PAS été consommé (refus avant decideConfirm).
  assert.equal(getEngineRun(run.id)!.status, "awaiting_plan_approval");
});

test("decidePlan : confirm d'un AUTRE run (retargeté) → refus (binding HIGH-3)", () => {
  const runA = mkRun();
  const cidA = createPlanConfirm(runA, "PLAN A", runA.goal, "bibi");
  const runB = mkRun();
  // Attaquant pointe runB vers le confirm SIGNÉ (valide) de runA.
  updateEngineRun(runB.id, { status: "awaiting_plan_approval", confirm_id: cidA });
  const res = decidePlan(getEngineRun(runB.id)!, "bibi", "approved");
  assert.equal(res.ok, false);
  assert.match(res.error!, /ne correspond pas|run/i);
});

test("decidePlan denied : ne consomme jamais le confirm signé d'un autre run", () => {
  const runA = mkRun();
  const cidA = createPlanConfirm(runA, "PLAN A", runA.goal, "bibi");
  const runB = mkRun();
  updateEngineRun(runB.id, { status: "awaiting_plan_approval", confirm_id: cidA });

  const res = decidePlan(getEngineRun(runB.id)!, "bibi", "denied");

  assert.equal(res.ok, false);
  assert.equal(getPendingConfirm(cidA)!.status, "pending");
  assert.equal(getEngineRun(runB.id)!.status, "awaiting_plan_approval");
});
