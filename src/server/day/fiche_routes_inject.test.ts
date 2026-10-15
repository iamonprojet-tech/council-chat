// GET /api/day/fiche/:key : fiche serveur d'une demande à approuver, propriétaire vérifié.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-day-fiche-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { createAuthSession, createConversation, createProject, db } = await import("../db.ts");
const agentic = await import("../agentic/store.ts");
const engine = await import("../engine/store.ts");
const { createPlanConfirm } = await import("../engine/plan_approval.ts");
const { createPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
const { upsertEntry } = await import("../mcp/gateway/tools_registry.ts");
const { stopRoutinesScheduler } = await import("../routines/scheduler.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  const built = await buildApp({ port: 9983 });
  app = built.app;
  await app.ready();
  stopRoutinesScheduler();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
});
after(async () => {
  stopRoutinesScheduler();
  await app.close();
});

function getFiche(key: string, user?: string) {
  const headers: Record<string, string> = { cookie };
  if (user) headers["x-boby-user"] = user;
  return app.inject({ method: "GET", url: `/api/day/fiche/${encodeURIComponent(key)}`, headers });
}

function pausedRun(tool_id: string, args: Record<string, unknown>, estimated_cost?: string) {
  const conv = createConversation("Fiche", "direct");
  const run = agentic.createRun({ user_id: "bibi", conversation_id: conv.id, goal: "Écrire le rapport", model: "claude-opus" });
  const confirm = createPendingConfirm({
    user_id: "bibi", tool_id, args, risk_level: "high", reason: "test", estimated_cost, server: "filesystem", conversationId: conv.id,
  });
  agentic.updateRun(run.id, { status: "needs_confirm", confirm_id: confirm.id, pending_tool_id: tool_id });
  return { run, confirm };
}

describe("GET /api/day/fiche/:key", () => {
  it("401 sans session", async () => {
    const res = await app.inject({ method: "GET", url: "/api/day/fiche/agentic_run%3Ax" });
    assert.equal(res.statusCode, 401);
  });

  it("run agentique : fiche depuis la confirmation signée et le registre", async () => {
    upsertEntry({ tool_id: "test.fiche_ecrit", server_id: "test", description: "écrit", capabilities: ["external_write", "irreversible"] });
    const { run, confirm } = pausedRun("test.fiche_ecrit", { note: "bonjour" }, "0,02 $");
    const res = await getFiche(`agentic_run:${run.id}`);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { ok: true, fiche: {
      type: "agentic_run", id: run.id, confirm_id: confirm.id,
      quoi: { valeur: "Appeler l’outil test.fiche_ecrit, puis reprendre le run" },
      cible: { valeur: null },
      cout: { valeur: "0,02 $" },
      reversible: { valeur: "Non ; outil déclaré irréversible" },
      prepare_par: { valeur: "claude-opus" },
      apercu: { valeur: JSON.stringify({ note: "bonjour" }, null, 2) },
    } });
  });

  it("confirmation altérée ou visant un autre outil : arguments ni montrés ni lus", async () => {
    upsertEntry({ tool_id: "filesystem.write_file", server_id: "filesystem", description: "écrit", capabilities: ["external_write"] });
    const { run, confirm } = pausedRun("filesystem.write_file", { path: "/tmp/vrai.txt", content: "a" });
    assert.equal((await getFiche(`agentic_run:${run.id}`)).json().fiche.cible.valeur, "/tmp/vrai.txt");
    const row = db.prepare("SELECT args_json FROM tools_pending_confirm WHERE id=?").get(confirm.id) as { args_json: string };
    const env = JSON.parse(row.args_json);
    env.args.path = "/tmp/autre.txt";
    db.prepare("UPDATE tools_pending_confirm SET args_json=? WHERE id=?").run(JSON.stringify(env), confirm.id);
    let f = (await getFiche(`agentic_run:${run.id}`)).json().fiche;
    assert.equal(f.cible.valeur, null);
    assert.equal(f.apercu.valeur, null);
    db.prepare("UPDATE tools_pending_confirm SET args_json=? WHERE id=?").run(row.args_json, confirm.id);
    agentic.updateRun(run.id, { pending_tool_id: "filesystem.create_directory" });
    f = (await getFiche(`agentic_run:${run.id}`)).json().fiche;
    assert.equal(f.quoi.valeur, "Appeler l’outil filesystem.create_directory, puis reprendre le run");
    assert.equal(f.apercu.valeur, null);
  });

  it("outil sans capacités déclarées : réversible inconnu, pas de coût inventé", async () => {
    upsertEntry({ tool_id: "test.fiche_nu", server_id: "test", description: "nu", capabilities: [] });
    const { run } = pausedRun("test.fiche_nu", {});
    const f = (await getFiche(`agentic_run:${run.id}`)).json().fiche;
    assert.equal(f.reversible.valeur, null);
    assert.equal(f.cout.valeur, null);
    assert.equal(f.cible.valeur, null);
  });

  it("outil hors registre, confirmation absente : seul le nom d'outil et l'IA sont établis", async () => {
    const conv = createConversation("Fiche", "direct");
    const run = agentic.createRun({ user_id: "bibi", conversation_id: conv.id, goal: "x", model: "m" });
    agentic.updateRun(run.id, { status: "needs_confirm", confirm_id: "absente", pending_tool_id: "gmail.send" });
    const f = (await getFiche(`agentic_run:${run.id}`)).json().fiche;
    assert.equal(f.quoi.valeur, "Appeler l’outil gmail.send, puis reprendre le run");
    assert.equal(f.prepare_par.valeur, "m");
    for (const k of ["cible", "cout", "reversible", "apercu"]) assert.equal(f[k].valeur, null, k);
  });

  it("403 pour un autre utilisateur, 404 inconnu, 409 déjà décidé", async () => {
    const { run } = pausedRun("test.fiche_ecrit", {});
    assert.equal((await getFiche(`agentic_run:${run.id}`, "autre")).statusCode, 403);
    assert.equal((await getFiche("agentic_run:inconnu")).statusCode, 404);
    assert.equal((await getFiche("agentic_run:")).statusCode, 404);
    assert.equal((await getFiche("sans-type")).statusCode, 404);
    agentic.updateRun(run.id, { status: "done" });
    const res = await getFiche(`agentic_run:${run.id}`);
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().ok, false);
  });

  it("plan de mission : plan signé, projet, conseil", async () => {
    const project = createProject("facturation-api", null);
    const conv = createConversation("Mission", "direct", project.id);
    const run = engine.createEngineRun({ conversation_id: conv.id, goal: "Monter les dépendances", project_id: project.id, access_mode: "READ_ONLY" });
    const confirm = createPlanConfirm(run, "1. Lire\n2. Monter", run.goal, "bibi");
    const res = await getFiche(`engine_plan:${run.id}`);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().fiche, {
      type: "engine_plan", id: run.id, confirm_id: confirm,
      quoi: { valeur: "Exécuter le plan de la mission, en lecture seule" },
      cible: { valeur: "Projet facturation-api" },
      cout: { valeur: null },
      reversible: { valeur: null },
      prepare_par: { valeur: "Le conseil" },
      apercu: { valeur: "1. Lire\n2. Monter" },
    });
    assert.equal((await getFiche(`engine_plan:${run.id}`, "autre")).statusCode, 404);
  });

  it("plan de mission sans confirmation lisible : aperçu et auteur inconnus ; 409 hors attente ; 404", async () => {
    const conv = createConversation("Mission", "direct");
    const run = engine.createEngineRun({ conversation_id: conv.id, goal: "Sans plan" });
    assert.equal((await getFiche(`engine_plan:${run.id}`)).statusCode, 409);
    engine.updateEngineRun(run.id, { status: "awaiting_plan_approval", confirm_id: null });
    const f = (await getFiche(`engine_plan:${run.id}`)).json().fiche;
    assert.equal(f.cible.valeur, "Un nouveau projet, créé automatiquement");
    assert.equal(f.quoi.valeur, "Exécuter le plan de la mission, avec écriture autorisée");
    assert.equal(f.apercu.valeur, null);
    assert.equal(f.prepare_par.valeur, null);
    assert.equal((await getFiche("engine_plan:inconnu")).statusCode, 404);
  });

  it("422 pour un type sans fiche", async () => {
    for (const key of ["workflow:w1", "question:q1", "broker:b1", "approval:a1"]) {
      const res = await getFiche(key);
      assert.equal(res.statusCode, 422, key);
      assert.deepEqual(res.json(), { ok: false, error: "fiche non disponible pour ce type" });
    }
  });
});
