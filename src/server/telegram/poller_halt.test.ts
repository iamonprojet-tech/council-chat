// Le poller Telegram traitait les updates en série : un /halt envoyé pendant
// une commande longue attendait sa fin (jusqu'à 60-120 s). L'arrêt d'urgence
// doit passer pendant qu'un autre update est encore en cours de traitement.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-poller-halt-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");
process.env.TELEGRAM_ALLOWED_CHAT_IDS = "777";
process.env.TELEGRAM_ALLOWED_USER_IDS = "42";
process.env.NODE_ENV = "test";

const { db } = await import("../db.ts");
const { isAutonomyHalted, setAutonomyHalt } = await import("../autonomy/halt.ts");
const { startPoller } = await import("./poller.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

function update(id: number, text: string) {
  return {
    update_id: id,
    message: {
      message_id: id,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 777, type: "private" },
      from: { id: 42, is_bot: false },
      text,
    },
  };
}

test("/halt est appliqué pendant qu'une commande précédente est encore en cours", async () => {
  setAutonomyHalt(false, "test");
  let releaseSlow!: () => void;
  const slow = new Promise<void>((resolve) => { releaseSlow = resolve; });
  const sent: string[] = [];
  const batches = [[update(1, "/status")], [update(2, "/halt")]];
  const client = {
    async getUpdates(_offset: number, opts: { signal: AbortSignal }) {
      const next = batches.shift();
      if (next) return next;
      await new Promise((resolve) => opts.signal.addEventListener("abort", resolve, { once: true }));
      throw new Error("aborted");
    },
    async sendMessage(input: { text: string }) {
      sent.push(input.text);
      // La réponse à /status reste bloquée : simule une commande longue.
      if (input.text.startsWith("boby —")) await slow;
      return { message_id: sent.length, chat: { id: 777 } };
    },
  } as never;

  const poller = startPoller(client);
  try {
    const deadline = Date.now() + 2_000;
    while (!isAutonomyHalted() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(isAutonomyHalted(), true, "le /halt a attendu la fin de la commande précédente");
  } finally {
    releaseSlow();
    await poller.stop();
    setAutonomyHalt(false, "test");
  }
  // La commande lente a bien été menée à son terme, dans l'ordre.
  assert.ok(sent.some((text) => text.startsWith("boby —")));
});

test("un /resume antérieur, resté derrière une commande longue, n'annule pas un /halt plus récent", async () => {
  setAutonomyHalt(true, "test");
  let releaseSlow!: () => void;
  const slow = new Promise<void>((resolve) => { releaseSlow = resolve; });
  const batches = [[update(10, "/status"), update(11, "/resume")], [update(12, "/halt")]];
  let served = 0;
  const client = {
    async getUpdates(_offset: number, opts: { signal: AbortSignal }) {
      const next = batches.shift();
      if (next) { served += 1; return next; }
      await new Promise((resolve) => opts.signal.addEventListener("abort", resolve, { once: true }));
      throw new Error("aborted");
    },
    async sendMessage(input: { text: string }) {
      if (input.text.startsWith("boby —")) await slow;
      return { message_id: 1, chat: { id: 777 } };
    },
  } as never;

  const poller = startPoller(client);
  try {
    const deadline = Date.now() + 2_000;
    while (served < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    releaseSlow();
    await poller.stop();
  }
  // Ordre réel : /resume (11) puis /halt (12) → l'arrêt le plus récent gagne.
  assert.equal(isAutonomyHalted(), true);
  setAutonomyHalt(false, "test");
});

test("un accusé Telegram lent ne retarde pas l'arrêt suivant", async () => {
  setAutonomyHalt(true, "test");
  let releaseAck!: () => void;
  const ackBlocked = new Promise<void>((resolve) => { releaseAck = resolve; });
  const batches = [[update(20, "/resume")], [update(21, "/halt")]];
  const client = {
    async getUpdates(_offset: number, opts: { signal: AbortSignal }) {
      const next = batches.shift();
      if (next) return next;
      await new Promise((resolve) => opts.signal.addEventListener("abort", resolve, { once: true }));
      throw new Error("aborted");
    },
    async sendMessage(input: { text: string }) {
      // L'accusé de /resume reste bloqué (réseau lent).
      if (input.text === "Autonomie rétablie.") await ackBlocked;
      return { message_id: 1, chat: { id: 777 } };
    },
  } as never;

  const poller = startPoller(client);
  let haltedWhileAckBlocked = false;
  try {
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (batches.length === 0 && isAutonomyHalted()) { haltedWhileAckBlocked = true; break; }
    }
  } finally {
    releaseAck();
    await poller.stop();
    setAutonomyHalt(false, "test");
  }
  assert.equal(haltedWhileAckBlocked, true, "le /halt a attendu l'accusé du /resume");
});

test("un /resume hors arrêt (rappel d'usage lent) ne retarde pas l'arrêt suivant", async () => {
  setAutonomyHalt(false, "test");
  let releaseAck!: () => void;
  const ackBlocked = new Promise<void>((resolve) => { releaseAck = resolve; });
  const batches = [[update(30, "/resume")], [update(31, "/halt")]];
  const client = {
    async getUpdates(_offset: number, opts: { signal: AbortSignal }) {
      const next = batches.shift();
      if (next) return next;
      await new Promise((resolve) => opts.signal.addEventListener("abort", resolve, { once: true }));
      throw new Error("aborted");
    },
    async sendMessage(input: { text: string }) {
      if (input.text.startsWith("Usage : /resume")) await ackBlocked;
      return { message_id: 1, chat: { id: 777 } };
    },
  } as never;

  const poller = startPoller(client);
  let haltedWhileAckBlocked = false;
  try {
    const deadline = Date.now() + 2_000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (isAutonomyHalted()) { haltedWhileAckBlocked = true; break; }
    }
  } finally {
    releaseAck();
    await poller.stop();
    setAutonomyHalt(false, "test");
  }
  assert.equal(haltedWhileAckBlocked, true, "le /halt a attendu le rappel d'usage de /resume");
});
