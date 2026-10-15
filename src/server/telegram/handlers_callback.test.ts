// Clic sur un bouton d'approval — le chemin qui n'était couvert par AUCUN test.
//
// Ce que la validation contradictoire a relevé, et que ce fichier verrouille :
//
//   * un clic sur une approval LEGACY (job gelé, pas de reçu v2) brûlait
//     l'approval définitivement (`decideApproval` filtre sur `status='pending'`),
//     retirait les boutons, et annonçait « approve enregistré » — alors que le
//     bridge avait jeté et que le job n'avait pas bougé ;
//   * un `reject` sur un job en quarantaine l'ANNULAIT (`FROZEN → CANCELLED`
//     est légal), sans revue humaine ;
//   * un échec du bridge était avalé, et le message était réécrit quand même.
//
// L'ordre est désormais : PRÉ-VALIDATION → décision → application → et seulement
// alors édition du message et « enregistré ».

import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { FrozenPatchReceipt } from "../jobs/deploy.ts";
import type { TelegramUpdate } from "./types.ts";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-callback-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.TELEGRAM_ALLOWED_CHAT_IDS = "860684596";
// Sans TELEGRAM_ALLOWED_USER_IDS, tout utilisateur d'un chat privé est
// autorisé : on épingle la liste pour éprouver réellement le refus d'acteur.
process.env.TELEGRAM_ALLOWED_USER_IDS = "860684596";

const { db } = await import("../db.ts");
const { attachTelegramMessage, createApproval, decideApproval, getApproval } = await import("./approvals.ts");
const { handleUpdate } = await import("./handlers.ts");
const { deployApprovalId } = await import("../jobs/deploy.ts");
const { QUARANTINE_VIA } = await import("../jobs/quarantine.ts");
const { appendRunEvent, createJob, getJob, listJobEvents } = await import("../jobs/store.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

const CHAT_ID = 860684596;
const USER_ID = 860684596;

interface Recorded {
  edits: number;
  answers: Array<{ text: string; alert: boolean }>;
}

let recorded: Recorded;

/** Client Telegram simulé : on n'observe que ce qui est ENVOYÉ à l'utilisateur. */
function makeClient() {
  return {
    async sendMessage(): Promise<{ message_id: number; chat: { id: number } }> {
      return { message_id: 1, chat: { id: CHAT_ID } };
    },
    async editMessageText(): Promise<unknown> {
      recorded.edits += 1;
      return {};
    },
    async editMessageReplyMarkup(): Promise<unknown> { return {}; },
    async answerCallbackQuery(params: { text?: string; show_alert?: boolean }): Promise<unknown> {
      recorded.answers.push({ text: params.text ?? "", alert: params.show_alert === true });
      return {};
    },
  } as unknown as Parameters<typeof handleUpdate>[1];
}

beforeEach(() => {
  recorded = { edits: 0, answers: [] };
});

function callbackUpdate(approvalId: string, decision: string): TelegramUpdate {
  // S.6 — un bouton n'existe que sur un message attaché à son approval.
  attachTelegramMessage(approvalId, CHAT_ID, 40);
  return {
    update_id: 1,
    callback_query: {
      id: "cb1",
      from: { id: USER_ID, is_bot: false, first_name: "Bibi", username: "bibi" },
      message: {
        message_id: 40,
        date: 0,
        chat: { id: CHAT_ID, type: "private" },
      },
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

/** Job historique : payload AWAITING_DEPLOY_APPROVAL sans reçu v2, puis gelé. */
function legacyQuarantinedJob(diffBytes: number): { jobId: string; approvalId: string } {
  const { job } = createJob({ legacy: diffBytes });
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "ROUTED");
  appendRunEvent(job.id, "WORKTREE_READY", { base_sha: "a".repeat(40) });
  appendRunEvent(job.id, "RUNNING");
  appendRunEvent(job.id, "PATCH_READY");
  appendRunEvent(job.id, "AWAITING_DEPLOY_APPROVAL", {
    diff_bytes: diffBytes,
    via: "patch_ready_auto_advance",
  });
  const approval = createApproval({
    id: `legacy${diffBytes}xx`,
    kind: "boby.deploy.gate",
    ref_id: job.id,
    subject: `boby-deploy:${job.id}`,
    payload: { job_id: job.id },
  });
  appendRunEvent(job.id, "FROZEN", {
    quarantine: true,
    reason: "deploy_receipt_v2_absent",
    via: QUARANTINE_VIA,
  });
  return { jobId: job.id, approvalId: approval.id };
}

function modernJobAwaitingDeploy(label: string): { jobId: string; approvalId: string } {
  const { job } = createJob({ modern: label });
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
  const raw = JSON.stringify(job.intent);
  const approval = createApproval({
    id: deployApprovalId(job.id, receipt),
    kind: "boby.deploy.gate",
    ref_id: job.id,
    subject: `boby-deploy:${job.id}`,
    payload: {
      job_id: job.id,
      intent_summary: raw,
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
  return { jobId: job.id, approvalId: approval.id };
}

function statesOf(jobId: string): string[] {
  return listJobEvents(jobId).map(function toState(event) { return event.toState; });
}

describe("clic sur une approval legacy après quarantaine", () => {
  it("refuse APPROVE sans rien consommer et sans mentir", async () => {
    const { jobId, approvalId } = legacyQuarantinedJob(601);
    const statesBefore = statesOf(jobId);

    await handleUpdate(callbackUpdate(approvalId, "approve"), makeClient());

    // L'approval N'EST PAS brûlée : elle reste décidable si le job est repris.
    assert.equal(getApproval(approvalId)?.status, "pending", "approval consommée à tort");
    // Le job n'a pas bougé.
    assert.deepEqual(statesOf(jobId), statesBefore);
    assert.equal(getJob(jobId)?.currentState, "FROZEN");
    // Les boutons restent en place : aucun editMessageText.
    assert.equal(recorded.edits, 0, "les boutons ont été retirés à tort");
    // Le message dit la vérité, avec le motif.
    assert.equal(recorded.answers.length, 1);
    assert.match(recorded.answers[0]!.text, /^Refusé : /);
    assert.match(recorded.answers[0]!.text, /quarantaine/);
    assert.match(recorded.answers[0]!.text, /resume/);
    assert.equal(recorded.answers[0]!.alert, true);
    assert.doesNotMatch(recorded.answers[0]!.text, /enregistré/);
  });

  it("refuse REJECT : un job en quarantaine ne s'annule pas d'un clic", async () => {
    const { jobId, approvalId } = legacyQuarantinedJob(600);
    await handleUpdate(callbackUpdate(approvalId, "reject"), makeClient());
    assert.equal(
      getJob(jobId)?.currentState,
      "FROZEN",
      "le job a été annulé depuis la quarantaine",
    );
    assert.equal(getApproval(approvalId)?.status, "pending");
    assert.equal(recorded.edits, 0);
    assert.match(recorded.answers[0]!.text, /^Refusé : /);
  });

  it("refuse DEFER de la même façon", async () => {
    const { jobId, approvalId } = legacyQuarantinedJob(508);
    await handleUpdate(callbackUpdate(approvalId, "defer"), makeClient());
    assert.equal(getJob(jobId)?.currentState, "FROZEN");
    assert.equal(getApproval(approvalId)?.status, "pending");
    assert.match(recorded.answers[0]!.text, /^Refusé : /);
  });
});

describe("clic sur une approval saine", () => {
  it("applique, retire les boutons et annonce l'enregistrement", async () => {
    const { jobId, approvalId } = modernJobAwaitingDeploy("sain");
    await handleUpdate(callbackUpdate(approvalId, "reject"), makeClient());
    assert.equal(getApproval(approvalId)?.status, "rejected");
    assert.equal(getJob(jobId)?.currentState, "CANCELLED");
    assert.equal(recorded.edits, 1, "les boutons doivent être retirés après succès");
    assert.equal(recorded.answers.length, 1);
    assert.equal(recorded.answers[0]!.text, "reject enregistré");
  });

  it("APPROVE gèle le reçu localement, sans effet distant", async () => {
    // Une approbation deploy ne pousse rien : elle gèle le reçu exact. Le job
    // part donc en FROZEN, et c'est un SUCCÈS — d'où « enregistré » et le
    // retrait des boutons.
    const { jobId, approvalId } = modernJobAwaitingDeploy("approbation");
    await handleUpdate(callbackUpdate(approvalId, "approve"), makeClient());
    assert.equal(getApproval(approvalId)?.status, "approved");
    assert.equal(getJob(jobId)?.currentState, "FROZEN");
    assert.equal(recorded.edits, 1);
    assert.equal(recorded.answers[0]!.text, "approve enregistré");
  });

  it("refuse une approval déjà décidée", async () => {
    const { approvalId } = modernJobAwaitingDeploy("deja-decide");
    assert.equal(decideApproval(approvalId, "approve"), true);
    await handleUpdate(callbackUpdate(approvalId, "reject"), makeClient());
    assert.equal(recorded.edits, 0);
    assert.match(recorded.answers[0]!.text, /Déjà décidée \(approved\)/);
  });

  it("refuse une approval inconnue", async () => {
    await handleUpdate(callbackUpdate("inexistante", "approve"), makeClient());
    assert.equal(recorded.edits, 0);
    assert.match(recorded.answers[0]!.text, /Approval introuvable/);
  });

  it("refuse un callback malformé", async () => {
    const update = callbackUpdate("x", "approve") as unknown as {
      callback_query: { data: string };
    };
    update.callback_query.data = "n'importe quoi";
    await handleUpdate(update as unknown as TelegramUpdate, makeClient());
    assert.equal(recorded.edits, 0);
    assert.match(recorded.answers[0]!.text, /Callback inconnu/);
  });

  it("refuse un acteur non autorisé", async () => {
    const { approvalId } = modernJobAwaitingDeploy("acteur");
    const update = callbackUpdate(approvalId, "approve") as unknown as {
      callback_query: { from: { id: number } };
    };
    update.callback_query.from.id = 42;
    await handleUpdate(update as unknown as TelegramUpdate, makeClient());
    assert.equal(getApproval(approvalId)?.status, "pending");
    assert.equal(recorded.edits, 0);
    assert.match(recorded.answers[0]!.text, /Non autorisé/);
  });
});

describe("identité d'approval périmée après reprise", () => {
  it("refuse le clic sur l'ancien message et laisse l'approval intacte", async () => {
    const { jobId, approvalId } = modernJobAwaitingDeploy("generation");
    // Reprise : le job repart, une nouvelle génération d'approval sera créée.
    appendRunEvent(jobId, "CANCELLED", { via: "reprise-simulee" });
    await handleUpdate(callbackUpdate(approvalId, "approve"), makeClient());
    assert.equal(
      getApproval(approvalId)?.status,
      "pending",
      "l'ancienne approval ne doit pas être brûlée",
    );
    assert.equal(recorded.edits, 0);
    assert.match(recorded.answers[0]!.text, /^Refusé : /);
  });
});
