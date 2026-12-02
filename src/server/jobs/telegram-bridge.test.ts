// Tests bridge Telegram ↔ pipeline.
//
// Mock le client Telegram (notifications no-op) pour tester :
// - sendApprovalToTelegram() crée bien une approval avec subject job: prefix
// - onApprovalDecided() fait la bonne transition (approve→ROUTED,
//   reject→CANCELLED, defer→FROZEN).
// - onApprovalDecided() est idempotent (2e appel ne casse pas).
// - onApprovalDecided() ignore les approvals non-job.

import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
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
process.env.TELEGRAM_ALLOWED_USER_IDS = "999999";

const { db } = await import("../db.ts");
const { appendRunEvent, createJob, getJob, listJobEvents } = await import("./store.ts");
const { createApproval, decideApproval, getApproval } = await import("../telegram/approvals.ts");
const { deployApprovalId } = await import("./deploy.ts");
const { setTelegramClient } = await import("../telegram/notify.ts");
const {
  onApprovalDecided,
  planApprovalId,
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

function summarizeTestIntent(intent: unknown): string {
  const raw = typeof intent === "string" ? intent : JSON.stringify(intent);
  return raw.length > 500 ? `${raw.slice(0, 497)}...` : raw;
}

function createExactPlanApproval(jobId: string) {
  const job = getJob(jobId);
  assert.ok(job);
  return createApproval({
    id: planApprovalId(jobId),
    kind: "boby.job.gate",
    ref_id: jobId,
    subject: `boby-job:${jobId}`,
    payload: {
      job_id: jobId,
      intent_summary: summarizeTestIntent(job.intent),
    },
  });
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

describe("revue intégrale du plan", () => {
  it("livre chaque partie avant le clavier et distingue deux fins de plan", async () => {
    const text = "p".repeat(3499) + "📘\n\n" + "Préparer une note. ".repeat(220);
    const messages: Array<{ text: string; reply_markup?: unknown }> = [];
    setTelegramClient({ async sendMessage(message: { text: string; reply_markup?: unknown }) {
      messages.push(message);
      return { message_id: messages.length, chat: { id: 999999 } };
    } } as unknown as NonNullable<typeof mockClient>);
    try {
      for (const ending of ["Série bleue", "Série verte"]) {
        const plan = text + ending;
        const id = setupJobAtPlanReady(plan);
        appendRunEvent(id, "AWAITING_APPROVAL");
        messages.length = 0;
        await sendApprovalToTelegram(id, plan);
        assert.ok(messages.length > 1);
        assert.ok(messages.slice(0, -1).every(m => !m.reply_markup));
        assert.ok(messages.at(-1)?.reply_markup);
        assert.ok(messages.every(m => m.text.length <= 4096 && m.text.includes(id)));
        assert.equal(messages.map(m => m.text.split("\n\n").slice(1).join("\n\n")).join(""), plan);
        const row = db.prepare("SELECT id FROM approvals WHERE ref_id=?").get(id) as { id: string };
        assert.equal(getApproval(row.id)?.payload.intent_summary, plan);
        const { assertPlanApprovalIdentity } = await import("./telegram-bridge.ts");
        assert.throws(() => assertPlanApprovalIdentity(getApproval(row.id)!, id, text + "Série orange"));
      }
    } finally { setTelegramClient(mockClient); }
  });
  it("représente le plan complet via /approvals après une livraison interrompue ; un refus n’autorise pas le job", async () => {
    const plan = "Relire les notes. ".repeat(480) + "Conserver le carnet jaune.";
    const id = setupJobAtPlanReady(plan);
    appendRunEvent(id, "AWAITING_APPROVAL");
    const delivered: Array<{ text: string; reply_markup?: unknown; message_id: number }> = [];
    let interrupt = true;
    const client = {
      async sendMessage(m: { text: string; reply_markup?: unknown }) {
        if (interrupt && delivered.length === 1) throw new Error("transport de test interrompu");
        const message_id = delivered.length + 1;
        delivered.push({ ...m, message_id });
        return { message_id, chat: { id: 999999, type: "private" }, date: 1 };
      },
      async editMessageReplyMarkup() {},
      async answerCallbackQuery() {},
    } as unknown as NonNullable<typeof mockClient>;
    setTelegramClient(client);
    try {
      await sendApprovalToTelegram(id, plan);
      const row = db.prepare("SELECT id FROM approvals WHERE ref_id=?").get(id) as { id: string };
      assert.equal(getApproval(row.id)?.tg_message_id, null);
      assert.ok(delivered.every(m => !m.reply_markup));
      assert.equal(getJob(id)?.currentState, "AWAITING_APPROVAL");
      interrupt = false;
      delivered.length = 0;
      const { handleUpdate } = await import("../telegram/handlers.ts");
      const chat = { id: 999999, type: "private" };
      const from = { id: chat.id, is_bot: false };
      await handleUpdate({ update_id: 1, message: { message_id: 1, date: 1, chat, from, text: "/approvals" } }, client);
      const parts = delivered.filter(m => m.text.startsWith(`Plan ${row.id} · partie `));
      assert.equal(parts.map(m => m.text.split("\n\n").slice(1).join("\n\n")).join(""), plan);
      assert.ok(parts.slice(0, -1).every(m => !m.reply_markup));
      assert.ok(parts.at(-1)?.reply_markup);
      await handleUpdate({ update_id: 2, callback_query: { id: "refus", from, data: `approval:${row.id}:reject`,
        message: { message_id: parts.at(-1)!.message_id, date: 1, chat } } }, client);
      assert.equal(getApproval(row.id)?.status, "rejected");
      assert.equal(getJob(id)?.currentState, "CANCELLED");
    } finally { setTelegramClient(mockClient); }
  });
});

describe("telegram-bridge : emoji dans l'intention", () => {
  it("crée l'approval pour des emoji à sélecteur ou à joint, refuse les invisibles isolés", async () => {
    for (const intent of ["ajoute un bouton \u26A0\uFE0F d'alerte", "\u2764\uFE0F", "\u{1F468}\u200D\u{1F4BB} code", "1\uFE0F\u20E3 d'abord"]) {
      const jobId = setupJobAtPlanReady({ intent });
      appendRunEvent(jobId, "AWAITING_APPROVAL");
      await sendApprovalToTelegram(jobId, intent);
      const n = db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE subject = ?").get(`boby-job:${jobId}`) as { n: number };
      assert.equal(n.n, 1, intent);
    }
    for (const intent of ["a\u200Bb", "a\uFE0Fb", "\u200D\u26A0\uFE0F", "x\u202E\u26A0\uFE0F"]) {
      const jobId = setupJobAtPlanReady({ intent });
      appendRunEvent(jobId, "AWAITING_APPROVAL");
      await assert.rejects(sendApprovalToTelegram(jobId, intent), /ambigus/);
    }
  });
});

describe("telegram-bridge.onApprovalDecided", () => {
  it("approve → ROUTED", async () => {
    const jobId = setupJobAtPlanReady({});
    appendRunEvent(jobId, "AWAITING_APPROVAL");
    const approval = createExactPlanApproval(jobId);
    assert.equal(decideApproval(approval.id, "approve"), true);
    const handled = onApprovalDecided(approval.id, "approve");
    assert.equal(handled.transitioned, true);
    assert.equal(handled.alreadyApplied, false);
    assert.equal(getJob(jobId)?.currentState, "ROUTED");
  });

  it("reject → CANCELLED", () => {
    const jobId = setupJobAtPlanReady({});
    appendRunEvent(jobId, "AWAITING_APPROVAL");
    const approval = createExactPlanApproval(jobId);
    assert.equal(decideApproval(approval.id, "reject"), true);
    onApprovalDecided(approval.id, "reject");
    assert.equal(getJob(jobId)?.currentState, "CANCELLED");
  });

  it("defer → FROZEN", () => {
    const jobId = setupJobAtPlanReady({});
    appendRunEvent(jobId, "AWAITING_APPROVAL");
    const approval = createExactPlanApproval(jobId);
    assert.equal(decideApproval(approval.id, "defer"), true);
    onApprovalDecided(approval.id, "defer");
    assert.equal(getJob(jobId)?.currentState, "FROZEN");
  });

  it("LÈVE sur une approval non-job : plus de `false` ignorable", () => {
    const approval = createApproval({
      kind: "other",
      subject: "Une autre approval",
    });
    // L'ancienne signature rendait `false`, que l'appelant ne regardait pas :
    // le message annonçait « enregistré » sans que rien n'ait été appliqué.
    assert.throws(
      () => onApprovalDecided(approval.id, "approve"),
      /n'est pas liée à un job pipeline/,
    );
  });

  it("idempotent : 2e appel après décision n'erreur pas", () => {
    const jobId = setupJobAtPlanReady({});
    appendRunEvent(jobId, "AWAITING_APPROVAL");
    const approval = createExactPlanApproval(jobId);
    assert.equal(decideApproval(approval.id, "approve"), true);
    onApprovalDecided(approval.id, "approve");
    // 2e appel : le job est DÉJÀ en ROUTED, posé par CETTE approval. C'est le
    // seul cas où une transition illégale vaut succès — et il est PROUVÉ sur
    // l'`approval_id` de l'event, pas supposé depuis la classe de l'erreur.
    const again = onApprovalDecided(approval.id, "approve");
    assert.equal(again.transitioned, false);
    assert.equal(again.alreadyApplied, true);
    assert.equal(getJob(jobId)?.currentState, "ROUTED");
  });

  it("LÈVE sur un approval id inconnu", () => {
    assert.throws(() => onApprovalDecided("nope", "approve"), /introuvable/);
  });

  it("LÈVE quand la transition est refusée et que le job ne la porte PAS", () => {
    const jobId = setupJobAtPlanReady({});
    appendRunEvent(jobId, "AWAITING_APPROVAL");
    const approval = createExactPlanApproval(jobId);
    assert.equal(decideApproval(approval.id, "approve"), true);
    // Le job part ailleurs par une autre voie : `approve` devient illégal, et
    // ce n'est PAS « déjà appliqué ».
    appendRunEvent(jobId, "CANCELLED", { via: "autre-voie" });
    assert.throws(
      () => onApprovalDecided(approval.id, "approve"),
      /CANCELLED/,
    );
    assert.equal(getJob(jobId)?.currentState, "CANCELLED");
  });

  it("refuse d'avancer tant que la décision n'est pas persistée", () => {
    const jobId = setupJobAtPlanReady({ pending: true });
    appendRunEvent(jobId, "AWAITING_APPROVAL");
    const approval = createExactPlanApproval(jobId);
    assert.throws(
      () => onApprovalDecided(approval.id, "approve"),
      /Décision approve non persistée/,
    );
    assert.equal(getJob(jobId)?.currentState, "AWAITING_APPROVAL");
  });

  it("refuse une identité plan étrangère même avec le bon subject", () => {
    const jobId = setupJobAtPlanReady({ guarded: true });
    appendRunEvent(jobId, "AWAITING_APPROVAL");
    const approval = createApproval({
      id: planApprovalId(jobId),
      kind: "boby.job.gate",
      ref_id: jobId,
      subject: `boby-job:${jobId}`,
      payload: { job_id: jobId, intent_summary: "substitué" },
    });
    assert.equal(decideApproval(approval.id, "approve"), true);
    assert.throws(
      () => onApprovalDecided(approval.id, "approve"),
      /Identité de l'approval plan incohérente/,
    );
    assert.equal(getJob(jobId)?.currentState, "AWAITING_APPROVAL");
  });

  // Utiliser getApproval pour vérifier que l'API marche (linter-friendly).
  it("getApproval retourne l'approval créée (sanity)", () => {
    const a = createApproval({ kind: "sanity", subject: "x" });
    assert.equal(getApproval(a.id)?.id, a.id);
  });
});

/** Setup: crée un job et l'amène jusqu'à AWAITING_DEPLOY_APPROVAL. */
function setupJobAtAwaitingDeploy(
  intent: unknown,
  receiptPayload: Record<string, unknown> = {},
): string {
  const { job } = createJob(intent);
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "ROUTED");
  appendRunEvent(job.id, "WORKTREE_READY");
  appendRunEvent(job.id, "RUNNING");
  appendRunEvent(job.id, "PATCH_READY");
  appendRunEvent(job.id, "AWAITING_DEPLOY_APPROVAL", {
    receipt_version: 2,
    base_sha: "a".repeat(40),
    commit_sha: "b".repeat(40),
    tree_sha: "c".repeat(40),
    diff_sha256: "d".repeat(64),
    diff_bytes: 12,
    branch: `feat/job-${job.id}`,
    agent_summary: "",
    ...receiptPayload,
  });
  return job.id;
}

function createExactDeployApproval(jobId: string) {
  const job = getJob(jobId);
  assert.ok(job);
  const event = [...listJobEvents(jobId)].reverse()
    .find((candidate) => candidate.toState === "AWAITING_DEPLOY_APPROVAL");
  const payload = event?.payload as Record<string, unknown>;
  const receipt = {
    baseSha: String(payload.base_sha),
    commitSha: String(payload.commit_sha),
    treeSha: String(payload.tree_sha),
    diffSha256: String(payload.diff_sha256),
    diffBytes: Number(payload.diff_bytes),
  };
  const agentSummary = typeof payload.agent_summary === "string"
    ? payload.agent_summary
    : "";
  return createApproval({
    id: deployApprovalId(jobId, receipt),
    kind: "boby.deploy.gate",
    ref_id: jobId,
    subject: `boby-deploy:${jobId}`,
    payload: {
      job_id: jobId,
      intent_summary: summarizeTestIntent(job.intent),
      diff_bytes: receipt.diffBytes,
      diff_complete: true,
      diff_sha256: receipt.diffSha256,
      commit_sha: receipt.commitSha,
      base_sha: receipt.baseSha,
      tree_sha: receipt.treeSha,
      receipt_version: 2,
      branch: `feat/job-${jobId}`,
      agent_summary_bytes: Buffer.byteLength(agentSummary, "utf8"),
    },
  });
}

describe("telegram-bridge.sendPatchApprovalToTelegram (2e approval)", () => {
  it("crée une approval avec subject préfixé boby-deploy:", async () => {
    const jobId = setupJobAtAwaitingDeploy({ intent: "patch v2" });
    const diff = "diff content";
    await sendPatchApprovalToTelegram(jobId, { intent: "patch v2" }, diff, "", {
      receiptVersion: 2,
      baseSha: "b".repeat(40),
      commitSha: "a".repeat(40),
      treeSha: "c".repeat(40),
      diffSha256: createHash("sha256").update(diff).digest("hex"),
      diffBytes: Buffer.byteLength(diff),
      diff,
    });
    const rows = db
      .prepare(
        "SELECT id, subject FROM approvals WHERE subject = ? ORDER BY created_at DESC LIMIT 1",
      )
      .all(`boby-deploy:${jobId}`) as Array<{ id: string; subject: string }>;
    assert.equal(rows.length, 1);
    assert.match(rows[0]!.subject, new RegExp(`boby-deploy:${jobId}$`));
  });

  it("refuse les contrôles invisibles ou séparateurs dans le diff humain", async () => {
    for (const unsafe of ["\u202e", "\u2028", "\u2029", "\ufeff", "\u00ad", "\u200b", "\u001b"]) {
      const jobId = setupJobAtAwaitingDeploy({ intent: "safe" });
      const diff = `diff --git a/x b/x\n+safe${unsafe}evil\n`;
      await assert.rejects(
        sendPatchApprovalToTelegram(jobId, { intent: "safe" }, diff, "", {
          receiptVersion: 2,
          baseSha: "b".repeat(40),
          commitSha: "a".repeat(40),
          treeSha: "c".repeat(40),
          diffSha256: createHash("sha256").update(diff).digest("hex"),
          diffBytes: Buffer.byteLength(diff),
          diff,
        }),
        /contrôles Unicode\/terminal ambigus/,
      );
      const count = db.prepare(
        "SELECT COUNT(*) AS count FROM approvals WHERE subject = ?",
      ).get(`boby-deploy:${jobId}`) as { count: number };
      assert.equal(count.count, 0);
    }
  });
});

describe("telegram-bridge.onApprovalDecided (2e approval / deploy gate)", () => {
  it("deploy reject → CANCELLED", () => {
    const jobId = setupJobAtAwaitingDeploy({});
    const approval = createExactDeployApproval(jobId);
    assert.equal(decideApproval(approval.id, "reject"), true);
    const handled = onApprovalDecided(approval.id, "reject");
    assert.equal(handled.transitioned, true);
    assert.equal(getJob(jobId)?.currentState, "CANCELLED");
  });

  it("deploy defer → FROZEN", () => {
    const jobId = setupJobAtAwaitingDeploy({});
    const approval = createExactDeployApproval(jobId);
    assert.equal(decideApproval(approval.id, "defer"), true);
    onApprovalDecided(approval.id, "defer");
    assert.equal(getJob(jobId)?.currentState, "FROZEN");
  });

  it("distingue 1er vs 2e approval via préfixe subject", () => {
    // Job 1 : 1er approval (boby-job:) → ROUTED attendu
    const job1 = setupJobAtPlanReady({});
    appendRunEvent(job1, "AWAITING_APPROVAL");
    const a1 = createExactPlanApproval(job1);
    assert.equal(decideApproval(a1.id, "approve"), true);
    onApprovalDecided(a1.id, "approve");
    assert.equal(getJob(job1)?.currentState, "ROUTED");

    // Job 2 : 2e approval (boby-deploy:) → comportement deploy
    const job2 = setupJobAtAwaitingDeploy({});
    const a2 = createExactDeployApproval(job2);
    assert.equal(decideApproval(a2.id, "reject"), true);
    onApprovalDecided(a2.id, "reject");
    assert.equal(getJob(job2)?.currentState, "CANCELLED");
  });

  it("deploy approve conserve le reçu et gèle sans aucun effet réseau", () => {
    const receipt = {
      baseSha: "a".repeat(40),
      commitSha: "b".repeat(40),
      treeSha: "c".repeat(40),
      diffSha256: "d".repeat(64),
      diffBytes: 12,
    };
    const jobId = setupJobAtAwaitingDeploy({ intent: "x" }, {
      receipt_version: 2,
      base_sha: receipt.baseSha,
      commit_sha: receipt.commitSha,
      tree_sha: receipt.treeSha,
      diff_sha256: receipt.diffSha256,
      diff_bytes: receipt.diffBytes,
    });
    const approval = createExactDeployApproval(jobId);
    assert.equal(decideApproval(approval.id, "approve"), true);
    const handled = onApprovalDecided(approval.id, "approve");
    assert.equal(handled.transitioned, true);
    assert.equal(getJob(jobId)?.currentState, "FROZEN");
    const last = db.prepare(
      "SELECT payload FROM job_events WHERE job_id = ? ORDER BY seq DESC LIMIT 1",
    ).get(jobId) as { payload: string };
    assert.equal((JSON.parse(last.payload) as Record<string, unknown>).remote_side_effect, false);
  });
});
