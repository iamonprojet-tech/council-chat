// S.6 — identité de l'expéditeur Telegram vérifiée avant toute action : un
// inconnu (même dans un chat autorisé) n'obtient ni réponse ni effet, un
// callback rejoué depuis un autre chat est refusé, et sans identité configurée
// tout est refusé. Faux client, aucun réseau.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { TelegramUpdate } from "./types.ts";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-handlers-identity-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
const PRIVATE = 860684596;
const GROUP = -1001;
const STRANGER = 42;
process.env.TELEGRAM_ALLOWED_CHAT_IDS = `${PRIVATE},${GROUP}`;
process.env.TELEGRAM_ALLOWED_USER_IDS = String(PRIVATE);

const db = await import("../db.ts");
const store = await import("../questions/store.ts");
const { attachTelegramMessage, createApproval, decideApproval, getApproval } = await import("./approvals.ts");
const { _resetAllowedChatIds } = await import("./auth.ts");
const { handleUpdate } = await import("./handlers.ts");

after(() => {
  store._resetQuestionsRuntimeForTest();
  try { db.db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

let sent: Array<{ chat_id: number; text: string; reply_markup?: unknown }>;
let answers: string[];
let cleared: Array<{ chat_id: number; message_id: number }>;
const client = {
  async sendMessage(p: { chat_id: number; text: string }) {
    sent.push(p);
    return { message_id: 900 + sent.length, chat: { id: p.chat_id } };
  },
  async editMessageText() { return {}; },
  async editMessageReplyMarkup(p: { chat_id: number; message_id: number }) { cleared.push(p); return {}; },
  async answerCallbackQuery(p: { text?: string }) { answers.push(p.text ?? ""); return {}; },
} as unknown as Parameters<typeof handleUpdate>[1];

beforeEach(() => {
  sent = [];
  answers = [];
  cleared = [];
  store._resetQuestionsRuntimeForTest();
  db.setSetting("ask_human.auto_resume", "false");
});

let nextMsgId = 100;
function askIn(chatId: number): { id: string; msgId: number } {
  const conv = db.createConversation("c", "direct", null);
  const r = store.askQuestion({ conversationId: conv.id, question: "Quel ton ?", options: ["sobre", "punchy"] });
  if (!r.ok) throw new Error(r.error);
  const msgId = nextMsgId++;
  attachTelegramMessage(r.question.id, chatId, msgId);
  return { id: r.question.id, msgId };
}

function chatType(chatId: number): string {
  return chatId === GROUP ? "supergroup" : "private";
}

function text(body: string, chatId: number, userId: number, replyTo?: number): TelegramUpdate {
  return {
    update_id: 1,
    message: {
      message_id: 500,
      date: 0,
      chat: { id: chatId, type: chatType(chatId) },
      from: { id: userId, is_bot: false },
      text: body,
      ...(replyTo === undefined ? {} : { reply_to_message: { message_id: replyTo } }),
    },
  };
}

function click(data: string, chatId: number, userId: number, msgId = 100): TelegramUpdate {
  return {
    update_id: 2,
    callback_query: {
      id: "cb",
      from: { id: userId, is_bot: false },
      message: { message_id: msgId, date: 0, chat: { id: chatId, type: chatType(chatId) } },
      data,
    },
  };
}

function unauthorizedAudits(): Array<Record<string, unknown>> {
  return db.listAuditEvents(200)
    .filter((e) => e.kind === "telegram.unauthorized")
    .map((e) => e.payload as Record<string, unknown>);
}

describe("expéditeur non autorisé dans un chat autorisé", () => {
  it("commande et texte libre : aucune réponse, aucun effet, rejet audité sans le texte", async () => {
    await handleUpdate(text("/status", GROUP, STRANGER), client);
    await handleUpdate(text("mon secret", GROUP, STRANGER), client);
    assert.equal(sent.length, 0);
    assert.ok(unauthorizedAudits().every((p) => !JSON.stringify(p).includes("secret")));
    assert.equal(unauthorizedAudits()[0]?.context, "message");
  });

  it("update sans expéditeur : refusé et audité", async () => {
    const update = text("/status", GROUP, STRANGER);
    delete update.message!.from;
    await handleUpdate(update, client);
    assert.equal(sent.length, 0);
    assert.equal(unauthorizedAudits()[0]?.context, "no_sender");
  });

  it("réponse à une question : rien n'est enregistré", async () => {
    const q = askIn(GROUP);
    await handleUpdate(text("punchy", GROUP, STRANGER, q.msgId), client);
    assert.equal(store.getQuestion(q.id)?.status, "pending");
    assert.equal(sent.length, 0);
  });

  it("bouton d'option ou d'approbation : refusé, rien n'est décidé", async () => {
    const q = askIn(GROUP);
    await handleUpdate(click(`q:${q.id}:0`, GROUP, STRANGER, q.msgId), client);
    assert.equal(store.getQuestion(q.id)?.status, "pending");
    const a = createApproval({ kind: "test", subject: "s" });
    attachTelegramMessage(a.id, GROUP, 300);
    await handleUpdate(click(`approval:${a.id}:approve`, GROUP, STRANGER, 300), client);
    assert.equal(getApproval(a.id)?.status, "pending");
    assert.deepEqual(answers, ["Non autorisé", "Non autorisé"]);
  });
});

describe("expéditeur autorisé", () => {
  it("répond à une question par bouton, inchangé", async () => {
    const q = askIn(PRIVATE);
    await handleUpdate(click(`q:${q.id}:1`, PRIVATE, PRIVATE, q.msgId), client);
    assert.equal(store.getQuestion(q.id)?.answer, "punchy");
    assert.deepEqual(answers, ["Réponse enregistrée"]);
  });

  it("répond à une question par reply, inchangé", async () => {
    const q = askIn(GROUP);
    await handleUpdate(text("sobre", GROUP, PRIVATE, q.msgId), client);
    assert.equal(store.getQuestion(q.id)?.answer, "sobre");
  });
});

describe("rejeu d'un callback_data valide depuis un autre chat", () => {
  it("question posée en privé, bouton rejoué dans le groupe : refusé", async () => {
    const q = askIn(PRIVATE);
    await handleUpdate(click(`q:${q.id}:0`, GROUP, PRIVATE, q.msgId), client);
    assert.equal(store.getQuestion(q.id)?.status, "pending");
    assert.deepEqual(answers, ["Non autorisé"]);
  });

  it("approbation attachée en privé, bouton rejoué dans le groupe : refusé", async () => {
    const a = createApproval({ kind: "test", subject: "s" });
    attachTelegramMessage(a.id, PRIVATE, 301);
    await handleUpdate(click(`approval:${a.id}:approve`, GROUP, PRIVATE, 301), client);
    assert.equal(getApproval(a.id)?.status, "pending");
    assert.deepEqual(answers, ["Non autorisé"]);
    assert.equal(unauthorizedAudits()[0]?.context, "callback_origin_mismatch");
  });

  it("/approvals déplace l'origine des boutons vers le chat qui le demande", async () => {
    const a = createApproval({ kind: "test", subject: "ailleurs" });
    attachTelegramMessage(a.id, PRIVATE, 302);
    await handleUpdate(text("/approvals", GROUP, PRIVATE), client);
    assert.ok(sent.find((m) => m.text.includes(a.id))?.reply_markup);
    assert.equal(getApproval(a.id)?.tg_chat_id, GROUP);
    assert.ok(cleared.some((c) => c.chat_id === PRIVATE && c.message_id === 302), "ancien clavier retiré");
    await handleUpdate(click(`approval:${a.id}:defer`, PRIVATE, PRIVATE, 302), client);
    assert.equal(getApproval(a.id)?.status, "pending");
    assert.deepEqual(answers, ["Non autorisé"]);
  });

  it("ancien bouton dans le même chat après /approvals : refusé", async () => {
    const a = createApproval({ kind: "test", subject: "même chat" });
    attachTelegramMessage(a.id, PRIVATE, 304);
    await handleUpdate(text("/approvals", PRIVATE, PRIVATE), client);
    await handleUpdate(click(`approval:${a.id}:defer`, PRIVATE, PRIVATE, 304), client);
    assert.equal(getApproval(a.id)?.status, "pending");
    assert.deepEqual(answers, ["Non autorisé"]);
  });

  it("/approvals : approbation décidée pendant l'envoi, clavier retiré", async () => {
    const a = createApproval({ kind: "test", subject: "course" });
    const racing = {
      ...client,
      async sendMessage(p: { chat_id: number; text: string }) {
        if (p.text.includes(a.id)) decideApproval(a.id, "reject", { actor: "cockpit" });
        return client.sendMessage(p);
      },
    } as unknown as typeof client;
    await handleUpdate(text("/approvals", PRIVATE, PRIVATE), racing);
    assert.equal(getApproval(a.id)?.tg_chat_id, null);
    assert.ok(cleared.some((c) => c.chat_id === PRIVATE && c.message_id > 900), "nouveau clavier retiré");
  });

  it("bouton d'une approbation jamais attachée : refusé", async () => {
    const a = createApproval({ kind: "test", subject: "orpheline" });
    await handleUpdate(click(`approval:${a.id}:approve`, PRIVATE, PRIVATE, 303), client);
    assert.equal(getApproval(a.id)?.status, "pending");
    assert.deepEqual(answers, ["Non autorisé"]);
  });
});

describe("identité autorisée absente : fermé par défaut", () => {
  it("aucun chat ni utilisateur configuré : tout est refusé", async () => {
    const saved = { ...process.env };
    process.env.TELEGRAM_ALLOWED_CHAT_IDS = "";
    process.env.TELEGRAM_ALLOWED_USER_IDS = "";
    _resetAllowedChatIds();
    try {
      const q = askIn(PRIVATE);
      await handleUpdate(text("/status", PRIVATE, PRIVATE), client);
      await handleUpdate(click(`q:${q.id}:0`, PRIVATE, PRIVATE, q.msgId), client);
      assert.equal(sent.length, 0);
      assert.equal(store.getQuestion(q.id)?.status, "pending");
    } finally {
      process.env.TELEGRAM_ALLOWED_CHAT_IDS = saved.TELEGRAM_ALLOWED_CHAT_IDS;
      process.env.TELEGRAM_ALLOWED_USER_IDS = saved.TELEGRAM_ALLOWED_USER_IDS;
      _resetAllowedChatIds();
    }
  });

  it("sans liste d'utilisateurs, chat privé seulement et expéditeur = titulaire du chat", async () => {
    process.env.TELEGRAM_ALLOWED_USER_IDS = "";
    _resetAllowedChatIds();
    try {
      await handleUpdate(text("/status", PRIVATE, STRANGER), client);
      await handleUpdate(text("/status", GROUP, PRIVATE), client);
      assert.equal(sent.length, 0);
      await handleUpdate(text("/status", PRIVATE, PRIVATE), client);
      assert.equal(sent.length, 1);
    } finally {
      process.env.TELEGRAM_ALLOWED_USER_IDS = String(PRIVATE);
      _resetAllowedChatIds();
    }
  });
});
