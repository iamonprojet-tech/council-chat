// Envoi de notifications push aux appareils abonnés.
//
// Usage typique :
//   import { sendPushToAll, sendPushTo } from "./push/notify.ts";
//   await sendPushToAll({ title: "WO en attente", body: "..." });
//
// Triggers naturels dans boby :
//   - WO décidé "approved" en attente d'exécution → notif "à exécuter"
//   - verifyRun retourne FAIL → notif "vérification échouée"
//   - prompt_injection.detected verdict=dangerous → notif sécurité

import webpush from "web-push";
import {
  deletePushSubscription,
  listPushSubscriptions,
  markPushSubscriptionUsed,
  type PushSubscriptionRow,
} from "../db.ts";
import { insertAuditEvent } from "../db.ts";
import { configureWebPush } from "./vapid.ts";
import type {
  PushNotificationPayload,
  PushSendResult,
} from "./types.ts";

let configured = false;

function ensureConfigured(): void {
  if (configured) return;
  configureWebPush();
  configured = true;
}

/**
 * Envoie une notification à UN abonnement précis.
 * Retourne le résultat. Si l'abonnement est expiré (410 Gone), il est
 * automatiquement supprimé de la base.
 */
export async function sendPushTo(
  subscription: PushSubscriptionRow,
  payload: PushNotificationPayload,
): Promise<PushSendResult> {
  ensureConfigured();
  const sub = {
    endpoint: subscription.endpoint,
    keys: { p256dh: subscription.p256dh, auth: subscription.auth },
  };
  try {
    const r = await webpush.sendNotification(sub, JSON.stringify(payload), {
      TTL: 60,
      urgency: payload.type === "security-alert" ? "high" : "normal",
    });
    markPushSubscriptionUsed(subscription.id);
    return {
      subscriptionId: subscription.id,
      ok: true,
      statusCode: r.statusCode,
    };
  } catch (err) {
    const e = err as { statusCode?: number; body?: string; message?: string };
    const statusCode = e.statusCode ?? 0;
    const expired = statusCode === 404 || statusCode === 410;
    if (expired) {
      deletePushSubscription(subscription.id);
      insertAuditEvent("push.subscription.expired", "system", {
        subscriptionId: subscription.id,
        statusCode,
      });
    }
    return {
      subscriptionId: subscription.id,
      ok: false,
      statusCode,
      error: e.message ?? String(err),
      expired,
    };
  }
}

/** Envoie une notification à TOUS les abonnements actifs. */
export async function sendPushToAll(
  payload: PushNotificationPayload,
): Promise<PushSendResult[]> {
  const subs = listPushSubscriptions();
  if (subs.length === 0) {
    return [];
  }
  const results = await Promise.all(subs.map((s) => sendPushTo(s, payload)));
  insertAuditEvent("push.notification.broadcast", "system", {
    type: payload.type ?? "info",
    targetCount: subs.length,
    successCount: results.filter((r) => r.ok).length,
    expiredCount: results.filter((r) => r.expired).length,
  });
  return results;
}

/**
 * Helper "fire-and-forget" : envoie sans bloquer le caller.
 * Pratique depuis l'orchestrator / executor sans modifier leur signature.
 */
export function sendPushFireAndForget(payload: PushNotificationPayload): void {
  sendPushToAll(payload).catch((err) => {
    // On ne propage pas — la notif est best-effort. Mais on audit.
    insertAuditEvent("push.notification.send_failed", "system", {
      error: err instanceof Error ? err.message : String(err),
    });
  });
}
