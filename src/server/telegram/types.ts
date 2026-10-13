// Types minimalistes pour l'API Bot Telegram.
// On ne couvre QUE ce dont S1 a besoin : long polling getUpdates,
// sendMessage, editMessageReplyMarkup, answerCallbackQuery, boutons inline.
// Référence : https://core.telegram.org/bots/api

/** Identifiant de chat (utilisateur, groupe, channel). */
export type ChatId = number | string;

/** Bouton d'un clavier inline (callback_data only — pas d'URL en S1). */
export interface InlineKeyboardButton {
  text: string;
  callback_data: string;
}

/** Clavier inline = matrice de boutons (lignes de boutons). */
export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

/** Message Telegram (subset). */
export interface TelegramMessage {
  message_id: number;
  date: number;
  chat: { id: number; type: string; username?: string };
  from?: { id: number; is_bot: boolean; username?: string };
  text?: string;
  /** Spec 006 — message cité par un reply (réponse à une question posée par boby). */
  reply_to_message?: { message_id: number };
}

/** Callback issu d'un clic sur un bouton inline. */
export interface TelegramCallbackQuery {
  id: string;
  from: { id: number; is_bot: boolean; username?: string };
  message?: TelegramMessage;
  data?: string;
}

/** Update Telegram (un seul de ces champs sera présent). */
export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

/** Réponse standard de l'API Bot. */
export interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
}

export interface SendMessageParams {
  chat_id: ChatId;
  text: string;
  parse_mode?: "MarkdownV2" | "HTML";
  disable_notification?: boolean;
  reply_to_message_id?: number;
  reply_markup?: InlineKeyboardMarkup;
}

export interface EditMessageReplyMarkupParams {
  chat_id: ChatId;
  message_id: number;
  reply_markup?: InlineKeyboardMarkup;
}

export interface EditMessageTextParams {
  chat_id: ChatId;
  message_id: number;
  text: string;
  parse_mode?: "MarkdownV2" | "HTML";
  reply_markup?: InlineKeyboardMarkup;
}

export interface AnswerCallbackQueryParams {
  callback_query_id: string;
  text?: string;
  show_alert?: boolean;
}
