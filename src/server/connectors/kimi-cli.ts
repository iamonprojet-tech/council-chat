// Tier 1 — connecteur Kimi via le CLI officiel `kimi` (Moonshot).
// Mode non-interactif : `kimi --print --output-format stream-json`.
// Auth : session OAuth « Kimi Code » configurée une fois via `kimi` puis
// `/login`. Aucune variable de clé Kimi/Moonshot n'est transmise au processus.
//
// L'invocation, le profil sans outil et le parsing stream-json sont validés
// contre la session Kimi configurée sur le VPS (canari 2026-07-27).
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { cliAvailable, runCli, safeEnv } from "./process.ts";
import { flattenPrompt } from "./prompt.ts";

const CLI = process.env.KIMI_CLI || "kimi";
// Modèle épinglé : sans `-m`, kimi suit `default_model` de ~/.kimi/config.toml.
// Override côté Boby via KIMI_CLI_MODEL ; cette variable n'est pas transmise au
// processus enfant afin de ne pas ouvrir un canal de secrets provider.
const CLI_MODEL = process.env.KIMI_CLI_MODEL || "kimi-code/k3";
const MODEL_LABEL = CLI_MODEL === "kimi-code/k3" ? "Kimi K3" : CLI_MODEL;

export function getKimiChatAgentPath(): string {
  return fileURLToPath(new URL("./kimi-boby-chat-agent.yaml", import.meta.url));
}

export function getKimiEmptyMcpPath(): string {
  return fileURLToPath(new URL("./kimi-empty-mcp.json", import.meta.url));
}

export function getKimiChatSystemPath(): string {
  return fileURLToPath(new URL("./kimi-boby-chat-system.md", import.meta.url));
}

export function getKimiEmptySkillsPath(): string {
  return fileURLToPath(new URL("./kimi-empty-skills", import.meta.url));
}

export async function assertNoKimiPlugins(
  pluginsDir = join(homedir(), ".kimi", "plugins"),
): Promise<void> {
  try {
    const entries = await readdir(pluginsDir);
    if (entries.length > 0) {
      throw new Error(
        "Kimi salon refusé : des plugins Kimi sont installés. " +
          "Le salon exige un profil strictement sans outil.",
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

export function buildKimiCliEnv(): NodeJS.ProcessEnv {
  // `safeEnv()` sans profil provider transmet uniquement PATH/HOME/locale.
  // L'authentification provient donc obligatoirement des fichiers OAuth du CLI,
  // jamais de KIMI_API_KEY, MOONSHOT_API_KEY ou d'une clé oubliée sur le VPS.
  const env = safeEnv();
  env.KIMI_DISABLE_TELEMETRY = "1";
  env.KIMI_CODE_NO_AUTO_UPDATE = "1";
  env.KIMI_DISABLE_CRON = "1";
  return env;
}

export function buildKimiCliArgs(workDir = tmpdir()): string[] {
  return [
    "--print",
    "-m", CLI_MODEL,
    "--thinking",
    "--input-format", "text",
    "--output-format", "stream-json",
    "--agent-file", getKimiChatAgentPath(),
    // Fournir un fichier explicite empêche le chargement automatique du MCP
    // utilisateur. Le custom agent refuse de toute façon tous les outils.
    "--mcp-config-file", getKimiEmptyMcpPath(),
    "--skills-dir", getKimiEmptySkillsPath(),
    "--max-steps-per-turn", "1",
    "--max-retries-per-step", "2",
    "--work-dir", workDir,
  ];
}

export class KimiCliConnector implements Connector {
  readonly id = "kimi";
  readonly displayName = "Kimi";
  readonly tier = 1 as const;
  readonly kind = "cli";

  requiresManualLogin(): boolean {
    return false; // login fait une fois dans le CLI kimi (`kimi` puis `/login`)
  }
  supportsGroupDebate(): boolean {
    return true;
  }
  supportsStreaming(): boolean {
    return false;
  }

  async sendMessage(req: AskRequest): Promise<ReplyHandle> {
    return {
      connectorId: this.id,
      internal: flattenPrompt(req, {
        name: this.displayName,
        model: `${MODEL_LABEL} (CLI Kimi Code — thinking activé)`,
      }),
    };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    const prompt = handle.internal as string;
    // Les plugins Kimi sont chargés hors de la liste `tools` du fichier agent.
    // Refus explicite avant le spawn : une installation future ne doit jamais
    // réactiver silencieusement des outils dans le salon.
    await assertNoKimiPlugins();
    // Répertoire 0700 unique : aucune configuration ou skill de projet placé
    // dans un /tmp partagé ne peut être découvert par le CLI.
    const workDir = await mkdtemp(join(tmpdir(), "boby-kimi-chat-"));
    let result: Awaited<ReturnType<typeof runCli>>;
    try {
      result = await runCli(
        CLI,
        buildKimiCliArgs(workDir),
        {
          input: prompt,
          timeoutMs: 120_000,
          env: buildKimiCliEnv(),
        },
      );
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
    if (/LLM not set/i.test(result.stdout) || /LLM not set/i.test(result.stderr)) {
      throw new Error(
        "Kimi non configuré. Lance `kimi` dans un terminal puis `/login` " +
          "(OAuth « Kimi Code ») une fois.",
      );
    }
    const { answer, thinking } = extractKimiAnswerAndThinking(result.stdout);
    if (!answer && result.code !== 0) {
      throw new Error(
        `kimi CLI a échoué (code ${result.code}) : ${(result.stderr || result.stdout).slice(0, 300)}`,
      );
    }
    yield { delta: answer, thinking: thinking || undefined };
  }

  async healthCheck(): Promise<HealthStatus> {
    const ok = await cliAvailable(CLI);
    return ok
      ? {
          ok: true,
          detail: `CLI \`${CLI}\` disponible, environnement OAuth-only. (Login : \`kimi\` puis \`/login\` si nécessaire.)`,
        }
      : {
          ok: false,
          detail: `CLI \`${CLI}\` introuvable. Installer : uv tool install kimi-cli`,
        };
  }
}

/** Extrait la réponse de la sortie `kimi --print --output-format stream-json`. */
export function extractKimiAnswer(stdout: string): string {
  return extractKimiAnswerAndThinking(stdout).answer;
}

/** Extraction conjointe answer + thinking pour Kimi K2.x/K3. */
export function extractKimiAnswerAndThinking(stdout: string): { answer: string; thinking: string } {
  let fromJsonText = "";
  const thinkParts: string[] = [];
  const plain: string[] = [];
  for (const line of stdout.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    if (text.startsWith("{")) {
      try {
        const event = JSON.parse(text) as Record<string, unknown>;
        const picked = pickTextAndThink(event);
        if (picked.text) fromJsonText = picked.text;
        if (picked.think) thinkParts.push(picked.think);
        continue;
      } catch {
        // pas du JSON exploitable
      }
    }
    if (/^Turn(Begin|End)\(/.test(text) || text === "LLM not set") continue;
    plain.push(text);
  }
  return {
    answer: (fromJsonText || plain.join("\n")).trim(),
    thinking: thinkParts.join("\n").trim(),
  };
}

function pickTextAndThink(event: Record<string, unknown>): { text: string; think: string } {
  let text = "";
  let think = "";
  if (typeof event.text === "string") text = event.text;
  else if (typeof event.content === "string") text = event.content;

  if (Array.isArray(event.content)) {
    const textOut: string[] = [];
    const thinkOut: string[] = [];
    for (const raw of event.content) {
      const block = raw as Record<string, unknown> | null;
      if (!block) continue;
      if (block.type === "text" && typeof block.text === "string") {
        textOut.push(block.text);
      } else if (
        (block.type === "think" || block.type === "thinking")
        && typeof block.text === "string"
      ) {
        thinkOut.push(block.text);
      }
    }
    if (textOut.length > 0) text = textOut.join("\n");
    if (thinkOut.length > 0) think = thinkOut.join("\n");
  }
  if (!text) {
    const message = event.message as { content?: unknown } | undefined;
    if (message && typeof message.content === "string") text = message.content;
    else {
      const item = event.item as { text?: unknown } | undefined;
      if (item && typeof item.text === "string") text = item.text;
    }
  }
  return { text, think };
}
