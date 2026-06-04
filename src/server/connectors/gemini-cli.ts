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
// Modèle : par défaut on laisse la CLI choisir SON défaut (= gemini-3, le meilleur
// dispo sur l'abo au 4-juin ; vérifié actif). ⚠️ gemini-3 a un quota plus serré que
// 2.5 — s'il sature sous la charge du council, pin GEMINI_CLI_MODEL=gemini-2.5-flash
// (stable, rapide) pour repli immédiat sans redéploiement.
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

const CLI = process.env.GEMINI_CLI || "gemini";
const CLI_MODEL = process.env.GEMINI_CLI_MODEL || ""; // vide = défaut CLI (gemini-3)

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
    return true; // stdout streamé au fil de l'eau via runCliStream
  }

  async sendMessage(req: AskRequest): Promise<ReplyHandle> {
    return {
      connectorId: this.id,
      internal: {
        prompt: flattenPrompt(req, {
          name: this.displayName,
          model: `${CLI_MODEL || "gemini-3 (défaut CLI)"} (Gemini CLI, abonnement)`,
        }),
      },
    };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    const { prompt } = handle.internal as { prompt: string };
    // cwd = tmpdir : participant de chat pur — n'agit sur aucun projet.
    // --skip-trust : sous le sandbox systemd (PrivateTmp), le cwd est un dossier
    // éphémère NON « trusted » → sans ça la CLI force approval=default et échoue
    // (code 55, vérifié en prod). --skip-trust + --approval-mode plan = read-only,
    // non-bloquant. runCliStream ne yield QUE stdout (warnings sur stderr).
    // CLI_MODEL vide → on n'ajoute pas -m → la CLI prend son modèle par défaut
    // (gemini-3, le meilleur dispo sur l'abo). Pinné seulement si GEMINI_CLI_MODEL set.
    const args = CLI_MODEL
      ? ["-m", CLI_MODEL, "--skip-trust", "--approval-mode", "plan", "-p", prompt]
      : ["--skip-trust", "--approval-mode", "plan", "-p", prompt];
    for await (const chunk of runCliStream(
      CLI,
      args,
      { cwd: tmpdir(), timeoutMs: 120_000, env: safeEnv(ENV_PROFILES.gemini) },
    )) {
      if (chunk) yield { delta: chunk };
    }
  }

  async healthCheck(): Promise<HealthStatus> {
    const ok = await cliAvailable(CLI);
    return ok
      ? { ok: true, detail: `CLI \`${CLI}\` disponible (modèle ${CLI_MODEL}, abonnement).` }
      : { ok: false, detail: `CLI \`${CLI}\` introuvable dans le PATH.` };
  }
}
