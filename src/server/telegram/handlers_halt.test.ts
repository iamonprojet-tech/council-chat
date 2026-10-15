// Kill switch d'autonomie depuis Telegram : /halt pose le flag global,
// /resume (sans argument) le lève. Réservé aux acteurs autorisés, audité.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-handlers-halt-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.TELEGRAM_ALLOWED_CHAT_IDS = "777";
process.env.TELEGRAM_ALLOWED_USER_IDS = "42";
process.env.NODE_ENV = "test";

const { db, listAuditEvents } = await import("../db.ts");
const { isAutonomyHalted, setAutonomyHalt } = await import("../autonomy/halt.ts");
const { handleUpdate, setBotUsername } = await import("./handlers.ts");
const { createConversation } = await import("../db.ts");
const { askQuestion, getQuestion } = await import("../questions/store.ts");
const { attachTelegramMessage } = await import("./approvals.ts");

const sent: string[] = [];
const client = {
  async sendMessage(input: { text: string }) {
    sent.push(input.text);
    return { message_id: sent.length, chat: { id: 777 } };
  },
} as never;

after(() => {
  try {
    db.close();
  } catch {
    // ignore
  }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

function textUpdate(text: string, userId: number, chatId = 777) {
  return {
    update_id: Date.now(),
    message: {
      message_id: 1,
      date: Math.floor(Date.now() / 1000),
      chat: { id: chatId, type: "private" },
      from: { id: userId, is_bot: false },
      text,
    },
  };
}

function haltAudits(): Array<{ actor: string; halted: boolean }> {
  return listAuditEvents(500)
    .filter((e) => e.kind === "autonomy.halt")
    .map((e) => ({ actor: e.actor, halted: (e.payload as { halted: boolean }).halted }));
}

beforeEach(() => {
  setAutonomyHalt(false, "test");
  sent.length = 0;
});

describe("Telegram /halt et /resume", () => {
  it("/halt pose le kill switch et l'audite au nom de l'acteur Telegram", async () => {
    await handleUpdate(textUpdate("/halt", 42), client);
    assert.equal(isAutonomyHalted(), true);
    assert.match(sent.at(-1) ?? "", /Autonomie suspendue/);
    assert.deepEqual(haltAudits()[0], { actor: "telegram:42", halted: true });
  });

  it("/resume sans argument lève le kill switch posé et l'audite", async () => {
    setAutonomyHalt(true, "test");
    await handleUpdate(textUpdate("/resume", 42), client);
    assert.equal(isAutonomyHalted(), false);
    assert.match(sent.at(-1) ?? "", /Autonomie rétablie/);
    assert.deepEqual(haltAudits()[0], { actor: "telegram:42", halted: false });
  });

  it("refuse /halt et /resume à un acteur non autorisé", async () => {
    await handleUpdate(textUpdate("/halt", 99), client);
    assert.equal(isAutonomyHalted(), false);
    assert.equal(sent.length, 0, "S.6 : refus silencieux");

    setAutonomyHalt(true, "test");
    await handleUpdate(textUpdate("/resume", 99), client);
    assert.equal(isAutonomyHalted(), true);
    assert.equal(sent.length, 0, "S.6 : refus silencieux");
  });

  it("ignore un chat hors liste blanche", async () => {
    await handleUpdate(textUpdate("/halt", 42, 555), client);
    assert.equal(isAutonomyHalted(), false);
    assert.equal(sent.length, 0);
  });

  it("/resume sans argument hors halt garde l'usage de reprise de job", async () => {
    await handleUpdate(textUpdate("/resume", 42), client);
    assert.equal(isAutonomyHalted(), false);
    assert.equal(sent.at(-1), "Usage : /resume <id complet ou préfixe unique>");
  });

  it("/halt envoyé en réponse à une question pose le halt, sans répondre à la question", async () => {
    const conversation = createConversation("halt-reply", "direct");
    const asked = askQuestion({ conversationId: conversation.id, question: "On continue ?" });
    assert.ok(asked.ok);
    attachTelegramMessage(asked.question.id, 777, 4242);
    const update = textUpdate("/halt", 42);
    (update.message as Record<string, unknown>).reply_to_message = {
      message_id: 4242,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 777, type: "private" },
      text: "Question de boby",
    };
    await handleUpdate(update, client);
    assert.equal(isAutonomyHalted(), true);
    assert.equal(getQuestion(asked.question.id)?.status, "pending");
  });

  it("accepte la forme adressée à ce bot, ignore celle d'un autre bot", async () => {
    setBotUsername("boby_bot");
    try {
      await handleUpdate(textUpdate("/halt@other_bot", 42), client);
      assert.equal(isAutonomyHalted(), false);

      await handleUpdate(textUpdate("/halt@Boby_Bot", 42), client);
      assert.equal(isAutonomyHalted(), true);

      await handleUpdate(textUpdate("/resume@boby_bot", 42), client);
      assert.equal(isAutonomyHalted(), false);
    } finally {
      setBotUsername(null);
    }
  });

  it("un accusé en échec est audité sans annuler l'arrêt", async () => {
    const failing = {
      async sendMessage() {
        throw new Error("réseau coupé");
      },
    } as never;
    await handleUpdate(textUpdate("/halt", 42), failing);
    assert.equal(isAutonomyHalted(), true);
    await new Promise((resolve) => setImmediate(resolve));
    const failure = listAuditEvents(50).find((e) => e.kind === "telegram.send_failed");
    assert.equal((failure?.payload as { kind?: string } | undefined)?.kind, "autonomy.halt");
  });

  it("liste /halt et /resume dans l'aide", async () => {
    await handleUpdate(textUpdate("/help", 42), client);
    assert.match(sent.at(-1) ?? "", /\/halt — /);
    assert.match(sent.at(-1) ?? "", /\/resume — /);
  });
});
