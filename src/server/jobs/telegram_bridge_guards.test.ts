// Gardes fail-closed du pont Telegram non exercées par `telegram-bridge.test.ts` :
// identité de génération d'approval, refus d'un patch figé non conforme, et
// finalisation locale d'un reçu deploy (rejouable au boot, sans effet réseau).
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-bridge-guards-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.TELEGRAM_ALLOWED_CHAT_IDS = "999999";

const { db } = await import("../db.ts");
const { appendRunEvent, createJob, getJob, listJobEvents } = await import("./store.ts");
const { createApproval, decideApproval, getApproval } = await import("../telegram/approvals.ts");
const { deployApprovalId } = await import("./deploy.ts");
const { setTelegramClient } = await import("../telegram/notify.ts");
const {
  currentDeployApprovalId,
  currentPlanApprovalId,
  finalizeApprovedDeployReceipt,
  onApprovalDecided,
  planApprovalId,
  sendPatchApprovalToTelegram,
} = await import("./telegram-bridge.ts");

const mockClient = {
  async sendMessage(): Promise<{ message_id: number; chat: { id: number } }> {
    return { message_id: 7, chat: { id: 999999 } };
  },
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

const RECEIPT = {
  base_sha: "a".repeat(40),
  commit_sha: "b".repeat(40),
  tree_sha: "c".repeat(40),
  diff_sha256: "d".repeat(64),
  diff_bytes: 12,
};

function jobAtAwaitingDeploy(
  intent: unknown,
  overrides: Record<string, unknown> = {},
): string {
  const { job } = createJob(intent);
  for (const state of [
    "PARSED", "PREFLIGHT_ESTIMATED", "PLAN_READY", "AWAITING_APPROVAL",
    "ROUTED", "WORKTREE_READY", "RUNNING", "PATCH_READY",
  ] as const) appendRunEvent(job.id, state);
  appendRunEvent(job.id, "AWAITING_DEPLOY_APPROVAL", {
    receipt_version: 2,
    ...RECEIPT,
    branch: `feat/job-${job.id}`,
    agent_summary: "",
    ...overrides,
  });
  return job.id;
}

function receiptOf(jobId: string) {
  const event = [...listJobEvents(jobId)].reverse()
    .find((candidate) => candidate.toState === "AWAITING_DEPLOY_APPROVAL");
  const payload = event?.payload as Record<string, unknown>;
  return {
    baseSha: String(payload.base_sha),
    commitSha: String(payload.commit_sha),
    treeSha: String(payload.tree_sha),
    diffSha256: String(payload.diff_sha256),
    diffBytes: Number(payload.diff_bytes),
  };
}

function summarizeTestIntent(intent: unknown): string {
  const raw = typeof intent === "string" ? intent : JSON.stringify(intent);
  return raw.length > 500 ? `${raw.slice(0, 497)}...` : raw;
}

function exactDeployApproval(jobId: string) {
  const job = getJob(jobId);
  assert.ok(job);
  const receipt = receiptOf(jobId);
  return createApproval({
    id: currentDeployApprovalId(jobId, receipt),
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
      agent_summary_bytes: 0,
    },
  });
}

describe("identité de génération d'approval", () => {
  it("planApprovalId change à chaque génération et refuse une génération invalide", () => {
    const first = planApprovalId("job-x");
    assert.equal(first, planApprovalId("job-x", 1));
    assert.notEqual(first, planApprovalId("job-x", 2));
    assert.notEqual(planApprovalId("job-x", 2), planApprovalId("job-x", 3));
    assert.match(first, /^plan_[0-9a-f]{40}$/);
    for (const generation of [0, -3, 2.5, Number.NaN]) {
      assert.throws(
        () => planApprovalId("job-x", generation),
        /Génération d'approval plan invalide/,
        String(generation),
      );
    }
  });

  it("sans état durable, aucune identité d'approval n'est dérivable", () => {
    const { job } = createJob({ intent: "sans generation" });
    assert.throws(
      () => currentPlanApprovalId(job.id),
      /Aucune génération AWAITING_APPROVAL durable/,
    );
    assert.throws(
      () => currentDeployApprovalId(job.id, {
        baseSha: RECEIPT.base_sha, commitSha: RECEIPT.commit_sha, treeSha: RECEIPT.tree_sha,
        diffSha256: RECEIPT.diff_sha256, diffBytes: RECEIPT.diff_bytes,
      }),
      /Aucune génération AWAITING_DEPLOY_APPROVAL durable/,
    );
  });
});

describe("sendPatchApprovalToTelegram : aucun reçu douteux n'ouvre d'approval", () => {
  const diff = "diff --git a/x b/x\n+ligne\n";
  const valid = {
    receiptVersion: 2 as const,
    baseSha: RECEIPT.base_sha,
    commitSha: RECEIPT.commit_sha,
    treeSha: RECEIPT.tree_sha,
    diffSha256: RECEIPT.diff_sha256,
    diffBytes: Buffer.byteLength(diff, "utf8"),
    diff,
  };

  it("refuse un patch figé absent, périmé ou incohérent avec le diff", async () => {
    const jobId = jobAtAwaitingDeploy({ intent: "patch figé douteux" });
    for (const [label, frozen] of [
      ["absent", undefined],
      ["v1", { ...valid, receiptVersion: 1 }],
      ["diff divergent", { ...valid, diff: `${diff}extra\n` }],
      ["taille divergente", { ...valid, diffBytes: valid.diffBytes + 1 }],
      ["base non hexa", { ...valid, baseSha: "zz" }],
      ["commit non hexa", { ...valid, commitSha: "zz" }],
      ["tree non hexa", { ...valid, treeSha: "zz" }],
      ["sha256 court", { ...valid, diffSha256: "a".repeat(40) }],
    ] as const) {
      await assert.rejects(
        () => sendPatchApprovalToTelegram(jobId, "intent", diff, "", frozen as never),
        /Patch figé invalide : aucune approbation ne sera créée/,
        label,
      );
    }
    // Aucun de ces refus n'a créé d'approval.
    assert.equal(getApproval(currentDeployApprovalId(jobId, receiptOf(jobId))), null);
  });

  it("refuse un diff qui ne tiendrait pas intégralement dans la revue humaine", async () => {
    const jobId = jobAtAwaitingDeploy({ intent: "diff trop gros" });
    const huge = `${"x".repeat(200_000)}\n`;
    await assert.rejects(
      () => sendPatchApprovalToTelegram(jobId, "intent", huge, "", {
        ...valid, diff: huge, diffBytes: Buffer.byteLength(huge, "utf8"),
      } as never),
      /Diff trop volumineux pour une revue Telegram intégrale/,
    );
  });

});

describe("onApprovalDecided : sujets et jobs manquants", () => {
  it("refuse une approval plan dont le sujet ne porte aucun job", () => {
    const approval = createApproval({
      kind: "boby.job.gate",
      ref_id: "inconnu",
      subject: "sujet-sans-prefixe",
      payload: {},
    });
    decideApproval(approval.id, "approve");
    assert.throws(
      () => onApprovalDecided(approval.id, "approve"),
      /Subject plan invalide/,
    );
  });

  it("une décision deploy sur un job disparu LÈVE au lieu de rendre `false`", () => {
    const approval = createApproval({
      kind: "boby.deploy.gate",
      ref_id: "job-fantome",
      subject: "boby-deploy:job-fantome",
      payload: {},
    });
    decideApproval(approval.id, "approve");
    // Rendre `false` ici laissait l'appelant annoncer « enregistré » sur une
    // décision qui n'avait aucun job à appliquer.
    assert.throws(
      () => onApprovalDecided(approval.id, "approve"),
      /Job deploy job-fantome introuvable/,
    );
  });

  it("une décision deploy traite un agent_summary non textuel comme absent", () => {
    const jobId = jobAtAwaitingDeploy(
      { intent: "résumé agent invalide" },
      { agent_summary: { unexpected: true } },
    );
    const approval = exactDeployApproval(jobId);
    decideApproval(approval.id, "reject");
    assert.equal(onApprovalDecided(approval.id, "reject").transitioned, true);
    assert.equal(getJob(jobId)?.currentState, "CANCELLED");
  });
});

describe("finalizeApprovedDeployReceipt : gel local rejouable", () => {
  it("gèle une fois, puis reste idempotent sur le même reçu approuvé", () => {
    const jobId = jobAtAwaitingDeploy({ intent: "gel rejouable" });
    const approval = exactDeployApproval(jobId);
    decideApproval(approval.id, "approve");

    finalizeApprovedDeployReceipt(jobId, approval.id);
    assert.equal(getJob(jobId)?.currentState, "FROZEN");
    const frozen = [...listJobEvents(jobId)].at(-1);
    assert.equal(frozen?.toState, "FROZEN");
    const payload = frozen?.payload as Record<string, unknown>;
    assert.equal(payload.approval_id, approval.id);
    assert.equal(payload.remote_side_effect, false);

    const eventsBefore = listJobEvents(jobId).length;
    finalizeApprovedDeployReceipt(jobId, approval.id);
    assert.equal(listJobEvents(jobId).length, eventsBefore, "le rejeu ne doit rien réécrire");
  });

  it("refuse un job absent, un état incompatible ou une approval étrangère", () => {
    assert.throws(() => finalizeApprovedDeployReceipt("job-absent"), /Job deploy introuvable/);

    const early = createJob({ intent: "état incompatible" }).job.id;
    appendRunEvent(early, "PARSED");
    assert.throws(
      () => finalizeApprovedDeployReceipt(early),
      /État PARSED incompatible avec le gel deploy/,
    );

    const jobId = jobAtAwaitingDeploy({ intent: "approval étrangère" });
    const approval = exactDeployApproval(jobId);
    decideApproval(approval.id, "approve");
    assert.throws(
      () => finalizeApprovedDeployReceipt(jobId, deployApprovalId("autre-job", receiptOf(jobId))),
      /Approval deploy différente du reçu durable/,
    );
    // L'état n'a pas bougé : le refus est bien fail-closed.
    assert.equal(getJob(jobId)?.currentState, "AWAITING_DEPLOY_APPROVAL");
  });

  it("refuse de geler tant que l'approval n'est pas décidée, ou sans reçu v2", () => {
    const pending = jobAtAwaitingDeploy({ intent: "approval pendante" });
    exactDeployApproval(pending);
    assert.throws(
      () => finalizeApprovedDeployReceipt(pending),
      /Le reçu doit être approuvé intégralement avant son gel/,
    );

    const rejected = jobAtAwaitingDeploy({ intent: "approval rejetée" });
    const approval = exactDeployApproval(rejected);
    decideApproval(approval.id, "reject");
    assert.throws(
      () => finalizeApprovedDeployReceipt(rejected),
      /Le reçu doit être approuvé intégralement avant son gel/,
    );

    const noReceipt = jobAtAwaitingDeploy({ intent: "reçu v1" }, { receipt_version: 1 });
    assert.throws(() => finalizeApprovedDeployReceipt(noReceipt), /Reçu deploy v2 absent/);
  });

  it("un gel existant non lié au reçu approuvé est refusé au rejeu", () => {
    const jobId = jobAtAwaitingDeploy({ intent: "gel usurpé" });
    const approval = exactDeployApproval(jobId);
    decideApproval(approval.id, "approve");
    // Gel écrit hors du chemin nominal, avec une identité d'approval fausse.
    appendRunEvent(jobId, "FROZEN", {
      approval_id: "plan_deadbeef",
      remote_side_effect: false,
    });
    assert.throws(
      () => finalizeApprovedDeployReceipt(jobId, approval.id),
      /Gel deploy existant non lié au reçu approuvé/,
    );
  });

  it("normalise un résumé non textuel et refuse un payload FROZEN non objet", () => {
    const normalized = jobAtAwaitingDeploy(
      { intent: "résumé à normaliser" },
      { agent_summary: 42 },
    );
    const normalizedApproval = exactDeployApproval(normalized);
    decideApproval(normalizedApproval.id, "approve");
    finalizeApprovedDeployReceipt(normalized, normalizedApproval.id);
    assert.equal(getJob(normalized)?.currentState, "FROZEN");

    const malformed = jobAtAwaitingDeploy({ intent: "gel payload non objet" });
    const malformedApproval = exactDeployApproval(malformed);
    decideApproval(malformedApproval.id, "approve");
    appendRunEvent(malformed, "FROZEN", null);
    assert.throws(
      () => finalizeApprovedDeployReceipt(malformed, malformedApproval.id),
      /Gel deploy existant non lié au reçu approuvé/,
    );
  });
});
