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
import { mkdirSync, rmSync } from "node:fs";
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
const { db, createConversation, setSetting } = await import("../db.ts");
const { createEngineRun, getEngineRun } = await import("./store.ts");
const { createPlanConfirm } = await import("./plan_approval.ts");
const { getPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
const { listConnectors, setKilled } = await import("../connectors/registry.ts");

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
function seedAwaitingRun(): { id: string; confirmId: string } {
  const conv = createConversation("moteur", "projet", null);
  const run = createEngineRun({
    conversation_id: conv.id,
    goal: "ajouter un test de non-régression",
    test_mode: true,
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

function post(id: string, decision: string) {
  return app.inject({
    method: "POST",
    url: `/api/engine/runs/${id}/approve-plan`,
    headers: { "x-boby-user": "bibi", "content-type": "application/json" },
    payload: { decision },
  });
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
