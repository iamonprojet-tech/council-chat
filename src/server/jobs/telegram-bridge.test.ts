// Tests bridge Telegram ↔ pipeline.
//
// Mock le client Telegram (notifications no-op) pour tester :
// - sendApprovalToTelegram() crée bien une approval avec subject job: prefix
// - onApprovalDecided() fait la bonne transition (approve→ROUTED,
//   reject→CANCELLED, defer→FROZEN).
// - onApprovalDecided() est idempotent (2e appel ne casse pas).
// - onApprovalDecided() ignore les approvals non-job.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-bridge-test-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
// On ne définit PAS TELEGRAM_BOT_TOKEN → requestApproval renverra false
// proprement (module inactif), ce qui suffit pour tester la création
// d'approval en DB.

// On injecte un faux chat whitelist et un client Telegram mock pour pouvoir
// tester requestApproval sans vraie API HTTP. loadAllowedChatIds lit l'env
// au boot, donc on set avant l'import du module.
process.env.TELEGRAM_ALLOWED_CHAT_IDS = "999999";

const { db } = await import("../db.ts");
const { appendRunEvent, createJob, getJob } = await import("./store.ts");
const { createApproval, getApproval } = await import("../telegram/approvals.ts");
const { setTelegramClient } = await import("../telegram/notify.ts");
const {
  onApprovalDecided,
  sendApprovalToTelegram,
  sendPatchApprovalToTelegram,
} = await import("./telegram-bridge.ts");

// Mock TelegramClient minimaliste : juste sendMessage qui renvoie un fake
// message. Le bridge a uniquement besoin de ça pour pousser une approval.
const mockClient = {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async sendMessage(_params: unknown): Promise<{ message_id: number; chat: { id: number } }> {
    return { message_id: 42, chat: { id: 999999 } };
  },
  // Méthodes que approvals.ts ou notify.ts peuvent appeler — no-op.
  async editMessageReplyMarkup(): Promise<unknown> {
    return {};
  },
  async editMessageText(): Promise<unknown> {
    return {};
  },
  async answerCallbackQuery(): Promise<unknown> {
    return {};
  },
} as unknown as Parameters<typeof setTelegramClient>[0];

setTelegramClient(mockClient);

after(() => {
  try {
    db.close();
  } catch {
    /* ignore */
  }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

/** Setup: crée job + amène à PLAN_READY (juste avant AWAITING_APPROVAL). */
function setupJobAtPlanReady(intent: unknown): string {
  const { job } = createJob(intent);
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  return job.id;
}

describe("telegram-bridge.sendApprovalToTelegram", () => {
  it("crée une approval pending avec subject préfixé boby-job:", async () => {
    const jobId = setupJobAtPlanReady({ intent: "create a thing" });
    appendRunEvent(jobId, "AWAITING_APPROVAL");
    await sendApprovalToTelegram(jobId, "create a thing");
    // On retrouve l'approval via list (pas d'API getByRefId, on filtre).
    const rows = db
      .prepare(
        "SELECT id, subject FROM approvals WHERE subject = ? ORDER BY created_at DESC LIMIT 1",
      )
      .all(`boby-job:${jobId}`) as Array<{ id: string; subject: string }>;
    assert.equal(rows.length, 1);
    assert.match(rows[0]!.subject, new RegExp(`boby-job:${jobId}$`));
  });
});

describe("telegram-bridge.onApprovalDecided", () => {
  it("approve → ROUTED", async () => {
    const jobId = setupJobAtPlanReady({});
    appendRunEvent(jobId, "AWAITING_APPROVAL");
    const approval = createApproval({
      kind: "boby.job.gate",
      ref_id: jobId,
      subject: `boby-job:${jobId}`,
      payload: { job_id: jobId },
    });
    const handled = onApprovalDecided(approval.id, "approve");
    assert.equal(handled, true);
    assert.equal(getJob(jobId)?.currentState, "ROUTED");
  });

  it("reject → CANCELLED", () => {
    const jobId = setupJobAtPlanReady({});
    appendRunEvent(jobId, "AWAITING_APPROVAL");
    const approval = createApproval({
      kind: "boby.job.gate",
      ref_id: jobId,
      subject: `boby-job:${jobId}`,
    });
    onApprovalDecided(approval.id, "reject");
    assert.equal(getJob(jobId)?.currentState, "CANCELLED");
  });

  it("defer → FROZEN", () => {
    const jobId = setupJobAtPlanReady({});
    appendRunEvent(jobId, "AWAITING_APPROVAL");
    const approval = createApproval({
      kind: "boby.job.gate",
      ref_id: jobId,
      subject: `boby-job:${jobId}`,
    });
    onApprovalDecided(approval.id, "defer");
    assert.equal(getJob(jobId)?.currentState, "FROZEN");
  });

  it("ignore les approvals non-job (subject sans préfixe boby-job:)", () => {
    const approval = createApproval({
      kind: "other",
      subject: "Une autre approval",
    });
    const handled = onApprovalDecided(approval.id, "approve");
    assert.equal(handled, false);
  });

  it("idempotent : 2e appel après décision n'erreur pas", () => {
    const jobId = setupJobAtPlanReady({});
    appendRunEvent(jobId, "AWAITING_APPROVAL");
    const approval = createApproval({
      kind: "boby.job.gate",
      ref_id: jobId,
      subject: `boby-job:${jobId}`,
    });
    onApprovalDecided(approval.id, "approve");
    // 2e appel : le job est déjà en ROUTED, la transition ROUTED→ROUTED
    // est refusée par state-machine → bridge log warn et retourne true
    // (handled, mais transition tombée).
    assert.doesNotThrow(() => onApprovalDecided(approval.id, "approve"));
    assert.equal(getJob(jobId)?.currentState, "ROUTED");
  });

  it("approval id inconnu → false", () => {
    const handled = onApprovalDecided("nope", "approve");
    assert.equal(handled, false);
  });

  // Utiliser getApproval pour vérifier que l'API marche (linter-friendly).
  it("getApproval retourne l'approval créée (sanity)", () => {
    const a = createApproval({ kind: "sanity", subject: "x" });
    assert.equal(getApproval(a.id)?.id, a.id);
  });
});

/** Setup: crée un job et l'amène jusqu'à AWAITING_DEPLOY_APPROVAL. */
function setupJobAtAwaitingDeploy(intent: unknown): string {
  const { job } = createJob(intent);
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "ROUTED");
  appendRunEvent(job.id, "WORKTREE_READY");
  appendRunEvent(job.id, "RUNNING");
  appendRunEvent(job.id, "PATCH_READY");
  appendRunEvent(job.id, "AWAITING_DEPLOY_APPROVAL");
  return job.id;
}

describe("telegram-bridge.sendPatchApprovalToTelegram (2e approval)", () => {
  it("crée une approval avec subject préfixé boby-deploy:", async () => {
    const jobId = setupJobAtAwaitingDeploy({ intent: "patch v2" });
    await sendPatchApprovalToTelegram(jobId, { intent: "patch v2" }, "diff content");
    const rows = db
      .prepare(
        "SELECT id, subject FROM approvals WHERE subject = ? ORDER BY created_at DESC LIMIT 1",
      )
      .all(`boby-deploy:${jobId}`) as Array<{ id: string; subject: string }>;
    assert.equal(rows.length, 1);
    assert.match(rows[0]!.subject, new RegExp(`boby-deploy:${jobId}$`));
  });
});

describe("telegram-bridge.onApprovalDecided (2e approval / deploy gate)", () => {
  it("deploy reject → CANCELLED", () => {
    const jobId = setupJobAtAwaitingDeploy({});
    const approval = createApproval({
      kind: "boby.deploy.gate",
      ref_id: jobId,
      subject: `boby-deploy:${jobId}`,
    });
    const handled = onApprovalDecided(approval.id, "reject");
    assert.equal(handled, true);
    assert.equal(getJob(jobId)?.currentState, "CANCELLED");
  });

  it("deploy defer → FROZEN", () => {
    const jobId = setupJobAtAwaitingDeploy({});
    const approval = createApproval({
      kind: "boby.deploy.gate",
      ref_id: jobId,
      subject: `boby-deploy:${jobId}`,
    });
    onApprovalDecided(approval.id, "defer");
    assert.equal(getJob(jobId)?.currentState, "FROZEN");
  });

  it("distingue 1er vs 2e approval via préfixe subject", () => {
    // Job 1 : 1er approval (boby-job:) → ROUTED attendu
    const job1 = setupJobAtPlanReady({});
    appendRunEvent(job1, "AWAITING_APPROVAL");
    const a1 = createApproval({
      kind: "boby.job.gate",
      ref_id: job1,
      subject: `boby-job:${job1}`,
    });
    onApprovalDecided(a1.id, "approve");
    assert.equal(getJob(job1)?.currentState, "ROUTED");

    // Job 2 : 2e approval (boby-deploy:) → comportement deploy
    const job2 = setupJobAtAwaitingDeploy({});
    const a2 = createApproval({
      kind: "boby.deploy.gate",
      ref_id: job2,
      subject: `boby-deploy:${job2}`,
    });
    onApprovalDecided(a2.id, "reject");
    assert.equal(getJob(job2)?.currentState, "CANCELLED");
  });

  it("deploy approve avec push qui plante → job reste en AWAITING_DEPLOY_APPROVAL", () => {
    // BOBY_WORKTREE_DIR n'existe pas → pushAndOpenPR plante au git
    // status (cwd introuvable). On vérifie que la transition DONE
    // n'est PAS faite (le bridge swallow l'erreur, le job reste où il
    // est pour que Bibi puisse retry/cancel manuellement).
    const jobId = setupJobAtAwaitingDeploy({ intent: "x" });
    const approval = createApproval({
      kind: "boby.deploy.gate",
      ref_id: jobId,
      subject: `boby-deploy:${jobId}`,
    });
    const handled = onApprovalDecided(approval.id, "approve");
    assert.equal(handled, true);
    assert.equal(getJob(jobId)?.currentState, "AWAITING_DEPLOY_APPROVAL");
  });
});
