// Tier 1 — connecteur Gemini via le CLI officiel `gemini` (@google/gemini-cli).
// Non installé par défaut : si absent, healthCheck l'indique clairement.
// Installation : npm install -g @google/gemini-cli  (voir docs/INSTALL.md).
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

export class GeminiCliConnector implements Connector {
  readonly id = "gemini";
  readonly displayName = "Gemini";
  readonly tier = 1 as const;
  readonly kind = "cli";

  requiresManualLogin(): boolean {
    return false; // le CLI gemini gère le login Google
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
      internal: { prompt: flattenPrompt(req), contextPath: req.contextPath },
    };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    const { prompt, contextPath } = handle.internal as {
      prompt: string;
      contextPath?: string;
    };
    // TERM=dumb : empêche le CLI d'émettre les warnings « 256-color support
    // not detected » et de polluer stdout avec des séquences ANSI.
    const env = { ...safeEnv(ENV_PROFILES.gemini), TERM: "dumb", CI: "1" };
    // Truncate à 8 KB : Bibi rapportait des « invalid content after all
    // retries » en mode debate/discussion. Le diagnostic montre que Gemini
    // rejette les prompts trop longs (history qui grossit aux rounds 2-3).
    // À 2.5 KB le prompt boby basique passe en 14s ; 8 KB est une marge
    // confortable qui inclut quelques tours d'historique sans déborder.
    const safePrompt = prompt.length <= 8_000
      ? prompt
      : prompt.slice(0, 8_000) + "\n\n[…historique tronqué pour Gemini…]";
    const r = await runCli(CLI, ["-p", safePrompt], {
      cwd: contextPath,
      // 120s suffit pour un prompt borné à 8 KB (test direct : 14s).
      timeoutMs: 120_000,
      env,
    });
    // Le CLI gemini retourne parfois code != 0 (ex. « API returned invalid
    // content after all retries ») tout en ayant écrit une réponse partielle
    // utile sur stdout. On préfère renvoyer la réponse partielle plutôt que
    // de tout perdre — c'est cohérent avec l'esprit « best-effort, on log
    // l'erreur dans le détail » pour l'utilisateur.
    const text = stripWarnings(r.stdout).trim();
    if (text.length > 0) {
      yield { delta: text };
      return;
    }
    if (r.code !== 0) {
      const stderr = (r.stderr || "").trim();
      const hint = inferGeminiErrorHint(stderr);
      throw new Error(
        `gemini CLI a échoué (code ${r.code})${hint ? " — " + hint : ""} : ${stderr.slice(0, 400)}`,
      );
    }
    // code === 0 mais stdout vide → renvoyer une chaîne explicite plutôt
    // que de laisser l'orchestrateur croire à un succès vide.
    throw new Error("gemini CLI a renvoyé une sortie vide (code 0).");
  }

  async healthCheck(): Promise<HealthStatus> {
    const ok = await cliAvailable(CLI);
    return ok
      ? { ok: true, detail: `CLI \`${CLI}\` disponible.` }
      : {
          ok: false,
          needsLogin: false,
          detail: `CLI \`${CLI}\` absent. Installer : npm install -g @google/gemini-cli`,
        };
  }
}

/**
 * Retire les warnings non-réponse que le CLI gemini écrit en début de
 * stdout (« Ripgrep is not available… », « Warning: 256-color… »).
 * Ces lignes ne sont pas dans stderr — gemini les mélange avec la sortie.
 */
function stripWarnings(stdout: string): string {
  const skipPatterns = [
    /^Warning:/i,
    /^Ripgrep is not available/i,
    /^Loaded cached credentials/i,
    /^Authenticated/i,
  ];
  return stdout
    .split("\n")
    .filter((line) => !skipPatterns.some((re) => re.test(line.trim())))
    .join("\n");
}

function inferGeminiErrorHint(stderr: string): string {
  if (/invalid content after all retries/i.test(stderr)) {
    return "API a refusé le contenu (filtre safety, prompt trop long, ou quota dépassé)";
  }
  if (/quota|rate limit|429/i.test(stderr)) return "quota / rate-limit dépassé";
  if (/unauthor|401|403/i.test(stderr)) return "authentification expirée (re-login Google)";
  if (/timed? out|deadline/i.test(stderr)) return "timeout réseau";
  return "";
}
