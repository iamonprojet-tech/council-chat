// Tier 1 — connecteur Claude via le CLI officiel `claude` (mode -p / headless).
// Utilise l'authentification de l'abonnement Claude déjà configurée sur la
// machine. Pas de scraping, pas de clé API en clair.
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { cliAvailable, ENV_PROFILES, runCli, safeEnv } from "./process.ts";
import { flattenPrompt } from "./prompt.ts";

const CLI = process.env.CLAUDE_CLI || "claude";
// Modèle élite par défaut : opus (alias vers Opus 4.7 actuel, 1M context).
// Override via env CLAUDE_MODEL si besoin (ex: "sonnet" pour rapidité).
const MODEL = process.env.CLAUDE_MODEL || "opus";

export class ClaudeCliConnector implements Connector {
  readonly id = "claude";
  readonly displayName = "Claude";
  readonly tier = 1 as const;
  readonly kind = "cli";

  requiresManualLogin(): boolean {
    return false; // login géré par le CLI claude lui-même
  }
  supportsGroupDebate(): boolean {
    return true;
  }
  supportsStreaming(): boolean {
    return false; // mode --output-format json : réponse en un bloc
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
    const args = ["-p", "--output-format", "json", "--model", MODEL];
    if (contextPath) {
      // Profil d'outils READ-ONLY pour le mode contexte projet. Allowlist
      // ET denylist explicites (audit Codex v0.2.1) : --allowedTools n'est
      // pas une garantie dure quand des MCP utilisateur sont chargés.
      args.push("--allowedTools", "Read,Glob,Grep");
      args.push("--disallowedTools", "Bash,Edit,Write,WebSearch,WebFetch");
    }
    const r = await runCli(CLI, args, {
      input: prompt,
      cwd: contextPath,
      timeoutMs: 180_000,
      env: safeEnv(ENV_PROFILES.claude),
    });
    if (r.code !== 0) {
      throw new Error(`claude CLI a échoué (code ${r.code}) : ${r.stderr.slice(0, 300)}`);
    }
    let result = "";
    try {
      const parsed = JSON.parse(r.stdout) as { result?: string; is_error?: boolean };
      if (parsed.is_error) throw new Error("claude a renvoyé une erreur applicative");
      result = parsed.result ?? "";
    } catch {
      result = r.stdout.trim(); // sortie inattendue : on renvoie le brut
    }
    yield { delta: result };
  }

  async healthCheck(): Promise<HealthStatus> {
    const ok = await cliAvailable(CLI);
    return ok
      ? { ok: true, detail: `CLI \`${CLI}\` disponible.` }
      : { ok: false, detail: `CLI \`${CLI}\` introuvable dans le PATH.` };
  }
}
