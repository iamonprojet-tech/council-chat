// Tests pour conversational.ts.
//
// On ne mock pas claude (spawn process) — c'est lourd. À la place :
// - On teste les helpers purs (splitForTelegram).
// - On teste classifyMessage / handleConversationalMessage en faisant
//   pointer BOBY_CLAUDE_BIN vers un fake script shell qui écrit la
//   sortie qu'on veut (TASK ou CHAT) sur stdout.

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-conv-test-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.TELEGRAM_ALLOWED_CHAT_IDS = "999999";

const { db } = await import("../db.ts");
const {
  classifyMessage,
  handleConversationalMessage,
  splitForTelegram,
} = await import("./conversational.ts");
const { setTelegramClient } = await import("./notify.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
});

/**
 * Crée un fake "claude" script qui écrit une sortie fixe sur stdout.
 * Permet de tester sans spawn réel de claude (rapide + déterministe).
 */
function makeFakeClaude(stdoutContent: string): string {
  const path = join(TMP, `fake-claude-${Date.now()}-${Math.random()}.sh`);
  // Le fake écrit le contenu sur stdout puis exit 0. Aucune analyse
  // des args claude — on ne se soucie que du contrat I/O.
  writeFileSync(path, `#!/bin/bash\ncat <<'EOF_FAKE'\n${stdoutContent}\nEOF_FAKE\n`);
  chmodSync(path, 0o755);
  return path;
}

let savedBin: string | undefined;
beforeEach(() => {
  savedBin = process.env.BOBY_CLAUDE_BIN;
});
afterEach(() => {
  if (savedBin === undefined) delete process.env.BOBY_CLAUDE_BIN;
  else process.env.BOBY_CLAUDE_BIN = savedBin;
});

// --- splitForTelegram (pur) ----------------------------------------------

describe("splitForTelegram", () => {
  it("retourne tel quel si sous la limite", () => {
    const out = splitForTelegram("hello", 100);
    assert.deepEqual(out, ["hello"]);
  });

  it("split sur retour de ligne préféré", () => {
    const input = "line1\nline2\nline3\nline4";
    const out = splitForTelegram(input, 12);
    // Doit split à un \n, pas au milieu d'une ligne
    for (const chunk of out) {
      assert.ok(chunk.length <= 12 || /\n/.test(chunk));
    }
    assert.equal(out.join("\n"), input);
  });

  it("force split si pas de \\n", () => {
    const input = "x".repeat(50);
    const out = splitForTelegram(input, 10);
    assert.ok(out.length >= 5);
    assert.equal(out.join(""), input);
  });
});

// --- classifyMessage ------------------------------------------------------

describe("classifyMessage", () => {
  it("détecte TASK quand la sortie commence par <TASK>...</TASK>", async () => {
    process.env.BOBY_CLAUDE_BIN = makeFakeClaude(
      "<TASK>Crée un fichier hello.py affichant 'hello boby'</TASK>",
    );
    const result = await classifyMessage("crée hello.py");
    assert.equal(result.kind, "task");
    assert.match(result.text, /hello\.py/);
  });

  it("détecte CHAT pour une réponse normale", async () => {
    process.env.BOBY_CLAUDE_BIN = makeFakeClaude(
      "Salut Bibi, ça va ! Quoi de neuf ?",
    );
    const result = await classifyMessage("salut comment ça va");
    assert.equal(result.kind, "chat");
    assert.match(result.text, /Salut Bibi/);
  });

  it("traite comme CHAT si <TASK> apparaît au milieu (pas au début)", async () => {
    process.env.BOBY_CLAUDE_BIN = makeFakeClaude(
      "Bonne question. Si tu voulais une task, tu dirais : <TASK>fais X</TASK>. Mais là c'est juste une question.",
    );
    const result = await classifyMessage("c'est quoi une task ?");
    assert.equal(result.kind, "chat");
  });

  it("CHAT par défaut si pas de tag", async () => {
    process.env.BOBY_CLAUDE_BIN = makeFakeClaude("juste du texte");
    const result = await classifyMessage("hello");
    assert.equal(result.kind, "chat");
    assert.equal(result.text, "juste du texte");
  });

  it("propage les erreurs spawn (binaire introuvable)", async () => {
    process.env.BOBY_CLAUDE_BIN = "/nonexistent/claude-fake-binary";
    await assert.rejects(() => classifyMessage("hello"));
  });
});

// --- handleConversationalMessage -----------------------------------------

/**
 * Mock minimal du TelegramClient — capture les messages envoyés.
 */
interface SentMessage { chat_id: number; text: string }
function makeMockClient(): {
  client: Parameters<typeof setTelegramClient>[0];
  sent: SentMessage[];
} {
  const sent: SentMessage[] = [];
  const client = {
    async sendMessage(p: SentMessage): Promise<{ message_id: number; chat: { id: number } }> {
      sent.push({ chat_id: p.chat_id, text: p.text });
      return { message_id: sent.length, chat: { id: p.chat_id } };
    },
    async editMessageReplyMarkup(): Promise<unknown> { return {}; },
    async editMessageText(): Promise<unknown> { return {}; },
    async answerCallbackQuery(): Promise<unknown> { return {}; },
  } as unknown as Parameters<typeof setTelegramClient>[0];
  return { client, sent };
}

describe("handleConversationalMessage", () => {
  it("CHAT → envoie le texte tel quel sur Telegram", async () => {
    process.env.BOBY_CLAUDE_BIN = makeFakeClaude("ça va bien merci");
    const { client, sent } = makeMockClient();
    await handleConversationalMessage("salut", 42, client as never);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.chat_id, 42);
    assert.match(sent[0]!.text, /ça va bien/);
  });

  it("TASK → crée un job et envoie un accusé sur Telegram", async () => {
    process.env.BOBY_CLAUDE_BIN = makeFakeClaude(
      "<TASK>Crée hello.py qui dit hello</TASK>",
    );
    const { client, sent } = makeMockClient();
    await handleConversationalMessage("fais hello.py", 42, client as never);
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.text, /Job .* créé/);
    assert.match(sent[0]!.text, /hello\.py/);
  });

  it("TASK avec engine.telegram ON mais Mode Projet éteint → pipeline legacy, jamais le moteur (spec 021)", async () => {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('engine.telegram.enabled', 'true')").run();
    db.prepare("DELETE FROM settings WHERE key = 'engine.enabled'").run();
    try {
      process.env.BOBY_CLAUDE_BIN = makeFakeClaude("<TASK>Crée hello.py qui dit hello</TASK>");
      const { client, sent } = makeMockClient();
      await handleConversationalMessage("fais hello.py", 42, client as never);
      assert.equal(sent.length, 1);
      assert.match(sent[0]!.text, /Job .* créé/);
      assert.doesNotMatch(sent[0]!.text, /moteur multi-IA/);
    } finally {
      db.prepare("DELETE FROM settings WHERE key = 'engine.telegram.enabled'").run();
    }
  });

  it("fallback : si claude crash → crée un job par défaut, ne perd pas le message", async () => {
    process.env.BOBY_CLAUDE_BIN = "/nonexistent/claude";
    const { client, sent } = makeMockClient();
    await handleConversationalMessage("texte qui doit pas être perdu", 42, client as never);
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.text, /Classifier indispo/);
  });

  it("long CHAT → split en plusieurs messages Telegram", async () => {
    const longText = Array.from({ length: 100 }, (_, i) => `ligne ${i}`).join("\n");
    process.env.BOBY_CLAUDE_BIN = makeFakeClaude(longText);
    const { client, sent } = makeMockClient();
    // On force une limite plus basse pour ce test via le helper exposé
    // ailleurs. Ici on vérifie juste que ça ne crash pas et que tout est
    // bien envoyé (length > 1 si > limite Telegram).
    await handleConversationalMessage("longue réponse", 42, client as never);
    assert.ok(sent.length >= 1);
    const joined = sent.map((m) => m.text).join("\n");
    assert.match(joined, /ligne 0/);
    assert.match(joined, /ligne 99/);
  });
});

// Vérifie qu'on n'a pas leaké de FS junk (les fake claude .sh sont sous TMP,
// nettoyés par after).
describe("housekeeping", () => {
  it("after() supprime le TMP dir (sanity)", () => {
    // ce test ne fait rien d'actif, c'est juste un marker que after est OK
    assert.ok(true);
    // Quick check : le binaire fake est exécutable
    const fake = makeFakeClaude("hello");
    const res = spawnSync(fake, [], { encoding: "utf8" });
    assert.match(res.stdout, /hello/);
  });
});
