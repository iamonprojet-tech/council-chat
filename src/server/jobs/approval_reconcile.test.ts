// Rattrapage des décisions d'approval : ce que le registre doit refermer.
//
// Le registre `approval_applications` rendait l'écart « décidée mais pas
// appliquée » visible. Rien ne le refermait :
//
//   * une ligne `intended`/`failed` n'avançait qu'au prochain clic humain — sur
//     un bouton que le handler venait de laisser en place, et qu'un opérateur
//     n'a aucune raison de recliquer s'il croit sa décision enregistrée ;
//   * une ligne `applying` laissée par un process mort n'était plus réclamable
//     du tout : le verrou restait fermé pour toujours ;
//   * la preuve « déjà appliqué » exigeait `currentState === target`, donc un
//     job qui avait AVANCÉ depuis n'était plus reconnu comme appliqué — et une
//     reprise aurait tenté de réécrire une transition déjà faite ;
//   * la prise de tentative n'était qu'un `attempts + 1` : deux processus
//     obtenaient tous les deux « leur » tentative.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-approval-reconcile-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.TELEGRAM_ALLOWED_CHAT_IDS = "999999";

const { db } = await import("../db.ts");
const { appendRunEvent, createJob, getJob, listJobEvents } = await import("./store.ts");
const { createApproval, decideApproval, getApproval } = await import("../telegram/approvals.ts");
const { planApprovalId, describeApprovalAction } = await import("./telegram-bridge.ts");
const {
  approvalReceiptKey,
  claimApplicationAttempt,
  getApplication,
  markApplicationApplied,
  recordApplicationIntent,
} = await import("./approval_application.ts");
const {
  applyApprovalDecision,
  reconcileApprovalApplicationsAtBoot,
} = await import("./approval_reconcile.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

function summarizeTestIntent(intent: unknown): string {
  const raw = typeof intent === "string" ? intent : JSON.stringify(intent);
  return raw.length > 500 ? `${raw.slice(0, 497)}...` : raw;
}

/** Job en `AWAITING_APPROVAL` avec son approval plan exacte, déjà décidée. */
function decidedPlanApproval(
  label: string,
  decision: "approve" | "reject" | "defer" = "approve",
  recordedSummary?: string,
): { jobId: string; approvalId: string } {
  const { job } = createJob({ reconcile: label });
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  const approval = createApproval({
    id: planApprovalId(job.id),
    kind: "boby.job.gate",
    ref_id: job.id,
    subject: `boby-job:${job.id}`,
    payload: { job_id: job.id, intent_summary: summarizeTestIntent(job.intent) },
  });
  const target = decision === "approve" ? "ROUTED" : decision === "reject" ? "CANCELLED" : "FROZEN";
  // Exactement ce que le handler écrit AVANT de consommer l'approval.
  recordApplicationIntent({
    approvalId: approval.id,
    decision,
    jobId: job.id,
    target,
    receiptKey: approvalReceiptKey(recordedSummary === undefined ? approval : {
      ...approval, payload: { ...approval.payload, intent_summary: recordedSummary },
    }),
  });
  assert.equal(decideApproval(approval.id, decision, { actor: "telegram:42" }), true);
  return { jobId: job.id, approvalId: approval.id };
}

function statesOf(jobId: string): string[] {
  return listJobEvents(jobId).map(function toState(event) { return event.toState; });
}

describe("crash entre l'event et son marquage", () => {
  it("le boot reconnaît l'application HISTORIQUE même si le job a avancé depuis", () => {
    const { jobId, approvalId } = decidedPlanApproval("historique");
    // Le process meurt APRÈS l'event `ROUTED`, avant `markApplicationApplied`.
    assert.equal(claimApplicationAttempt(approvalId), true);
    appendRunEvent(jobId, "ROUTED", {
      via: "telegram-approval",
      approval_id: approvalId,
      decision: "approve",
    });
    assert.equal(getApplication(approvalId)?.state, "applying");

    // …et le job PROGRESSE : il n'est plus dans l'état cible.
    appendRunEvent(jobId, "WORKTREE_READY", { base_sha: "a".repeat(40) });
    assert.equal(getJob(jobId)?.currentState, "WORKTREE_READY");
    const before = statesOf(jobId);

    const report = reconcileApprovalApplicationsAtBoot();
    assert.ok(report.alreadyApplied.includes(approvalId), "application historique non reconnue");
    assert.deepEqual(report.applied, [], "une transition a été réécrite à tort");
    assert.deepEqual(statesOf(jobId), before, "un event a été ajouté");
    assert.equal(getApplication(approvalId)?.state, "applied");
    assert.equal(getJob(jobId)?.currentState, "WORKTREE_READY");
  });

  it("crash AVANT la transition : le boot l'applique, exactement une fois", () => {
    const { jobId, approvalId } = decidedPlanApproval("avant");
    // Le process meurt après avoir pris la tentative, sans avoir rien écrit.
    assert.equal(claimApplicationAttempt(approvalId), true);
    assert.equal(getApplication(approvalId)?.state, "applying");
    const before = statesOf(jobId).length;

    const first = reconcileApprovalApplicationsAtBoot();
    assert.ok(first.applied.includes(approvalId));
    assert.equal(getJob(jobId)?.currentState, "ROUTED");
    assert.equal(statesOf(jobId).length, before + 1, "exactement une transition");
    assert.equal(getApplication(approvalId)?.state, "applied");

    // Un second boot ne rejoue rien : la ligne n'est plus examinée.
    const second = reconcileApprovalApplicationsAtBoot();
    assert.ok(!second.applied.includes(approvalId));
    assert.ok(!second.alreadyApplied.includes(approvalId));
    assert.equal(statesOf(jobId).length, before + 1);
  });

  it("crash APRÈS la transition, job resté dans l'état cible : rien n'est rejoué", () => {
    const { jobId, approvalId } = decidedPlanApproval("apres");
    assert.equal(claimApplicationAttempt(approvalId), true);
    appendRunEvent(jobId, "ROUTED", {
      via: "telegram-approval",
      approval_id: approvalId,
      decision: "approve",
    });
    const before = statesOf(jobId);

    const report = reconcileApprovalApplicationsAtBoot();
    assert.ok(report.alreadyApplied.includes(approvalId));
    assert.deepEqual(statesOf(jobId), before);
    assert.equal(getApplication(approvalId)?.state, "applied");
  });

  it("aucune ligne ne reste `applying` après un rattrapage", () => {
    decidedPlanApproval("residu-1");
    const { approvalId } = decidedPlanApproval("residu-2");
    assert.equal(claimApplicationAttempt(approvalId), true);
    reconcileApprovalApplicationsAtBoot();
    const stuck = db.prepare(
      "SELECT COUNT(*) AS n FROM approval_applications WHERE state = 'applying'",
    ).get() as { n: number };
    assert.equal(stuck.n, 0, "un verrou est resté fermé");
  });
});

describe("prise de tentative exclusive", () => {
  it("de deux claims concurrents, un seul gagne", () => {
    const { approvalId } = decidedPlanApproval("concurrence");
    const first = claimApplicationAttempt(approvalId);
    const second = claimApplicationAttempt(approvalId);
    assert.equal(first, true, "le premier doit obtenir la tentative");
    assert.equal(second, false, "le second ne doit PAS obtenir la même tentative");
    assert.equal(getApplication(approvalId)?.state, "applying");
    assert.equal(getApplication(approvalId)?.attempts, 1, "tentative comptée deux fois");
  });

  it("une tentative en cours n'est PAS réclamable par un clic, seulement au boot", () => {
    const { approvalId } = decidedPlanApproval("verrou");
    assert.equal(claimApplicationAttempt(approvalId), true);
    // Un clic pendant qu'une application tourne : refusé, et il le DIT.
    const clicked = applyApprovalDecision(approvalId);
    assert.equal(clicked.ok, false);
    assert.equal(clicked.code, "claim_busy");
    // Le boot, lui, sait que le détenteur est mort — sinon il ne démarrerait pas.
    assert.equal(claimApplicationAttempt(approvalId, { includeStale: true }), true);
  });

  it("une décision appliquée n'est plus jamais réclamable", () => {
    const { approvalId } = decidedPlanApproval("clos");
    markApplicationApplied(approvalId);
    assert.equal(claimApplicationAttempt(approvalId), false);
    assert.equal(claimApplicationAttempt(approvalId, { includeStale: true }), false);
    const outcome = applyApprovalDecision(approvalId);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.alreadyApplied, true);
  });
});

describe("une décision inapplicable ne reste jamais silencieuse", () => {
  it("est marquée `failed` avec son motif, et redite à chaque boot", () => {
    const { jobId, approvalId } = decidedPlanApproval("inapplicable");
    // Le job part ailleurs par une autre voie : `approve` devient illégal.
    appendRunEvent(jobId, "CANCELLED", { via: "autre-voie" });
    const before = statesOf(jobId);

    const first = reconcileApprovalApplicationsAtBoot();
    const refusal = first.refused.find(function isOurs(entry) {
      return entry.approvalId === approvalId;
    });
    assert.ok(refusal, "le refus doit être rapporté");
    assert.notEqual(refusal.reason, "");
    assert.equal(getApplication(approvalId)?.state, "failed");
    assert.deepEqual(statesOf(jobId), before);

    // Redite au boot suivant : elle ne disparaît pas du radar.
    const second = reconcileApprovalApplicationsAtBoot();
    assert.ok(second.refused.some(function isOurs(entry) {
      return entry.approvalId === approvalId;
    }));
  });

  it("une approval expirée entre-temps est refusée, pas appliquée en douce", () => {
    const { jobId, approvalId } = decidedPlanApproval("expiree");
    db.prepare("UPDATE approvals SET status = 'expired' WHERE id = ?").run(approvalId);
    const before = statesOf(jobId);
    reconcileApprovalApplicationsAtBoot();
    assert.deepEqual(statesOf(jobId), before);
    assert.equal(getApplication(approvalId)?.state, "failed");
    assert.equal(getApproval(approvalId)?.status, "expired");
  });
});


describe("reprise sur l’empreinte du reçu conservé au clic", () => {
  it("une ancienne fiche de report reste en attente si son reçu diffère de la version courante", () => {
    const { approvalId, jobId } = decidedPlanApproval("carnet-bleu", "defer", "carnet-jaune");
    const before = statesOf(jobId);
    const recovery = applyApprovalDecision(approvalId, { includeStale: true });
    assert.equal(recovery.code, "refused");
    assert.equal(getApplication(approvalId)?.state, "failed");
    assert.deepEqual(statesOf(jobId), before);
    assert.equal(describeApprovalAction(getApproval(approvalId)!, "defer").ok, false);
  });

  it("un report cohérent garde le même reçu au clic, à la reprise et au second passage", () => {
    const { approvalId, jobId } = decidedPlanApproval("carnet-vert", "defer");
    assert.equal(getApplication(approvalId)?.receiptKey, approvalReceiptKey(getApproval(approvalId)!));
    assert.equal(describeApprovalAction(getApproval(approvalId)!, "defer").ok, true);
    assert.equal(applyApprovalDecision(approvalId, { includeStale: true }).code, "applied");
    assert.equal(applyApprovalDecision(approvalId).code, "already_applied");
    assert.equal(statesOf(jobId).filter(state => state === "FROZEN").length, 1);
  });
});
