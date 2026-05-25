// Helper partagé OpenRouter (PR-WIRE-5IA-FIX-V2).
// Six connecteurs (deepseek, grok, mistral, qwen, llama, glm) utilisent
// OpenRouter quand OPENROUTER_API_KEY est défini ; sinon ils retombent
// sur leur API directe historique (backward compat).
//
// Reasoning : OpenRouter expose un champ unifié `reasoning` (string ou objet)
// dans la requête, et un delta `reasoning` dans la réponse streamée. On le
// propage via `ReplyChunk.thinking` (cf. PR-UX-V2 thinking tokens).

import type { ReplyChunk } from "./types.ts";
import type { RoleMessage } from "./prompt.ts";

export const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";

export type ReasoningEffort = "low" | "medium" | "high";

export interface OpenRouterOptions {
  /** Modèle OpenRouter (ex: `deepseek/deepseek-v4-flash`). */
  model: string;
  /** Messages au format OpenAI/role,content. */
  messages: RoleMessage[];
  /** Clé OPENROUTER_API_KEY. */
  apiKey: string;
  /** Abort coopératif. */
  signal?: AbortSignal;
  /**
   * Pour les modèles à reasoning configurable (Grok-4.x, DeepSeek-V4, GLM-5.x,
   * Qwen3-max-thinking…). Si défini, le champ `reasoning.effort` est envoyé.
   * `null` ou absent = on n'envoie rien (modèle décide).
   */
  reasoning?: ReasoningEffort | null;
  /** Timeout par défaut 30 s (aligné historique). */
  timeoutMs?: number;
}

/** Yields {delta} pour le content, {thinking} pour le reasoning. */
export async function* streamOpenRouter(
  opts: OpenRouterOptions,
): AsyncIterable<ReplyChunk> {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 30_000);
  const combined = opts.signal
    ? AbortSignal.any([opts.signal, timeout])
    : timeout;

  const body: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages,
    stream: true,
  };
  if (opts.reasoning) {
    body.reasoning = { effort: opts.reasoning };
  }

  const res = await fetch(OPENROUTER_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "authorization": `Bearer ${opts.apiKey}`,
      "http-referer": "https://boby.ai",
      "x-title": "boby-council-chat",
    },
    body: JSON.stringify(body),
    signal: combined,
  });

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => "");
    throw new Error(
      `OpenRouter ${opts.model} a répondu ${res.status}: ${errText.slice(0, 300)}`,
    );
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const cleanLine = line.trim();
        if (!cleanLine) continue;
        if (cleanLine === "data: [DONE]") return;
        if (!cleanLine.startsWith("data: ")) continue;
        const dataStr = cleanLine.slice(6);
        try {
          const data = JSON.parse(dataStr);
          const delta = data.choices?.[0]?.delta ?? {};
          const content = typeof delta.content === "string" ? delta.content : "";
          const reasoning = typeof delta.reasoning === "string" ? delta.reasoning : "";
          if (content || reasoning) {
            const chunk: ReplyChunk = { delta: content };
            if (reasoning) chunk.thinking = reasoning;
            yield chunk;
          }
        } catch {
          // Ignore JSON fragments / SSE comments
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}
