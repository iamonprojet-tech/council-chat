// Client OpenAI-compatible partagé pour OpenRouter.
//
// Stratégie de routing (par connecteur, du plus spécifique au plus général) :
//   1. Si DIRECT_KEY (ex: DEEPSEEK_API_KEY) est défini → on tape l'API native.
//   2. Sinon si OPENROUTER_API_KEY est défini → on tape OpenRouter.
//   3. Sinon → mock graceful (laisse l'appelant gérer la réponse mockée).
//
// Capture du « thinking » (raisonnement) — multi-format pour résilience :
//   - delta.reasoning            (OpenRouter normalise grok/openai/anthropic ici)
//   - delta.reasoning_content    (DeepSeek-style, certains providers)
//   - <think>…</think> inline    (Qwen, boby-local, fallback générique)
//
// Le client retourne un AsyncIterable<ReplyChunk> qui peut émettre :
//   - { delta: "...", thinking: undefined }  → contenu visible
//   - { delta: undefined, thinking: "..." }  → token de raisonnement
//   - { delta: "...", thinking: "..." }      → les deux dans le même chunk
//
// L'orchestrateur côté boby concatène les deux flux séparément (cf. types.ts).

import { InterruptedReplyError, type ReplyChunk } from "./types.ts";
import type { RoleMessage } from "./prompt.ts";
import {
  isPerfModeEnabled,
  buildProviderConfig,
  applyCacheControlAnthropic,
  effectiveReasoningEffort,
  retryWithBackoff,
  isFatalHttp,
} from "./perf_mode.ts";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
// PR-V099 — Timeout dynamique : reasoning models peuvent prendre 40-90s,
// les non-reasoning restent à 30s. Override via opts.timeoutMs.
const DEFAULT_TIMEOUT_MS = 30_000;
const REASONING_TIMEOUT_MS = 90_000;

export interface OpenAIChatOptions {
  /** URL complète de l'endpoint /chat/completions (incluant /v1/). */
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: RoleMessage[];
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Si true, on demande explicitement le reasoning à OpenRouter. */
  includeReasoning?: boolean;
  /** Effort de raisonnement (low/medium/high) — pour modèles qui le supportent. */
  reasoningEffort?: "low" | "medium" | "high";
  /** Header optionnels (ex: HTTP-Referer pour OpenRouter). */
  extraHeaders?: Record<string, string>;
  /** Source label OpenRouter (champ "x-title"). */
  title?: string;
  /** PR-C v0.89.1 — Force perf mode on/off. Si undefined : lit settings. */
  perfMode?: boolean;
}

/**
 * Détecte si on tape OpenRouter (par baseUrl) — utile pour conditionner
 * les paramètres « OpenRouter only » (reasoning include, headers).
 */
function isOpenRouter(baseUrl: string): boolean {
  return baseUrl.startsWith(OPENROUTER_BASE_URL);
}

export function openRouterBaseUrl(): string {
  return OPENROUTER_BASE_URL;
}

/**
 * Retourne la clé OpenRouter si présente, sinon "" (mode non-OpenRouter).
 */
export function openRouterKey(): string {
  return process.env.OPENROUTER_API_KEY || "";
}

/**
 * Helper pour les connecteurs : choisit la route LIVE à utiliser entre
 * (direct API native, OpenRouter, mock) selon les clés disponibles.
 */
export interface ResolvedRoute {
  kind: "direct" | "openrouter" | "mock";
  apiKey: string;
  baseUrl: string;
  model: string;
  /** Nom lisible du provider (debug + healthCheck detail). */
  providerLabel: string;
}

export interface ResolveRouteParams {
  /** Clé directe (env var déjà résolue). */
  directKey: string;
  /** Endpoint API direct (ex: "https://api.deepseek.com/v1"). */
  directBaseUrl: string;
  /** Modèle direct (ex: "deepseek-chat"). */
  directModel: string;
  /** Modèle OpenRouter (ex: "deepseek/deepseek-v3.2"). */
  openRouterModel: string;
  /** Override OpenRouter pour ce connecteur (ex: process.env.LLAMA_OPENROUTER_MODEL). */
  openRouterModelOverride?: string;
  /** Label provider pour debug. */
  providerLabel: string;
}

export function resolveRoute(p: ResolveRouteParams): ResolvedRoute {
  if (p.directKey) {
    return {
      kind: "direct",
      apiKey: p.directKey,
      baseUrl: p.directBaseUrl,
      model: p.directModel,
      providerLabel: `${p.providerLabel} (clé directe)`,
    };
  }
  const orKey = openRouterKey();
  if (orKey) {
    return {
      kind: "openrouter",
      apiKey: orKey,
      baseUrl: OPENROUTER_BASE_URL,
      model: p.openRouterModelOverride || p.openRouterModel,
      providerLabel: `${p.providerLabel} via OpenRouter`,
    };
  }
  return {
    kind: "mock",
    apiKey: "",
    baseUrl: "",
    model: "",
    providerLabel: `${p.providerLabel} (mock — aucune clé)`,
  };
}

/**
 * Stream chat completion via une API OpenAI-compatible (provider direct OU
 * OpenRouter). Émet à la fois du `delta` (contenu) et du `thinking`
 * (reasoning), en s'adaptant aux différents formats de chaque provider.
 */
export async function* streamOpenAICompatible(
  opts: OpenAIChatOptions,
): AsyncIterable<ReplyChunk> {
  // Délai d'INACTIVITÉ (première réponse, puis chaque morceau du flux), pas durée
  // totale : une longue réponse qui avance n'est jamais coupée. 90 s pour un modèle
  // à raisonnement (OpenRouter comme DeepSeek/GLM en direct), 30 s sinon.
  // Signal frais à CHAQUE tentative (un signal expiré ne se réarme pas) ; l'abort
  // utilisateur y est combiné.
  const defaultTimeoutMs = opts.includeReasoning !== false ? REASONING_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
  const attemptTimeoutMs = opts.timeoutMs ?? defaultTimeoutMs;
  let idleTimer: NodeJS.Timeout | undefined;
  let attemptCtl = new AbortController();
  function armIdle(): void {
    clearTimeout(idleTimer);
    const ctl = attemptCtl;
    idleTimer = setTimeout(() => ctl.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")), attemptTimeoutMs);
    idleTimer.unref();
  }
  function makePerAttemptSignal(): AbortSignal {
    attemptCtl = new AbortController();
    armIdle();
    return opts.signal ? AbortSignal.any([opts.signal, attemptCtl.signal]) : attemptCtl.signal;
  }

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "authorization": `Bearer ${opts.apiKey}`,
    ...(opts.extraHeaders ?? {}),
  };

  if (isOpenRouter(opts.baseUrl)) {
    // OpenRouter recommande HTTP-Referer + X-Title pour l'attribution.
    headers["HTTP-Referer"] = headers["HTTP-Referer"] ?? "https://github.com/iamonprojet-tech/council-chat";
    headers["X-Title"] = headers["X-Title"] ?? (opts.title || "boby council-chat");
  }

  // PR-C v0.89.1 — Perf mode global (settings) ou override via opts.
  const perfMode = opts.perfMode ?? isPerfModeEnabled();

  // PR-C v0.89.1 — Cache control ephemeral pour Claude/Anthropic (mute messages en place).
  applyCacheControlAnthropic(
    opts.messages as unknown as Array<{ role: string; content: string | unknown[] }>,
    opts.model,
    perfMode && isOpenRouter(opts.baseUrl),
  );

  const body: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages,
    stream: true,
  };

  // PR-C v0.89.1 — Provider config OpenRouter (anti-Q4, throughput, fallbacks).
  if (isOpenRouter(opts.baseUrl)) {
    const provider = buildProviderConfig(perfMode);
    if (provider) body.provider = provider;
  }

  if (opts.includeReasoning !== false && isOpenRouter(opts.baseUrl)) {
    // OpenRouter unifie le reasoning sous { reasoning: { ... } }.
    // PR-C : effort=high en perf mode si modèle compatible.
    body.reasoning = {
      effort: effectiveReasoningEffort(opts.model, perfMode, opts.reasoningEffort),
    };
  }

  const url = `${opts.baseUrl.replace(/\/$/, "")}/chat/completions`;
  // PR-C v0.89.1 + PR-V099 — Retry exponentiel.
  // Retry sur : 5xx, 408 Request Timeout, 429 rate-limit (avec Retry-After
  // si fourni), AbortError quand abort vient du timeout interne (pas de
  // l'utilisateur — détecté via opts.signal.aborted).
  // Audit 3-IA : sans retry sur 429, OpenRouter rate-limit kill l'IA.
  const res = await retryWithBackoff(
    () => {
      return fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: makePerAttemptSignal(),
      }).then(async (r) => {
        if (!r.ok && (r.status >= 500 || r.status === 408 || r.status === 429)) {
          // 429 : respecter Retry-After si présent (limite à 30s pour pas bloquer trop longtemps)
          if (r.status === 429) {
            const ra = r.headers.get("retry-after");
            if (ra) {
              const sec = Number.parseInt(ra, 10);
              if (Number.isFinite(sec) && sec > 0) {
                const waitMs = Math.min(sec * 1000, 30_000);
                await new Promise((res) => setTimeout(res, waitMs));
              }
            }
          }
          throw new Error(`HTTP ${r.status} retriable`);
        }
        return r;
      });
    },
    {
      maxAttempts: perfMode ? 5 : 3, // PR-V099 : minimum 3 retry par défaut (était 2)
      signal: opts.signal, // ne PAS passer streamSignal ici, sinon le retry s'auto-abort
      isFatal: (err) => isFatalHttp(err, opts.signal),
    },
  );

  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => "");
    clearTimeout(idleTimer);
    throw new Error(
      `OpenAI-compat API (${opts.baseUrl}) a répondu ${res.status}: ${errText.slice(0, 300)}`,
    );
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  // Détection inline <think>…</think> dans le contenu (Qwen, boby-local).
  let inThinkTag = false;
  let confirmed = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (!done) armIdle();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = done ? "" : lines.pop() ?? "";

      for (const line of lines) {
        const cleanLine = line.trim();
        if (!cleanLine) continue;
        if (!cleanLine.startsWith("data:")) continue;
        const dataStr = cleanLine.slice(5).trimStart();
        if (dataStr === "[DONE]") return;
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(dataStr) as Record<string, unknown>;
        } catch {
          throw new InterruptedReplyError("Événement de réponse illisible.");
        }
        if (data?.error) throw new InterruptedReplyError("Le fournisseur a interrompu sa réponse.");
        const choices = data.choices as Array<Record<string, unknown>> | undefined;
        const choice = choices?.[0];
        if (!choice) continue;
        const delta = (choice.delta ?? {}) as Record<string, unknown>;

        // 1) Reasoning explicite (OpenRouter standard + DeepSeek)
        const reasoningField =
          (typeof delta.reasoning === "string" ? delta.reasoning : "") ||
          (typeof delta.reasoning_content === "string" ? delta.reasoning_content : "");

        // 2) Contenu visible (parsing <think> tags inline pour Qwen)
        const rawContent = typeof delta.content === "string" ? delta.content : "";

        const parsed = splitThinkTags(rawContent, inThinkTag);
        inThinkTag = parsed.inThinkTag;

        const visible = parsed.visible;
        const inlineThinking = parsed.thinking;

        const thinkingOut = (reasoningField + inlineThinking) || undefined;
        const deltaOut = visible || undefined;

        if (thinkingOut || deltaOut) {
          yield { delta: deltaOut ?? "", thinking: thinkingOut };
        }
        if (choice.finish_reason != null) {
          if (choice.finish_reason !== "stop") throw new InterruptedReplyError("Réponse incomplète du fournisseur.");
          confirmed = true;
        }
      }
      if (done) {
        if (!confirmed) throw new InterruptedReplyError("Flux terminé sans confirmation du fournisseur.");
        return;
      }
    }
  } catch (error) {
    if (opts.signal?.aborted || error instanceof InterruptedReplyError) throw error;
    throw new InterruptedReplyError(error instanceof Error ? error.message : "Connexion interrompue.");
  } finally {
    clearTimeout(idleTimer);
    reader.releaseLock();
  }
}

// ════════════════════════════════════════════════════════════════════════
// P1 v1 (frontier) — Function-calling NATIF (non-streaming).
//
// La boucle agentique self-healing (agentic/loop.ts) a besoin d'un appel
// `tools` OpenAI/OpenRouter qui renvoie des `tool_calls` STRUCTURÉS — pas du
// texte parsé par regex. Cette voie est SÉPARÉE de streamOpenAICompatible()
// (le council reste en streaming) : un même client ne peut pas être à la fois
// stream + tool-call-accumulating proprement sur tous les providers.
// ════════════════════════════════════════════════════════════════════════

export interface OpenAITool {
  type: "function";
  function: {
    name: string;
    description: string;
    /** JSON Schema des arguments. */
    parameters: Record<string, unknown>;
  };
}

/** Un appel d'outil émis par le modèle (format OpenAI normalisé). */
export interface ToolCall {
  id: string;
  name: string;
  /** Arguments en JSON string, tels que renvoyés par l'API (à parser). */
  arguments: string;
}

export interface ChatWithToolsResult {
  /** Texte visible (souvent vide quand le modèle appelle des outils). */
  content: string;
  /** Reasoning éventuel (best-effort, selon provider). */
  thinking: string;
  /** Appels d'outils demandés par le modèle (vide → réponse finale). */
  tool_calls: ToolCall[];
  /** finish_reason brut de l'API ("stop" | "tool_calls" | "length" | ...). */
  finish_reason: string;
}

export interface ChatWithToolsOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Messages au format OpenAI brut (system/user/assistant + role:"tool"). */
  messages: Array<Record<string, unknown>>;
  tools: OpenAITool[];
  /** "auto" (défaut) | "none" | "required". */
  toolChoice?: "auto" | "none" | "required";
  signal?: AbortSignal;
  timeoutMs?: number;
  extraHeaders?: Record<string, string>;
  title?: string;
  perfMode?: boolean;
}

function parseToolCalls(raw: unknown): ToolCall[] {
  if (!Array.isArray(raw)) return [];
  const out: ToolCall[] = [];
  for (const tc of raw) {
    if (!tc || typeof tc !== "object") continue;
    const obj = tc as Record<string, unknown>;
    const fn = obj.function as Record<string, unknown> | undefined;
    const name = typeof fn?.name === "string" ? fn.name : "";
    if (!name) continue;
    const args = typeof fn?.arguments === "string" ? fn.arguments : "{}";
    const id = typeof obj.id === "string" && obj.id.length > 0 ? obj.id : `call_${out.length}`;
    out.push({ id, name, arguments: args });
  }
  return out;
}

/**
 * Appel chat NON-streaming avec function-calling natif. Renvoie le texte ET
 * les `tool_calls` structurés. Réutilise la même mécanique que
 * streamOpenAICompatible (headers OpenRouter, provider config anti-Q4, retry
 * exponentiel, timeout dynamique, abort utilisateur).
 */
export async function chatCompletionWithTools(
  opts: ChatWithToolsOptions,
): Promise<ChatWithToolsResult> {
  const attemptTimeoutMs = opts.timeoutMs ?? REASONING_TIMEOUT_MS;

  function makePerAttemptSignal(): AbortSignal {
    const timeout = AbortSignal.timeout(attemptTimeoutMs);
    return opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  }

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "authorization": `Bearer ${opts.apiKey}`,
    ...(opts.extraHeaders ?? {}),
  };
  if (isOpenRouter(opts.baseUrl)) {
    headers["HTTP-Referer"] = headers["HTTP-Referer"] ?? "https://github.com/iamonprojet-tech/council-chat";
    headers["X-Title"] = headers["X-Title"] ?? (opts.title || "boby agentic");
  }

  const perfMode = opts.perfMode ?? isPerfModeEnabled();

  const body: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages,
    tools: opts.tools,
    tool_choice: opts.toolChoice ?? "auto",
    stream: false,
  };
  if (isOpenRouter(opts.baseUrl)) {
    const provider = buildProviderConfig(perfMode);
    if (provider) body.provider = provider;
  }

  const url = `${opts.baseUrl.replace(/\/$/, "")}/chat/completions`;
  const res = await retryWithBackoff(
    () => {
      const signal = makePerAttemptSignal();
      return fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal,
      }).then(async (r) => {
        if (!r.ok && (r.status >= 500 || r.status === 408 || r.status === 429)) {
          if (r.status === 429) {
            const ra = r.headers.get("retry-after");
            if (ra) {
              const sec = Number.parseInt(ra, 10);
              if (Number.isFinite(sec) && sec > 0) {
                await new Promise((res2) => setTimeout(res2, Math.min(sec * 1000, 30_000)));
              }
            }
          }
          throw new Error(`HTTP ${r.status} retriable`);
        }
        return r;
      });
    },
    {
      maxAttempts: perfMode ? 5 : 3,
      signal: opts.signal,
      isFatal: (err) => isFatalHttp(err, opts.signal),
    },
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(
      `OpenAI-compat tools API (${opts.baseUrl}) a répondu ${res.status}: ${errText.slice(0, 300)}`,
    );
  }

  const json = (await res.json()) as Record<string, unknown>;
  const choices = json.choices as Array<Record<string, unknown>> | undefined;
  const choice = choices?.[0];
  const message = choice?.message as Record<string, unknown> | undefined;
  const content = typeof message?.content === "string" ? message.content : "";
  const reasoning =
    (typeof message?.reasoning === "string" ? message.reasoning : "") ||
    (typeof message?.reasoning_content === "string" ? message.reasoning_content : "");
  const tool_calls = parseToolCalls(message?.tool_calls);
  const finish_reason = typeof choice?.finish_reason === "string" ? choice.finish_reason : "stop";

  return { content, thinking: reasoning, tool_calls, finish_reason };
}

/**
 * Sépare le contenu visible des balises <think>…</think> inline.
 * Gère le streaming : si la balise est ouverte entre deux chunks, on
 * mémorise l'état via `inThinkTag`.
 *
 * Retourne :
 *   - visible : contenu hors balises <think>
 *   - thinking : contenu DANS les balises <think>
 *   - inThinkTag : état pour le chunk suivant
 */
export function splitThinkTags(
  raw: string,
  startInThink: boolean,
): { visible: string; thinking: string; inThinkTag: boolean } {
  if (!raw) {
    return { visible: "", thinking: "", inThinkTag: startInThink };
  }
  let inThink = startInThink;
  let visible = "";
  let thinking = "";
  let i = 0;
  while (i < raw.length) {
    if (inThink) {
      const close = raw.indexOf("</think>", i);
      if (close === -1) {
        thinking += raw.slice(i);
        i = raw.length;
      } else {
        thinking += raw.slice(i, close);
        i = close + "</think>".length;
        inThink = false;
      }
    } else {
      const open = raw.indexOf("<think>", i);
      if (open === -1) {
        visible += raw.slice(i);
        i = raw.length;
      } else {
        visible += raw.slice(i, open);
        i = open + "<think>".length;
        inThink = true;
      }
    }
  }
  return { visible, thinking, inThinkTag: inThink };
}
