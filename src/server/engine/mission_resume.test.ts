// Anti-régression BOBY-AUDIT-0003 / MISSION_RESUME_V1 — reprise des missions.
//
// Défaut d'origine, reproduit par l'audit externe : une mission en
// `awaiting_plan_approval` survivait à l'arrêt propre mais passait à
// `interrupted` au redémarrage (`reconcileEngineRunsAtBoot`), sans reprise ni
// événement d'audit dédié. La décision humaine en attente était détruite à
// chaque redémarrage.
//
// Défaut adjacent, mis au jour ici : même sans redémarrage, le TTL de 15
// minutes hérité des confirmations d'outils faisait terminaliser la mission en
// `error` (« plan expired ») dès qu'on tentait de l'approuver trop tard.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRATCH = mkdtempSync(join(tmpdir(), "boby-mission-resume-"));
process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? join(SCRATCH, "t.sqlite");
process.env.BOBY_DATA_ROOT = process.env.BOBY_DATA_ROOT ?? SCRATCH;
process.env.BOBY_AUDIT_JSONL_PATH = process.env.BOBY_AUDIT_JSONL_PATH ?? join(SCRATCH, "audit.jsonl");
process.env.BOBY_GATEWAY_KEY =
  process.env.BOBY_GATEWAY_KEY ?? "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const { createConversation, db, insertAuditEvent } = await import("../db.ts");
const store = await import("./store.ts");
const {
  createPlanConfirm,
  decidePlan,
  isPlanConfirmReissueAvailable,
  reissueExpiredPlanConfirm,
  resumeAwaitingPlanApprovalsAtBoot,
} = await import("./plan_approval.ts");
const { getPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");

let n = 0;
function mkRun(goal = "livrer la fonctionnalité X") {
  n++;
  const conversation = createConversation(`conv-resume-${n}`, "projet", null);
  return store.createEngineRun({ conversation_id: conversation.id, goal });
}

/** Simule le franchissement du TTL sans attendre 15 minutes. */
function expireConfirm(confirmId: string): void {
  db.prepare("UPDATE tools_pending_confirm SET expires_at=? WHERE id=?")
    .run(new Date(Date.now() - 60_000).toISOString(), confirmId);
}

function auditKinds(runId: string): string[] {
  return (
    db
      .prepare(
        "SELECT kind FROM audit_events WHERE json_extract(payload_json,'$.run_id')=? ORDER BY id ASC",
      )
      .all(runId) as { kind: string }[]
  ).map((r) => r.kind);
}

test("un redémarrage ne détruit plus une mission en attente d'approbation", () => {
  const run = mkRun();
  const confirmId = createPlanConfirm(run, "PLAN: étape 1, étape 2", run.goal, "bibi");
  assert.equal(store.getEngineRun(run.id)!.status, "awaiting_plan_approval");

  // Redémarrage.
  const bilan = store.reconcileEngineRunsAtBootDetailed();

  const apres = store.getEngineRun(run.id)!;
  assert.equal(apres.status, "awaiting_plan_approval", "le statut doit survivre au redémarrage");
  assert.equal(apres.confirm_id, confirmId, "l'approbation reste liée au bon sujet");
  assert.equal(apres.finished_at, null, "la mission n'est pas terminée");
  assert.ok(bilan.awaitingPreserved >= 1);
  assert.ok(
    auditKinds(run.id).includes("engine.awaiting_approval_preserved"),
    "la préservation doit être journalisée",
  );

  // Et elle reste approuvable.
  const res = decidePlan(store.getEngineRun(run.id)!, "bibi", "approved");
  assert.equal(res.ok, true, res.error);
  assert.equal(res.approvedPlan, "PLAN: étape 1, étape 2");
});

test("un run réellement orphelin est interrompu ET journalisé explicitement", () => {
  const run = mkRun();
  store.updateEngineRun(run.id, { status: "executing", phase: "execute" });

  store.reconcileEngineRunsAtBootDetailed();

  const apres = store.getEngineRun(run.id)!;
  assert.equal(apres.status, "aborted");
  const kinds = auditKinds(run.id);
  assert.ok(
    kinds.includes("engine.interrupted_at_boot"),
    `aucun événement d'audit dédié à l'interruption : ${kinds.join(", ")}`,
  );
  const evt = db
    .prepare(
      "SELECT payload_json FROM audit_events WHERE kind='engine.interrupted_at_boot' AND json_extract(payload_json,'$.run_id')=?",
    )
    .get(run.id) as { payload_json: string };
  const payload = JSON.parse(evt.payload_json) as Record<string, unknown>;
  assert.equal(payload.previous_status, "executing");
  assert.equal(payload.phase, "execute");
  assert.equal(
    payload.effect_outcome,
    "none_traced_in_flight",
    "aucun effet tracé en cours : rien à vérifier (cas « effet parti » : effect_log.test.ts)",
  );
});

test("une étape terminée n'est pas rejouée ni rouverte au redémarrage", () => {
  const run = mkRun();
  store.updateEngineRun(run.id, { status: "done", phase: "deliver" });
  store.reconcileEngineRunsAtBootDetailed();
  const apres = store.getEngineRun(run.id)!;
  assert.equal(apres.status, "done", "un run terminé reste terminal");
  assert.ok(!auditKinds(run.id).includes("engine.interrupted_at_boot"));
});

test("une demande d'approbation expirée est réémise à l'identique, jamais approuvée d'office", () => {
  const run = mkRun("migrer la facturation");
  const premier = createPlanConfirm(run, "PLAN: A puis B", run.goal, "bibi");
  expireConfirm(premier);

  assert.equal(
    isPlanConfirmReissueAvailable(store.getEngineRun(run.id)!, "bibi"),
    true,
    "la reprise doit être signalée à l'interface",
  );

  const reprise = reissueExpiredPlanConfirm(run.id, "bibi");
  assert.equal(reprise.ok, true, reprise.error);
  assert.equal(reprise.reissued, true);
  assert.notEqual(reprise.confirmId, premier, "une nouvelle demande doit être créée");

  const apres = store.getEngineRun(run.id)!;
  assert.equal(apres.status, "awaiting_plan_approval", "toujours en attente, pas approuvé d'office");
  assert.equal(apres.confirm_id, reprise.confirmId);
  const nouveau = getPendingConfirm(reprise.confirmId!)!;
  assert.equal(nouveau.status, "pending", "la nouvelle demande doit être décidable");

  // Le plan réémis est EXACTEMENT le plan signé d'origine.
  const decision = decidePlan(store.getEngineRun(run.id)!, "bibi", "approved");
  assert.equal(decision.ok, true, decision.error);
  assert.equal(decision.approvedPlan, "PLAN: A puis B");
  assert.ok(auditKinds(run.id).includes("engine.plan.confirm_reissued"));
});

test("la reprise au démarrage rend décidables toutes les missions en attente", () => {
  const a = mkRun("mission A");
  const ca = createPlanConfirm(a, "PLAN A", a.goal, "bibi");
  expireConfirm(ca);
  const b = mkRun("mission B");
  createPlanConfirm(b, "PLAN B", b.goal, "bibi"); // encore valide

  const bilan = resumeAwaitingPlanApprovalsAtBoot();
  assert.ok(bilan.scanned >= 2);
  assert.ok(bilan.reissued >= 1);
  assert.equal(bilan.failed, 0);

  for (const run of [a, b]) {
    const courant = store.getEngineRun(run.id)!;
    assert.equal(courant.status, "awaiting_plan_approval");
    const pending = getPendingConfirm(courant.confirm_id!)!;
    assert.equal(pending.status, "pending", `mission ${run.goal} non décidable après reprise`);
  }
});

test("une décision humaine déjà prise n'est jamais réémise", () => {
  const run = mkRun("mission décidée");
  createPlanConfirm(run, "PLAN décidé", run.goal, "bibi");
  const decision = decidePlan(store.getEngineRun(run.id)!, "bibi", "denied");
  assert.equal(decision.ok, true, decision.error);

  const reprise = reissueExpiredPlanConfirm(run.id, "bibi");
  assert.equal(reprise.ok, false, "un refus humain ne doit pas pouvoir être effacé par une réémission");
  assert.equal(reprise.reissued, false);
});

for (const expiration of ["past", "future"] as const) {
  test(`le boot réémet une confirmation déjà persistée expired (${expiration})`, () => {
    const run = mkRun(`expiration persistée ${expiration}`);
    const plan = `PLAN conservé ${expiration}`;
    const previous = createPlanConfirm(run, plan, run.goal, "bibi");
    // Le statut expiré reste rattrapable, même après un recul de l'horloge.
    db.prepare("UPDATE tools_pending_confirm SET status=?, expires_at=? WHERE id=?")
      .run("expired", new Date(Date.now() + (expiration === "past" ? -60_000 : 60_000)).toISOString(), previous);

    const bilan = resumeAwaitingPlanApprovalsAtBoot();
    const resumed = store.getEngineRun(run.id)!;
    assert.notEqual(resumed.confirm_id, previous);
    assert.equal(resumed.status, "awaiting_plan_approval");
    assert.ok(bilan.reissued >= 1);
    assert.equal(getPendingConfirm(resumed.confirm_id!)!.status, "pending");
    assert.ok(auditKinds(run.id).includes("engine.plan.confirm_reissued"));
    const decision = decidePlan(resumed, "bibi", "approved");
    assert.equal(decision.ok, true, decision.error);
    assert.equal(decision.approvedPlan, plan);
  });
}

test("le coût déjà engagé survit au redémarrage", () => {
  const jour = new Date().toISOString().slice(0, 10);
  db.prepare(
    "INSERT INTO mcp_cost_counters (project_id, day_key, usd) VALUES (?,?,?) " +
      "ON CONFLICT(project_id, day_key) DO UPDATE SET usd=excluded.usd",
  ).run("projet-cout", jour, 1.25);

  store.reconcileEngineRunsAtBootDetailed();
  resumeAwaitingPlanApprovalsAtBoot();

  const row = db
    .prepare("SELECT usd FROM mcp_cost_counters WHERE project_id=? AND day_key=?")
    .get("projet-cout", jour) as { usd: number };
  assert.equal(row.usd, 1.25, "un redémarrage ne doit pas remettre le coût engagé à zéro");
});

test("une mission en attente SANS confirmation est nommée irrécupérable, pas laissée muette", () => {
  // Revue indépendante, MEDIUM `orphaned-awaiting-run-preserved`.
  // Le correctif 0003 préserve les runs `awaiting_plan_approval` au démarrage —
  // c'est voulu, ils ne doivent plus être détruits. Mais si la confirmation a
  // disparu, `isPlanConfirmReissueAvailable()` rend `false` : l'interface
  // n'offre ni approbation ni réémission. La mission reste alors en attente POUR
  // TOUJOURS, et rien ne le disait. On ne la répare pas au boot (réémettre ou
  // terminaliser est une décision de produit) — on cesse de la taire.
  const run = mkRun();
  const confirmId = createPlanConfirm(run, "PLAN: étape unique", run.goal, "bibi");
  assert.equal(store.getEngineRun(run.id)!.status, "awaiting_plan_approval");

  // La confirmation disparaît de la base : le run pointe désormais dans le vide.
  db.prepare("DELETE FROM tools_pending_confirm WHERE id=?").run(confirmId);
  assert.equal(store.getEngineRun(run.id)!.confirm_id, confirmId);

  store.reconcileEngineRunsAtBootDetailed();

  const kinds = auditKinds(run.id);
  assert.ok(
    kinds.includes("engine.awaiting_approval_preserved"),
    "la mission doit toujours être préservée, pas détruite",
  );
  assert.ok(
    kinds.includes("engine.awaiting_approval_unrecoverable"),
    "son caractère irrécupérable doit être DÉCLARÉ, pas silencieux",
  );
  assert.equal(
    store.getEngineRun(run.id)!.status,
    "awaiting_plan_approval",
    "nommer l'état ne doit rien détruire",
  );

  // Contre-épreuve : une mission dont la confirmation existe encore ne doit PAS
  // être signalée comme irrécupérable.
  const sain = mkRun();
  createPlanConfirm(sain, "PLAN: sain", sain.goal, "bibi");
  store.reconcileEngineRunsAtBootDetailed();
  assert.ok(
    !auditKinds(sain.id).includes("engine.awaiting_approval_unrecoverable"),
    "aucun faux positif sur une mission décidable",
  );
});

test("réémettre une confirmation encore vivante ne remplace pas la décision affichée", () => {
  const run = mkRun();
  const id = createPlanConfirm(run, "PLAN vivant", run.goal, "bibi");
  assert.deepEqual(reissueExpiredPlanConfirm(run.id, "bibi"), { ok: true, reissued: false, confirmId: id });
  assert.equal(store.getEngineRun(run.id)!.confirm_id, id);
  assert.equal(auditKinds(run.id).includes("engine.plan.confirm_reissued"), false);
});

test("une confirmation absente ou appartenant à un autre utilisateur ne peut être réémise", () => {
  for (const variant of ["missing", "owner"] as const) {
    const run = mkRun();
    const id = createPlanConfirm(run, "PLAN protégé", run.goal, "bibi");
    expireConfirm(id);
    if (variant === "missing") db.prepare("DELETE FROM tools_pending_confirm WHERE id=?").run(id);
    assert.equal(isPlanConfirmReissueAvailable(store.getEngineRun(run.id)!, variant === "owner" ? "autre-utilisateur" : "bibi"), false);
    const result = reissueExpiredPlanConfirm(run.id, variant === "owner" ? "autre-utilisateur" : "bibi");
    assert.equal(result.ok, false);
    assert.equal(result.reissued, false);
    assert.equal(result.error, variant === "missing" ? "confirmation introuvable" : "confirmation de plan incompatible");
    assert.equal(store.getEngineRun(run.id)!.confirm_id, id);
    assert.equal(auditKinds(run.id).includes("engine.plan.confirm_reissued"), false);
  }
});

test("une décision durable prévaut même si le run conserve un état d'attente ancien", () => {
  for (const status of ["approved", "denied", "used"]) {
    const run = mkRun();
    const id = createPlanConfirm(run, "PLAN déjà décidé", run.goal, "bibi");
    db.prepare("UPDATE tools_pending_confirm SET status=? WHERE id=?").run(status, id);
    const result = reissueExpiredPlanConfirm(run.id, "bibi");
    assert.deepEqual(result, { ok: false, reissued: false, error: `confirmation ${status}` });
    assert.equal(store.getEngineRun(run.id)!.confirm_id, id);
    assert.equal(getPendingConfirm(id)!.status, status);
  }
});

test("la réémission refuse les arguments illisibles, la signature altérée et une cible déplacée", () => {
  for (const variant of ["json", "signature", "binding"] as const) {
    const run = mkRun();
    const id = createPlanConfirm(run, "PLAN immuable", run.goal, "bibi");
    expireConfirm(id);
    if (variant === "json") {
      db.prepare("UPDATE tools_pending_confirm SET args_json=? WHERE id=?").run("{invalid", id);
    } else if (variant === "signature") {
      db.prepare("UPDATE tools_pending_confirm SET args_json=json_set(args_json,'$.sig',?) WHERE id=?").run("invalid", id);
    } else {
      db.prepare("UPDATE engine_runs SET goal=? WHERE id=?").run("objectif modifié", run.id);
    }
    const result = reissueExpiredPlanConfirm(run.id, "bibi");
    assert.equal(result.ok, false);
    assert.equal(result.reissued, false);
    // Le lecteur de confirmation normalise une enveloppe JSON corrompue en
    // arguments vides sans signature ; la réémission doit donc refuser le HMAC.
    assert.match(result.error ?? "", variant === "binding"
      ? /ne correspond pas à l'objectif/ : /signature HMAC invalide/);
    assert.equal(store.getEngineRun(run.id)!.confirm_id, id);
    assert.equal(auditKinds(run.id).includes("engine.plan.confirm_reissued"), false);
  }
});

test("l'expiration exige une nouvelle approbation sans terminaliser le run", () => {
  const run = mkRun();
  const id = createPlanConfirm(run, "PLAN expiré", run.goal, "bibi");
  expireConfirm(id);
  const result = decidePlan(store.getEngineRun(run.id)!, "bibi", "approved");
  assert.equal(result.ok, false);
  assert.equal(result.expiredReissuable, true);
  assert.equal(store.getEngineRun(run.id)!.status, "awaiting_plan_approval");
  assert.equal(store.getEngineRun(run.id)!.confirm_id, id);
});

test("un échec SQLite pendant la réémission ne laisse ni nouveau plan ni audit de succès", () => {
  const run = mkRun();
  const id = createPlanConfirm(run, "PLAN transactionnel", run.goal, "bibi");
  expireConfirm(id);
  db.exec("CREATE TEMP TRIGGER reject_plan_reissue BEFORE INSERT ON tools_pending_confirm BEGIN SELECT RAISE(ABORT, 'fixture reissue failure'); END");
  try {
    const result = reissueExpiredPlanConfirm(run.id, "bibi");
    assert.equal(result.ok, false);
    assert.equal(result.reissued, false);
    assert.match(result.error ?? "", /fixture reissue failure/);
    assert.equal(store.getEngineRun(run.id)!.confirm_id, id);
    assert.equal(auditKinds(run.id).includes("engine.plan.confirm_reissued"), false);
  } finally {
    db.exec("DROP TRIGGER reject_plan_reissue");
  }
  assert.equal(reissueExpiredPlanConfirm(run.id, "bibi").ok, true, "la transaction doit avoir libéré son verrou");
});

test("au boot, une confirmation corrompue est signalée sans bloquer la reprise des autres", () => {
  const bad = mkRun();
  const badId = createPlanConfirm(bad, "PLAN invalide", bad.goal, "bibi");
  expireConfirm(badId);
  db.prepare("UPDATE tools_pending_confirm SET args_json=? WHERE id=?").run("{invalid", badId);
  const good = mkRun();
  const goodId = createPlanConfirm(good, "PLAN valide", good.goal, "bibi");
  expireConfirm(goodId);
  const result = resumeAwaitingPlanApprovalsAtBoot();
  assert.ok(result.failed >= 1);
  assert.ok(result.reissued >= 1);
  assert.equal(store.getEngineRun(bad.id)!.confirm_id, badId);
  assert.ok(auditKinds(bad.id).includes("engine.plan.confirm_reissue_failed"));
  assert.notEqual(store.getEngineRun(good.id)!.confirm_id, goodId);
  assert.ok(auditKinds(good.id).includes("engine.plan.confirm_reissued"));
});

test("réémettre un plan de récupération conserve sa source et attend une nouvelle décision", () => {
  const source = mkRun("mission interrompue à reprendre");
  const replacement = mkRun("reprise sur un nouveau projet");
  const id = createPlanConfirm(replacement, "PLAN: reprendre le contenu autorisé", replacement.goal, "bibi", source);
  insertAuditEvent("engine.plan.recovered_new_project", "bibi", {
    source_run_id: source.id, replacement_run_id: replacement.id,
  });
  expireConfirm(id);
  const result = reissueExpiredPlanConfirm(replacement.id, "bibi");
  assert.equal(result.ok, true, result.error);
  assert.equal(result.reissued, true);
  assert.notEqual(result.confirmId, id);
  const pending = getPendingConfirm(result.confirmId!)!;
  assert.equal(pending.status, "pending");
  assert.equal(store.getEngineRun(replacement.id)!.status, "awaiting_plan_approval");
  const args = JSON.parse(pending.args_json);
  assert.deepEqual(args.recovery_source, { run_id: source.id, access_mode: source.access_mode });
  const decision = decidePlan(store.getEngineRun(replacement.id)!, "bibi", "approved");
  assert.equal(decision.ok, true, decision.error);
  assert.equal(decision.approvedPlan, "PLAN: reprendre le contenu autorisé");
});

test("une attente dépourvue de confirm_id reste visible avec une cause explicite", () => {
  const run = mkRun();
  store.updateEngineRun(run.id, { status: "awaiting_plan_approval", confirm_id: null });
  store.reconcileEngineRunsAtBootDetailed();
  const row = db.prepare("SELECT payload_json FROM audit_events WHERE kind=? AND json_extract(payload_json,'$.run_id')=? ORDER BY id DESC LIMIT 1")
    .get("engine.awaiting_approval_unrecoverable", run.id) as { payload_json: string };
  assert.equal(JSON.parse(row.payload_json).reason, "aucune confirmation rattachée au run");
  assert.equal(store.getEngineRun(run.id)!.status, "awaiting_plan_approval");
});
