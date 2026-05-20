// Gestion des clés VAPID pour Web Push.
//
// Génère une paire de clés VAPID une fois, les stocke dans le Keychain
// macOS. Les clés sont longue durée (pas besoin de rotation fréquente,
// la lib web-push gère JWT signing à chaque envoi).
//
// VAPID = Voluntary Application Server Identification (RFC 8292)

import webpush from "web-push";
import { getSecret, setSecret } from "../keychain.ts";
import type { VapidKeyPair } from "./types.ts";

const KEYCHAIN_ACCOUNT = "vapid-keypair";

/** Charge ou génère la paire VAPID. Idempotent. */
export function ensureVapidKeys(subject?: string): VapidKeyPair {
  const existing = getSecret(KEYCHAIN_ACCOUNT);
  if (existing) {
    try {
      return JSON.parse(existing) as VapidKeyPair;
    } catch {
      // Stockage corrompu — on régénère.
    }
  }

  const keys = webpush.generateVAPIDKeys();
  const pair: VapidKeyPair = {
    publicKey: keys.publicKey,
    privateKey: keys.privateKey,
    subject: subject ?? "mailto:boby-local@127.0.0.1",
  };
  setSecret(KEYCHAIN_ACCOUNT, JSON.stringify(pair));
  return pair;
}

/** Récupère la clé publique seule (à exposer au frontend). */
export function getPublicVapidKey(): string {
  return ensureVapidKeys().publicKey;
}

/**
 * Configure web-push global avec les clés VAPID. À appeler une fois
 * au démarrage du serveur OU avant le premier sendPushNotification.
 */
export function configureWebPush(): void {
  const pair = ensureVapidKeys();
  webpush.setVapidDetails(pair.subject, pair.publicKey, pair.privateKey);
}

/** Pour tests : force la régénération (efface puis recrée). */
export function _rotateVapidKeys(subject?: string): VapidKeyPair {
  // Note : on ne supprime pas le Keychain pour ne pas perdre les
  // abonnements existants en cas d'erreur — setSecret en mode update.
  const keys = webpush.generateVAPIDKeys();
  const pair: VapidKeyPair = {
    publicKey: keys.publicKey,
    privateKey: keys.privateKey,
    subject: subject ?? "mailto:boby-local@127.0.0.1",
  };
  setSecret(KEYCHAIN_ACCOUNT, JSON.stringify(pair));
  return pair;
}
