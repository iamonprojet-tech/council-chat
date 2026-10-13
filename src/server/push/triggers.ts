// Spec 003 — déclencheurs métier des notifications push.
//
// Un seul point d'entrée, `pushTrigger`, appelé d'une ligne depuis les stores
// qui sont déjà le point unique de chaque événement (approbation, confirmation
// HITL, workflow en attente / terminé, job terminal). Jamais bloquant : gate,
// déduplication par tag, envoi fire-and-forget, toute exception avalée.

import { getSetting, setSetting, insertAuditEvent, listPushSubscriptions } from "../db.ts";
import { sendPushFireAndForget } from "./notify.ts";
import type { PushNotificationPayload } from "./types.ts";

export const BODY_MAX_CHARS = 180;
export const DEDUPE_WINDOW_MS = 60_000;

export interface PushTriggerInput {
  title: string;
  body: string;
  /** Identifiant stable de l'événement ; le même tag n'est pas renvoyé pendant 60 s. */
  tag: string;
  url?: string;
}

type Sender = (payload: PushNotificationPayload) => void;
let sender: Sender = sendPushFireAndForget;
const recent = new Map<string, number>();

export function isPushTriggersEnabled(): boolean {
  const v = getSetting("push.triggers.enabled");
  return v === null || !(v === "false" || v === "0");
}

export function setPushTriggersEnabled(enabled: boolean): void {
  setSetting("push.triggers.enabled", enabled ? "true" : "false");
  insertAuditEvent("push.triggers.enabled", "user", { enabled });
}

/** Renvoie true si une notification a été émise (gate ON, abonné présent, tag inédit). */
export function pushTrigger(input: PushTriggerInput, now: number = Date.now()): boolean {
  try {
    if (!isPushTriggersEnabled()) return false;
    if (listPushSubscriptions().length === 0) return false;
    const last = recent.get(input.tag);
    if (last !== undefined && now - last < DEDUPE_WINDOW_MS) return false;
    recent.set(input.tag, now);
    if (recent.size > 500) {
      for (const [tag, ts] of recent) if (now - ts >= DEDUPE_WINDOW_MS) recent.delete(tag);
    }
    sender({
      title: input.title,
      body: input.body.length > BODY_MAX_CHARS ? `${input.body.slice(0, BODY_MAX_CHARS - 1)}…` : input.body,
      url: input.url ?? "/",
      tag: input.tag,
    });
    return true;
  } catch {
    // Une notification ne doit jamais faire échouer l'opération métier appelante.
    return false;
  }
}

export function _setSenderForTest(fn: Sender | null): void {
  sender = fn ?? sendPushFireAndForget;
}

export function _resetTriggersForTest(): void {
  recent.clear();
}
