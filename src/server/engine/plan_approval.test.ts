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

const { createConversation, db, insertAuditEvent } = await import("../db.ts");
const { addEngineRunAgents, createEngineRun, getEngineRun, updateEngineRun } = await import("./store.ts");
const {
  createPlanConfirm,
  decidePlan,
  isLegacyPendingPlanUpgradeAvailable,
  migrateLegacyPendingPlan,
  prepareNewProjectRecoveryPlan,
  PLAN_CONFIRM_TOOL_ID,
} = await import("./plan_approval.ts");
const { createPendingConfirm, getPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");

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

test("decidePlan : élargissement READ_ONLY vers WRITE invalide la confirmation signée", () => {
  n++;
  const conversation = createConversation(`conv-plan-${n}`, "projet", null);
  const run = createEngineRun({
    conversation_id: conversation.id,
    goal: "inspecte sans écrire",
    access_mode: "READ_ONLY",
  });
  const confirmId = createPlanConfirm(run, "PLAN LECTURE", run.goal, "bibi");
  db.prepare("UPDATE engine_runs SET access_mode=? WHERE id=?").run("WRITE", run.id);

  const res = decidePlan(getEngineRun(run.id)!, "bibi", "approved");

  assert.equal(res.ok, false);
  assert.match(res.error!, /lecture|access_mode|frontière/i);
  assert.equal(getPendingConfirm(confirmId)!.status, "pending");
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

test("decidePlan refuse une provenance de récupération signée sans claim d'audit", () => {
  const run = mkRun();
  const confirm = createPendingConfirm({
    user_id: "bibi",
    tool_id: PLAN_CONFIRM_TOOL_ID,
    args: {
      schema_version: 2,
      kind: "engine.plan",
      run_id: run.id,
      conversation_id: run.conversation_id,
      goal: run.goal,
      access_mode: run.access_mode,
      recovery_source: { run_id: "source-forgée", access_mode: run.access_mode },
      target: { kind: "auto_create" },
      plan: "PLAN FORGÉ",
    },
    risk_level: "medium",
    reason: "fixture provenance sans claim",
  });
  updateEngineRun(run.id, { status: "awaiting_plan_approval", phase: "plan", confirm_id: confirm.id });
  const result = decidePlan(getEngineRun(run.id)!, "bibi", "approved");
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /provenance.*incohérente/iu);
  assert.equal(getPendingConfirm(confirm.id)?.status, "pending");
});

test("une V2 historique partielle est détectée quel que soit le champ de frontière manquant", () => {
  for (const variant of ["missing-recovery", "missing-access"] as const) {
    const run = mkRun();
    const args: Record<string, unknown> = {
      schema_version: 2,
      kind: "engine.plan",
      run_id: run.id,
      conversation_id: run.conversation_id,
      goal: run.goal,
      target: { kind: "auto_create" },
      plan: `PLAN ${variant}`,
    };
    if (variant === "missing-recovery") args.access_mode = run.access_mode;
    else args.recovery_source = null;
    const confirm = createPendingConfirm({
      user_id: "bibi",
      tool_id: PLAN_CONFIRM_TOOL_ID,
      args,
      risk_level: "medium",
      reason: `fixture ${variant}`,
    });
    updateEngineRun(run.id, { status: "awaiting_plan_approval", phase: "plan", confirm_id: confirm.id });
    assert.equal(isLegacyPendingPlanUpgradeAvailable(getEngineRun(run.id)!, "bibi"), true, variant);
  }
});

test("une V2 partielle refuse une source de récupération dont la frontière a changé", () => {
  n++;
  const sourceConversation = createConversation(`conv-plan-${n}`, "projet", null);
  const source = createEngineRun({
    conversation_id: sourceConversation.id,
    goal: "source lecture seule",
    access_mode: "READ_ONLY",
  });
  const replacement = mkRun();
  const confirm = createPendingConfirm({
    user_id: "bibi",
    tool_id: PLAN_CONFIRM_TOOL_ID,
    args: {
      schema_version: 2,
      kind: "engine.plan",
      run_id: replacement.id,
      conversation_id: replacement.conversation_id,
      goal: replacement.goal,
      access_mode: replacement.access_mode,
      target: { kind: "auto_create" },
      plan: "PLAN FRONTIÈRE INCOMPATIBLE",
    },
    risk_level: "medium",
    reason: "fixture frontière de récupération incompatible",
  });
  updateEngineRun(replacement.id, {
    status: "awaiting_plan_approval",
    phase: "plan",
    confirm_id: confirm.id,
  });
  insertAuditEvent("engine.plan.recovered_new_project", "bibi", {
    source_run_id: source.id,
    replacement_run_id: replacement.id,
  });

  assert.equal(isLegacyPendingPlanUpgradeAvailable(getEngineRun(replacement.id)!, "bibi"), false);
});

test("un plan approuvé n'est plus récupérable si sa frontière source a changé", () => {
  n++;
  const conversation = createConversation(`conv-plan-${n}`, "projet", null);
  const run = createEngineRun({
    conversation_id: conversation.id,
    goal: "inspecte seulement",
    access_mode: "READ_ONLY",
  });
  createPlanConfirm(run, "PLAN LECTURE", run.goal, "bibi");
  assert.equal(decidePlan(getEngineRun(run.id)!, "bibi", "approved").ok, true);
  updateEngineRun(run.id, {
    status: "error",
    error: "repo projet non propre : fixture",
    finished_at: new Date().toISOString(),
  });
  db.prepare("UPDATE engine_runs SET access_mode='WRITE' WHERE id=?").run(run.id);
  const recovery = prepareNewProjectRecoveryPlan(run.id, "bibi");
  assert.equal(recovery.ok, false);
  assert.match(recovery.error ?? "", /aucun plan approuvé récupérable/iu);
});

test("un plan récupéré dans un nouveau run garde les IA qui l'ont planifié", () => {
  n++;
  const conversation = createConversation(`conv-plan-${n}`, "projet", null);
  const run = createEngineRun({ conversation_id: conversation.id, goal: "inspecte seulement", access_mode: "READ_ONLY" });
  addEngineRunAgents(run.id, ["claude", "gemini"]);
  createPlanConfirm(run, "PLAN LECTURE", run.goal, "bibi");
  assert.equal(decidePlan(getEngineRun(run.id)!, "bibi", "approved").ok, true);
  updateEngineRun(run.id, { status: "error", error: "repo projet non propre : fixture", finished_at: new Date().toISOString() });
  const recovery = prepareNewProjectRecoveryPlan(run.id, "bibi");
  assert.equal(recovery.ok, true, recovery.error);
  assert.deepEqual(getEngineRun(recovery.runId!)?.agent_ids, ["claude", "gemini"]);
});

test("la migration legacy refuse une source d'audit qui n'a aucun plan récupérable", () => {
  const source = mkRun();
  const replacement = mkRun();
  const confirm = createPendingConfirm({
    user_id: "bibi",
    tool_id: PLAN_CONFIRM_TOOL_ID,
    args: {
      run_id: replacement.id,
      conversation_id: replacement.conversation_id,
      project_id: replacement.project_id,
      goal: replacement.goal,
      plan: "PLAN LEGACY",
    },
    risk_level: "medium",
    reason: "fixture migration source invalide",
  });
  updateEngineRun(replacement.id, {
    status: "awaiting_plan_approval",
    phase: "plan",
    confirm_id: confirm.id,
  });
  insertAuditEvent("engine.plan.recovered_new_project", "bibi", {
    source_run_id: source.id,
    replacement_run_id: replacement.id,
  });
  const migrated = migrateLegacyPendingPlan(replacement.id, "bibi");
  assert.equal(migrated.ok, false);
  assert.equal(migrated.migrated, false);
  assert.match(migrated.error ?? "", /frontière source de récupération invalide/iu);
  assert.equal(getPendingConfirm(confirm.id)?.status, "pending");
});
