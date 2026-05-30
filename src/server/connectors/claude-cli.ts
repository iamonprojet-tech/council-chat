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
// Modèle épinglé : sans `--model`, le CLI claude prenait son défaut (Sonnet) →
// le membre Claude du council ne tournait PAS sur le modèle le plus puissant.
// `opus` = alias "dernier Opus" (= Opus 4.8 au 2026-05-29), future-proof.
// Override via CLAUDE_CLI_MODEL.
const CLI_MODEL = process.env.CLAUDE_CLI_MODEL || "opus";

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
      internal: {
        prompt: flattenPrompt(req, {
          name: this.displayName,
          model: `claude-opus-4-8 (Claude Max, CLI --model ${CLI_MODEL})`,
        }),
        contextPath: req.contextPath,
      },
    };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    const { prompt, contextPath } = handle.internal as {
      prompt: string;
      contextPath?: string;
    };
    const args = ["-p", "--output-format", "json", "--model", CLI_MODEL];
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
      // Brief 1 v0.89.4 — bump 30→60s : Claude CLI peut prendre 30-50s
      // sur prompts longs. PR-V099 — bump 60→120s pour cohérence avec les
      // autres CLI (Kimi/Gemini/Codex) en débat multi-round.
      timeoutMs: 120_000,
      env: safeEnv(ENV_PROFILES.claude),
    });
    if (r.code !== 0) {
      throw new Error(`claude CLI a échoué (code ${r.code}) : ${r.stderr.slice(0, 300)}`);
    }
    let result = "";
    let thinking = "";
    try {
      const parsed = JSON.parse(r.stdout) as {
        result?: string;
        is_error?: boolean;
        // PR-UX-V2 — divers schémas possibles selon version CLI / extended-thinking.
        thinking?: string;
        reasoning?: string;
        thinking_blocks?: Array<{ thinking?: string; text?: string }>;
      };
      if (parsed.is_error) throw new Error("claude a renvoyé une erreur applicative");
      result = parsed.result ?? "";
      if (typeof parsed.thinking === "string" && parsed.thinking.trim().length > 0) {
        thinking = parsed.thinking;
      } else if (typeof parsed.reasoning === "string" && parsed.reasoning.trim().length > 0) {
        thinking = parsed.reasoning;
      } else if (Array.isArray(parsed.thinking_blocks)) {
        thinking = parsed.thinking_blocks
          .map((b) => b.thinking ?? b.text ?? "")
          .filter((x) => x.length > 0)
          .join("\n");
      }
    } catch {
      result = r.stdout.trim(); // sortie inattendue : on renvoie le brut
    }
    yield { delta: result, thinking: thinking || undefined };
  }

  async healthCheck(): Promise<HealthStatus> {
    const ok = await cliAvailable(CLI);
    return ok
      ? { ok: true, detail: `CLI \`${CLI}\` disponible.` }
      : { ok: false, detail: `CLI \`${CLI}\` introuvable dans le PATH.` };
  }
}
