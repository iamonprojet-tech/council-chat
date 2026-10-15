// Spec 006 — réponse à une question depuis Telegram : clic sur une option
// (callback q:<id>:<index>) ou texte en reply au message de la question. Un
// texte sans reply, ou en reply à autre chose, suit le flux normal. Faux client,
// aucun réseau, aucun spawn.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { TelegramMessage, TelegramUpdate } from "./types.ts";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-handlers-question-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.TELEGRAM_ALLOWED_CHAT_IDS = "860684596";
process.env.TELEGRAM_ALLOWED_USER_IDS = "860684596";

const db = await import("../db.ts");
const store = await import("../questions/store.ts");
const { attachTelegramMessage, createApproval } = await import("./approvals.ts");
const { answerQuestionFromReply, handleUpdate, questionCopyText, questionKeyboard, questionMessageText } =
  await import("./handlers.ts");

after(() => {
  store._resetQuestionsRuntimeForTest();
  try { db.db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

const CHAT_ID = 860684596;
const USER_ID = 860684596;
const QUESTION_MSG_ID = 77;

interface Recorded {
  sent: Array<{ chat_id: number; text: string; reply_to_message_id?: number; reply_markup?: unknown }>;
  edits: Array<{ message_id: number; text: string }>;
  answers: Array<{ text: string; alert: boolean }>;
}
let recorded: Recorded;

function makeClient() {
  return {
    async sendMessage(p: Recorded["sent"][number]) {
      recorded.sent.push(p);
      return { message_id: 900 + recorded.sent.length, chat: { id: p.chat_id } };
    },
    async editMessageText(p: { message_id: number; text: string }) { recorded.edits.push(p); return {}; },
    async editMessageReplyMarkup() { return {}; },
    async answerCallbackQuery(p: { text?: string; show_alert?: boolean }) {
      recorded.answers.push({ text: p.text ?? "", alert: p.show_alert === true });
      return {};
    },
  } as unknown as Parameters<typeof handleUpdate>[1];
}

beforeEach(() => {
  recorded = { sent: [], edits: [], answers: [] };
  store._resetQuestionsRuntimeForTest();
  db.setSetting("ask_human.auto_resume", "false");
});

// Telegram ne réutilise jamais un message_id dans un chat : chaque question
// posée ici reçoit le sien.
let nextMessageId = QUESTION_MSG_ID;

function askAttached(options: string[] = ["sobre", "punchy"]): { id: string; conversationId: string; msgId: number } {
  const conv = db.createConversation("c", "direct", null);
  const r = store.askQuestion({ conversationId: conv.id, question: "Quel ton ?", options });
  if (!r.ok) throw new Error(r.error);
  const msgId = nextMessageId++;
  attachTelegramMessage(r.question.id, CHAT_ID, msgId);
  return { id: r.question.id, conversationId: conv.id, msgId };
}

// S.6 — le bouton cliqué est sur le message de la dernière question posée.
function callback(data: string, userId = USER_ID, msgId = nextMessageId - 1): TelegramUpdate {
  return {
    update_id: 1,
    callback_query: {
      id: "cb1",
      from: { id: userId, is_bot: false, username: "bibi" },
      message: { message_id: msgId, date: 0, chat: { id: CHAT_ID, type: "private" } },
      data,
    },
  };
}

function message(text: string, replyTo?: number, userId = USER_ID): TelegramMessage {
  return {
    message_id: 500,
    date: 0,
    chat: { id: CHAT_ID, type: "private" },
    from: { id: userId, is_bot: false, username: "bibi" },
    text,
    ...(replyTo === undefined ? {} : { reply_to_message: { message_id: replyTo } }),
  };
}

describe("clavier et texte de la question", () => {
  it("un bouton par option, callback q:<id>:<index> ; aucun clavier sans option", () => {
    assert.deepEqual(questionKeyboard({ id: "qABC", options: ["a", "b"] }), {
      inline_keyboard: [[{ text: "a", callback_data: "q:qABC:0" }], [{ text: "b", callback_data: "q:qABC:1" }]],
    });
    assert.equal(questionKeyboard({ id: "qABC", options: [] }), undefined);
    const withOptions = questionMessageText({ id: "qABC", question: "Q <b>brut</b> ?", options: ["a"] });
    assert.match(withOptions, /^Question de boby — qABC\nQ <b>brut<\/b> \?\n\n/);
    assert.match(withOptions, /Choisis une option/);
    assert.match(questionMessageText({ id: "qABC", question: "Q ?", options: [] }), /Réponds à ce message/);
  });

  it("la copie pour les autres chats est informative : options en texte, aucune invite à répondre", () => {
    const copy = questionCopyText({ id: "qABC", question: "Q <b>brut</b> ?", options: ["a", "b"] });
    assert.match(copy, /^Question de boby — qABC\nQ <b>brut<\/b> \?\n\nOptions : a · b\n/);
    assert.match(copy, /Copie informative/);
    assert.doesNotMatch(copy, /Choisis une option|Réponds à ce message|réponds à ce message/);
    const bare = questionCopyText({ id: "qABC", question: "Q ?", options: [] });
    assert.doesNotMatch(bare, /Options :/);
    assert.match(bare, /Copie informative/);
  });
});

describe("clic sur une option", () => {
  it("enregistre l'option, pose le message, fige le message Telegram, accuse réception", async () => {
    const { id, conversationId, msgId } = askAttached();
    await handleUpdate(callback(`q:${id}:1`), makeClient());
    const q = store.getQuestion(id)!;
    assert.equal(q.status, "answered");
    assert.equal(q.answer, "punchy");
    assert.equal(q.answered_by, `telegram:${USER_ID}`);
    const msgs = db.listMessages(conversationId);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0]!.content, "Réponse à la question « Quel ton ? » : punchy");
    assert.deepEqual(msgs[0]!.meta, { question_id: id });
    assert.deepEqual(recorded.answers, [{ text: "Réponse enregistrée", alert: false }]);
    assert.equal(recorded.edits.length, 1);
    assert.equal(recorded.edits[0]!.message_id, msgId);
    assert.match(recorded.edits[0]!.text, /Réponse enregistrée : punchy/);

    // Double clic : rien de plus n'est écrit.
    await handleUpdate(callback(`q:${id}:0`), makeClient());
    assert.deepEqual(recorded.answers.at(-1), { text: "Déjà close (answered)", alert: true });
    assert.equal(db.listMessages(conversationId).length, 1);
    assert.equal(store.getQuestion(id)?.answer, "punchy");
  });

  it("course perdue entre la lecture et l'écriture : refus explicite, clavier conservé", async () => {
    const { id, conversationId } = askAttached();
    db.db.exec(`
      CREATE TRIGGER coverage_question_cb_race
      BEFORE UPDATE ON approvals
      WHEN NEW.status = 'answered' AND OLD.id = '${id}'
      BEGIN SELECT RAISE(IGNORE); END;
    `);
    try {
      await handleUpdate(callback(`q:${id}:0`), makeClient());
    } finally {
      db.db.exec("DROP TRIGGER coverage_question_cb_race");
    }
    assert.deepEqual(recorded.answers, [{ text: "Refusé : question déjà close", alert: true }]);
    assert.equal(recorded.edits.length, 0);
    assert.equal(db.listMessages(conversationId).length, 0);
  });

  it("option hors liste, question inconnue, acteur non autorisé : rien n'est consommé", async () => {
    const { id, conversationId } = askAttached();
    await handleUpdate(callback(`q:${id}:5`), makeClient());
    assert.deepEqual(recorded.answers.at(-1), { text: "Option inconnue", alert: true });
    await handleUpdate(callback("q:inconnue1:0"), makeClient());
    assert.deepEqual(recorded.answers.at(-1), { text: "Question introuvable", alert: true });
    await handleUpdate(callback(`q:${id}:0`, 123), makeClient());
    assert.deepEqual(recorded.answers.at(-1), { text: "Non autorisé", alert: true });
    assert.equal(store.getQuestion(id)?.status, "pending");
    assert.equal(db.listMessages(conversationId).length, 0);
    assert.equal(recorded.edits.length, 0);
  });
});

describe("texte en reply", () => {
  it("reply au message de la question → réponse enregistrée et accusée", async () => {
    const { id, conversationId, msgId } = askAttached([]);
    await handleUpdate({ update_id: 2, message: message("  bleu nuit  ", msgId) }, makeClient());
    const q = store.getQuestion(id)!;
    assert.equal(q.status, "answered");
    assert.equal(q.answer, "bleu nuit");
    assert.equal(db.listMessages(conversationId)[0]?.content, "Réponse à la question « Quel ton ? » : bleu nuit");
    assert.deepEqual(recorded.sent.map((s) => [s.text, s.reply_to_message_id]), [["Réponse enregistrée.", 500]]);
    assert.equal(recorded.edits[0]!.message_id, msgId);
    assert.match(recorded.edits[0]!.text, /Réponse enregistrée : bleu nuit/);

    // Second reply sur la même question : refusé, un seul message.
    await handleUpdate({ update_id: 3, message: message("rouge", msgId) }, makeClient());
    assert.match(recorded.sent.at(-1)!.text, /^Réponse refusée : question déjà close/);
    assert.equal(db.listMessages(conversationId).length, 1);
  });

  it("réponse trop longue refusée, question toujours ouverte ; acteur non autorisé refusé", async () => {
    const { id, msgId } = askAttached([]);
    await handleUpdate({ update_id: 4, message: message("x".repeat(2001), msgId) }, makeClient());
    assert.match(recorded.sent.at(-1)!.text, /^Réponse refusée : réponse : texte de 1 à 2000/);
    assert.equal(store.getQuestion(id)?.status, "pending");
    await handleUpdate({ update_id: 5, message: message("ok", msgId, 123) }, makeClient());
    assert.equal(recorded.sent.length, 1, "S.6 : refus silencieux");
    assert.equal(store.getQuestion(id)?.status, "pending");
  });

  it("sans reply, ou en reply à un autre message, le flux conversationnel continue", async () => {
    askAttached([]);
    const client = makeClient();
    assert.equal(await answerQuestionFromReply(message("bleu"), "bleu", client), false);
    assert.equal(await answerQuestionFromReply(message("bleu", 12345), "bleu", client), false);
    assert.equal(recorded.sent.length, 0);
    // Via handleUpdate : une commande en reply à un message quelconque est traitée normalement.
    await handleUpdate({ update_id: 6, message: message("/help", 12345) }, client);
    assert.equal(recorded.sent.length, 1);
    assert.match(recorded.sent[0]!.text, /^Commandes disponibles/);
  });

  it("une édition Telegram en panne n'empêche ni la réponse ni l'accusé, et est auditée", async () => {
    const { id, msgId } = askAttached([]);
    const client = makeClient();
    (client as unknown as { editMessageText: () => Promise<never> }).editMessageText = async () => {
      throw new Error("message introuvable");
    };
    await handleUpdate({ update_id: 8, message: message("ok quand même", msgId) }, client);
    assert.equal(store.getQuestion(id)?.answer, "ok quand même");
    assert.equal(recorded.sent.at(-1)!.text, "Réponse enregistrée.");
    const audited = db.db.prepare(
      "SELECT COUNT(*) AS n FROM audit_events WHERE kind = 'telegram.send_failed' AND payload_json LIKE ?",
    ).get(`%question_close%${id}%`) as { n: number };
    assert.equal(audited.n, 1);
  });

  it("/approvals ne liste pas les questions ouvertes", async () => {
    askAttached();
    await handleUpdate({ update_id: 7, message: message("/approvals") }, makeClient());
    assert.deepEqual(recorded.sent.map((s) => s.text), ["Aucune approval en attente."]);
  });

  it("/approvals et /status : six questions récentes (deux fils) ne masquent pas une décision plus ancienne", async () => {
    const decision = createApproval({ kind: "deploy", subject: "Livrer la landing" });
    db.db.prepare("UPDATE approvals SET created_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", decision.id);
    // Quota = 3 par conversation : deux fils suffisent à dépasser la limite de 5 de /approvals.
    const a = db.createConversation("a", "direct", null).id;
    const b = db.createConversation("b", "direct", null).id;
    for (const c of [a, a, a, b, b, b]) {
      const r = store.askQuestion({ conversationId: c, question: "Quel ton ?" });
      assert.equal(r.ok, true);
    }
    await handleUpdate({ update_id: 9, message: message("/approvals") }, makeClient());
    assert.deepEqual(recorded.sent.map((s) => s.text), [
      `Approval ${decision.id} — Livrer la landing\nrequested: 2020-01-01T00:00:00.000Z`,
    ]);
    assert.ok(recorded.sent[0]!.reply_markup, "la décision garde ses boutons approve/reject");

    recorded.sent = [];
    await handleUpdate({ update_id: 10, message: message("/status") }, makeClient());
    assert.match(recorded.sent[0]!.text, /pending approvals: 1\n/, "les questions ouvertes ne sont pas des approvals");
  });
});
