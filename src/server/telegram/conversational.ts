// Mode conversationnel pour le bot Telegram.
//
// Avant : tout texte libre envoyé à @boby1410bot devenait un JOB (worktree
// + approval + claude → patch → PR). UX lourde pour des questions simples
// ou du chitchat.
//
// Maintenant : un classifier claude décide :
//   - TASK : modifier des fichiers, écrire du code → flow job classique.
//   - CHAT : question, info, plan, brainstorm → réponse direct Telegram.
//
// Le classifier penche pour CHAT en cas d'ambiguïté (cf system prompt
// `LEAN_TO_CHAT`). Pas de commandes override (/chat, /job) — pure
// classification.
//
// Coût : ~$0.001 par message (1 appel claude --print, prompt court).
// Latence : ~2-5s pour la 1ère réponse (claude --print pas streamed).

import { spawn } from "node:child_process";
import { createJob } from "../jobs/store.ts";
import type { TelegramClient } from "./client.ts";

const DEFAULT_CLAUDE_BIN = "/home/ubuntu/.local/bin/claude";
const DEFAULT_CLASSIFIER_TIMEOUT_MS = 60_000;
const TELEGRAM_MAX_MESSAGE_LEN = 3800; // sous la limite 4096, marge confortable

const TASK_OPEN = "<TASK>";
const TASK_CLOSE = "</TASK>";

/**
 * System prompt : définit le rôle de boby et le contrat de format
 * (TASK vs CHAT). Sera concaténé au message Bibi avant l'appel claude.
 */
function buildSystemPrompt(): string {
  const today = new Date().toISOString().slice(0, 10);
  return [
    `Tu es boby, assistant dev personnel de Bibi (Sami Mizouri).`,
    `Aujourd'hui : ${today}.`,
    `Tu tournes sur son VPS via un pipeline Telegram → claude/codex → PR GitHub.`,
    ``,
    `QUAND Bibi t'écrit, décide :`,
    ``,
    `1. TASK : si le message demande EXPLICITEMENT de modifier des fichiers ou écrire du code`,
    `   (verbes comme "crée", "fais", "ajoute", "modifie", "écris", "supprime", "renomme", "refacto").`,
    `   Réponds EXACTEMENT avec : ${TASK_OPEN}description précise et autonome de la tâche${TASK_CLOSE}`,
    `   La description doit être suffisante pour qu'un agent claude/codex puisse exécuter`,
    `   la tâche sans contexte de cette conversation.`,
    ``,
    `2. CHAT : pour TOUT le reste (questions, info, chitchat, plan, brainstorm, conseil).`,
    `   Réponds en français, court (max ~200 mots), franc, direct.`,
    `   Pas de remplissage, pas de "bonjour je suis boby", pas de "je suis là pour vous aider".`,
    `   Tu peux dire "je sais pas" si tu sais pas.`,
    ``,
    `Constitution boby : franchise, concision, zéro mensonge.`,
    ``,
    `En cas d'ambiguïté : penche pour CHAT (Bibi peut toujours reformuler en task).`,
    ``,
    `Message de Bibi :`,
    ``,
  ].join("\n");
}

export interface ClassifierResult {
  /** Type décidé par claude. */
  kind: "chat" | "task";
  /**
   * Pour chat : la réponse à envoyer à Bibi sur Telegram.
   * Pour task : la description autonome de la tâche à passer au pipeline.
   */
  text: string;
  /** Sortie raw de claude (debug). */
  raw: string;
  /** Durée du call en ms. */
  durationMs: number;
}

/**
 * Lance claude --print avec le system prompt + le message utilisateur,
 * parse la sortie pour détecter TASK vs CHAT.
 */
export async function classifyMessage(userText: string): Promise<ClassifierResult> {
  const claudeBin = process.env.BOBY_CLAUDE_BIN ?? DEFAULT_CLAUDE_BIN;
  const timeoutMs =
    Number(process.env.BOBY_CHAT_TIMEOUT_MS) || DEFAULT_CLASSIFIER_TIMEOUT_MS;
  const prompt = buildSystemPrompt() + userText;

  const start = Date.now();
  const result = await spawnClaudeCapture(claudeBin, prompt, timeoutMs);
  const durationMs = Date.now() - start;
  const out = result.stdout.trim();

  // Détection TASK : doit COMMENCER par <TASK> (sinon traité comme chat,
  // même si <TASK> apparaît au milieu — claude pourrait l'écrire dans
  // une réponse expliquant ce que serait une task).
  if (out.startsWith(TASK_OPEN) && out.includes(TASK_CLOSE)) {
    const inner = out.slice(TASK_OPEN.length, out.indexOf(TASK_CLOSE)).trim();
    return { kind: "task", text: inner, raw: out, durationMs };
  }
  return { kind: "chat", text: out, raw: out, durationMs };
}

/**
 * Handler appelé par handlers.ts pour les textes libres (non slash command).
 * Soit crée un job (kind=task), soit répond direct sur Telegram (kind=chat).
 *
 * Fallback en cas d'erreur classifier : on crée un job (comportement
 * d'avant cette feature). Mieux que perdre le message.
 */
export async function handleConversationalMessage(
  text: string,
  chatId: number,
  client: TelegramClient,
): Promise<void> {
  let result: ClassifierResult;
  try {
    result = await classifyMessage(text);
  } catch (err) {
    console.error(
      `[telegram.conversational] classifier failed, fallback to job creation:`,
      err,
    );
    await fallbackToJob(text, chatId, client);
    return;
  }

  if (result.kind === "task") {
    try {
      const { job } = createJob({
        intent: result.text,
        source: "telegram-classified",
        chat_id: chatId,
        original_message: text,
      });
      const preview = result.text.length > 100
        ? result.text.slice(0, 97) + "..."
        : result.text;
      await client.sendMessage({
        chat_id: chatId,
        text:
          `📥 Job ${job.id.slice(0, 8)} créé pour :\n«${preview}»\n\n` +
          `Le pipeline t'enverra une approval quand le plan sera prêt.`,
      });
    } catch (err) {
      await client.sendMessage({
        chat_id: chatId,
        text: `❌ Création de job échouée : ${err instanceof Error ? err.message : String(err)}`,
      });
    }
    return;
  }

  // CHAT : envoie la réponse claude direct sur Telegram (split si > limit).
  const chunks = splitForTelegram(result.text);
  for (const chunk of chunks) {
    await client.sendMessage({ chat_id: chatId, text: chunk });
  }
}

// --- Helpers --------------------------------------------------------------

async function fallbackToJob(
  text: string,
  chatId: number,
  client: TelegramClient,
): Promise<void> {
  try {
    const { job } = createJob({
      intent: text,
      source: "telegram-fallback",
      chat_id: chatId,
    });
    await client.sendMessage({
      chat_id: chatId,
      text:
        `⚠️ Classifier indispo, j'ai créé un job par défaut.\n` +
        `Job ${job.id.slice(0, 8)} — tu recevras une approval.`,
    });
  } catch (err) {
    await client.sendMessage({
      chat_id: chatId,
      text: `❌ Impossible de traiter le message : ${err instanceof Error ? err.message : String(err)}`,
    });
  }
}

interface SpawnResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

/**
 * Spawn claude avec timeout, capture stdout/stderr. Non bloquant pour
 * l'event loop (vs spawnSync).
 */
function spawnClaudeCapture(
  claudeBin: string,
  prompt: string,
  timeoutMs: number,
): Promise<SpawnResult> {
  return new Promise<SpawnResult>((resolve, reject) => {
    const child = spawn(
      claudeBin,
      ["--print", "--dangerously-skip-permissions", prompt],
      {
        env: { ...process.env, HOME: process.env.HOME ?? "/home/ubuntu" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    let resolved = false;

    const timer = setTimeout(() => {
      try {
        child.kill("SIGTERM");
        setTimeout(() => {
          if (!resolved) {
            try { child.kill("SIGKILL"); } catch { /* ignore */ }
          }
        }, 1000);
      } catch {
        /* ignore */
      }
      if (!resolved) {
        resolved = true;
        reject(new Error(`claude classifier timeout (${timeoutMs}ms)`));
      }
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("exit", (code) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code });
    });
  });
}

/**
 * Telegram limite les messages à 4096 chars. On split sur les retours
 * de ligne pour rester lisible. Cap = 3800 pour laisser de la marge
 * (les emojis comptent souvent double).
 */
export function splitForTelegram(text: string, max = TELEGRAM_MAX_MESSAGE_LEN): string[] {
  if (text.length <= max) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > max) {
    // Cherche le dernier \n avant max
    const cut = remaining.lastIndexOf("\n", max);
    const splitAt = cut > max / 2 ? cut : max;
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).replace(/^\n+/, "");
  }
  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}
