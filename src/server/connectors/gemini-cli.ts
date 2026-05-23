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
    const r = await runCli(CLI, ["--skip-trust", "-p", prompt], {
      cwd: contextPath,
      timeoutMs: 180_000,
      env: safeEnv(ENV_PROFILES.gemini),
    });
    if (r.code !== 0) {
      throw new Error(`gemini CLI a échoué (code ${r.code}) : ${r.stderr.slice(0, 300)}`);
    }
    yield { delta: r.stdout.trim() };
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
