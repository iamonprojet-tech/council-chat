// POST /api/engine/runs/:id/approve-plan — ce que la route RÉPOND selon la
// décision, et son comportement défensif quand le run disparaît de la base
// PENDANT la décision.
//
// Les deux réponses (refus 200, approbation 202) présentent le run via un
// ternaire `x ? presentEngineRun(x) : x`. Le bras `null` n'est pas décoratif :
// `decidePlan` écrit réellement en base (UPDATE atomique sur
// tools_pending_confirm) entre la lecture initiale du run (l.242) et sa
// relecture (l.266 / l.310). Un TRIGGER SQLite AFTER UPDATE — primitive réelle
// de better-sqlite3, pas un mock — matérialise donc une suppression concurrente
// EXACTEMENT dans cette fenêtre, une seule fois, sans délai ni sortie inventée.
// La route doit alors répondre `run: null` sans crasher et sans run fantôme.

import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import Fastify from "fastify";

// Isolation OBLIGATOIRE avant tout import de db.ts / projects (incident 5-juin) :
// DB jetable, racine de projets jetable (l'approbation lance runEngine en tâche
// de fond, qui provisionne un workspace), et AUCUN driver agentique disponible
// (mode openrouter + pas de clé) pour que ce run de fond meure immédiatement
// au lieu de spawner un CLI ou d'appeler le réseau.
const TMP = `/tmp/boby-engine-plan-decision-${process.pid}`;
mkdirSync(resolve(TMP, "projects"), { recursive: true });
process.env.BOBY_DB_PATH = resolve(TMP, "db.sqlite");
process.env.BOBY_PROJECTS_ROOT = resolve(TMP, "projects");
process.env.BOBY_GATEWAY_KEY =
  process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.BOBY_AGENTIC_DRIVER = "openrouter";
delete process.env.OPENROUTER_API_KEY;

const { registerEngineRoutes } = await import("./routes.ts");
const { db, createConversation, createProject, insertAuditEvent, setSetting } = await import("../db.ts");
const { createEngineRun, getEngineRun, updateEngineRun } = await import("./store.ts");
const { createPlanConfirm, decidePlan, prepareNewProjectRecoveryPlan } = await import("./plan_approval.ts");
const {
  createPendingConfirm,
  decideConfirm,
  getPendingConfirm,
} = await import("../mcp/gateway/human_confirm.ts");
const { listConnectors, setKilled } = await import("../connectors/registry.ts");
const { ensureRepoExists } = await import("../projects/workspace.ts");

const app = Fastify({ logger: false });
registerEngineRoutes(app, () => {});

before(async () => {
  // Aucun connecteur council → runEngine part en exécution directe et s'arrête
  // sur « driver indisponible » : zéro réseau depuis ce test.
  for (const c of listConnectors()) setKilled(c.id, true);
  await app.ready();
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

/** Un run moteur réellement en pause d'approbation (confirm HMAC signé). */
function seedAwaitingRun(opts: {
  projectId?: string;
  testMode?: boolean;
  accessMode?: "READ_ONLY" | "WRITE";
} = {}): { id: string; confirmId: string } {
  const conv = createConversation("moteur", "projet", opts.projectId ?? null);
  const run = createEngineRun({
    conversation_id: conv.id,
    goal: "ajouter un test de non-régression",
    project_id: opts.projectId ?? null,
    access_mode: opts.accessMode ?? "WRITE",
    test_mode: opts.testMode ?? true,
  });
  const confirmId = createPlanConfirm(
    getEngineRun(run.id)!,
    "PLAN: 1) lire 2) écrire",
    run.goal,
    "bibi",
  );
  assert.equal(getEngineRun(run.id)!.status, "awaiting_plan_approval");
  return { id: run.id, confirmId };
}

function post(
  id: string,
  decision: string,
  expectedConfirmId = getEngineRun(id)?.confirm_id ?? "",
) {
  return app.inject({
    method: "POST",
    url: `/api/engine/runs/${id}/approve-plan`,
    headers: { "x-boby-user": "bibi", "content-type": "application/json" },
    payload: { decision, confirm_id: expectedConfirmId },
  });
}

function markApprovedPlanAsHistoricalDirty(id: string): void {
  const confirmId = getEngineRun(id)!.confirm_id!;
  const approved = decidePlan(getEngineRun(id)!, "bibi", "approved");
  assert.equal(approved.ok, true);
  db.prepare("UPDATE tools_pending_confirm SET expires_at=? WHERE id=?")
    .run("2000-01-01T00:00:00.000Z", confirmId);
  assert.equal(getPendingConfirm(confirmId)!.status, "expired");
  updateEngineRun(id, {
    status: "error",
    confirm_id: null,
    error: "repo projet non propre : clone moteur refusé",
    finished_at: new Date().toISOString(),
  });
}

function seedLegacyAwaitingRun(
  projectId: string | null = null,
  accessMode: "READ_ONLY" | "WRITE" = "WRITE",
): {
  id: string;
  confirmId: string;
  plan: string;
} {
  const conv = createConversation("legacy", "projet", projectId);
  const run = createEngineRun({
    conversation_id: conv.id,
    goal: "récupérer le plan historique",
    project_id: projectId,
    access_mode: accessMode,
    test_mode: false,
  });
  const plan = "PLAN V1 PAYÉ: conserver exactement cet artefact";
  const confirm = createPendingConfirm({
    user_id: "bibi",
    tool_id: "engine.plan",
    args: { run_id: run.id, goal: run.goal, plan },
    risk_level: "medium",
    reason: "confirmation legacy de test",
  });
  updateEngineRun(run.id, {
    status: "awaiting_plan_approval",
    phase: "plan",
    confirm_id: confirm.id,
  });
  return { id: run.id, confirmId: confirm.id, plan };
}

/**
 * Pose un trigger SQLite qui supprime CE run à la 1re écriture de decidePlan sur
 * tools_pending_confirm (l'UPDATE atomique de decideConfirm) — une injection et
 * une seule, dans la fenêtre exacte que le ternaire défensif protège.
 */
function withRunVanishingDuringDecision(name: string, runId: string, fn: () => Promise<void>) {
  db.exec(
    `CREATE TRIGGER ${name} AFTER UPDATE ON tools_pending_confirm
     BEGIN DELETE FROM engine_runs WHERE id='${runId}'; END;`,
  );
  return fn().finally(() => db.exec(`DROP TRIGGER ${name};`));
}

test("refus du plan → 200, run présenté en erreur et persisté", async () => {
  const { id, confirmId } = seedAwaitingRun();
  const res = await post(id, "denied");

  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.ok, true);
  assert.equal(body.decision, "denied");
  assert.equal(body.run.id, id);
  assert.equal(body.run.status, "error");
  assert.equal(body.run.error, "plan rejeté par l'utilisateur");
  // Ce que la réponse affirme est bien ce qui est en base.
  assert.equal(getEngineRun(id)!.status, "error");
  // Le confirm a été consommé en 'denied' : plus rien à ré-approuver.
  assert.equal(getPendingConfirm(confirmId)!.status, "denied");
});

test("un clic sur un plan expiré réémet le même plan et exige une nouvelle décision", async () => {
  setSetting("engine.enabled", "true");
  const { id, confirmId } = seedAwaitingRun();
  const original = getPendingConfirm(confirmId)!;
  db.prepare("UPDATE tools_pending_confirm SET expires_at=? WHERE id=?")
    .run("2000-01-01T00:00:00.000Z", confirmId);
  const response = await post(id, "approved", confirmId);
  assert.equal(response.statusCode, 409, response.body);
  const body = response.json();
  assert.equal(body.code, "PLAN_CONFIRM_REISSUED");
  assert.equal(body.requires_reapproval, true);
  assert.equal(body.run.status, "awaiting_plan_approval");
  assert.notEqual(body.run.confirm_id, confirmId);
  const current = getPendingConfirm(body.run.confirm_id)!;
  assert.equal(current.status, "pending");
  assert.equal(current.args_json, original.args_json);
  assert.equal(getEngineRun(id)!.confirm_id, current.id);
  const stale = await post(id, "approved", confirmId);
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().code, "PLAN_CONFIRM_STALE");
  const declined = await post(id, "denied", current.id);
  assert.equal(declined.statusCode, 200, declined.body);
  assert.equal(getEngineRun(id)!.status, "error");
});

test("une réémission expirée qui échoue reste en attente sans confirmation nouvelle", async () => {
  setSetting("engine.enabled", "true");
  const { id, confirmId } = seedAwaitingRun();
  db.prepare("UPDATE tools_pending_confirm SET expires_at=? WHERE id=?")
    .run("2000-01-01T00:00:00.000Z", confirmId);
  db.exec("CREATE TEMP TRIGGER reject_expired_route_plan BEFORE INSERT ON tools_pending_confirm BEGIN SELECT RAISE(ABORT, 'fixture reissue unavailable'); END");
  try {
    const response = await post(id, "approved", confirmId);
    assert.equal(response.statusCode, 400, response.body);
    assert.match(response.json().error, /fixture reissue unavailable/);
    assert.equal(getEngineRun(id)!.status, "awaiting_plan_approval");
    assert.equal(getEngineRun(id)!.confirm_id, confirmId);
  } finally { db.exec("DROP TRIGGER reject_expired_route_plan"); }
});

test("décision UI périmée → refus avant de consommer la confirmation active", async () => {
  setSetting("engine.enabled", "true");
  const { id, confirmId } = seedAwaitingRun();

  const response = await post(id, "approved", "confirmation-affichée-obsolète");

  assert.equal(response.statusCode, 409, response.body);
  assert.equal(response.json().code, "PLAN_CONFIRM_STALE");
  assert.equal(getPendingConfirm(confirmId)!.status, "pending");
  assert.equal(getEngineRun(id)!.status, "awaiting_plan_approval");
});

test("refus alors que le run disparaît pendant la décision → 200 avec run:null", async () => {
  const { id } = seedAwaitingRun();
  await withRunVanishingDuringDecision("t_engine_del_deny", id, async () => {
    const res = await post(id, "denied");

    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.ok, true);
    assert.equal(body.decision, "denied");
    // Bras `alternate` du ternaire : rien à présenter, on renvoie l'absence
    // telle quelle plutôt que de crasher sur presentEngineRun(null).
    assert.equal(body.run, null);
  });
  // Le run a bien disparu (l'injection a eu lieu) et n'a pas été recréé.
  assert.equal(getEngineRun(id), null);
});

test("approbation du plan → 202, run relancé et instantané présenté", async () => {
  setSetting("engine.enabled", "true");
  const { id, confirmId } = seedAwaitingRun();
  const res = await post(id, "approved");

  assert.equal(res.statusCode, 202);
  const body = res.json();
  assert.equal(body.ok, true);
  assert.equal(body.decision, "approved");
  assert.equal(body.resumed, true);
  assert.equal(body.run.id, id);
  // Le run n'est plus en attente : l'approbation a été consommée.
  assert.notEqual(body.run.status, "awaiting_plan_approval");
  assert.equal(getPendingConfirm(confirmId)!.status, "approved");
  // Plan v3 : aucun effet parti à la réponse → « Annuler » (arrêter la mission) encore possible.
  assert.equal(body.cancellable, !["done", "aborted", "error"].includes(body.run.status));
  assert.equal(body.effect_started_at, null);
  assert.equal(body.run.effect_started_at, null);
  assert.equal(body.run.result_to_verify, false);
});

test("après le départ d'un effet de la mission, la fiche le montre (plus d'« Annuler »)", async () => {
  setSetting("engine.enabled", "true");
  const { trackEffect } = await import("../effect_log.ts");
  const { id } = seedAwaitingRun();
  assert.equal((await post(id, "approved")).json().effect_started_at, null);
  trackEffect({ conversation_id: `engine:${id}`, tool: "github.create_pr" }).start();
  const shown = (await app.inject({ method: "GET", url: `/api/engine/runs/${id}`, headers: { "x-boby-user": "bibi" } })).json().run;
  assert.ok(shown.effect_started_at);
});

test("double approbation concurrente → un seul resume et aucun écrasement par le second POST", async () => {
  setSetting("engine.enabled", "true");
  const { id, confirmId } = seedAwaitingRun();

  const responses = await Promise.all([
    post(id, "approved", confirmId),
    post(id, "approved", confirmId),
  ]);
  const codes = responses.map((response) => response.statusCode).sort((a, b) => a - b);
  assert.deepEqual(codes, [202, 409]);
  assert.equal(getPendingConfirm(confirmId)!.status, "approved");
  const resumes = db.prepare(
    `SELECT COUNT(*) AS n FROM audit_events
     WHERE kind='engine.resume' AND json_extract(payload_json, '$.run_id')=?`,
  ).get(id) as { n: number };
  assert.equal(resumes.n, 1);
  assert.doesNotMatch(getEngineRun(id)?.error ?? "", /plan approved/);
});

test("repo sale → approbation refusée sans consommer le plan, puis stash et reprise", async () => {
  setSetting("engine.enabled", "true");
  const repo = await ensureRepoExists("dirty-plan-project");
  const project = createProject("Dirty plan", null, "#fff", "dirty-plan-project", repo);
  writeFileSync(resolve(repo, "NOTES.md"), "travail à préserver\n");
  const { id, confirmId } = seedAwaitingRun({ projectId: project.id, testMode: false });

  const blocked = await post(id, "approved");
  assert.equal(blocked.statusCode, 409);
  assert.match(blocked.json().error, /repo projet non propre/);
  assert.equal(getEngineRun(id)!.status, "awaiting_plan_approval");
  assert.equal(getPendingConfirm(confirmId)!.status, "pending");

  const stash = await app.inject({
    method: "POST",
    url: "/api/engine/workspace-stash",
    headers: { "x-boby-user": "bibi", "content-type": "application/json" },
    payload: { project_id: project.id, run_id: id },
  });
  assert.equal(stash.statusCode, 200, stash.body);
  assert.equal(stash.json().ok, true);

  const status = await app.inject({
    method: "GET",
    url: `/api/engine/workspace-status?project_id=${project.id}`,
  });
  assert.equal(status.statusCode, 200, status.body);
  assert.equal(status.json().clean, true);

  const resumed = await post(id, "approved");
  assert.equal(resumed.statusCode, 202, resumed.body);
  assert.equal(getPendingConfirm(confirmId)!.status, "approved");
});

test("ancien échec dirty → recrée une confirmation avec le plan approuvé, sans replanifier", async () => {
  setSetting("engine.enabled", "true");
  const repo = await ensureRepoExists("dirty-retry-project");
  const project = createProject("Dirty retry", null, "#fff", "dirty-retry-project", repo);
  const { id, confirmId } = seedAwaitingRun({ projectId: project.id, testMode: false });
  const plan = "PLAN PAYÉ: 1) conserver 2) reprendre";
  const current = getEngineRun(id)!;
  const replacementConfirm = createPlanConfirm(current, plan, current.goal, "bibi");
  assert.notEqual(replacementConfirm, confirmId);
  const approved = decidePlan(getEngineRun(id)!, "bibi", "approved");
  assert.equal(approved.ok, true);
  db.prepare("UPDATE tools_pending_confirm SET expires_at=? WHERE id=?")
    .run("2000-01-01T00:00:00.000Z", replacementConfirm);
  assert.equal(getPendingConfirm(replacementConfirm)!.status, "expired");
  updateEngineRun(id, {
    status: "error",
    confirm_id: null,
    error: "repo projet non propre : clone moteur refusé",
    finished_at: new Date().toISOString(),
  });

  const before = await app.inject({ method: "GET", url: `/api/engine/runs/${id}` });
  assert.equal(before.statusCode, 200, before.body);
  assert.equal(before.json().run.workspace_retry_available, true);
  assert.equal(before.json().run.project_slug, "dirty-retry-project");
  const unconfirmedTarget = await app.inject({
    method: "POST",
    url: `/api/engine/runs/${id}/retry-workspace`,
    headers: { "x-boby-user": "bibi", "content-type": "application/json" },
    payload: {},
  });
  assert.equal(unconfirmedTarget.statusCode, 409, unconfirmedTarget.body);
  assert.equal(getEngineRun(id)!.status, "error");
  const confirmsBefore = (db.prepare(
    "SELECT COUNT(*) AS n FROM tools_pending_confirm WHERE tool_id=?",
  ).get("engine.plan") as { n: number }).n;

  const retryRequest = () => app.inject({
      method: "POST",
      url: `/api/engine/runs/${id}/retry-workspace`,
      headers: { "x-boby-user": "bibi", "content-type": "application/json" },
      payload: { project_id: project.id },
    });
  const retries = await Promise.all([retryRequest(), retryRequest()]);
  retries.sort((a, b) => a.statusCode - b.statusCode);
  const [retry, duplicate] = retries;
  assert.equal(retry.statusCode, 200, retry.body);
  assert.equal(retry.json().reused_plan, true);
  assert.equal(duplicate.statusCode, 409, duplicate.body);
  const confirmsAfter = (db.prepare(
    "SELECT COUNT(*) AS n FROM tools_pending_confirm WHERE tool_id=?",
  ).get("engine.plan") as { n: number }).n;
  assert.equal(confirmsAfter, confirmsBefore + 1, "un double POST ne crée qu'une confirmation");
  const retried = getEngineRun(id)!;
  assert.equal(retried.status, "awaiting_plan_approval");
  assert.equal(retried.error, null);
  assert.equal(retried.finished_at, null);
  assert.ok(retried.confirm_id);
  assert.notEqual(retried.confirm_id, replacementConfirm);
  const pending = getPendingConfirm(retried.confirm_id!);
  assert.equal(pending!.status, "pending");
  const pendingArgs = JSON.parse(pending!.args_json);
  assert.equal(pendingArgs.plan, plan);
  assert.equal(pendingArgs.schema_version, 2);
  assert.equal(pendingArgs.kind, "engine.plan");
  assert.deepEqual(pendingArgs.target, { kind: "existing", project_id: project.id });
  assert.equal(pendingArgs.conversation_id, retried.conversation_id);

  const newTargetAfterSame = await app.inject({
    method: "POST",
    url: `/api/engine/runs/${id}/recover-plan-new-project`,
    headers: { "x-boby-user": "bibi", "content-type": "application/json" },
    payload: {},
  });
  assert.equal(newTargetAfterSame.statusCode, 409, newTargetAfterSame.body);
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM tools_pending_confirm WHERE tool_id=?")
      .get("engine.plan") as { n: number }).n,
    confirmsAfter,
    "une reprise same-target exclut toute récupération concurrente new-target",
  );
});

test("confirmation moderne → refuse un run retargeté vers un autre projet", async () => {
  setSetting("engine.enabled", "true");
  const repoA = await ensureRepoExists("signed-target-a");
  const repoB = await ensureRepoExists("signed-target-b");
  const projectA = createProject("Signed A", null, "#fff", "signed-target-a", repoA);
  const projectB = createProject("Signed B", null, "#fff", "signed-target-b", repoB);
  const { id, confirmId } = seedAwaitingRun({ projectId: projectA.id, testMode: false });
  updateEngineRun(id, { project_id: projectB.id });

  const response = await post(id, "approved");
  assert.equal(response.statusCode, 400, response.body);
  assert.match(response.json().error, /cible persistée|projet ciblé/);
  assert.equal(getPendingConfirm(confirmId)!.status, "pending");
});

test("confirmation V2 signée avec un autre objectif → approbation refusée", async () => {
  setSetting("engine.enabled", "true");
  const { id } = seedAwaitingRun();
  const run = getEngineRun(id)!;
  const wrong = createPendingConfirm({
    user_id: "bibi",
    tool_id: "engine.plan",
    args: {
      schema_version: 2,
      kind: "engine.plan",
      run_id: run.id,
      conversation_id: run.conversation_id,
      goal: "objectif différent mais signature valide",
      target: { kind: "auto_create" },
      plan: "PLAN",
    },
    risk_level: "medium",
    reason: "objectif incohérent",
  });
  updateEngineRun(run.id, { confirm_id: wrong.id });

  const response = await post(id, "approved");

  assert.equal(response.statusCode, 400, response.body);
  assert.match(response.json().error, /objectif/);
  assert.equal(getPendingConfirm(wrong.id)!.status, "pending");
});

test("confirmation V2 historique sans access_mode → re-confirmation READ_ONLY obligatoire", async () => {
  setSetting("engine.enabled", "true");
  const conversation = createConversation("frontière historique", "projet", null);
  const run = createEngineRun({
    conversation_id: conversation.id,
    goal: "inspecte sans écrire",
    access_mode: "READ_ONLY",
    test_mode: true,
  });
  const historical = createPendingConfirm({
    user_id: "bibi",
    tool_id: "engine.plan",
    args: {
      schema_version: 2,
      kind: "engine.plan",
      run_id: run.id,
      conversation_id: run.conversation_id,
      goal: run.goal,
      target: { kind: "auto_create" },
      plan: "PLAN LECTURE",
    },
    risk_level: "medium",
    reason: "ancienne confirmation sans frontière",
  });
  updateEngineRun(run.id, {
    status: "awaiting_plan_approval",
    phase: "plan",
    confirm_id: historical.id,
  });

  const response = await post(run.id, "approved", historical.id);

  assert.equal(response.statusCode, 409, response.body);
  assert.equal(response.json().code, "PLAN_CONFIRM_UPGRADED");
  assert.equal(getPendingConfirm(historical.id)!.status, "expired");
  const replacement = getPendingConfirm(getEngineRun(run.id)!.confirm_id!)!;
  const args = JSON.parse(replacement.args_json);
  assert.equal(args.access_mode, "READ_ONLY");
  assert.equal(replacement.status, "pending");
});

test("plan V2 historique déjà approuvé reste récupérable via une nouvelle confirmation bornée", () => {
  const conversation = createConversation("ancienne frontière", "projet", null);
  const run = createEngineRun({ conversation_id: conversation.id, goal: "inspecte", test_mode: true });
  const historical = createPendingConfirm({
    user_id: "bibi",
    tool_id: "engine.plan",
    args: {
      schema_version: 2,
      kind: "engine.plan",
      run_id: run.id,
      conversation_id: run.conversation_id,
      goal: run.goal,
      target: { kind: "auto_create" },
      plan: "PLAN HISTORIQUE",
    },
    risk_level: "medium",
    reason: "ancienne confirmation approuvée",
  });
  assert.equal(decideConfirm(historical.id, "bibi", "approved").ok, true);
  insertAuditEvent("engine.plan.approved", "engine", {
    run_id: run.id,
    confirm_id: historical.id,
  });
  updateEngineRun(run.id, {
    status: "error",
    error: "repo projet non propre : cible historique",
    finished_at: new Date().toISOString(),
  });

  const recovered = prepareNewProjectRecoveryPlan(run.id, "bibi");

  assert.equal(recovered.ok, true, recovered.error);
  const replacement = getEngineRun(recovered.runId!)!;
  const args = JSON.parse(getPendingConfirm(replacement.confirm_id!)!.args_json);
  assert.equal(replacement.access_mode, "WRITE");
  assert.equal(args.access_mode, "WRITE");
});

test("confirmation V1 pending → migration V2 sans IA puis nouvelle décision obligatoire", async () => {
  setSetting("engine.enabled", "true");
  const { id, confirmId, plan } = seedLegacyAwaitingRun();
  const startsBefore = (db.prepare(
    "SELECT COUNT(*) AS n FROM audit_events WHERE kind='engine.start'",
  ).get() as { n: number }).n;
  const before = await app.inject({ method: "GET", url: `/api/engine/runs/${id}` });
  assert.equal(before.statusCode, 200, before.body);
  assert.equal(before.json().run.legacy_plan_upgrade_available, true);
  assert.equal(before.json().run.plan_preview, null);

  const approve = await post(id, "approved");
  assert.equal(approve.statusCode, 409, approve.body);
  assert.equal(approve.json().code, "PLAN_CONFIRM_UPGRADED");
  assert.equal(approve.json().requires_reapproval, true);
  assert.match(approve.json().error, /sans nouvel appel IA/i);
  assert.equal(approve.json().run.legacy_plan_upgrade_available, false);
  assert.equal(approve.json().run.plan_preview, plan);
  assert.equal(getPendingConfirm(confirmId)!.status, "expired");

  const migrated = getEngineRun(id)!;
  assert.equal(migrated.status, "awaiting_plan_approval");
  assert.notEqual(migrated.confirm_id, confirmId);
  const replacement = getPendingConfirm(migrated.confirm_id!)!;
  assert.equal(replacement.status, "pending");
  const args = JSON.parse(replacement.args_json);
  assert.equal(args.schema_version, 2);
  assert.deepEqual(args.target, { kind: "auto_create" });
  assert.equal(args.plan, plan);
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE kind='engine.start'").get() as { n: number }).n,
    startsBefore,
    "la migration ne démarre ni moteur ni connector",
  );

  const deny = await post(id, "denied");
  assert.equal(deny.statusCode, 200, deny.body);
  assert.equal(getPendingConfirm(migrated.confirm_id!)!.status, "denied");
  assert.equal(getEngineRun(id)!.status, "error");
});

test("double approbation V1 → migre une fois mais n'approuve jamais la V2 non affichée", async () => {
  setSetting("engine.enabled", "true");
  const { id, confirmId } = seedLegacyAwaitingRun();

  const responses = await Promise.all([
    post(id, "approved", confirmId),
    post(id, "approved", confirmId),
  ]);

  const upgraded = responses.filter((response) => response.json().code === "PLAN_CONFIRM_UPGRADED");
  assert.equal(upgraded.length, 1);
  assert.ok(responses.every((response) => response.statusCode !== 202));
  assert.ok(responses.every((response) => response.json().ok === false));
  assert.equal(getPendingConfirm(confirmId)!.status, "expired");
  const migrated = getEngineRun(id)!;
  assert.equal(migrated.status, "awaiting_plan_approval");
  assert.notEqual(migrated.confirm_id, confirmId);
  assert.equal(getPendingConfirm(migrated.confirm_id!)!.status, "pending");
  const migrations = db.prepare(
    `SELECT COUNT(*) AS n FROM audit_events
     WHERE kind='engine.plan.legacy_superseded'
       AND json_extract(payload_json, '$.run_id')=?`,
  ).get(id) as { n: number };
  assert.equal(migrations.n, 1);
  const resumes = db.prepare(
    `SELECT COUNT(*) AS n FROM audit_events
     WHERE kind='engine.resume' AND json_extract(payload_json, '$.run_id')=?`,
  ).get(id) as { n: number };
  assert.equal(resumes.n, 0);
});

test("plan V1 déjà payé → récupération idempotente dans un nouveau projet, zéro moteur", async () => {
  setSetting("engine.enabled", "true");
  const repo = await ensureRepoExists("legacy-new-project-recovery");
  const project = createProject(
    "Ancienne mauvaise cible",
    null,
    "#fff",
    "legacy-new-project-recovery",
    repo,
  );
  const { id, confirmId, plan } = seedLegacyAwaitingRun(project.id, "READ_ONLY");
  const decided = decideConfirm(confirmId, "bibi", "approved");
  assert.equal(decided.ok, true);
  insertAuditEvent("engine.plan.approved", "engine", { run_id: id, confirm_id: confirmId });
  db.prepare("UPDATE tools_pending_confirm SET expires_at=? WHERE id=?")
    .run("2000-01-01T00:00:00.000Z", confirmId);
  assert.equal(getPendingConfirm(confirmId)!.status, "expired");
  updateEngineRun(id, {
    status: "error",
    confirm_id: null,
    error: "repo projet non propre : ancienne cible erronée",
    finished_at: new Date().toISOString(),
  });
  const sourceBefore = getEngineRun(id)!;
  const before = {
    conversations: (db.prepare("SELECT COUNT(*) AS n FROM conversations").get() as { n: number }).n,
    runs: (db.prepare("SELECT COUNT(*) AS n FROM engine_runs").get() as { n: number }).n,
    confirms: (db.prepare("SELECT COUNT(*) AS n FROM tools_pending_confirm").get() as { n: number }).n,
  };
  const recover = () => app.inject({
    method: "POST",
    url: `/api/engine/runs/${id}/recover-plan-new-project`,
    headers: { "x-boby-user": "bibi", "content-type": "application/json" },
    payload: {},
  });

  const [a, b] = await Promise.all([recover(), recover()]);

  assert.equal(a.statusCode, 200, a.body);
  assert.equal(b.statusCode, 200, b.body);
  const bodyA = a.json();
  const bodyB = b.json();
  assert.equal(bodyA.conversation_id, bodyB.conversation_id);
  assert.equal(bodyA.run.id, bodyB.run.id);
  assert.equal(bodyA.run.status, "awaiting_plan_approval");
  assert.equal(bodyA.run.project_id, null);
  assert.equal(bodyA.run.access_mode, "READ_ONLY");
  assert.equal(bodyA.run.plan_preview, plan);
  assert.deepEqual(getEngineRun(id), sourceBefore, "le run source reste strictement inchangé");
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM conversations").get() as { n: number }).n,
    before.conversations + 1,
  );
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM engine_runs").get() as { n: number }).n,
    before.runs + 1,
  );
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM tools_pending_confirm").get() as { n: number }).n,
    before.confirms + 1,
  );
  const replacement = getEngineRun(bodyA.run.id)!;
  assert.equal(replacement.access_mode, "READ_ONLY");
  const pending = getPendingConfirm(replacement.confirm_id!)!;
  const args = JSON.parse(pending.args_json);
  assert.equal(args.schema_version, 2);
  assert.deepEqual(args.target, { kind: "auto_create" });
  assert.deepEqual(args.recovery_source, {
    run_id: sourceBefore.id,
    access_mode: "READ_ONLY",
  });
  const starts = db.prepare(
    `SELECT COUNT(*) AS n FROM audit_events
     WHERE kind='engine.start' AND json_extract(payload_json, '$.run_id')=?`,
  ).get(replacement.id) as { n: number };
  assert.equal(starts.n, 0, "la récupération ne démarre ni moteur ni connector");

  const sourceShown = await app.inject({ method: "GET", url: `/api/engine/runs/${id}` });
  assert.equal(sourceShown.statusCode, 200, sourceShown.body);
  assert.equal(sourceShown.json().run.workspace_retry_available, false);
  const sameTargetAfterNew = await app.inject({
    method: "POST",
    url: `/api/engine/runs/${id}/retry-workspace`,
    headers: { "x-boby-user": "bibi", "content-type": "application/json" },
    payload: { project_id: project.id },
  });
  assert.equal(sameTargetAfterNew.statusCode, 409, sameTargetAfterNew.body);
  assert.match(sameTargetAfterNew.json().error, /nouveau projet/);
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM tools_pending_confirm").get() as { n: number }).n,
    before.confirms + 1,
    "une récupération new-target exclut toute seconde confirmation same-target",
  );

  const denied = decidePlan(replacement, "bibi", "denied");
  assert.equal(denied.ok, true);
  const afterDenial = await recover();
  assert.equal(afterDenial.statusCode, 409, afterDenial.body);
  assert.match(afterDenial.json().error, /frontière ou son approbation est invalide/);
});

test("récupération existante refuse un remplacement WRITE pour une source READ_ONLY", () => {
  const { id } = seedAwaitingRun({ accessMode: "READ_ONLY" });
  markApprovedPlanAsHistoricalDirty(id);
  const source = getEngineRun(id)!;
  const conversation = createConversation("remplacement incohérent", "projet", null);
  const replacement = createEngineRun({
    conversation_id: conversation.id,
    goal: source.goal,
    access_mode: "WRITE",
    test_mode: source.test_mode,
  });
  createPlanConfirm(replacement, "PLAN: 1) lire 2) écrire", replacement.goal, "bibi");
  insertAuditEvent("engine.plan.recovered_new_project", "bibi", {
    source_run_id: source.id,
    replacement_run_id: replacement.id,
    replacement_conversation_id: conversation.id,
  });

  const recovered = prepareNewProjectRecoveryPlan(source.id, "bibi");

  assert.equal(recovered.ok, false);
  assert.match(recovered.error!, /frontière|access_mode|lecture/i);
  const direct = decidePlan(getEngineRun(replacement.id)!, "bibi", "approved");
  assert.equal(direct.ok, false);
  assert.match(direct.error!, /frontière|récupération|access_mode/i);
  const forgedConversation = createConversation("fausse source", "projet", null);
  const forgedSource = createEngineRun({
    conversation_id: forgedConversation.id,
    goal: source.goal,
    access_mode: "WRITE",
  });
  insertAuditEvent("engine.plan.recovered_new_project", "bibi", {
    source_run_id: forgedSource.id,
    replacement_run_id: replacement.id,
    replacement_conversation_id: conversation.id,
  });
  const afterForgedClaim = decidePlan(getEngineRun(replacement.id)!, "bibi", "approved");
  assert.equal(afterForgedClaim.ok, false);
  assert.match(afterForgedClaim.error!, /provenance|frontière|récupération/i);
  assert.equal(getPendingConfirm(getEngineRun(replacement.id)!.confirm_id!)!.status, "pending");
});

test("une confirmation de récupération refuse une frontière source modifiée après signature", () => {
  const { id } = seedAwaitingRun({ accessMode: "WRITE" });
  markApprovedPlanAsHistoricalDirty(id);
  const recovered = prepareNewProjectRecoveryPlan(id, "bibi");
  assert.equal(recovered.ok, true, recovered.error);
  const replacement = getEngineRun(recovered.runId!)!;

  db.prepare("UPDATE engine_runs SET access_mode=? WHERE id=?").run("READ_ONLY", id);
  const decision = decidePlan(replacement, "bibi", "approved");

  assert.equal(decision.ok, false);
  assert.match(decision.error!, /frontière.*source/i);
  assert.equal(getPendingConfirm(replacement.confirm_id!)!.status, "pending");
});

test("récupération existante réutilise un remplacement V2 historique de même frontière", () => {
  const { id } = seedAwaitingRun();
  markApprovedPlanAsHistoricalDirty(id);
  const source = getEngineRun(id)!;
  const conversation = createConversation("remplacement historique", "projet", null);
  const replacement = createEngineRun({
    conversation_id: conversation.id,
    goal: source.goal,
    access_mode: source.access_mode,
    test_mode: source.test_mode,
  });
  const historical = createPendingConfirm({
    user_id: "bibi",
    tool_id: "engine.plan",
    args: {
      schema_version: 2,
      kind: "engine.plan",
      run_id: replacement.id,
      conversation_id: conversation.id,
      goal: replacement.goal,
      target: { kind: "auto_create" },
      plan: "PLAN HISTORIQUE",
    },
    risk_level: "medium",
    reason: "ancienne confirmation de récupération",
  });
  updateEngineRun(replacement.id, {
    status: "awaiting_plan_approval",
    phase: "plan",
    confirm_id: historical.id,
  });
  insertAuditEvent("engine.plan.recovered_new_project", "bibi", {
    source_run_id: source.id,
    replacement_run_id: replacement.id,
    replacement_conversation_id: conversation.id,
  });

  const recovered = prepareNewProjectRecoveryPlan(source.id, "bibi");

  assert.equal(recovered.ok, true, recovered.error);
  assert.equal(recovered.reusedExisting, true);
  assert.equal(recovered.runId, replacement.id);
  assert.equal(getPendingConfirm(historical.id)!.status, "pending");
});

test("course recovery same-target/new-target → une seule capacité d'exécution", async () => {
  setSetting("engine.enabled", "true");
  const repo = await ensureRepoExists("exclusive-recovery-race");
  const project = createProject(
    "Exclusive recovery race",
    null,
    "#fff",
    "exclusive-recovery-race",
    repo,
  );
  const { id } = seedAwaitingRun({ projectId: project.id, testMode: false });
  markApprovedPlanAsHistoricalDirty(id);
  const confirmsBefore = (db.prepare(
    "SELECT COUNT(*) AS n FROM tools_pending_confirm WHERE tool_id='engine.plan'",
  ).get() as { n: number }).n;

  const sameTarget = app.inject({
    method: "POST",
    url: `/api/engine/runs/${id}/retry-workspace`,
    headers: { "x-boby-user": "bibi", "content-type": "application/json" },
    payload: { project_id: project.id },
  });
  const newTarget = app.inject({
    method: "POST",
    url: `/api/engine/runs/${id}/recover-plan-new-project`,
    headers: { "x-boby-user": "bibi", "content-type": "application/json" },
    payload: {},
  });
  const responses = await Promise.all([sameTarget, newTarget]);

  assert.equal(responses.filter((response) => response.statusCode === 200).length, 1);
  assert.equal(responses.filter((response) => response.statusCode === 409).length, 1);
  assert.equal(
    (db.prepare(
      "SELECT COUNT(*) AS n FROM tools_pending_confirm WHERE tool_id='engine.plan'",
    ).get() as { n: number }).n,
    confirmsBefore + 1,
  );
  const shown = await app.inject({ method: "GET", url: `/api/engine/runs/${id}` });
  assert.equal(shown.statusCode, 200, shown.body);
  assert.equal(shown.json().run.workspace_retry_available, false);
  const claims = db.prepare(
    `SELECT COUNT(*) AS n FROM audit_events
     WHERE kind='engine.plan.recovered_new_project'
       AND json_extract(payload_json, '$.source_run_id')=?`,
  ).get(id) as { n: number };
  if (responses[0].statusCode === 200) {
    assert.equal(getEngineRun(id)!.status, "awaiting_plan_approval");
    assert.equal(claims.n, 0);
  } else {
    assert.equal(responses[1].statusCode, 200);
    assert.equal(getEngineRun(id)!.status, "error");
    assert.equal(claims.n, 1);
  }
});

test("POST engine/run refuse conversation A + projet B avant de créer un run", async () => {
  setSetting("engine.enabled", "true");
  const repoA = await ensureRepoExists("rest-target-a");
  const repoB = await ensureRepoExists("rest-target-b");
  const projectA = createProject("REST A", null, "#fff", "rest-target-a", repoA);
  const projectB = createProject("REST B", null, "#fff", "rest-target-b", repoB);
  const conv = createConversation("REST cible A", "projet", projectA.id);
  const runsBefore = (db.prepare("SELECT COUNT(*) AS n FROM engine_runs").get() as { n: number }).n;

  const response = await app.inject({
    method: "POST",
    url: "/api/engine/run",
    headers: { "x-boby-user": "bibi", "content-type": "application/json" },
    payload: {
      goal: "ne pas lancer",
      conversation_id: conv.id,
      project_id: projectB.id,
      test_mode: true,
    },
  });

  assert.equal(response.statusCode, 409, response.body);
  assert.match(response.json().error, /cible persistée/);
  const runsAfter = (db.prepare("SELECT COUNT(*) AS n FROM engine_runs").get() as { n: number }).n;
  assert.equal(runsAfter, runsBefore);
});

test("POST engine/run refuse un access_mode inconnu avant de créer un run", async () => {
  setSetting("engine.enabled", "true");
  const runsBefore = (db.prepare("SELECT COUNT(*) AS n FROM engine_runs").get() as { n: number }).n;
  const response = await app.inject({
    method: "POST",
    url: "/api/engine/run",
    headers: { "content-type": "application/json" },
    payload: { goal: "inspecte", access_mode: "READ_WRITE", test_mode: true },
  });
  assert.equal(response.statusCode, 400, response.body);
  assert.match(response.json().error, /access_mode invalide/);
  const runsAfter = (db.prepare("SELECT COUNT(*) AS n FROM engine_runs").get() as { n: number }).n;
  assert.equal(runsAfter, runsBefore);
});

test("échec dirty avant council → aucun faux retry de plan", async () => {
  setSetting("engine.enabled", "true");
  const repo = await ensureRepoExists("dirty-before-council-project");
  const project = createProject(
    "Dirty before council",
    null,
    "#fff",
    "dirty-before-council-project",
    repo,
  );
  const conv = createConversation("préflight", "projet", project.id);
  const run = createEngineRun({
    conversation_id: conv.id,
    goal: "objectif jamais planifié",
    project_id: project.id,
  });
  updateEngineRun(run.id, {
    status: "error",
    error: "repo projet non propre : préflight refusé",
    finished_at: new Date().toISOString(),
  });

  const shown = await app.inject({ method: "GET", url: `/api/engine/runs/${run.id}` });
  assert.equal(shown.statusCode, 200, shown.body);
  assert.equal(shown.json().run.workspace_retry_available, false);

  const retry = await app.inject({
    method: "POST",
    url: `/api/engine/runs/${run.id}/retry-workspace`,
    headers: { "x-boby-user": "bibi", "content-type": "application/json" },
    payload: { project_id: project.id },
  });
  assert.equal(retry.statusCode, 409, retry.body);
  assert.equal(getEngineRun(run.id)!.status, "error");
});

test("échec dirty après début d'exécution → retry interdit", async () => {
  setSetting("engine.enabled", "true");
  const repo = await ensureRepoExists("dirty-after-effects-project");
  const project = createProject(
    "Dirty after effects",
    null,
    "#fff",
    "dirty-after-effects-project",
    repo,
  );
  const { id } = seedAwaitingRun({ projectId: project.id, testMode: false });
  markApprovedPlanAsHistoricalDirty(id);
  updateEngineRun(id, { agentic_run_id: "effets-deja-commences" });

  const shown = await app.inject({ method: "GET", url: `/api/engine/runs/${id}` });
  assert.equal(shown.statusCode, 200, shown.body);
  assert.equal(shown.json().run.workspace_retry_available, false);
  const retry = await app.inject({
    method: "POST",
    url: `/api/engine/runs/${id}/retry-workspace`,
    headers: { "x-boby-user": "bibi", "content-type": "application/json" },
    payload: { project_id: project.id },
  });
  assert.equal(retry.statusCode, 409, retry.body);
  assert.equal(getEngineRun(id)!.status, "error");
});

test("ancien plan dirty → retry refusé si un autre run est actif sur le projet", async () => {
  setSetting("engine.enabled", "true");
  const repo = await ensureRepoExists("dirty-active-conflict-project");
  const project = createProject(
    "Dirty active conflict",
    null,
    "#fff",
    "dirty-active-conflict-project",
    repo,
  );
  const { id } = seedAwaitingRun({ projectId: project.id, testMode: false });
  markApprovedPlanAsHistoricalDirty(id);
  const competingConversation = createConversation("concurrent", "projet", project.id);
  const competing = createEngineRun({
    conversation_id: competingConversation.id,
    goal: "mission concurrente",
    project_id: project.id,
  });
  updateEngineRun(competing.id, { status: "planning", phase: "plan" });

  const retry = await app.inject({
    method: "POST",
    url: `/api/engine/runs/${id}/retry-workspace`,
    headers: { "x-boby-user": "bibi", "content-type": "application/json" },
    payload: { project_id: project.id },
  });
  assert.equal(retry.statusCode, 409, retry.body);
  assert.match(retry.json().error, /autre run/);
  assert.equal(getEngineRun(id)!.status, "error");
  updateEngineRun(competing.id, { status: "error", finished_at: new Date().toISOString() });
});

test("approbation alors que le run disparaît pendant la décision → 202 avec run:null", async () => {
  setSetting("engine.enabled", "true");
  const { id } = seedAwaitingRun();
  await withRunVanishingDuringDecision("t_engine_del_appr", id, async () => {
    const res = await post(id, "approved");

    assert.equal(res.statusCode, 202);
    const body = res.json();
    assert.equal(body.ok, true);
    assert.equal(body.decision, "approved");
    assert.equal(body.resumed, true);
    assert.equal(body.run, null);
  });
  // Aucun run fantôme ressuscité par le resume lancé en arrière-plan.
  assert.equal(getEngineRun(id), null);
});

// MISSION-11 — la reprise après approbation doit transmettre le council.
//
// Défaut constaté sur les runs réels de l'instance isolée : `engine_runs` en
// `done`/`deliver` avec patch, mais ZÉRO événement `engine.review` en base. La
// cause est ici : `runEngine` lit ses reviewers dans `opts.participants`, et le
// relancement d'approbation ne les passait pas. `conns` valait `[]`, le bloc de
// revue était sauté, et rien ne le disait. L'approbation humaine étant le
// parcours normal, la revue croisée annoncée n'avait jamais lieu en usage réel.
//
// Garde de SOURCE, comme `docker_mutation_boundary.test.ts` le fait pour
// `REAL_WORKSPACE_SANDBOX_WIRED` : un test comportemental exigerait un council
// opérationnel, donc un vrai run agentique avec appels fournisseur — ce que
// cette suite interdit précisément (tous les connecteurs sont killés en
// `before`). La preuve comportementale est fournie hors suite, par un parcours
// de mission réel : `09-missions-10-11/`.
test("la reprise après approbation transmet participants à runEngine", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./routes.ts", import.meta.url), "utf8");

  const appel = source.slice(source.indexOf("resumeRunId: run.id"));
  const corps = appel.slice(0, appel.indexOf("}).catch("));
  assert.ok(
    /participants:\s*getOperationalConnectors\(\)/.test(corps),
    "le relancement d'approbation doit recomposer le council, sinon la revue est sautée en silence",
  );

  // Et l'omission, quand elle a lieu pour de bon, doit laisser une trace.
  const moteur = readFileSync(new URL("./run_engine.ts", import.meta.url), "utf8");
  assert.match(moteur, /engine\.review_skipped/);
});

// DOIT rester le dernier test du fichier : la fermeture des admissions est définitive pour le processus.
test("extinction pendant l'approbation : la mission reprise est aborted, pas en échec", async () => {
  setSetting("engine.enabled", "true");
  const { closeEngineAdmissions } = await import("./runtime.ts");
  const { id } = seedAwaitingRun();
  closeEngineAdmissions();
  const res = await post(id, "approved");
  assert.equal(res.statusCode, 202);
  assert.equal(res.json().cancellable, false, "rien ne démarrera : pas d'« Annuler »");
  for (let i = 0; i < 50 && getEngineRun(id)!.status !== "aborted"; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(getEngineRun(id)!.status, "aborted");
  assert.match(getEngineRun(id)!.error ?? "", /admissions fermées/);
});
