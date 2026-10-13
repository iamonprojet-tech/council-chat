// Bootstrap du module Telegram. Appelé une seule fois au démarrage du
// serveur depuis src/server/index.ts.
//
// Si TELEGRAM_BOT_TOKEN n'est pas défini, le module reste inactif (aucun
// poller ne tourne, requestApproval() est un no-op qui audit la tentative).
// Le serveur boby tourne normalement sans Telegram — c'est juste le canal
// de pilotage mobile qui est désactivé.

import { insertAuditEvent } from "../db.ts";
import { log } from "../logger.ts";
import { loadAllowedChatIds } from "./auth.ts";
import { TelegramClient } from "./client.ts";
import { setTelegramClient } from "./notify.ts";
import { startPoller, type PollerHandle } from "./poller.ts";
import { setBotUsername } from "./handlers.ts";

export interface TelegramBootstrapResult {
  enabled: boolean;
  reason?: string;
  poller?: PollerHandle;
  botUsername?: string;
}

export async function initTelegram(
  env: NodeJS.ProcessEnv = process.env,
): Promise<TelegramBootstrapResult> {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    log("event", { msg: "telegram: TELEGRAM_BOT_TOKEN absent, module désactivé" });
    return { enabled: false, reason: "no_token" };
  }
  const allowed = loadAllowedChatIds(env);
  if (allowed.size === 0) {
    log("event", {
      msg: "telegram: TELEGRAM_ALLOWED_CHAT_IDS vide, module désactivé (refus de tourner sans whitelist)",
    });
    insertAuditEvent("telegram.disabled", "system", { reason: "no_whitelist" });
    return { enabled: false, reason: "no_whitelist" };
  }

  const client = new TelegramClient({ token });

  // Vérifie le token + supprime un éventuel webhook (sinon getUpdates → 409).
  let botUsername: string | undefined;
  try {
    const me = await client.getMe();
    botUsername = me.username;
    setBotUsername(me.username ?? null);
    log("event", {
      msg: "telegram: bot identifié",
      bot_id: me.id,
      username: me.username,
      allowed_chats: allowed.size,
    });
    insertAuditEvent("telegram.bootstrap", "system", {
      bot_id: me.id,
      username: me.username ?? null,
      allowed_chats: allowed.size,
    });
    await client.deleteWebhook();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    log("event", { msg: "telegram: bootstrap échec", error: msg });
    insertAuditEvent("telegram.bootstrap_failed", "system", { error: msg });
    return { enabled: false, reason: `bootstrap_failed: ${msg}` };
  }

  setTelegramClient(client);
  const poller = startPoller(client);
  return { enabled: true, poller, botUsername };
}

/**
 * Stop propre du poller (signal handlers SIGINT/SIGTERM dans index.ts).
 */
export async function stopTelegram(handle: TelegramBootstrapResult): Promise<void> {
  if (handle.poller) {
    await handle.poller.stop();
  }
  setTelegramClient(null);
}

export { TelegramClient } from "./client.ts";
export type {
  Approval,
  ApprovalDecision,
  ApprovalStatus,
} from "./approvals.ts";
export {
  createApproval,
  decideApproval,
  getApproval,
  listRecentApprovals,
} from "./approvals.ts";
export {
  isTelegramReady,
  notifyApprovalUpdate,
  notifyInfo,
  requestApproval,
} from "./notify.ts";
