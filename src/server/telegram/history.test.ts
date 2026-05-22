// Tests pour history.ts (historique conversationnel Telegram).
//
// On utilise une DB tmp (BOBY_DB_PATH override) pour isolation.
// Couvre : append + retention cap, get (ordre asc), format, clear.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-history-test-"));
process.env.BOBY_DB_PATH = join(TMP, "history.sqlite");

const { db } = await import("../db.ts");
const {
  appendChatMessage,
  clearChatHistory,
  formatHistoryForPrompt,
  getRecentChatMessages,
} = await import("./history.ts");

before(() => {
  // Sanity : table créée par le schema bootstrap dans db.ts
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='telegram_chat_history'")
    .all() as Array<{ name: string }>;
  assert.ok(tables.length === 1, "table telegram_chat_history pas créée");
});

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
});

describe("appendChatMessage + getRecentChatMessages", () => {
  it("stocke et retourne un message user", () => {
    const chatId = 1001;
    clearChatHistory(chatId);
    appendChatMessage(chatId, "user", "hello");
    const msgs = getRecentChatMessages(chatId);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0]!.role, "user");
    assert.equal(msgs[0]!.content, "hello");
  });

  it("retourne dans l'ordre ascendant (vieux → récent)", () => {
    const chatId = 1002;
    clearChatHistory(chatId);
    appendChatMessage(chatId, "user", "msg1");
    appendChatMessage(chatId, "assistant", "réponse1");
    appendChatMessage(chatId, "user", "msg2");
    appendChatMessage(chatId, "assistant", "réponse2");
    const msgs = getRecentChatMessages(chatId);
    assert.equal(msgs.length, 4);
    assert.equal(msgs[0]!.content, "msg1");
    assert.equal(msgs[1]!.content, "réponse1");
    assert.equal(msgs[2]!.content, "msg2");
    assert.equal(msgs[3]!.content, "réponse2");
  });

  it("isole les chat_ids différents", () => {
    clearChatHistory(2001);
    clearChatHistory(2002);
    appendChatMessage(2001, "user", "alice");
    appendChatMessage(2002, "user", "bob");
    assert.equal(getRecentChatMessages(2001).length, 1);
    assert.equal(getRecentChatMessages(2002).length, 1);
    assert.equal(getRecentChatMessages(2001)[0]!.content, "alice");
    assert.equal(getRecentChatMessages(2002)[0]!.content, "bob");
  });

  it("respecte le limit (default 10)", () => {
    const chatId = 3001;
    clearChatHistory(chatId);
    for (let i = 0; i < 20; i++) {
      appendChatMessage(chatId, "user", `msg-${i}`);
    }
    const msgs = getRecentChatMessages(chatId);
    assert.equal(msgs.length, 10);
    // Doit retourner les 10 plus récents : msg-10 à msg-19
    assert.equal(msgs[0]!.content, "msg-10");
    assert.equal(msgs[9]!.content, "msg-19");
  });

  it("retention cap : ne garde que MAX_HISTORY_MESSAGES (50) en DB", () => {
    const chatId = 4001;
    clearChatHistory(chatId);
    for (let i = 0; i < 80; i++) {
      appendChatMessage(chatId, "user", `m-${i}`);
    }
    const rows = db
      .prepare("SELECT COUNT(*) as c FROM telegram_chat_history WHERE chat_id = ?")
      .get(chatId) as { c: number };
    assert.equal(rows.c, 50);
  });

  it("tronque les contenus très longs (cap 2000 chars)", () => {
    const chatId = 5001;
    clearChatHistory(chatId);
    const huge = "x".repeat(5000);
    appendChatMessage(chatId, "assistant", huge);
    const msgs = getRecentChatMessages(chatId);
    assert.ok(msgs[0]!.content.length <= 2000);
    assert.match(msgs[0]!.content, /tronqué/);
  });
});

describe("formatHistoryForPrompt", () => {
  it("retourne string vide si pas d'historique", () => {
    assert.equal(formatHistoryForPrompt([]), "");
  });

  it("formate avec labels [Bibi] et [Boby]", () => {
    const chatId = 6001;
    clearChatHistory(chatId);
    appendChatMessage(chatId, "user", "salut");
    appendChatMessage(chatId, "assistant", "yo");
    const out = formatHistoryForPrompt(getRecentChatMessages(chatId));
    assert.match(out, /\[Bibi\] salut/);
    assert.match(out, /\[Boby\] yo/);
    assert.match(out, /Historique récent/);
  });
});

describe("clearChatHistory", () => {
  it("supprime tous les messages d'un chat", () => {
    const chatId = 7001;
    appendChatMessage(chatId, "user", "x");
    appendChatMessage(chatId, "user", "y");
    const removed = clearChatHistory(chatId);
    assert.equal(removed, 2);
    assert.equal(getRecentChatMessages(chatId).length, 0);
  });

  it("retourne 0 si pas d'historique à clear", () => {
    const removed = clearChatHistory(99999);
    assert.equal(removed, 0);
  });
});
