// Livraison durable d'une approval Telegram : un seul bouton attaché, un envoi
// différé quand aucun canal n'est prouvé, et un échec d'envoi journalisé sans
// perdre le reçu déjà inscrit.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-notify-test-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.NODE_ENV = "test";

const { db } = await import("../db.ts");
const { getApproval } = await import("./approvals.ts");
const { _resetAllowedChatIds } = await import("./auth.ts");
const { requestDurableApproval, setTelegramClient } = await import("./notify.ts");

after(() => {
  setTelegramClient(null);
  delete process.env.TELEGRAM_ALLOWED_CHAT_IDS;
  _resetAllowedChatIds();
  try {
    db.close();
  } catch {
    /* ignore */
  }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

interface Sent {
  chat_id: number;
  text: string;
  reply_markup?: unknown;
}

function clientSending(sent: Sent[], failOn: (chatId: number) => boolean = () => false) {
  return {
    async sendMessage(input: Sent) {
      if (failOn(input.chat_id)) throw new Error(`chat ${input.chat_id} injoignable`);
      sent.push(input);
      return { message_id: sent.length, chat: { id: input.chat_id } };
    },
    async editMessageReplyMarkup() { return {}; },
    async editMessageText() { return {}; },
    async answerCallbackQuery() { return {}; },
  } as never;
}

function auditCount(event: string, approvalId: string): number {
  return (db.prepare(
    "SELECT COUNT(*) AS n FROM audit_events WHERE kind = ? AND payload_json LIKE ?",
  ).get(event, `%${approvalId}%`) as { n: number }).n;
}

const base = {
  kind: "deploy",
  ref_id: "job-notify",
  subject: "Livrer le reçu figé",
  payload: { diff_sha256: "c".repeat(64) },
};

describe("notify.requestDurableApproval", () => {
  it("diffère la livraison quand aucun client ni chat autorisé n'est prouvé", async () => {
    setTelegramClient(null);
    delete process.env.TELEGRAM_ALLOWED_CHAT_IDS;
    _resetAllowedChatIds();
    const sansClient = await requestDurableApproval({ id: "notify-defer-1", ...base });
    assert.equal(sansClient.tg_chat_id, null);
    assert.equal(auditCount("approval.delivery_deferred", "notify-defer-1"), 1);

    // Client présent mais whitelist vide : même refus, raison différente.
    setTelegramClient(clientSending([]));
    const sansChat = await requestDurableApproval({ id: "notify-defer-2", ...base });
    assert.equal(sansChat.tg_chat_id, null);
    assert.equal(auditCount("approval.delivery_deferred", "notify-defer-2"), 1);
  });

  it("n'attache le clavier qu'au premier chat livré et inclut les détails", async () => {
    process.env.TELEGRAM_ALLOWED_CHAT_IDS = "111,222";
    _resetAllowedChatIds();
    const sent: Sent[] = [];
    setTelegramClient(clientSending(sent));
    const approval = await requestDurableApproval({
      id: "notify-attach-1",
      ...base,
      details: "diff de 42 octets",
    });
    assert.equal(sent.length, 2);
    assert.ok(sent[0]!.reply_markup, "le premier chat porte les boutons de décision");
    assert.equal(sent[1]!.reply_markup, undefined);
    assert.match(sent[0]!.text, /Approval requise — notify-attach-1/);
    assert.match(sent[0]!.text, /diff de 42 octets/);
    assert.equal(approval.tg_chat_id, 111);
    assert.equal(getApproval("notify-attach-1")?.tg_message_id, 1);

    // Rappel idempotent : message déjà attaché ⇒ aucun nouvel envoi.
    sent.length = 0;
    const again = await requestDurableApproval({ id: "notify-attach-1", ...base });
    assert.equal(sent.length, 0);
    assert.equal(again.tg_chat_id, 111);
  });

  it("journalise un chat injoignable et attache le suivant", async () => {
    process.env.TELEGRAM_ALLOWED_CHAT_IDS = "333,444";
    _resetAllowedChatIds();
    const sent: Sent[] = [];
    setTelegramClient(clientSending(sent, (chatId) => chatId === 333));
    const approval = await requestDurableApproval({ id: "notify-fail-1", ...base });
    assert.deepEqual(sent.map((s) => s.chat_id), [444]);
    assert.ok(sent[0]!.reply_markup, "le clavier bascule sur le premier chat réellement livré");
    assert.equal(approval.tg_chat_id, 444);
    assert.equal(auditCount("telegram.send_failed", "notify-fail-1"), 1);
  });

  it("journalise un rejet primitif et reste cohérent si le reçu disparaît après l'envoi", async () => {
    process.env.TELEGRAM_ALLOWED_CHAT_IDS = "555";
    _resetAllowedChatIds();
    setTelegramClient({
      async sendMessage() {
        throw "transport interrompu sans objet Error";
      },
      async editMessageReplyMarkup() { return {}; },
      async editMessageText() { return {}; },
      async answerCallbackQuery() { return {}; },
    } as never);
    const failed = await requestDurableApproval({ id: "notify-primitive-fail", ...base });
    assert.equal(failed.tg_chat_id, null);
    assert.equal(auditCount("telegram.send_failed", "notify-primitive-fail"), 1);

    process.env.TELEGRAM_ALLOWED_CHAT_IDS = "666";
    _resetAllowedChatIds();
    let deletions = 0;
    setTelegramClient({
      async sendMessage() {
        const deleted = db.prepare("DELETE FROM approvals WHERE id = ?")
          .run("notify-delete-after-send");
        deletions += Number(deleted.changes);
        return { message_id: 66, chat: { id: 666 } };
      },
      async editMessageReplyMarkup() { return {}; },
      async editMessageText() { return {}; },
      async answerCallbackQuery() { return {}; },
    } as never);
    const raced = await requestDurableApproval({ id: "notify-delete-after-send", ...base });
    assert.equal(deletions, 1);
    assert.equal(raced.id, "notify-delete-after-send");
    assert.equal(raced.tg_chat_id, null, "le fallback rend le reçu initial non attaché");
    assert.equal(getApproval("notify-delete-after-send"), null);
  });
});
