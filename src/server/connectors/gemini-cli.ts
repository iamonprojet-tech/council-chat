// Tier 1 — connecteur Gemini via le CLI officiel `gemini` (mode -p / headless).
// Utilise l'authentification de l'abonnement Gemini déjà configurée sur la
// machine. Pas de clé API en clair, pas d'OpenRouter.
//
// 2026-06-04 (Bibi) : RE-MIGRÉ d'OpenRouter → CLI pour exploiter l'abonnement
// payé (règle : seuls DeepSeek + MiniMax passent par OpenRouter). Le passage
// OpenRouter du 29-mai était dû aux crashes headless de l'ancienne CLI ; la
// version actuelle répond en headless (smoke OK). Robustesse anti-crash :
//   - cwd = tmpdir → pas de prompt « trust folder » sur un dépôt,
//   - --approval-mode plan → read-only NON-BLOQUANT (jamais d'attente
//     d'approbation d'outil = cause du timeout/crash de mai) + sécurité (un
//     membre du council ne doit exécuter aucun outil),
//   - timeout 120s + erreur propre (le circuit breaker du council prend le relais).
//
// Modèle par défaut : gemini-2.5-flash (rapide, thinking auto-modulé par le
// modèle). Override via GEMINI_CLI_MODEL (ex: gemini-2.5-pro pour la profondeur).
import { tmpdir } from "node:os";
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { cliAvailable, ENV_PROFILES, runCli, safeEnv } from "./process.ts";
import { flattenPrompt } from "./prompt.ts";

const CLI = process.env.GEMINI_CLI || "gemini";
const CLI_MODEL = process.env.GEMINI_CLI_MODEL || "gemini-2.5-flash";

/** Lignes de « chrome » que la CLI gemini peut écrire sur stdout (à filtrer). */
const NOISE = /^(Warning:|Ripgrep is not available|Loaded cached credentials|Data collection)/i;

export class GeminiCliConnector implements Connector {
  readonly id = "gemini";
  readonly displayName = "Gemini";
  readonly tier = 1 as const;
  readonly kind = "cli";

  requiresManualLogin(): boolean {
    return false; // auth gérée par la CLI gemini (abonnement)
  }
  supportsGroupDebate(): boolean {
    return true;
  }
  supportsStreaming(): boolean {
    return false; // mode -p : réponse en un bloc
  }

  async sendMessage(req: AskRequest): Promise<ReplyHandle> {
    return {
      connectorId: this.id,
      internal: {
        prompt: flattenPrompt(req, {
          name: this.displayName,
          model: `${CLI_MODEL} (Gemini CLI, abonnement)`,
        }),
      },
    };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    const { prompt } = handle.internal as { prompt: string };
    // cwd = tmpdir : participant de chat pur — n'agit sur aucun projet et évite
    // le prompt interactif « trust this folder » de la CLI gemini.
    const r = await runCli(
      CLI,
      ["-m", CLI_MODEL, "--approval-mode", "plan", "-p", prompt],
      { cwd: tmpdir(), timeoutMs: 120_000, env: safeEnv(ENV_PROFILES.gemini) },
    );
    if (r.code !== 0 && !r.stdout.trim()) {
      throw new Error(`gemini CLI a échoué (code ${r.code}) : ${r.stderr.slice(0, 300)}`);
    }
    // stdout = réponse ; les warnings de la CLI partent sur stderr, mais on
    // nettoie les éventuelles lignes de chrome qui fuiraient sur stdout.
    const answer = r.stdout
      .split("\n")
      .filter((l) => !NOISE.test(l.trim()))
      .join("\n")
      .trim();
    yield { delta: answer };
  }

  async healthCheck(): Promise<HealthStatus> {
    const ok = await cliAvailable(CLI);
    return ok
      ? { ok: true, detail: `CLI \`${CLI}\` disponible (modèle ${CLI_MODEL}, abonnement).` }
      : { ok: false, detail: `CLI \`${CLI}\` introuvable dans le PATH.` };
  }
}
