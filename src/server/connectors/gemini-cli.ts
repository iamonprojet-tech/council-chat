// Tier 1 — connecteur Gemini via le CLI officiel `gemini` (@google/gemini-cli).
// Non installé par défaut : si absent, healthCheck l'indique clairement.
// Installation : npm install -g @google/gemini-cli  (voir docs/INSTALL.md).
import { existsSync, readFileSync } from "node:fs";
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import {
  CliTimeoutError,
  cliAvailable,
  ENV_PROFILES,
  runCli,
  safeEnv,
} from "./process.ts";
import { CooldownError } from "./types.ts";
import { flattenPrompt } from "./prompt.ts";

const CLI = process.env.GEMINI_CLI || "gemini";
// Mode élite (Bibi sur Google AI Ultra) : gemini-2.5-pro par défaut. Le CLI
// 0.42.0 route parfois vers des previews 3.x qui retournent « No capacity
// available » — pro reste stable et plus puissant que flash.
// Si l'API Google throttle, fallback recommandé : GEMINI_MODEL=gemini-2.5-flash.
const MODEL =
  process.env.GEMINI_CLI_MODEL || process.env.GEMINI_MODEL || "gemini-2.5-pro";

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
    const env = {
      ...safeEnv(ENV_PROFILES.gemini),
      GEMINI_MODEL: MODEL,
      TERM: "dumb",
      CI: "1",
      NO_COLOR: "1",
    };
    // Truncate intelligent : on garde la FIN du prompt (la question
    // utilisateur + l'instruction de réponse) plutôt que le DÉBUT
    // (Constitution + history complète). Sinon Gemini reçoit le contexte
    // sans savoir QUOI on lui demande, et boucle en interne → timeout.
    //
    // Limite 8 KB choisie empiriquement : au-dessus, Gemini rejette
    // souvent avec « invalid content after all retries ». À 2.5 KB le
    // prompt basique passe en 14s.
    const MAX_LEN = 8_000;
    const truncatedPrompt = prompt.length <= MAX_LEN
      ? prompt
      : "[…début du contexte tronqué pour rester sous la limite Gemini…]\n\n" +
        prompt.slice(prompt.length - MAX_LEN);
    const safePrompt = escapeGeminiAtCommands(truncatedPrompt);
    let r;
    try {
      r = await runCli(
        CLI,
        [
          "--model",
          MODEL,
          "--skip-trust",
          "--output-format",
          "text",
          "-p",
          safePrompt,
        ],
        {
          cwd: contextPath,
          // 90s : avec le truncate à 8 KB et un modèle dispo, gemini répond
          // en 5-15s. Au-delà = retry interne sur 429 ou hang API → on
          // n'attend pas plus longtemps. Le cooldown auto 60s (détection
          // 429 dans stderr ci-dessous) prend le relais pour éviter de
          // re-cogner Google API immédiatement.
          timeoutMs: 90_000,
          env,
        },
      );
    } catch (err) {
      if (err instanceof CliTimeoutError) {
        // Codex P1 — timeout 429 probable : on bascule en cooldown 60s
        // pour ne pas re-lancer immédiatement.
        throw new CooldownError("gemini", "rate-limit", Date.now() + 60_000);
      }
      throw err;
    }

    // Audit 429 : le CLI gemini fait des retries internes 2+ min quand
    // l'API renvoie 429 RESOURCE_EXHAUSTED, ce qui hang la conv et empile
    // les procs zombies en mode débat/discussion. Dès qu'on voit le
    // pattern, on bascule en CooldownError 60s — l'orchestrator gère
    // (catch CooldownError → cooldownUntil dans l'UI, plus de réutilisation
    // immédiate du connecteur).
    const stderrAll = (r.stderr || "").trim();
    if (
      /status:\s*429|RESOURCE_EXHAUSTED|rate[- ]?limit|too many requests/i.test(stderrAll) &&
      // Si stdout a quand même un contenu valide, on ne cooldown pas —
      // le retry interne a fini par marcher cette fois.
      stripWarnings(r.stdout).trim().length === 0
    ) {
      throw new CooldownError("gemini", "rate-limit", Date.now() + 60_000);
    }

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
      const reportDetail = extractGeminiReportDetail(stderr);
      const diagnostic = [stderr, reportDetail && `Rapport CLI : ${reportDetail}`]
        .filter(Boolean)
        .join("\n");
      const hint = inferGeminiErrorHint(diagnostic);
      throw new Error(
        `gemini CLI a échoué (code ${r.code})${hint ? " — " + hint : ""} : ${diagnostic.slice(0, 700)}`,
      );
    }
    // code === 0 mais stdout vide → renvoyer une chaîne explicite plutôt
    // que de laisser l'orchestrateur croire à un succès vide.
    throw new Error("gemini CLI a renvoyé une sortie vide (code 0).");
  }

  async healthCheck(): Promise<HealthStatus> {
    const ok = await cliAvailable(CLI);
    return ok
      ? { ok: true, detail: `CLI \`${CLI}\` disponible, modèle \`${MODEL}\`.` }
      : {
          ok: false,
          needsLogin: false,
          detail: `CLI \`${CLI}\` absent. Installer : npm install -g @google/gemini-cli`,
        };
  }
}

/**
 * En headless, le CLI Gemini appelle quand même handleAtCommand() et traite
 * tout `@foo` comme une référence fichier/agent. Dans les prompts boby, `@k`,
 * `@codex`, etc. sont du texte. Sans échappement, le CLI peut injecter
 * package-lock.json ou d'autres fichiers dans le prompt et provoquer timeout /
 * « invalid content ».
 */
function escapeGeminiAtCommands(prompt: string): string {
  return prompt.replace(/(?<!\\)@/g, "\\@");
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
  if (/no capacity available/i.test(stderr)) {
    return "capacité Gemini indisponible côté Google";
  }
  if (/resource exhausted|quota|rate limit|429/i.test(stderr)) {
    return "quota / rate-limit dépassé";
  }
  if (/invalid content after all retries/i.test(stderr)) {
    return "API a refusé le contenu (filtre safety, prompt trop long, ou quota dépassé)";
  }
  if (/retry attempts exhausted/i.test(stderr)) return "retries internes Gemini épuisés";
  if (/unauthor|401|403/i.test(stderr)) return "authentification expirée (re-login Google)";
  if (/timed? out|deadline/i.test(stderr)) return "timeout réseau";
  return "";
}

interface GeminiErrorReport {
  error?: {
    message?: unknown;
    stack?: unknown;
  };
}

function extractGeminiReportDetail(stderr: string): string {
  const match = /Full report available at:\s*(\S+)/i.exec(stderr);
  if (!match) return "";

  const reportPath = match[1];
  if (!reportPath.includes("gemini-client-error") || !existsSync(reportPath)) {
    return "";
  }

  try {
    const report = JSON.parse(readFileSync(reportPath, "utf8")) as GeminiErrorReport;
    const message = typeof report.error?.message === "string"
      ? report.error.message
      : "";
    const stack = typeof report.error?.stack === "string" ? report.error.stack : "";
    const capacity = /No capacity available[^\n]*/i.exec(stack)?.[0] ?? "";
    return [message, capacity].filter(Boolean).join(" — ").slice(0, 400);
  } catch {
    return "";
  }
}
