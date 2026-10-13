// Spec 006 — livraison Telegram d'une question : options en boutons, invite
// « réponds à ce message » sinon, un seul message attaché, pannes journalisées.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-notify-question-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.NODE_ENV = "test";

const { db, createConversation } = await import("../db.ts");
const { askQuestion, getQuestion } = await import("../questions/store.ts");
const { _resetAllowedChatIds } = await import("./auth.ts");
const { notifyQuestion, setTelegramClient } = await import("./notify.ts");

after(() => {
  setTelegramClient(null);
  delete process.env.TELEGRAM_ALLOWED_CHAT_IDS;
  _resetAllowedChatIds();
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

interface Sent { chat_id: number; text: string; reply_markup?: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> } }

function clientSending(sent: Sent[], failOn: (chatId: number) => boolean = () => false) {
  return {
    async sendMessage(input: Sent) {
      if (failOn(input.chat_id)) throw new Error(`chat ${input.chat_id} injoignable`);
      sent.push(input);
      return { message_id: 100 + sent.length, chat: { id: input.chat_id } };
    },
    async editMessageReplyMarkup() { return {}; },
    async editMessageText() { return {}; },
    async answerCallbackQuery() { return {}; },
  } as never;
}

function auditCount(event: string, needle: string): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE kind = ? AND payload_json LIKE ?")
    .get(event, `%${needle}%`) as { n: number }).n;
}

function question(options: string[]) {
  const conv = createConversation("c", "direct", null);
  const r = askQuestion({ conversationId: conv.id, question: "Quel ton ?", options });
  if (!r.ok) throw new Error(r.error);
  return r.question;
}

describe("notify.notifyQuestion", () => {
  it("diffère sans client ou sans chat autorisé, et l'audite", async () => {
    setTelegramClient(null);
    delete process.env.TELEGRAM_ALLOWED_CHAT_IDS;
    _resetAllowedChatIds();
    const q = question([]);
    assert.equal(await notifyQuestion(q), false);
    assert.equal(auditCount("question.delivery_deferred", q.id), 1);
    setTelegramClient(clientSending([]));
    assert.equal(await notifyQuestion(q), false);
    assert.equal(auditCount("question.delivery_deferred", q.id), 2);
    assert.equal(getQuestion(q.id)?.tg_message_id, null);
  });

  it("boutons d'options sur le premier chat seulement, texte brut, message attaché ; copie informative ailleurs", async () => {
    process.env.TELEGRAM_ALLOWED_CHAT_IDS = "111,222";
    _resetAllowedChatIds();
    const sent: Sent[] = [];
    setTelegramClient(clientSending(sent));
    const q = question(["sobre", "punchy"]);
    assert.equal(await notifyQuestion(q), true);
    assert.deepEqual(sent.map((s) => s.chat_id), [111, 222]);
    assert.deepEqual(sent[0]!.reply_markup, {
      inline_keyboard: [[{ text: "sobre", callback_data: `q:${q.id}:0` }], [{ text: "punchy", callback_data: `q:${q.id}:1` }]],
    });
    assert.match(sent[0]!.text, /Question de boby — /);
    assert.match(sent[0]!.text, /Quel ton \?/);
    assert.match(sent[0]!.text, /Choisis une option/);
    assert.ok(!("parse_mode" in sent[0]!), "texte brut : jamais de parse_mode");
    // Le second chat n'est pas attaché : un reply y suivrait le flux conversationnel.
    // Il ne reçoit donc ni clavier ni invite, mais une copie qui le dit.
    assert.equal(sent[1]!.reply_markup, undefined);
    assert.match(sent[1]!.text, /Quel ton \?/);
    assert.match(sent[1]!.text, /Options : sobre · punchy/);
    assert.match(sent[1]!.text, /Copie informative/);
    assert.doesNotMatch(sent[1]!.text, /Choisis une option|éponds à ce message/);
    assert.ok(!("parse_mode" in sent[1]!), "texte brut : jamais de parse_mode");
    const stored = getQuestion(q.id)!;
    assert.equal(stored.tg_chat_id, 111);
    assert.equal(stored.tg_message_id, 101);
  });

  it("sans option : invite à répondre sur le premier chat livré ; chat en panne journalisé ; copie ensuite", async () => {
    process.env.TELEGRAM_ALLOWED_CHAT_IDS = "333,444,555";
    _resetAllowedChatIds();
    const sent: Sent[] = [];
    setTelegramClient(clientSending(sent, (chatId) => chatId === 333));
    const q = question([]);
    assert.equal(await notifyQuestion(q), true);
    assert.deepEqual(sent.map((s) => s.chat_id), [444, 555]);
    assert.equal(sent[0]!.reply_markup, undefined);
    assert.match(sent[0]!.text, /Réponds à ce message/);
    assert.equal(getQuestion(q.id)?.tg_chat_id, 444, "le premier chat effectivement livré porte la question");
    assert.equal(sent[1]!.reply_markup, undefined);
    assert.match(sent[1]!.text, /Copie informative/);
    assert.doesNotMatch(sent[1]!.text, /éponds à ce message|Options :/);
    assert.equal(auditCount("telegram.send_failed", q.id), 1);
  });
});
