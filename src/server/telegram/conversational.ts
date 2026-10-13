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
import { safeEnv, ENV_PROFILES } from "../connectors/process.ts";
import { isEngineEnabled, isEngineTelegramEnabled } from "../engine/config.ts";
import { runEngineFromTelegram } from "./engine_bridge.ts";
import type { TelegramClient } from "./client.ts";
import {
  appendChatMessage,
  formatHistoryForPrompt,
  getRecentChatMessages,
  type ChatHistoryEntry,
} from "./history.ts";

const DEFAULT_CLAUDE_BIN = "/home/ubuntu/.local/bin/claude";
const DEFAULT_CLASSIFIER_TIMEOUT_MS = 60_000;
const TELEGRAM_MAX_MESSAGE_LEN = 3800; // sous la limite 4096, marge confortable

const TASK_OPEN = "<TASK>";
const TASK_CLOSE = "</TASK>";

/**
 * System prompt : définit le rôle de boby et le contrat de format
 * (TASK vs CHAT). Sera concaténé à l'historique + message Bibi avant
 * l'appel claude.
 */
function buildSystemPrompt(history: readonly ChatHistoryEntry[]): string {
  const today = new Date().toISOString().slice(0, 10);
  const historyBlock = formatHistoryForPrompt(history);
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
    `   Utilise l'historique ci-dessous pour comprendre le contexte (références à`,
    `   "ça", "ce truc", "continue", "et donc ?", etc. — c'est dans l'historique).`,
    ``,
    `Constitution boby : franchise, concision, zéro mensonge.`,
    ``,
    `En cas d'ambiguïté : penche pour CHAT (Bibi peut toujours reformuler en task).`,
    ``,
    historyBlock,
    `Message courant de Bibi :`,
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
 * Lance claude --print avec le system prompt + historique + le message
 * utilisateur, parse la sortie pour détecter TASK vs CHAT.
 *
 * `history` est optionnel — si omis, claude n'a aucun contexte de la
 * conversation précédente (utile pour tests unitaires).
 */
export async function classifyMessage(
  userText: string,
  history: readonly ChatHistoryEntry[] = [],
): Promise<ClassifierResult> {
  const claudeBin = process.env.BOBY_CLAUDE_BIN ?? DEFAULT_CLAUDE_BIN;
  const timeoutMs =
    Number(process.env.BOBY_CHAT_TIMEOUT_MS) || DEFAULT_CLASSIFIER_TIMEOUT_MS;
  const prompt = buildSystemPrompt(history) + userText;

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
  // 1. Fetch history pour donner du contexte à claude.
  const history = getRecentChatMessages(chatId);

  // 2. Classification.
  let result: ClassifierResult;
  try {
    result = await classifyMessage(text, history);
  } catch (err) {
    console.error(
      `[telegram.conversational] classifier failed, fallback to job creation:`,
      err,
    );
    await fallbackToJob(text, chatId, client);
    return;
  }

  // 3. Store le message Bibi APRÈS classification (on l'a déjà passé
  // comme "message courant" ci-dessus, donc il ne doit pas être dans
  // l'historique au moment de la query).
  appendChatMessage(chatId, "user", text);

  if (result.kind === "task") {
    const preview = result.text.length > 100
      ? result.text.slice(0, 97) + "..."
      : result.text;
    // P2 OS — Telegram = canal OS : si activé, le moteur multi-IA traite la tâche
    // (au lieu du pipeline de jobs legacy). Lancé en arrière-plan (ne bloque pas le
    // poller), rapport de synthèse à la fin. Spec 021 : jamais sans `engine.enabled`,
    // comme toutes les autres entrées du moteur.
    if (isEngineTelegramEnabled() && isEngineEnabled()) {
      await client.sendMessage({
        chat_id: chatId,
        text: `🏗️ Je m'en occupe (moteur multi-IA) : «${preview}». Je te rapporte à la fin.`,
      });
      void runEngineFromTelegram(result.text, chatId, client).catch((e) =>
        console.error("[telegram.engine_bridge]", e),
      );
      appendChatMessage(chatId, "assistant", `[Moteur lancé pour : ${preview}]`);
      return;
    }
    try {
      const { job } = createJob({
        intent: result.text,
        source: "telegram-classified",
        chat_id: chatId,
        original_message: text,
      });
      const replyText =
        `📥 Job ${job.id.slice(0, 8)} créé pour :\n«${preview}»\n\n` +
        `Le pipeline t'enverra une approval quand le plan sera prêt.`;
      await client.sendMessage({ chat_id: chatId, text: replyText });
      // Marker dans l'historique : permet à boby de référencer le job
      // plus tard ("le job d'avant", "celui de tout à l'heure").
      appendChatMessage(
        chatId,
        "assistant",
        `[J'ai créé un job pour : ${preview}]`,
      );
    } catch (err) {
      await client.sendMessage({
        chat_id: chatId,
        text: `❌ Création de job échouée : ${err instanceof Error ? err.message : String(err)}`,
      });
    }
    return;
  }

  // CHAT : envoie la réponse claude direct sur Telegram (split si > limit)
  // et stocke la réponse dans l'historique.
  const chunks = splitForTelegram(result.text);
  for (const chunk of chunks) {
    await client.sendMessage({ chat_id: chatId, text: chunk });
  }
  appendChatMessage(chatId, "assistant", result.text);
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
    // Fix P1 (audit codex 22-mai) : avant on passait
    // --dangerously-skip-permissions ici. Le classifier n'a PAS besoin
    // d'écrire des fichiers ni d'exécuter des outils — il doit juste
    // produire du texte (réponse chat ou marker <TASK>). Avec ce flag,
    // un prompt injection pouvait potentiellement déclencher des actions
    // arbitraires sur l'host. Sans le flag, claude reste en mode "réponse
    // textuelle uniquement" (les tools demandent confirmation, qui
    // n'arrive jamais en mode --print → ils sont skip).
    const child = spawn(
      claudeBin,
      ["--print", prompt],
      {
        // safeEnv (allowlist) : exclut BOBY_GATEWAY_KEY + *_API_KEY réservés au
        // runner — sinon `{...process.env}` les fuitait au subprocess nourri de
        // texte conversationnel non fiable (fix audit, même que council.ts).
        env: safeEnv(ENV_PROFILES.claude),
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
          // `resolved` passe à true synchroniquement plus bas dans CE callback :
          // le tester ici rendait le SIGKILL de secours inatteignable (mesuré).
          // C'est la mort de l'enfant qu'il faut tester, pas l'état de la promesse.
          if (child.exitCode === null && child.signalCode === null) {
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
    // "close" (et non "exit") : "exit" peut se déclencher avant que le pipe
    // stdout soit entièrement drainé → stdout tronqué/vide par intermittence
    // (race sur un process qui exit vite). "close" garantit que tous les
    // events "data" ont été reçus avant de résoudre.
    child.on("close", (code) => {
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
