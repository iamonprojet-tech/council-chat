// Audit « restants » 2026-08-10 — non-régression des correctifs serveur.
//
// Chacun de ces tests ÉCHOUE sans le correctif correspondant :
//   #1 POST /api/tools/test/:service_name et POST /api/tools/credentials
//      n'existaient PAS (404) alors que l'UI les appelle depuis v0.96 : les
//      ~28 boutons « Tester » et le dialogue « Configurer » étaient morts ;
//   #3 insertProblem faisait un INSERT nu avec des ids déterministes
//      (stable_id côté Python) → « UNIQUE constraint failed:
//      classroom_problems.id » dès le 2e run sur le même corpus ;
//   #5 resumeProject renvoyait « workflow de référence introuvable » sans
//      jamais réconcilier la référence orpheline : la reprise restait
//      définitivement cassée pour le projet concerné.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-audit-restants-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("./app.ts");
const { createAuthSession } = await import("./db.ts");
const { upsertEntry } = await import("./mcp/gateway/tools_registry.ts");
const { storeCredential } = await import("./mcp/gateway/credentials.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

// Config minimale valide : ces tests ne jouent aucune phase, seule la ligne
// `classroom_runs` compte.
const TEST_CONFIG = { teachers: [], judges: [], budgetUsd: 0, nProblems: 2 };

before(async () => {
  const built = await buildApp({ port: 9994 });
  app = built.app;
  await app.ready();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

describe("#1 — routes des services hérités", () => {
  it("POST /api/tools/credentials enregistre la clé (avant : 404)", async () => {
    const r = await app.inject({
      method: "POST",
      url: "/api/tools/credentials",
      headers: { cookie, "content-type": "application/json" },
      payload: { service_name: "slack", field_name: "bot_token", value: "xoxb-test-123" },
    });
    assert.notEqual(r.statusCode, 404, "la route ne doit plus être fantôme");
    assert.equal(r.statusCode, 200);
    assert.equal(r.json().ok, true);
  });

  it("refuse un corps incomplet plutôt que d'enregistrer une clé vide", async () => {
    const r = await app.inject({
      method: "POST",
      url: "/api/tools/credentials",
      headers: { cookie, "content-type": "application/json" },
      payload: { service_name: "acme", field_name: "api_key" },
    });
    assert.equal(r.statusCode, 400);
  });

  it("POST /api/tools/test/:service_name répond pour un service connu (avant : 404)", async () => {
    upsertEntry({
      tool_id: "acme.ping",
      server_id: "acme",
      description: "ping de test",
      install_status: "ready",
    });
    // Même identité que `userIdFromReq` sans en-tête x-boby-user.
    storeCredential({
      user_id: "bibi",
      service_name: "acme",
      field_name: "api_key",
      value: "sk-test-123",
    });

    const r = await app.inject({
      method: "POST",
      url: "/api/tools/test/acme",
      headers: { cookie },
    });
    assert.notEqual(r.statusCode, 404, "la route ne doit plus être fantôme");
    assert.equal(r.statusCode, 200);
    const body = r.json();
    assert.equal(body.ok, true);
    // Le detail doit dire CE QUI a été vérifié : sans clé réseau testée, on ne
    // laisse pas l'UI afficher « Service opérationnel » tout court.
    assert.match(String(body.detail), /connexion réseau non testée/);
  });

  it("distingue une clé absente d'un service inconnu", async () => {
    upsertEntry({
      tool_id: "sansclef.ping",
      server_id: "sansclef",
      description: "service sans clé",
      install_status: "pending",
    });

    const sansClef = await app.inject({
      method: "POST",
      url: "/api/tools/test/sansclef",
      headers: { cookie },
    });
    assert.equal(sansClef.statusCode, 400);
    assert.match(String(sansClef.json().detail), /aucune clé enregistrée/);

    const inconnu = await app.inject({
      method: "POST",
      url: "/api/tools/test/service-qui-nexiste-pas",
      headers: { cookie },
    });
    assert.equal(inconnu.statusCode, 404);
    assert.match(String(inconnu.json().detail), /absent du registry/);
  });

  it("exige une session (pas de test de service en anonyme)", async () => {
    const r = await app.inject({ method: "POST", url: "/api/tools/test/acme" });
    assert.equal(r.statusCode, 401);
  });
});

describe("#3 — l'Atelier peut rejouer le même corpus", () => {
  it("accepte les mêmes ids de problème sur deux runs différents", async () => {
    const store = await import("./classroom/store.ts");
    const runA = store.createRun({ name: "run-A", config: TEST_CONFIG });
    const runB = store.createRun({ name: "run-B", config: TEST_CONFIG });

    // Ids DÉTERMINISTES, tels que les produit extract_dataset.py (stable_id).
    const corpus = ["commit_aaaa1111", "commit_bbbb2222"];
    for (const id of corpus) {
      store.insertProblem({
        id, runId: runA.id, split: "train", source: "git", prompt: "{}",
      });
    }

    // Avant le correctif : « UNIQUE constraint failed: classroom_problems.id ».
    for (const id of corpus) {
      store.insertProblem({
        id, runId: runB.id, split: "train", source: "git", prompt: "{}",
      });
    }

    assert.equal(store.listProblems(runA.id).length, 2);
    assert.equal(store.listProblems(runB.id).length, 2, "le 2e run doit voir SES problèmes");
  });

  it("rejouer la phase extract d'un même run est idempotent", () => {
    return import("./classroom/store.ts").then((store) => {
      const run = store.createRun({ name: "run-retry", config: TEST_CONFIG });
      const insert = (prompt: string): void => {
        store.insertProblem({
          id: "commit_cccc3333", runId: run.id, split: "train", source: "git", prompt,
        });
      };
      insert('{"v":1}');
      insert('{"v":2}');

      const problems = store.listProblems(run.id);
      assert.equal(problems.length, 1, "pas de doublon");
      assert.equal(problems[0].prompt, '{"v":2}', "la reprise rafraîchit le contenu");
    });
  });
});

describe("hors périmètre — violations de FK dormantes", () => {
  it("remet à NULL les work_orders dont la conversation a disparu", async () => {
    const db = await import("./db.ts");
    const conv = db.createConversation("à supprimer", "direct", null);
    const wo = db.insertWorkOrder(conv.id, {
      project_name: "p", project_path: "/tmp/p", goal: "g",
      executor: "claude-code", tasks: ["t"], constraints: [],
      files_to_create: [], files_to_modify: [], acceptance_criteria: ["a"],
      risk_level: "low", requires_human_approval: true,
    });

    // Suppression HORS contrainte (foreign_keys off), comme l'a fait le wipe de
    // conversations : le ON DELETE SET NULL ne joue pas, la référence survit.
    db.db.exec("PRAGMA foreign_keys=OFF;");
    db.db.prepare("DELETE FROM conversations WHERE id = ?").run(conv.id);
    db.db.exec("PRAGMA foreign_keys=ON;");

    const avant = db.db.prepare("PRAGMA foreign_key_check(work_orders)").all() as unknown[];
    assert.ok(avant.length > 0, "précondition : la violation doit exister");

    const repares = db.reconcileOrphanWorkOrderConversations();

    assert.ok(repares >= 1);
    const apres = db.db.prepare("PRAGMA foreign_key_check(work_orders)").all() as unknown[];
    assert.equal(apres.length, 0, "plus aucune violation");
    const row = db.getWorkOrder(wo.id);
    assert.equal(row?.conversation_id, null, "le work order survit, sans conversation");

    // Idempotent : un second passage ne touche plus rien.
    assert.equal(db.reconcileOrphanWorkOrderConversations(), 0);
  });

  it("empêche un jugement de citer une réponse d'un autre run", async () => {
    const store = await import("./classroom/store.ts");
    const runA = store.createRun({ name: "juge-A", config: TEST_CONFIG });
    const runB = store.createRun({ name: "juge-B", config: TEST_CONFIG });

    store.insertProblem({ id: "pb1", runId: runA.id, split: "train", source: "git", prompt: "{}" });
    store.insertProblem({ id: "pb1", runId: runB.id, split: "train", source: "git", prompt: "{}" });
    const repA = store.insertResponse({
      runId: runA.id, problemId: "pb1", teacher: "t1", content: "c",
      latencyMs: null, costUsd: null, error: null,
    });

    // Avant : la FK portait sur response_id SEUL, donc l'id de réponse du run A
    // satisfaisait la contrainte depuis le run B. Désormais refusé.
    assert.throws(
      () => store.insertJudgment({
        runId: runB.id, problemId: "pb1", responseId: repA.id,
        judge: "j1", score: 5, reasons: "", raw: {},
      }),
      /FOREIGN KEY|constraint/i,
      "un jugement du run B ne doit pas pouvoir citer une réponse du run A",
    );

    // Le cas légitime (même run) passe toujours.
    assert.doesNotThrow(() => store.insertJudgment({
      runId: runA.id, problemId: "pb1", responseId: repA.id,
      judge: "j1", score: 5, reasons: "", raw: {},
    }));
  });
});

describe("#11 — isolation sandbox des ordres de travail", () => {
  it("force la cage et ne réactive jamais l'hôte en production", async () => {
    const { resolveIsolation, isHostExecutorAllowed } = await import("./executor.ts");
    const prod = { NODE_ENV: "production" } as NodeJS.ProcessEnv;

    // Le défaut bascule en sandbox : sans ça, un work order sans champ
    // `isolation` restait refusé en production, sur un message renvoyant vers
    // un « runner sandbox » qui n'existait pas.
    assert.equal(resolveIsolation({}, prod), "sandbox");
    assert.equal(resolveIsolation({ isolation: "host" }, prod), "host");
    assert.equal(resolveIsolation({ isolation: "sandbox" }, prod), "sandbox");

    // Hors production, le comportement historique est conservé.
    assert.equal(resolveIsolation({}, { NODE_ENV: "test" } as NodeJS.ProcessEnv), "host");

    // La porte hôte, elle, reste fermée en production sans override.
    assert.equal(isHostExecutorAllowed(prod), false);
    assert.equal(
      isHostExecutorAllowed({ ...prod, BOBY_EXECUTOR_ALLOW_HOST_IN_PROD: "1" }),
      false,
    );
  });

  it("accepte le champ isolation dans le schéma de work order", async () => {
    const { validateWorkOrder } = await import("./workorder.ts");
    const base = {
      project_name: "p", project_path: "/tmp/p", goal: "g",
      executor: "claude-code", tasks: ["t"], constraints: [],
      files_to_create: [], files_to_modify: [], acceptance_criteria: ["a"],
      risk_level: "low", requires_human_approval: true,
    };
    assert.equal(validateWorkOrder({ ...base, isolation: "sandbox" }).ok, true);
    assert.equal(validateWorkOrder({ ...base, isolation: "host" }).ok, true);
    // Les work orders déjà en base n'ont pas le champ : ils restent valides.
    assert.equal(validateWorkOrder(base).ok, true);
    assert.equal(validateWorkOrder({ ...base, isolation: "n'importe quoi" }).ok, false);
  });

  it("refuse une décision sandbox sur un run qui n'en attend pas", async () => {
    const { decideSandboxRun } = await import("./executor.ts");
    const r = decideSandboxRun("run-inexistant", "apply");
    assert.equal(r.ok, false);
    assert.match(String(r.error), /introuvable/);
  });
});

describe("#5 — reprise de projet et références orphelines", () => {
  it("purge une référence morte au lieu de condamner le projet", async () => {
    const db = await import("./db.ts");
    const { resumeProject, purgeDanglingWorkflowRefs } = await import("./projects/lifecycle.ts");

    const projet = db.createProject("projet-orphelin", null, undefined, undefined, undefined);
    db.updateProject(projet.id, {
      status: "failed",
      last_workflow_id: "workflow-qui-nexiste-pas",
    });

    // Avant : 400 « workflow de référence introuvable », et la référence morte
    // restait en base → le projet n'était PLUS JAMAIS reprenable.
    const r = resumeProject(projet.id);
    assert.equal(r.ok, false);
    assert.match(String(r.error), /orpheline/);

    const apres = db.getProject(projet.id);
    assert.equal(apres?.last_workflow_id, null, "la référence morte doit être purgée");

    // Deuxième appel : le message doit changer de nature (plus rien à reprendre)
    // au lieu de répéter la même impasse.
    const r2 = resumeProject(projet.id);
    assert.equal(r2.ok, false);
    assert.match(String(r2.error), /aucun workflow à reprendre/);

    // Idempotent, et ne touche pas aux projets sains.
    assert.deepEqual(purgeDanglingWorkflowRefs(), []);
  });

  it("purge aussi les projets déjà en échec, que la réconciliation ignorait", async () => {
    const db = await import("./db.ts");
    const { purgeDanglingWorkflowRefs } = await import("./projects/lifecycle.ts");

    const projet = db.createProject("projet-failed", null, undefined, undefined, undefined);
    // `listActiveProjects` ne retient que building/review : ce projet-là n'était
    // jamais réconcilié, d'où une reprise cassée à vie.
    db.updateProject(projet.id, { status: "failed", last_workflow_id: "fantome-2" });

    const purged = purgeDanglingWorkflowRefs();

    assert.ok(purged.includes(projet.id), "un projet en échec doit être nettoyé lui aussi");
    assert.equal(db.getProject(projet.id)?.last_workflow_id, null);
  });
});
