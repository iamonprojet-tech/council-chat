// P1 v1 (frontier) — Abstraction du "driver" de la boucle agentique.
//
// La boucle (loop.ts) ne parle qu'à un ToolDriver : ça la rend 100% testable
// sans réseau (on injecte un MockToolDriver scripté) et ça isole le choix du
// modèle pilote. Le driver live tape OpenRouter en function-calling natif.

import {
  chatCompletionWithTools,
  openRouterBaseUrl,
  openRouterKey,
  type ChatWithToolsResult,
  type OpenAITool,
} from "../connectors/openrouter_base.ts";

export interface ToolDriver {
  /** Modèle utilisé (pour audit/logs). */
  readonly model: string;
  /**
   * Un tour de complétion avec function-calling. `messages` est au format
   * OpenAI brut (system/user/assistant + role:"tool").
   */
  complete(
    messages: Array<Record<string, unknown>>,
    tools: OpenAITool[],
    signal?: AbortSignal,
  ): Promise<ChatWithToolsResult>;
}

// Modèle pilote par défaut : le plus fort en tool-use disponible sur OpenRouter.
// ⚠️ Comme les modèles council, le slug DOIT être vérifié en live (HTTP 200 +
// support tools) avant de flipper agentic.loop.enabled=ON. Override via env.
const DEFAULT_DRIVER_MODEL =
  process.env.BOBY_AGENTIC_DRIVER_MODEL || "anthropic/claude-opus-4.8";

export class OpenRouterToolDriver implements ToolDriver {
  readonly model: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;

  constructor(opts: { apiKey: string; baseUrl?: string; model?: string }) {
    this.apiKey = opts.apiKey;
    this.baseUrl = opts.baseUrl ?? openRouterBaseUrl();
    this.model = opts.model ?? DEFAULT_DRIVER_MODEL;
  }

  complete(
    messages: Array<Record<string, unknown>>,
    tools: OpenAITool[],
    signal?: AbortSignal,
  ): Promise<ChatWithToolsResult> {
    return chatCompletionWithTools({
      baseUrl: this.baseUrl,
      apiKey: this.apiKey,
      model: this.model,
      messages,
      tools,
      toolChoice: "auto",
      signal,
      title: "boby agentic loop",
    });
  }
}

/**
 * Résout le driver live depuis l'environnement. Renvoie null si aucune clé
 * OpenRouter — l'appelant doit alors injecter un driver (mock) ou refuser.
 */
export function resolveDriver(opts?: { model?: string }): ToolDriver | null {
  const key = openRouterKey();
  if (!key) return null;
  return new OpenRouterToolDriver({ apiKey: key, model: opts?.model });
}

export function defaultDriverModel(): string {
  return DEFAULT_DRIVER_MODEL;
}
