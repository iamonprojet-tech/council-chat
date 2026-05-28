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
    // --skip-trust : depuis gemini-cli 0.42, le CLI refuse de tourner dans
    // un répertoire non « trusted » et bloque sur un prompt interactif quand
    // on l'invoque headless → timeout à 180 s côté boby. On opte-out du check
    // pour cette session ; le sandbox du process boby reste la barrière.
    // PR-WIRE-5IA — `--output-format json` permet de récupérer le bloc
    // `thoughts` (Gemini 2.5+ thinking) en plus du texte.
    const r = await runCli(CLI, ["--skip-trust", "--output-format", "json", "-p", prompt], {
      cwd: contextPath,
      // Brief 1 v0.89.4 — bump 30→60s : gemini-cli peut prendre 25-45s
      // avec extended thinking + JSON output sur prompts longs.
      // PR-V099 — bump 60→120s : reasoning lourd + débat multi-round dépasse 60s.
      timeoutMs: 120_000,
      env: safeEnv(ENV_PROFILES.gemini),
    });
    if (r.code !== 0) {
      throw new Error(`gemini CLI a échoué (code ${r.code}) : ${r.stderr.slice(0, 300)}`);
    }
    const { answer, thinking } = extractGeminiAnswer(r.stdout);
    yield { delta: answer, thinking: thinking || undefined };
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
 * PR-WIRE-5IA — parse `gemini --output-format json` ; tolérant aux schémas.
 * Le CLI émet un objet JSON avec `response` (texte) et éventuellement
 * `thoughts` ou `thinking` (Gemini 2.5+ extended thinking). Fallback : texte brut.
 */
export function extractGeminiAnswer(stdout: string): { answer: string; thinking: string } {
  const trimmed = stdout.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return { answer: trimmed, thinking: "" };
  }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const answer =
      (typeof parsed.response === "string" && parsed.response) ||
      (typeof parsed.result === "string" && parsed.result) ||
      (typeof parsed.text === "string" && parsed.text) ||
      "";
    const thoughtsRaw =
      (typeof parsed.thoughts === "string" && parsed.thoughts) ||
      (typeof parsed.thinking === "string" && parsed.thinking) ||
      "";
    const thinking = Array.isArray(parsed.thoughts)
      ? (parsed.thoughts as unknown[])
          .map((t) =>
            typeof t === "string"
              ? t
              : (t as Record<string, unknown>)?.text ?? "",
          )
          .filter((t): t is string => typeof t === "string" && t.length > 0)
          .join("\n")
      : thoughtsRaw;
    return {
      answer: (answer || trimmed).trim(),
      thinking: thinking.trim(),
    };
  } catch {
    return { answer: trimmed, thinking: "" };
  }
}
