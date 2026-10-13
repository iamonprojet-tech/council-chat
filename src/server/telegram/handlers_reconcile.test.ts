// Clic sur une approval décidée : rattrapage, et retrait durable du clavier.
//
// LE TROU D'ORIGINE
// -----------------
// Le clic faisait deux écritures dans deux transactions distinctes :
// `decideApproval` (qui filtre sur `status='pending'`) puis la transition du
// job. Entre les deux, rien. Si la transition échouait — ou si le process
// mourait — l'approval était **brûlée** : le clic suivant tombait sur « Déjà
// décidée », et plus aucun chemin ne pouvait produire l'effet demandé.
//
// LE SECOND TROU, CORRIGÉ ICI
// ---------------------------
// Le retrait du clavier inline est un appel RÉSEAU : il échoue. Il était fait
// une fois, sans état, et son échec n'était pas rattrapé — laissant un clavier
// vivant sur une approval consommée, donc un bouton qui invite un clic qui ne
// peut plus rien produire. Le retrait est désormais un fait DURABLE
// (`keyboard_cleared`), retenté au clic suivant et à chaque démarrage.

import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { FrozenPatchReceipt } from "../jobs/deploy.ts";
import type { TelegramUpdate } from "./types.ts";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-reconcile-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.TELEGRAM_ALLOWED_CHAT_IDS = "860684596";
process.env.TELEGRAM_ALLOWED_USER_IDS = "860684596";

const { db } = await import("../db.ts");
const { attachTelegramMessage, createApproval, decideApproval, getApproval } =
  await import("./approvals.ts");
const { handleUpdate } = await import("./handlers.ts");
const { deployApprovalId } = await import("../jobs/deploy.ts");
const { appendRunEvent, createJob, getJob, listJobEvents } = await import("../jobs/store.ts");
const { QUARANTINE_VIA } = await import("../jobs/quarantine.ts");
const { approvalReceiptKey, getApplication, recordApplicationIntent } =
  await import("../jobs/approval_application.ts");
const { clearPendingApprovalKeyboards } = await import("../jobs/approval_reconcile.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

const CHAT_ID = 860684596;
const USER_ID = 860684596;
const MESSAGE_ID = 40;

interface Recorded {
  edits: number;
  markupEdits: number;
  answers: Array<{ text: string; alert: boolean }>;
  /** Nombre d'éditions qui doivent encore échouer (panne transitoire). */
  failEdits: number;
  /** Message d'erreur renvoyé par l'édition en échec. */
  editError: string;
}

let recorded: Recorded;

function makeClient() {
  return {
    async sendMessage(): Promise<{ message_id: number; chat: { id: number } }> {
      return { message_id: MESSAGE_ID, chat: { id: CHAT_ID } };
    },
    async editMessageText(): Promise<unknown> {
      if (recorded.failEdits > 0) { recorded.failEdits -= 1; throw new Error(recorded.editError); }
      recorded.edits += 1;
      return {};
    },
    async editMessageReplyMarkup(): Promise<unknown> {
      if (recorded.failEdits > 0) { recorded.failEdits -= 1; throw new Error(recorded.editError); }
      recorded.markupEdits += 1;
      return {};
    },
    async answerCallbackQuery(params: { text?: string; show_alert?: boolean }): Promise<unknown> {
      recorded.answers.push({ text: params.text ?? "", alert: params.show_alert === true });
      return {};
    },
  } as unknown as Parameters<typeof handleUpdate>[1];
}

function reset(): void {
  recorded = { edits: 0, markupEdits: 0, answers: [], failEdits: 0, editError: "Bad Gateway" };
}

beforeEach(reset);

function callbackUpdate(approvalId: string, decision: string): TelegramUpdate {
  return {
    update_id: 1,
    callback_query: {
      id: "cb1",
      from: { id: USER_ID, is_bot: false, first_name: "Bibi", username: "bibi" },
      message: { message_id: MESSAGE_ID, date: 0, chat: { id: CHAT_ID, type: "private" } },
      data: `approval:${approvalId}:${decision}`,
    },
  } as unknown as TelegramUpdate;
}

function receiptFor(jobId: string): FrozenPatchReceipt {
  return {
    baseSha: "a".repeat(40),
    commitSha: "b".repeat(40),
    treeSha: "c".repeat(40),
    diffSha256: createHash("sha256").update(jobId, "utf8").digest("hex"),
    diffBytes: 601,
  };
}

function jobAwaitingDeploy(label: string): { jobId: string; approvalId: string } {
  const { job } = createJob({ reconcile: label });
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "ROUTED");
  const receipt = receiptFor(job.id);
  appendRunEvent(job.id, "WORKTREE_READY", { base_sha: receipt.baseSha });
  appendRunEvent(job.id, "RUNNING");
  appendRunEvent(job.id, "PATCH_READY");
  appendRunEvent(job.id, "AWAITING_DEPLOY_APPROVAL", {
    receipt_version: 2,
    base_sha: receipt.baseSha,
    commit_sha: receipt.commitSha,
    tree_sha: receipt.treeSha,
    diff_sha256: receipt.diffSha256,
    diff_bytes: receipt.diffBytes,
    branch: `feat/job-${job.id}`,
    agent_summary: "",
  });
  const approval = createApproval({
    id: deployApprovalId(job.id, receipt),
    kind: "boby.deploy.gate",
    ref_id: job.id,
    subject: `boby-deploy:${job.id}`,
    payload: {
      job_id: job.id,
      intent_summary: JSON.stringify(job.intent),
      diff_bytes: receipt.diffBytes,
      diff_complete: true,
      diff_sha256: receipt.diffSha256,
      commit_sha: receipt.commitSha,
      base_sha: receipt.baseSha,
      tree_sha: receipt.treeSha,
      receipt_version: 2,
      branch: `feat/job-${job.id}`,
      agent_summary_bytes: 0,
    },
  });
  // Mapping du message inline : c'est lui que le rattrapage au boot utilise.
  attachTelegramMessage(approval.id, CHAT_ID, MESSAGE_ID);
  return { jobId: job.id, approvalId: approval.id };
}

/**
 * Reproduit EXACTEMENT la fenêtre de crash du handler : l'intention durable est
 * écrite, l'approval est consommée… et le process meurt avant d'appliquer.
 */
function decidedButNotApplied(label: string, decision: "approve" | "reject" = "approve") {
  const job = jobAwaitingDeploy(label);
  const approval = getApproval(job.approvalId)!;
  recordApplicationIntent({
    approvalId: job.approvalId,
    decision,
    jobId: job.jobId,
    target: decision === "approve" ? "FROZEN" : "CANCELLED",
    receiptKey: approvalReceiptKey(approval),
  });
  assert.equal(decideApproval(job.approvalId, decision, { actor: "telegram:42" }), true);
  return job;
}

describe("retrait durable du clavier", () => {
  it("une édition qui échoue n'annule pas l'application, et n'est pas passée sous silence", async () => {
    const { jobId, approvalId } = jobAwaitingDeploy("edit-ko");
    recorded.failEdits = 1;

    await handleUpdate(callbackUpdate(approvalId, "approve"), makeClient());

    // L'application a bien eu lieu…
    assert.equal(getJob(jobId)?.currentState, "FROZEN");
    assert.equal(getApplication(approvalId)?.state, "applied");
    // …mais le clavier est encore vivant, et c'est DIT.
    assert.equal(recorded.edits, 0);
    assert.equal(getApplication(approvalId)?.keyboardCleared, false);
    assert.match(recorded.answers[0]!.text, /appliqué/);
    assert.match(recorded.answers[0]!.text, /clavier non retiré/);
    assert.equal(recorded.answers[0]!.alert, true);
  });

  it("le clic suivant retire le clavier et annonce « déjà appliquée »", async () => {
    const { jobId, approvalId } = jobAwaitingDeploy("edit-retry");
    recorded.failEdits = 1;
    await handleUpdate(callbackUpdate(approvalId, "approve"), makeClient());
    assert.equal(getApplication(approvalId)?.keyboardCleared, false);
    const eventsAfterApply = listJobEvents(jobId).length;

    reset();
    await handleUpdate(callbackUpdate(approvalId, "approve"), makeClient());
    assert.equal(recorded.markupEdits, 1, "le clavier n'a pas été retiré");
    assert.equal(getApplication(approvalId)?.keyboardCleared, true);
    assert.match(recorded.answers[0]!.text, /Déjà appliquée/);
    // Rien n'a été rejoué : « exactement une fois ».
    assert.equal(listJobEvents(jobId).length, eventsAfterApply);
    assert.equal(getApplication(approvalId)?.attempts, 1);
  });

  it("le rattrapage au démarrage retire un clavier resté vivant", async () => {
    const { approvalId } = jobAwaitingDeploy("edit-boot");
    recorded.failEdits = 1;
    await handleUpdate(callbackUpdate(approvalId, "approve"), makeClient());
    assert.equal(getApplication(approvalId)?.keyboardCleared, false);

    reset();
    const report = await clearPendingApprovalKeyboards({ client: makeClient() as never });
    // La passe balaie TOUTES les lignes concernées, pas seulement la nôtre :
    // c'est le comportement voulu — on vérifie donc l'inclusion, pas un compte.
    assert.ok(report.cleared.includes(approvalId), "clavier non rattrapé au boot");
    assert.deepEqual(report.pending, []);
    assert.ok(recorded.markupEdits >= 1);
    assert.equal(getApplication(approvalId)?.keyboardCleared, true);

    // Un second démarrage n'a plus rien à faire.
    reset();
    const again = await clearPendingApprovalKeyboards({ client: makeClient() as never });
    assert.ok(!again.cleared.includes(approvalId));
    assert.equal(recorded.markupEdits, 0);
  });

  it("un message disparu compte comme un clavier retiré, pas comme un échec sans fin", async () => {
    const { approvalId } = jobAwaitingDeploy("edit-gone");
    recorded.failEdits = 1;
    recorded.editError = "Bad Request: message to edit not found";
    await handleUpdate(callbackUpdate(approvalId, "approve"), makeClient());
    assert.equal(getApplication(approvalId)?.keyboardCleared, true);
    assert.match(recorded.answers[0]!.text, /approve enregistré/);
  });
});

describe("décision persistée mais application manquante", () => {
  it("l'intention est durable AVANT la consommation, et l'effet manque", () => {
    const { jobId, approvalId } = decidedButNotApplied("window");
    assert.equal(getApproval(approvalId)?.status, "approved");
    assert.equal(getJob(jobId)?.currentState, "AWAITING_DEPLOY_APPROVAL");
    const application = getApplication(approvalId);
    assert.ok(application, "aucun état de réconciliation : l'écart serait invisible");
    assert.equal(application.state, "intended");
    assert.equal(application.attempts, 0);
  });

  it("un clic RATTRAPE la décision, retire le clavier, et le suivant ne rejoue rien", async () => {
    const { jobId, approvalId } = decidedButNotApplied("retry");
    const eventsBefore = listJobEvents(jobId).length;

    await handleUpdate(callbackUpdate(approvalId, "approve"), makeClient());
    assert.match(recorded.answers[0]!.text, /rattrapée et appliquée/);
    assert.equal(getJob(jobId)?.currentState, "FROZEN");
    assert.equal(getApplication(approvalId)?.state, "applied");
    assert.equal(getApplication(approvalId)?.attempts, 1);
    assert.equal(getApplication(approvalId)?.keyboardCleared, true);
    const eventsAfter = listJobEvents(jobId).length;
    assert.equal(eventsAfter, eventsBefore + 1, "exactement une transition écrite");

    reset();
    await handleUpdate(callbackUpdate(approvalId, "approve"), makeClient());
    assert.match(recorded.answers[0]!.text, /Déjà appliquée/);
    assert.equal(listJobEvents(jobId).length, eventsAfter, "effet rejoué");
    assert.equal(getApplication(approvalId)?.attempts, 1, "tentative comptée à tort");
  });

  it("une reprise impossible le DIT, et n'annonce jamais un succès", async () => {
    const { jobId, approvalId } = decidedButNotApplied("still-failing");
    appendRunEvent(jobId, "CANCELLED", { via: "autre-voie" });
    const eventsBefore = listJobEvents(jobId).length;

    await handleUpdate(callbackUpdate(approvalId, "approve"), makeClient());
    assert.match(recorded.answers[0]!.text, /Toujours NON appliquée/);
    assert.equal(recorded.edits, 0);
    assert.equal(getJob(jobId)?.currentState, "CANCELLED");
    assert.equal(listJobEvents(jobId).length, eventsBefore);
    assert.equal(getApplication(approvalId)?.state, "failed");
  });

  it("une reprise ne contourne pas la quarantaine", async () => {
    const { jobId, approvalId } = decidedButNotApplied("quarantine", "reject");
    appendRunEvent(jobId, "FROZEN", {
      quarantine: true,
      reason: "deploy_receipt_v2_absent",
      via: QUARANTINE_VIA,
    });
    // `FROZEN → CANCELLED` est LÉGAL : sans la pré-validation, la reprise
    // aurait annulé un job en quarantaine sans revue humaine.
    await handleUpdate(callbackUpdate(approvalId, "reject"), makeClient());
    assert.match(recorded.answers[0]!.text, /Toujours NON appliquée/);
    assert.match(recorded.answers[0]!.text, /quarantaine/);
    assert.equal(getJob(jobId)?.currentState, "FROZEN");
  });

  it("un bouton portant une AUTRE décision ne détourne pas la reprise", async () => {
    const { jobId, approvalId } = decidedButNotApplied("mismatch");
    await handleUpdate(callbackUpdate(approvalId, "reject"), makeClient());
    assert.match(recorded.answers[0]!.text, /ne correspond pas à la décision enregistrée/);
    assert.equal(getApplication(approvalId)?.attempts, 0, "tentative consommée à tort");
    assert.equal(getApplication(approvalId)?.state, "intended");
    assert.equal(getJob(jobId)?.currentState, "AWAITING_DEPLOY_APPROVAL");
  });

  it("un clic nominal applique, marque `applied` et retire le clavier", async () => {
    const { jobId, approvalId } = jobAwaitingDeploy("nominal");
    await handleUpdate(callbackUpdate(approvalId, "approve"), makeClient());
    assert.equal(recorded.edits, 1, "le message doit être réécrit sans clavier");
    assert.match(recorded.answers[0]!.text, /approve enregistré/);
    assert.equal(getJob(jobId)?.currentState, "FROZEN");
    const application = getApplication(approvalId);
    assert.equal(application?.state, "applied");
    assert.equal(application?.attempts, 1);
    assert.equal(application?.keyboardCleared, true);
    assert.equal(
      application?.receiptKey,
      approvalReceiptKey(getApproval(approvalId)!),
      "le reçu scellé doit être celui de l'approval",
    );
  });

  it("une approval décidée AVANT ce registre reste « déjà décidée »", async () => {
    const { jobId, approvalId } = jobAwaitingDeploy("legacy");
    db.prepare(
      "UPDATE approvals SET status = 'approved', decided_by = ?, decided_at = ? WHERE id = ?",
    ).run("telegram:legacy", new Date().toISOString(), approvalId);
    await handleUpdate(callbackUpdate(approvalId, "approve"), makeClient());
    assert.match(recorded.answers[0]!.text, /Déjà décidée \(approved\)/);
    assert.equal(getApplication(approvalId), null);
    assert.equal(getJob(jobId)?.currentState, "AWAITING_DEPLOY_APPROVAL");
  });

  it("une intention contradictoire sur la même approval est refusée", () => {
    const { jobId, approvalId } = decidedButNotApplied("conflict");
    const approval = getApproval(approvalId)!;
    assert.throws(
      function contradict() {
        recordApplicationIntent({
          approvalId,
          decision: "reject",
          jobId,
          target: "CANCELLED",
          receiptKey: approvalReceiptKey(approval),
        });
      },
      /déjà engagée/,
    );
    assert.equal(getApplication(approvalId)?.decision, "approve");
  });
});
