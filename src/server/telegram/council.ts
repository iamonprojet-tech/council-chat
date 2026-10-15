// Mode council multi-IA pour le chat Telegram.
//
// Cœur du pitch boby v3 : Bibi pose une question, on demande à PLUSIEURS
// agents en parallèle (claude + codex, voire +gemini quand wiring prêt),
// et on lui renvoie les réponses côte à côte sur Telegram. Il décide
// quel angle lui parle le plus.
//
// MVP : juste pour le mode CHAT (pas pour les tasks worktree — un task
// council demanderait N worktrees + comparaison de diffs, scope futur).
//
// Activation : commande `/council <question>` dans Telegram. Le mode
// auto-classify (handleConversationalMessage) reste single-claude pour
// les messages réguliers — le council est explicite.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { TelegramClient } from "./client.ts";
import { appendChatMessage, getRecentChatMessages, formatHistoryForPrompt, type ChatHistoryEntry } from "./history.ts";
import { safeEnv, ENV_PROFILES } from "../connectors/process.ts";
import { registerCliRun } from "../cli_hooks/bridge.ts";

const DEFAULT_CLAUDE_BIN = "/home/ubuntu/.local/bin/claude";
const DEFAULT_CODEX_BIN = "/usr/bin/codex";
const DEFAULT_TIMEOUT_MS = 120_000; // 2 min par agent (parallèle, donc temps mur ~ 2 min)
const TELEGRAM_MAX_LEN = 3800;

export type CouncilAgent = "claude" | "codex";

export interface CouncilAnswer {
  agent: CouncilAgent;
  text: string;
  durationMs: number;
  error?: string;
}

export interface CouncilResult {
  question: string;
  answers: CouncilAnswer[];
  totalDurationMs: number;
}

/**
 * Lance N agents en parallèle sur la même question. Chaque agent reçoit
 * le même prompt système (rôle dans le council) + l'historique partagé +
 * la question. Renvoie toutes les réponses (même si certaines ont échoué).
 */
export async function runChatCouncil(
  question: string,
  history: readonly ChatHistoryEntry[],
  agents: CouncilAgent[] = ["claude", "codex"],
): Promise<CouncilResult> {
  const start = Date.now();
  const prompt = buildCouncilPrompt(question, history);
  const results = await Promise.all(
    agents.map((agent) => runAgentForCouncil(agent, prompt)),
  );
  return {
    question,
    answers: results,
    totalDurationMs: Date.now() - start,
  };
}

/**
 * Handler appelé par handlers.ts pour la commande /council. Spawn N
 * agents, formate les réponses côte à côte sur Telegram.
 */
export async function handleCouncilCommand(
  question: string,
  chatId: number,
  client: TelegramClient,
): Promise<void> {
  if (!question.trim()) {
    await client.sendMessage({
      chat_id: chatId,
      text: "Usage : /council <ta question>\nEx : /council quelle archi pour le rate-limiting ?",
    });
    return;
  }

  // Notif "en cours" pour l'UX (le council prend ~10-30s par agent).
  await client.sendMessage({
    chat_id: chatId,
    text: `🏛 Council en cours (claude + codex)…`,
  });

  const history = getRecentChatMessages(chatId);
  const result = await runChatCouncil(question, history);

  // Stocke la question + une synthèse dans l'historique chat (pour les
  // prochains tours conversationnels qui pourraient référencer ce council).
  appendChatMessage(chatId, "user", `/council ${question}`);
  const briefSummary = result.answers
    .map((a) => `[${a.agent}] ${a.text.slice(0, 100)}`)
    .join("\n");
  appendChatMessage(chatId, "assistant", `[Council: ${result.answers.length} avis]\n${briefSummary}`);

  // Envoie un message par agent (plus lisible sur mobile qu'un seul
  // gros bloc, et permet d'éviter le cap Telegram 4096).
  for (const ans of result.answers) {
    const header = `🧠 ${ans.agent.toUpperCase()} (${(ans.durationMs / 1000).toFixed(1)}s)`;
    let body = ans.error ? `❌ ${ans.error}` : ans.text;
    if (body.length + header.length + 5 > TELEGRAM_MAX_LEN) {
      body = body.slice(0, TELEGRAM_MAX_LEN - header.length - 30) + "\n…(tronqué)";
    }
    await client.sendMessage({
      chat_id: chatId,
      text: `${header}\n\n${body}`,
    });
  }
}

// --- Internals -----------------------------------------------------------

function buildCouncilPrompt(question: string, history: readonly ChatHistoryEntry[]): string {
  const today = new Date().toISOString().slice(0, 10);
  const histBlock = formatHistoryForPrompt(history);
  return [
    `Tu fais partie du council boby — plusieurs IA (claude, codex, possibly more) reçoivent la même question en parallèle.`,
    `Aujourd'hui : ${today}.`,
    `Réponds de TON propre angle (force de ton modèle), pas de consensus mou.`,
    `Si tu n'es pas d'accord avec l'angle que prendrait l'autre IA, dis-le franchement.`,
    `Concis : 150 mots max. Pas de préambule, pas de "merci pour ta question".`,
    `Français.`,
    ``,
    histBlock,
    `Question de Bibi :`,
    ``,
    question,
  ].join("\n");
}

async function runAgentForCouncil(
  agent: CouncilAgent,
  prompt: string,
): Promise<CouncilAnswer> {
  const start = Date.now();
  try {
    const text = await runAgentBinary(agent, prompt);
    return { agent, text: text.trim(), durationMs: Date.now() - start };
  } catch (err) {
    return {
      agent,
      text: "",
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - start,
    };
  }
}

function runAgentBinary(agent: CouncilAgent, prompt: string): Promise<string> {
  const timeoutMs =
    Number(process.env.BOBY_COUNCIL_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  // Fix P1 (audit codex 22-mai) : pas de --dangerously-skip-permissions
  // ici, même raison que conversational.ts — le council chat produit du
  // texte, pas d'écriture de fichiers. Les tools restent skip en --print.
  if (agent === "claude") {
    const bin = process.env.BOBY_CLAUDE_BIN ?? DEFAULT_CLAUDE_BIN;
    // Spec 008 — pont hooks (kind council = lecture seule) ; null tant que cli_hooks.enabled est OFF.
    const hooks = registerCliRun({ runId: `council-${randomUUID()}`, kind: "council", agent: "claude" });
    const env = hooks ? { ...safeEnv(ENV_PROFILES.claude), ...hooks.host.env } : safeEnv(ENV_PROFILES.claude);
    return spawnCapture(bin, ["--print", prompt, ...(hooks?.host.args ?? [])], timeoutMs, env)
      .finally(() => hooks?.finish(null));
  }
  if (agent === "codex") {
    const bin = process.env.BOBY_CODEX_BIN ?? DEFAULT_CODEX_BIN;
    // codex exec sans --full-auto = mode read-only, pas d'écriture.
    return spawnCapture(bin, ["exec", prompt], timeoutMs, safeEnv(ENV_PROFILES.codex));
  }
  return Promise.reject(new Error(`agent inconnu: ${agent}`));
}

// env : passé par l'appelant via safeEnv(ENV_PROFILES.*) — allowlist qui exclut
// BOBY_GATEWAY_KEY et les *_API_KEY réservés au runner (fix audit : `{...process.env}`
// fuitait la master key + clés API dans le subprocess nourri de texte conversationnel).
function spawnCapture(bin: string, args: string[], timeoutMs: number, env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(bin, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let resolved = false;

    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      if (!resolved) {
        resolved = true;
        reject(new Error(`timeout ${timeoutMs}ms sur ${bin}`));
      }
    }, timeoutMs);

    child.stdout.on("data", (c: Buffer) => { stdout += c.toString("utf8"); });
    child.stderr.on("data", () => { /* swallow */ });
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
      if (code === 0) resolve(stdout);
      else reject(new Error(`${bin} exit code ${code}`));
    });
  });
}
