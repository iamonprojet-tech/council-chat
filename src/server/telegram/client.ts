// Client minimal pour l'API Bot Telegram.
//
// Sécurité :
//  - Le token n'est jamais loggué. Si un appel échoue, on logge le path
//    de la méthode (ex: "sendMessage") mais pas l'URL complète.
//  - fetch natif Node 22+ (pas de dépendance HTTP supplémentaire).
//  - Timeout dur via AbortController (Telegram peut être lent).
//
// API couverte (S1) : sendMessage, editMessageReplyMarkup,
// editMessageText, answerCallbackQuery, getUpdates, getMe.

import { insertAuditEvent } from "../db.ts";
import { log } from "../logger.ts";
import type {
  AnswerCallbackQueryParams,
  EditMessageReplyMarkupParams,
  EditMessageTextParams,
  SendMessageParams,
  TelegramApiResponse,
  TelegramMessage,
  TelegramUpdate,
} from "./types.ts";

const TELEGRAM_API_BASE = "https://api.telegram.org/bot";
const DEFAULT_TIMEOUT_MS = 15_000;
const LONG_POLL_TIMEOUT_S = 30;

export class TelegramApiError extends Error {
  readonly method: string;
  readonly statusCode?: number;
  readonly description?: string;
  constructor(method: string, statusCode: number | undefined, description?: string) {
    super(`Telegram API ${method} a échoué (status=${statusCode}): ${description ?? "?"}`);
    this.name = "TelegramApiError";
    this.method = method;
    this.statusCode = statusCode;
    this.description = description;
  }
}

/**
 * Configuration du client. Le token est fourni explicitement pour
 * faciliter les tests (jamais lu depuis process.env ici).
 */
export interface TelegramClientConfig {
  token: string;
  /** Override de l'URL de base (utile en test pour rediriger vers un mock). */
  apiBase?: string;
  /** Timeout par défaut des requêtes hors long-polling. */
  timeoutMs?: number;
}

export class TelegramClient {
  private readonly token: string;
  private readonly apiBase: string;
  private readonly defaultTimeoutMs: number;

  constructor(config: TelegramClientConfig) {
    if (!config.token || typeof config.token !== "string") {
      throw new Error("TelegramClient: token manquant");
    }
    this.token = config.token;
    this.apiBase = config.apiBase ?? TELEGRAM_API_BASE;
    this.defaultTimeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** Appel POST générique à un endpoint de l'API Bot. */
  private async call<T>(
    method: string,
    params: object,
    opts: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<T> {
    const url = `${this.apiBase}${this.token}/${method}`;
    const timeoutMs = opts.timeoutMs ?? this.defaultTimeoutMs;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    // Combine le signal externe avec notre timeout.
    // Listener nommé pour pouvoir le retirer dans finally — sans ça,
    // un long-polling qui boucle sur le même AbortSignal accumule un
    // listener par tour de boucle (audit Codex P2 — leak progressif).
    const externalSignal = opts.signal;
    const onExternalAbort = (): void => ac.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        clearTimeout(timer);
        throw new TelegramApiError(method, undefined, "signal already aborted");
      }
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
        signal: ac.signal,
      });
      const json = (await res.json()) as TelegramApiResponse<T>;
      if (!res.ok || !json.ok) {
        // On NE logge PAS le token (déjà absent de json), mais on garde la description.
        log("event", {
          msg: "telegram api error",
          method,
          statusCode: res.status,
          description: json.description ?? null,
          error_code: json.error_code ?? null,
        });
        throw new TelegramApiError(method, res.status, json.description);
      }
      if (json.result === undefined) {
        throw new TelegramApiError(method, res.status, "result vide");
      }
      return json.result;
    } catch (err) {
      if (err instanceof TelegramApiError) throw err;
      // AbortError → on convertit pour donner un message clair.
      if (err instanceof Error && err.name === "AbortError") {
        throw new TelegramApiError(method, undefined, `timeout ou aborted (${timeoutMs} ms)`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }
  }

  async getMe(): Promise<{ id: number; is_bot: boolean; username?: string }> {
    return this.call("getMe", {});
  }

  async sendMessage(params: SendMessageParams): Promise<TelegramMessage> {
    return this.call("sendMessage", params);
  }

  async editMessageReplyMarkup(
    params: EditMessageReplyMarkupParams,
  ): Promise<TelegramMessage | true> {
    return this.call("editMessageReplyMarkup", params);
  }

  async editMessageText(
    params: EditMessageTextParams,
  ): Promise<TelegramMessage | true> {
    return this.call("editMessageText", params);
  }

  async answerCallbackQuery(params: AnswerCallbackQueryParams): Promise<true> {
    return this.call("answerCallbackQuery", params);
  }

  /**
   * Long polling : récupère les updates pendant jusqu'à `timeout` secondes.
   * Bloque côté serveur Telegram, donc on autorise un timeout HTTP > 30s.
   * `offset` = id du prochain update à recevoir (= dernier update_id reçu + 1).
   */
  async getUpdates(
    offset: number,
    opts: { signal?: AbortSignal; allowedUpdates?: string[] } = {},
  ): Promise<TelegramUpdate[]> {
    return this.call<TelegramUpdate[]>(
      "getUpdates",
      {
        offset,
        timeout: LONG_POLL_TIMEOUT_S,
        allowed_updates: opts.allowedUpdates ?? ["message", "callback_query"],
      },
      {
        // Long polling : on autorise jusqu'à timeout+5s côté HTTP pour éviter
        // les coupures en bordure de fenêtre.
        timeoutMs: (LONG_POLL_TIMEOUT_S + 5) * 1000,
        signal: opts.signal,
      },
    );
  }

  /**
   * Bascule en mode webhook (utilisé S2+ quand on aura une URL publique).
   * En S1 on n'appelle que deleteWebhook au boot pour s'assurer que le
   * long polling fonctionne (sinon getUpdates renvoie 409).
   */
  async deleteWebhook(): Promise<true> {
    return this.call("deleteWebhook", { drop_pending_updates: false });
  }
}

/**
 * Audit l'envoi d'un message — sans logguer le contenu (peut contenir
 * des infos sensibles : nom de projet, snippet de diff, etc).
 */
export function auditTelegramSend(
  chatId: number | string,
  kind: string,
  meta: Record<string, unknown> = {},
): void {
  insertAuditEvent("telegram.send", "system", {
    chat_id: chatId,
    kind,
    ...meta,
  });
}
