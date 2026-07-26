// Tier 1 — connecteur Codex via le CLI officiel `codex` (mode exec).
// Utilisé ici comme PARTICIPANT de chat : sandbox read-only, aucune
// modification du système de fichiers. (L'usage de Codex pour exécuter
// un work order réel est géré séparément par src/server/executor.ts.)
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

const CLI = process.env.CODEX_CLI || "codex";
// La config globale ~/.codex/config.toml est en reasoning "xhigh" (lent : ~10s
// de réflexion avant de répondre). Pour le council on override l'effort PAR
// APPEL — "high" = bon équilibre vitesse/qualité — sans toucher la config
// globale (qui sert aussi à l'usage direct de codex par Bibi).
// Override via CODEX_REASONING_EFFORT (low|medium|high|xhigh).
const REASONING = process.env.CODEX_REASONING_EFFORT || "high";
// Modèle épinglé PAR APPEL (même raison que l'effort) : sans `-c model=…`, le
// membre Codex du council suit ~/.codex/config.toml, qui peut changer au gré de
// l'usage direct de codex par Bibi — boby annoncerait alors un modèle faux.
// `gpt-5.6-sol` = la variante GPT-5.6 servie au compte ChatGPT (vérifié
// 2026-07-26 : `gpt-5.6` nu est refusé — "not supported when using Codex with a
// ChatGPT account"). Override via CODEX_CLI_MODEL.
const CLI_MODEL = process.env.CODEX_CLI_MODEL || "gpt-5.6-sol";

export function buildCodexCliArgs(cwd: string): string[] {
  return [
    "exec",
    "-c", `model=${CLI_MODEL}`,
    "-c", `model_reasoning_effort=${REASONING}`,
    "--sandbox", "read-only",
    "--skip-git-repo-check",
    "-C", cwd,
    "--color", "never",
    "--json",
    "-", // prompt lu depuis stdin : aucun contenu non fiable dans argv
  ];
}

export class CodexCliConnector implements Connector {
  readonly id = "codex";
  readonly displayName = "Codex";
  readonly tier = 1 as const;
  readonly kind = "cli";

  requiresManualLogin(): boolean {
    return false;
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
      internal: {
        prompt: flattenPrompt(req, {
          name: this.displayName,
          model: `${CLI_MODEL} reasoning ${REASONING} (Codex CLI)`,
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
    // Avec contexte projet → -C contextPath (read-only sandbox déjà actif).
    // Sans contexte → tmpdir (chat participant pur, ne touche pas à un projet).
    const cwd = contextPath ?? tmpdir();
    const r = await runCli(
      CLI,
      buildCodexCliArgs(cwd),
      // Brief 1 v0.89.4 — bump 30→60s : codex exec --json peut bloquer
      // 25-45s sur prompts riches. PR-V099 — bump 60→120s cohérence CLI.
      {
        input: prompt,
        cwd,
        timeoutMs: 120_000,
        env: safeEnv(ENV_PROFILES.codex),
      },
    );
    if (r.code !== 0 && !r.stdout.trim()) {
      throw new Error(`codex CLI a échoué (code ${r.code}) : ${r.stderr.slice(0, 300)}`);
    }
    const { answer, reasoning } = extractCodexAnswerAndReasoning(r.stdout);
    yield { delta: answer, thinking: reasoning || undefined };
  }

  async healthCheck(): Promise<HealthStatus> {
    const ok = await cliAvailable(CLI);
    return ok
      ? { ok: true, detail: `CLI \`${CLI}\` disponible (participant en sandbox read-only).` }
      : { ok: false, detail: `CLI \`${CLI}\` introuvable dans le PATH.` };
  }
}

/**
 * Extrait le message final de l'agent depuis la sortie JSONL de `codex exec`.
 * Tolérant aux variations de schéma : à défaut, renvoie le stdout brut.
 */
export function extractCodexAnswer(stdout: string): string {
  return extractCodexAnswerAndReasoning(stdout).answer;
}

/**
 * PR-UX-V2 — extraction conjointe answer + reasoning (thinking).
 * Codex exec --json émet plusieurs events JSONL : on prend le dernier
 * `agent_message` pour le contenu, et on concatène tous les `reasoning`
 * (ou item type `reasoning`) pour le bloc thinking.
 */
export function extractCodexAnswerAndReasoning(stdout: string): { answer: string; reasoning: string } {
  let answer = "";
  const reasoningParts: string[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const ev = JSON.parse(trimmed) as Record<string, unknown>;
      const item = ev.item as Record<string, unknown> | undefined;
      if (item && typeof item.text === "string" &&
          String(item.type ?? "").includes("message")) {
        answer = item.text;
      } else if (ev.type === "agent_message" && typeof ev.text === "string") {
        answer = ev.text;
      } else {
        const msg = ev.msg as Record<string, unknown> | undefined;
        if (msg && typeof msg.message === "string") answer = msg.message;
      }
      // Reasoning : plusieurs schémas possibles selon la version codex.
      if (item && String(item.type ?? "").includes("reasoning")) {
        const txt = typeof item.text === "string" ? item.text : "";
        if (txt) reasoningParts.push(txt);
      } else if (ev.type === "agent_reasoning" && typeof ev.text === "string") {
        reasoningParts.push(ev.text);
      } else if (ev.type === "reasoning" && typeof ev.text === "string") {
        reasoningParts.push(ev.text);
      }
    } catch {
      // ligne non-JSON : ignorée
    }
  }
  return {
    answer: answer.trim() || stdout.trim(),
    reasoning: reasoningParts.join("\n").trim(),
  };
}
