// Tier 1 — connecteur Kimi via le CLI officiel `kimi` (Moonshot).
// Mode non-interactif détecté par --help : ancien --print ou nouveau --prompt.
// Auth : login OAuth « Kimi Code » (ou clé API) configuré une fois via
// `kimi` puis `/login`. Pas de scraping, pas de triche.
//
// L'invocation, le profil sans outil et le parsing stream-json sont validés
// contre la session Kimi configurée sur le VPS (canari 2026-07-27).
import { mkdtemp, readdir, readFile, rm, mkdir, symlink, writeFile } from "node:fs/promises";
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

export function buildKimiCliArgs(workDir = tmpdir(), model = CLI_MODEL, prompt = "", dialect: "legacy" | "code" = "legacy"): string[] {
  // shortcut: ce CLI n'a pas d'entrée stdin/fichier pour --prompt ; retirer la borne lorsqu'il en propose une.
  if (dialect === "code" && Buffer.byteLength(prompt, "utf8") > 64 * 1024) {
    throw new Error("Contexte trop long pour ce CLI Kimi (64 Kio maximum). Réduis la discussion ou configure KIMI_CLI vers une version acceptant stdin avec --print.");
  }
  if (dialect === "code") return [
    "-m", model,
    "--output-format", "stream-json",
    "--agent-file", fileURLToPath(new URL("./kimi-boby-chat-agent.md", import.meta.url)),
    "--skills-dir", getKimiEmptySkillsPath(),
    `--prompt=${prompt}`,
  ];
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
    // Déconnexion (kimi 0.29.1) : dite en clair pour que l'interface donne la commande de connexion.
    if (/login_required|requires login|no credential configured/i.test(result.stdout + result.stderr)) {
      throw new Error("kimi CLI : not logged in.");
    }
    throw new Error(`kimi CLI a échoué (code ${result.code}).`);
  }
}

export async function prepareKimiCodeHome(workDir: string, root = process.env.KIMI_CODE_HOME || join(homedir(), ".kimi-code")): Promise<string> {
  const home = join(workDir, "kimi-home");
  await mkdir(home, { mode: 0o700 });
  // Les hooks tournent hors du profil agent : refus plutôt que retrait partiel d'un TOML.
  let config = "";
  try { config = await readFile(join(root, "config.toml"), "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (/^\s*(?:\[\[?\s*["']?hooks\b|["']?hooks["']?\s*=)/m.test(config)) throw new Error("Kimi salon refusé : hooks utilisateur configurés hors du profil sans outil.");
  await writeFile(join(home, "config.toml"), config, { mode: 0o600 });
  // Le lien conserve les renouvellements OAuth ; aucun jeton n'est copié.
  await symlink(join(root, "credentials"), join(home, "credentials"), "dir");
  return home;
}

async function kimiDialect(): Promise<"legacy" | "code"> {
  const help = await runCli(CLI, ["--help"], { timeoutMs: 8_000, env: buildKimiCliEnv() });
  if (help.code !== 0) throw new Error("Aide Kimi inaccessible.");
  if (/--print\b/.test(help.stdout)) return "legacy";
  if (/--prompt\b/.test(help.stdout) && /--agent-file\b/.test(help.stdout)) return "code";
  throw new Error("Version Kimi incompatible.");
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
    const dialect = await kimiDialect();
    // Répertoire 0700 unique : aucune configuration ou skill de projet placé
    // dans un /tmp partagé ne peut être découvert par le CLI.
    const workDir = await mkdtemp(join(tmpdir(), "boby-kimi-chat-"));
    let r: Awaited<ReturnType<typeof runCli>>;
    try {
      const env = buildKimiCliEnv();
      if (dialect === "code") {
        env.KIMI_CODE_HOME = await prepareKimiCodeHome(workDir);
        env.KIMI_CODE_EXPERIMENTAL_FLAG = "1";
      }
      r = await runCli(
        CLI,
        // Kimi n'expose pas de niveau high/medium : `--thinking` active son
        // raisonnement maximal disponible pour le modèle sélectionné.
        buildKimiCliArgs(workDir, (handle.internal as { model?: string }).model, (handle.internal as { prompt: string }).prompt, dialect),
        // Brief 1 v0.89.4 — bump 30→60s : kimi-cli stream-json + thinking
        // bloque 25-40s sur prompts longs.
        // PR-V099 — bump 60→120s : kimi en débat multi-round peut dépasser 60s
        // (vu en live, "Délai dépassé 60000 ms pour kimi").
        {
          input: dialect === "legacy" ? (handle.internal as { prompt: string }).prompt : undefined,
          cwd: workDir,
          timeoutMs: 120_000,
          env,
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
    if (!answer) throw new Error("Kimi n’a renvoyé aucune réponse exploitable.");
    yield { delta: answer, thinking: thinking || undefined };
  }

  async healthCheck(): Promise<HealthStatus> {
    const ok = await cliAvailable(CLI);
    if (!ok) return { ok: false, detail: cliMissingDetail(this.displayName, CLI) };
    try {
      await kimiDialect();
      await assertNoKimiPlugins();
      return { ok: true, available: true, inference_tested: false, detail: "CLI Kimi compatible ; réponse à vérifier." };
    } catch {
      return { ok: false, available: false, failed: true, detail: "CLI Kimi incompatible ou inaccessible." };
    }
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
        if (ev.role !== undefined && ev.role !== "assistant") continue;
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
