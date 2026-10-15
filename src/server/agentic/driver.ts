// P1 v1 (frontier) — Abstraction du "driver" de la boucle agentique.
//
// La boucle (loop.ts) ne parle qu'à un ToolDriver : ça la rend 100% testable
// sans réseau (on injecte un MockToolDriver scripté) et ça isole le choix du
// modèle pilote.
//
// B2 (frontier, 29-mai) — DEUX implémentations live :
//   - ClaudeCliToolDriver (cli_driver.ts) : CLI `claude` sur l'abonnement Max →
//     Opus 5 GRATUIT. C'est le DÉFAUT (cf. coupure OpenRouter, décision Bibi).
//   - OpenRouterToolDriver (ci-dessous) : Opus 5 facturé au token, opt-in
//     explicite via BOBY_AGENTIC_DRIVER=openrouter.

import {
  chatCompletionWithTools,
  openRouterBaseUrl,
  openRouterKey,
  type ChatWithToolsResult,
  type OpenAITool,
} from "../connectors/openrouter_base.ts";
import { ClaudeCliToolDriver } from "./cli_driver.ts";

import type { DriverIdentity } from "./identity.ts";

export interface ToolDriver {
  readonly identity?: DriverIdentity;
  /** Modèle utilisé (pour audit/logs). */
  readonly model: string;
  /**
   * Un tour de complétion avec function-calling. `messages` est au format
   * OpenAI brut (system/user/assistant + role:"tool"). `runId` : run agentique
   * piloté (Bureau : relie le run CLI à son run agentique), absent hors boucle.
   */
  complete(
    messages: Array<Record<string, unknown>>,
    tools: OpenAITool[],
    signal?: AbortSignal,
    runId?: string,
  ): Promise<ChatWithToolsResult>;
}

// Modèle pilote par défaut : le plus fort en tool-use disponible sur OpenRouter.
// ⚠️ Comme les modèles council, le slug DOIT être vérifié en live (HTTP 200 +
// support tools) avant de flipper agentic.loop.enabled=ON. Override via env.
const DEFAULT_DRIVER_MODEL =
  process.env.BOBY_AGENTIC_DRIVER_MODEL || "anthropic/claude-opus-5";

export class OpenRouterToolDriver implements ToolDriver {
  readonly identity: DriverIdentity;
  readonly model: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;

  constructor(opts: { apiKey: string; baseUrl?: string; model?: string }) {
    this.apiKey = opts.apiKey;
    this.baseUrl = opts.baseUrl ?? openRouterBaseUrl();
    this.model = opts.model ?? DEFAULT_DRIVER_MODEL;
    this.identity = { version: 1, provider: "openrouter", model: this.model, endpoint: this.baseUrl };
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

/** Mode du driver agentique : "cli" (Max, gratuit, DÉFAUT) ou "openrouter". */
export function agenticDriverMode(): "cli" | "openrouter" {
  return process.env.BOBY_AGENTIC_DRIVER === "openrouter" ? "openrouter" : "cli";
}

/**
 * Résout le driver live depuis l'environnement.
 *   - Défaut (mode "cli") : ClaudeCliToolDriver sur le Max — TOUJOURS dispo,
 *     aucune clé requise, Opus 5 gratuit. Ne renvoie jamais null.
 *   - mode "openrouter" : OpenRouterToolDriver, null si pas de clé (l'appelant
 *     refuse alors avec 503).
 */
export function resolveDriver(opts?: { model?: string; timeoutMs?: number }): ToolDriver | null {
  if (agenticDriverMode() === "openrouter") {
    const key = openRouterKey();
    if (!key) return null;
    return new OpenRouterToolDriver({ apiKey: key, model: opts?.model });
  }
  return new ClaudeCliToolDriver({ model: opts?.model, timeoutMs: opts?.timeoutMs });
}

export function defaultDriverModel(): string {
  return DEFAULT_DRIVER_MODEL;
}

/** A dry run never invokes a CLI, provider or tool dispatcher. */
export class SimulationToolDriver implements ToolDriver {
  readonly model = "simulation:local";
  readonly identity = { version: 1, provider: "simulation", model: this.model } as const;
  async complete(): Promise<ChatWithToolsResult> {
    return { content: "Simulation locale : aucun modèle ni outil externe appelé.", thinking: "", tool_calls: [], finish_reason: "stop" };
  }
}

export function resolvePersistedDriver(identity: DriverIdentity | null): ToolDriver | null {
  if (!identity) return null;
  if (identity.provider === "simulation") return new SimulationToolDriver();
  // Persisted destinations are not an authority to spawn or send credentials.
  // Configuration drift refuses the resume instead of selecting another engine.
  if (identity.provider === "cli") {
    if (identity.executable !== (process.env.CLAUDE_CLI ?? "claude")) return null;
    return new ClaudeCliToolDriver({ model: identity.model, cli: identity.executable });
  }
  if (identity.endpoint !== openRouterBaseUrl()) return null;
  const key = openRouterKey();
  return key ? new OpenRouterToolDriver({ apiKey: key, model: identity.model, baseUrl: identity.endpoint }) : null;
}
