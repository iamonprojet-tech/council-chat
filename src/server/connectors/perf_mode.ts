// PR-C v0.89.1 — Performance Mode pour le council OpenRouter.
//
// Toggle persistant + helpers pour builder le `provider` config OpenRouter
// (anti-Q4, throughput, allow_fallbacks) + reasoning effort high + cache_control
// ephemeral (Anthropic) + retry exponential backoff.
//
// Mai 2026 default ON pour Bibi (single-tenant). Toggle off disponible.

import { db } from "../db.ts";

const SETTING_KEY = "perf_mode.enabled";

export function isPerfModeEnabled(): boolean {
  const row = db.prepare("SELECT value FROM settings WHERE key=?").get(SETTING_KEY) as
    | { value?: string }
    | undefined;
  if (!row?.value) return true; // default ON
  return row.value === "true" || row.value === "1";
}

export function setPerfModeEnabled(enabled: boolean): void {
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(
    SETTING_KEY,
    enabled ? "true" : "false",
  );
}

/**
 * Build du champ `provider` OpenRouter mai 2026.
 * - sort=throughput pour minimiser latence
 * - allow_fallbacks=true pour résilience si provider primary down
 * - require_parameters=true pour exiger que le provider supporte les
 *   paramètres demandés (sinon fallback)
 * - quantizations: retiré 2026-05-25 (OpenRouter 404 sur modèles sans bf16/fp16 dispo)
 * - data_collection="deny" pour privacy
 */
export function buildProviderConfig(perfMode: boolean): Record<string, unknown> | null {
  if (!perfMode) return null;
  return {
    sort: "throughput",
    allow_fallbacks: true,
    require_parameters: true,
    data_collection: "deny",
  };
}

/**
 * Cache control "ephemeral" Anthropic (via OpenRouter) — applique sur les
 * messages système qui ne changent pas (BOBY_CONTEXT, RAG top-K).
 * Tag mai 2026 : Anthropic supporte 4 breakpoints cache_control max.
 *
 * Cette fonction mute le tableau en place (cheap), pour respecter le format
 * OpenAI-compat attendu par streamOpenAICompatible.
 */
export function applyCacheControlAnthropic(
  messages: Array<{ role: string; content: string | unknown[] }>,
  modelHint: string,
  perfMode: boolean,
): void {
  if (!perfMode) return;
  const isAnthropic =
    modelHint.startsWith("anthropic/") || modelHint.startsWith("claude");
  if (!isAnthropic) return;
  const sys = messages.find((m) => m.role === "system");
  if (!sys) return;
  // OpenRouter attend content sous forme array pour cache_control.
  // Si encore string, on convertit en [{type:text, text, cache_control}]
  if (typeof sys.content === "string") {
    sys.content = [
      {
        type: "text",
        text: sys.content,
        cache_control: { type: "ephemeral" },
      },
    ] as unknown as unknown[];
  }
}

/**
 * Détermine si un modèle supporte reasoning_effort=high natif (mai 2026).
 * Couvre Claude (extended-thinking), GPT-5.5, Gemini 3.5, Grok 4, DeepSeek V4,
 * GLM 5, Qwen 3.5.
 */
export function modelSupportsReasoning(modelHint: string): boolean {
  const m = modelHint.toLowerCase();
  return (
    m.includes("claude") ||
    m.includes("anthropic") ||
    m.includes("gpt-5") ||
    m.includes("o1") ||
    m.includes("o3") ||
    m.includes("o4") ||
    m.includes("gemini") ||
    m.includes("grok") ||
    m.includes("deepseek") ||
    m.includes("glm") ||
    m.includes("qwen")
  );
}

/**
 * Retry avec exponential backoff + jitter.
 * 5 tentatives max, délai = 2^attempt * 100ms + jitter [0..1000ms].
 * Skip retry sur abort / 401 / 403 / 404 (non récupérables).
 */
export interface RetryOptions {
  maxAttempts?: number;
  signal?: AbortSignal;
  isFatal?: (err: unknown) => boolean;
}

export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  opts: RetryOptions = {},
): Promise<T> {
  const max = opts.maxAttempts ?? 5;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < max; attempt++) {
    if (opts.signal?.aborted) throw new Error("aborted");
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (opts.isFatal?.(err)) throw err;
      if (attempt === max - 1) break;
      const baseMs = Math.pow(2, attempt) * 100;
      const jitter = Math.floor(Math.random() * 1000);
      await new Promise((r) => setTimeout(r, baseMs + jitter));
    }
  }
  throw lastErr;
}

/**
 * isFatalHttp : 401/403/404 = pas de retry.
 * PR-V099 — abort de timeout interne (AbortSignal.timeout) = retry possible.
 *           abort de l'utilisateur (userSignal.aborted) = vraiment fatal.
 * Audit 3-IA : avant, tout abort était fatal → 1 timeout = échec direct,
 * pas de chance de retry. Maintenant on distingue.
 */
export function isFatalHttp(err: unknown, userSignal?: AbortSignal): boolean {
  if (!(err instanceof Error)) return false;
  const m = err.message;
  // Auth/404 toujours fatal
  if (/\b(401|403|404)\b/i.test(m)) return true;
  // Abort : fatal uniquement si l'utilisateur a explicitement annulé
  const isAbort = /\babort/i.test(m) || m.includes("aborted") || m.includes("AbortError");
  if (isAbort) {
    return userSignal?.aborted === true;
  }
  return false;
}

/**
 * Construit l'effort reasoning effectif. En perf mode : "high" si le modèle
 * supporte ; sinon retourne celui demandé. En perf off : retourne demandé.
 */
export function effectiveReasoningEffort(
  modelHint: string,
  perfMode: boolean,
  requested: "low" | "medium" | "high" | undefined,
): "low" | "medium" | "high" {
  if (perfMode && modelSupportsReasoning(modelHint)) return "high";
  return requested ?? "medium";
}
