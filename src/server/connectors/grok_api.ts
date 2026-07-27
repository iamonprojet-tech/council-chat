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
import { tmpdir } from "node:os";
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { cliAvailable, ENV_PROFILES, runCliStream, safeEnv } from "./process.ts";
import { flattenPrompt } from "./prompt.ts";

const CLI = process.env.GROK_CLI || "grok";
// Effort de raisonnement explicite pour le council. Override possible via
// GROK_REASONING_EFFORT si une mission exige un autre compromis.
const REASONING = process.env.GROK_REASONING_EFFORT || "high";

export function buildGrokCliArgs(): string[] {
  return [
    "--prompt-file", "/dev/stdin",
    "--reasoning-effort", REASONING,
    "--no-alt-screen",
  ];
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
    return {
      connectorId: this.id,
      internal: {
        prompt: flattenPrompt(req, {
          name: this.displayName,
          model: `grok-build (Grok CLI xAI, reasoning ${REASONING})`,
        }),
      },
    };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    const { prompt } = handle.internal as { prompt: string };
    // cwd = tmpdir : participant de chat pur (pas d'accès projet). --no-alt-screen
    // évite la TUI plein écran en mode headless.
    for await (const chunk of runCliStream(
      CLI,
      buildGrokCliArgs(),
      {
        input: prompt,
        cwd: tmpdir(),
        timeoutMs: 120_000,
        env: safeEnv(ENV_PROFILES.grok),
      },
    )) {
      if (chunk) yield { delta: chunk };
    }
  }

  async healthCheck(): Promise<HealthStatus> {
    const ok = await cliAvailable(CLI);
    return ok
      ? { ok: true, detail: `CLI \`${CLI}\` disponible (abonnement xAI, reasoning ${REASONING}).` }
      : { ok: false, detail: `CLI \`${CLI}\` introuvable dans le PATH.` };
  }
}
