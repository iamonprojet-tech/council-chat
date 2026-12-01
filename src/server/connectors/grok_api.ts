// Tier 1 — connecteur Grok via le CLI officiel `grok` (xAI), mode -p (headless).
// Utilise l'authentification de l'abonnement xAI déjà configurée sur la machine.
//
// 2026-06-04 (Bibi) : MIGRÉ d'OpenRouter → CLI pour exploiter l'abonnement payé
// (règle : seuls DeepSeek + MiniMax passent par OpenRouter). `grok -p` (single-
// turn) streame son stdout au fil de l'eau (vérifié) et sort du texte propre ;
// runCliStream ne yield que stdout (les warnings/erreurs de watch fichiers de la
// CLI partent sur stderr, collectés à part).
//
// L'id reste "grok_api" pour ne pas casser la DB (killswitch:grok_api),
// l'historique des conversations (author_id) ni les sélections de participants.
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { cliAvailable, ENV_PROFILES, runCliStream, safeEnv } from "./process.ts";
import { flattenPrompt } from "./prompt.ts";
import { resolveModel } from "./model_catalog.ts";
import { cliMissingDetail } from "./user_messages.ts";

const CLI = process.env.GROK_CLI || "grok";
export const DEFAULT_GROK_MODEL = "grok-4.7";
const CLI_MODEL = process.env.GROK_CLI_MODEL || DEFAULT_GROK_MODEL;
// Effort de raisonnement explicite pour le council. Override possible via
// GROK_REASONING_EFFORT si une mission exige un autre compromis.
const REASONING = process.env.GROK_REASONING_EFFORT || "high";

/**
 * Sans outils : `--tools ""` ne coupe rien (Grok lit quand même un fichier). On n'autorise donc
 * qu'un outil inoffensif (sa liste de tâches) et on interdit les deux passerelles vers les autres.
 * Essayé le 30 novembre 2026 avec Grok 1.0.13 : il ne lui reste que `todo_write`, et une lecture
 * de fichier ou de page web forcée échoue.
 */
const NO_TOOLS_ARGS = ["--tools", "todo_write", "--disallowed-tools", "search_tool,use_tool", "--disable-web-search", "--no-subagents"];

export function buildGrokCliArgs(promptPath: string, noTools = false, model = CLI_MODEL): string[] {
  return [
    "--prompt-file", promptPath,
    "--model", model,
    "--reasoning-effort", REASONING,
    "--no-alt-screen",
    ...(noTools ? NO_TOOLS_ARGS : []),
  ];
}

/**
 * Grok 0.2.112 ne sait pas rouvrir /dev/stdin lorsque stdin est un pipe créé
 * par Node (ENXIO). Un fichier temporaire 0600 évite à la fois cette panne,
 * l'injection d'options et l'exposition du prompt dans argv.
 */
export async function createGrokPromptFile(prompt: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "boby-grok-"));
  const promptPath = join(directory, "prompt.txt");
  try {
    await writeFile(promptPath, prompt, { encoding: "utf8", mode: 0o600 });
    return promptPath;
  } catch (error) {
    try {
      await removeGrokPromptFile(promptPath);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Échec de création et de nettoyage du prompt temporaire Grok",
      );
    }
    throw error;
  }
}

export async function removeGrokPromptFile(promptPath: string): Promise<void> {
  await unlink(promptPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  await rmdir(dirname(promptPath)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

export class GrokApiConnector implements Connector {
  readonly id = "grok_api";
  readonly displayName = "Grok";
  readonly tier = 1 as const;
  readonly kind = "cli";

  requiresManualLogin(): boolean {
    return false; // auth gérée par la CLI grok (abonnement xAI)
  }
  supportsGroupDebate(): boolean {
    return true;
  }
  supportsStreaming(): boolean {
    return true; // grok -p streame son stdout
  }

  async sendMessage(req: AskRequest): Promise<ReplyHandle> {
    const model = resolveModel(this.id, req.model, CLI_MODEL);
    return {
      connectorId: this.id,
      internal: {
        prompt: flattenPrompt(req, {
          name: this.displayName,
          model: `${model} (Grok CLI xAI, reasoning ${REASONING})`,
        }),
        signal: req.signal,
        noTools: req.noTools === true,
        model,
      },
    };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    const promptPath = await createGrokPromptFile((handle.internal as { prompt: string }).prompt);
    try {
      // cwd = tmpdir : participant de chat pur (pas d'accès projet).
      // Le prompt passe par un fichier privé éphémère : la CLI Grok 0.2.112
      // échoue avec ENXIO sur /dev/stdin quand Node lui fournit un pipe.
      for await (const chunk of runCliStream(
        CLI,
        buildGrokCliArgs(promptPath, (handle.internal as { noTools?: boolean }).noTools === true, (handle.internal as { model?: string }).model),
        {
          cwd: tmpdir(),
          // Grok rend sa réponse d'un bloc, à la fin : une page entière lui a pris entre 5 et 9 minutes (mesuré à la main).
          timeoutMs: 600_000,
          env: safeEnv(ENV_PROFILES.grok),
          signal: (handle.internal as { signal?: AbortSignal }).signal,
        },
      )) {
        if (chunk) yield { delta: chunk };
      }
    } finally {
      await removeGrokPromptFile(promptPath);
    }
  }

  async healthCheck(): Promise<HealthStatus> {
    const ok = await cliAvailable(CLI);
    return ok
      ? { ok: true, detail: `CLI \`${CLI}\` disponible (${CLI_MODEL}, abonnement xAI, reasoning ${REASONING}).` }
      : { ok: false, detail: cliMissingDetail(this.displayName, CLI) };
  }
}
