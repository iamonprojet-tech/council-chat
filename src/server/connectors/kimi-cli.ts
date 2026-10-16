// Tier 1 — connecteur Kimi via le CLI officiel `kimi` (Moonshot).
// Mode non-interactif : `kimi --print --output-format stream-json --prompt …`.
// Auth : login OAuth « Kimi Code » (ou clé API) configuré une fois via
// `kimi` puis `/login`. Pas de scraping, pas de triche.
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
import { cliAvailable, ENV_PROFILES, runCli, safeEnv } from "./process.ts";
import { flattenPrompt } from "./prompt.ts";
import { cliMissingDetail } from "./user_messages.ts";
import { resolveModel } from "./model_catalog.ts";

const CLI = process.env.KIMI_CLI || "kimi";
// Modèle épinglé : sans `-m`, kimi suit `default_model` de ~/.kimi/config.toml
// (= kimi-code/kimi-for-coding, K2.7) → le membre Kimi ne tournait pas sur K3.
// Clé telle que déclarée dans ce config. Override via KIMI_CLI_MODEL.
const CLI_MODEL = process.env.KIMI_CLI_MODEL || "kimi-code/k3";
// Idem claude-cli.ts : sous override, pas d'identité "K3" inventée.
const labelOf = (model: string): string => (model === "kimi-code/k3" ? "Kimi K3" : model);
// Raisonnement : désactivé par défaut (mesuré sur le VPS : +2,5 s sur une phrase
// simple, +15 s sur une question de fond). KIMI_THINKING=1 le rétablit.
const THINKING = process.env.KIMI_THINKING === "1";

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
  const env = safeEnv(ENV_PROFILES.kimi);
  // Le fichier agent impose tools:[] + subagents:{} et est donc plus
  // restrictif que l'agent par défaut. La version 1.49.0 installée prend
  // nativement `--agent-file`; aucun drapeau expérimental global n'est requis.
  env.KIMI_DISABLE_TELEMETRY = "1";
  env.KIMI_CODE_NO_AUTO_UPDATE = "1";
  env.KIMI_DISABLE_CRON = "1";
  return env;
}

export function buildKimiCliArgs(workDir = tmpdir(), model = CLI_MODEL): string[] {
  return [
    "--print",
    "-m", model,
    THINKING ? "--thinking" : "--no-thinking",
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

export function assertKimiCommandSucceeded(result: {
  code: number | null;
  stdout: string;
  stderr: string;
}): void {
  if (result.code !== 0) {
    throw new Error(`kimi CLI a échoué (code ${result.code}).`);
  }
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
    const model = resolveModel(this.id, req.model, CLI_MODEL);
    return {
      connectorId: this.id,
      internal: {
        model,
        prompt: flattenPrompt(req, {
          name: this.displayName,
          model: `${labelOf(model)} (CLI Kimi Code)`,
        }),
        signal: req.signal,
      },
    };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    // Les plugins Kimi sont chargés hors de la liste `tools` du fichier agent.
    // Refus explicite avant le spawn : une installation future ne doit jamais
    // réactiver silencieusement des outils dans le salon.
    await assertNoKimiPlugins();
    // Répertoire 0700 unique : aucune configuration ou skill de projet placé
    // dans un /tmp partagé ne peut être découvert par le CLI.
    const workDir = await mkdtemp(join(tmpdir(), "boby-kimi-chat-"));
    let r: Awaited<ReturnType<typeof runCli>>;
    try {
      r = await runCli(
        CLI,
        // Kimi n'expose pas de niveau high/medium : `--thinking` active son
        // raisonnement maximal disponible pour le modèle sélectionné.
        buildKimiCliArgs(workDir, (handle.internal as { model?: string }).model),
        // Brief 1 v0.89.4 — bump 30→60s : kimi-cli stream-json + thinking
        // bloque 25-40s sur prompts longs.
        // PR-V099 — bump 60→120s : kimi en débat multi-round peut dépasser 60s
        // (vu en live, "Délai dépassé 60000 ms pour kimi").
        {
          input: (handle.internal as { prompt: string }).prompt,
          timeoutMs: 120_000,
          env: buildKimiCliEnv(),
          signal: (handle.internal as { signal?: AbortSignal }).signal,
        },
      );
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
    if (/LLM not set/i.test(r.stdout) || /LLM not set/i.test(r.stderr)) {
      throw new Error(
        "Kimi non configuré. Lance `kimi` dans un terminal puis `/login` " +
          "(OAuth « Kimi Code ») une fois.",
      );
    }
    assertKimiCommandSucceeded(r);
    const { answer, thinking } = extractKimiAnswerAndThinking(r.stdout);
    yield { delta: answer, thinking: thinking || undefined };
  }

  async healthCheck(): Promise<HealthStatus> {
    const ok = await cliAvailable(CLI);
    return ok
      ? {
          ok: true,
          detail: `CLI \`${CLI}\` disponible. (Login : \`kimi\` puis \`/login\` si non fait.)`,
        }
      : {
          ok: false,
          detail: cliMissingDetail(this.displayName, CLI),
        };
  }
}

/** Extrait la réponse de la sortie `kimi --print --output-format stream-json`. */
export function extractKimiAnswer(stdout: string): string {
  return extractKimiAnswerAndThinking(stdout).answer;
}

/**
 * PR-WIRE-5IA — extraction conjointe answer + thinking pour Kimi K2.x/K3.
 * Kimi émet en stream-json : { role:"assistant", content:[{type:"think",...},{type:"text",...}] }
 * On capture les deux types.
 */
export function extractKimiAnswerAndThinking(stdout: string): { answer: string; thinking: string } {
  let fromJsonText = "";
  const thinkParts: string[] = [];
  const plain: string[] = [];
  for (const line of stdout.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith("{")) {
      try {
        const ev = JSON.parse(t) as Record<string, unknown>;
        const { text, think } = pickTextAndThink(ev);
        if (text) fromJsonText = text;
        if (think) thinkParts.push(think);
        continue;
      } catch {
        /* pas du JSON exploitable */
      }
    }
    if (/^Turn(Begin|End)\(/.test(t) || t === "LLM not set") continue;
    plain.push(t);
  }
  return {
    answer: (fromJsonText || plain.join("\n")).trim(),
    thinking: thinkParts.join("\n").trim(),
  };
}

function pickTextAndThink(ev: Record<string, unknown>): { text: string; think: string } {
  let text = "";
  let think = "";
  if (typeof ev.text === "string") text = ev.text;
  else if (typeof ev.content === "string") text = ev.content;

  if (Array.isArray(ev.content)) {
    const textOut: string[] = [];
    const thinkOut: string[] = [];
    for (const raw of ev.content) {
      const block = raw as Record<string, unknown> | null;
      if (!block) continue;
      if (block.type === "text" && typeof block.text === "string") {
        textOut.push(block.text);
      } else if (block.type === "think" && typeof block.text === "string") {
        thinkOut.push(block.text);
      } else if (block.type === "thinking" && typeof block.text === "string") {
        thinkOut.push(block.text);
      }
    }
    if (textOut.length > 0) text = textOut.join("\n");
    if (thinkOut.length > 0) think = thinkOut.join("\n");
  }
  if (!text) {
    const message = ev.message as { content?: unknown } | undefined;
    if (message && typeof message.content === "string") text = message.content;
    else {
      const item = ev.item as { text?: unknown } | undefined;
      if (item && typeof item.text === "string") text = item.text;
    }
  }
  return { text, think };
}
