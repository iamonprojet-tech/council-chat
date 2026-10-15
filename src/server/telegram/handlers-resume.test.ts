import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-handlers-resume-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.TELEGRAM_ALLOWED_CHAT_IDS = "777";
process.env.TELEGRAM_ALLOWED_USER_IDS = "42";
process.env.NODE_ENV = "test";

const { db } = await import("../db.ts");
const { appendRunEvent, createJob, getJob } = await import("../jobs/store.ts");
const { handleUpdate } = await import("./handlers.ts");

const sent: string[] = [];
const client = {
  async sendMessage(input: { text: string }) {
    sent.push(input.text);
    return { message_id: sent.length, chat: { id: 777 } };
  },
  async editMessageReplyMarkup() {
    return {};
  },
  async editMessageText() {
    return {};
  },
  async answerCallbackQuery() {
    return {};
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

function frozenJob(): string {
  const { job } = createJob({ resume: true });
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "FROZEN", { via: "test-defer" });
  return job.id;
}

function resumeUpdate(jobId: string, userId: number) {
  return {
    update_id: Date.now(),
    message: {
      message_id: 1,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 777, type: "private" },
      from: { id: userId, is_bot: false },
      text: `/resume ${jobId.slice(0, 8)}`,
    },
  };
}

function textUpdate(text: string, userId: number) {
  return {
    update_id: Date.now(),
    message: {
      message_id: 1,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 777, type: "private" },
      from: { id: userId, is_bot: false },
      text,
    },
  };
}

describe("Telegram /resume", () => {
  it("reprend un job FROZEN avec un acteur autorisé", async () => {
    const jobId = frozenJob();
    sent.length = 0;
    await handleUpdate(resumeUpdate(jobId, 42), client);
    assert.equal(getJob(jobId)?.currentState, "PENDING");
    assert.match(sent.at(-1) ?? "", /repris en PENDING/);
  });

  it("refuse la reprise à un acteur non autorisé", async () => {
    const jobId = frozenJob();
    sent.length = 0;
    await handleUpdate(resumeUpdate(jobId, 99), client);
    assert.equal(getJob(jobId)?.currentState, "FROZEN");
    assert.equal(sent.length, 0, "S.6 : refus silencieux");
  });

  it("rappelle l'usage quand la commande n'a pas d'identifiant exploitable", async () => {
    for (const text of ["/resume", "/resume   ", "/resume ab", "/resume id avec espace"]) {
      sent.length = 0;
      await handleUpdate(textUpdate(text, 42), client);
      assert.equal(sent.at(-1), "Usage : /resume <id complet ou préfixe unique>");
    }
  });

  it("distingue un job introuvable d'un préfixe ambigu", async () => {
    sent.length = 0;
    await handleUpdate(textUpdate("/resume zzzzzzzzzzzz", 42), client);
    assert.equal(sent.at(-1), "Job introuvable.");

    // Deux jobs gelés partageant le même préfixe forcé en base.
    const first = frozenJob();
    const second = frozenJob();
    const rename = (from: string, to: string): void => {
      db.exec("PRAGMA foreign_keys = OFF;");
      try {
        db.prepare("UPDATE jobs SET id = ? WHERE id = ?").run(to, from);
        db.prepare("UPDATE job_events SET job_id = ? WHERE job_id = ?").run(to, from);
      } finally {
        db.exec("PRAGMA foreign_keys = ON;");
      }
    };
    rename(first, "dup-prefix-aaaa");
    rename(second, "dup-prefix-bbbb");
    sent.length = 0;
    await handleUpdate(textUpdate("/resume dup-prefix", 42), client);
    assert.equal(sent.at(-1), "Préfixe ambigu : utilise l'id complet.");
    assert.equal(getJob("dup-prefix-aaaa")?.currentState, "FROZEN");
    assert.equal(getJob("dup-prefix-bbbb")?.currentState, "FROZEN");
  });

  it("liste /resume dans l'aide", async () => {
    sent.length = 0;
    await handleUpdate(textUpdate("/help", 42), client);
    assert.match(sent.at(-1) ?? "", /\/resume <id> — reprendre un job FROZEN/);
  });
});
