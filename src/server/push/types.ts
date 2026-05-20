// Types pour le système de push notifications mobile.
// Phase mobile — démarré le 2026-05-20 nuit (demande Bibi : "recevoir
// notifs sur mon tel").
//
// Architecture : Web Push API (standard) avec VAPID (RFC 8292).
// Marche sur Android natif et iOS 16.4+ (PWA installée écran d'accueil).

/** Abonnement push d'un appareil. */
export interface PushSubscription {
  /** Identifiant interne. */
  id: string;
  /** Endpoint Web Push (URL du push server : FCM, APNs proxy, etc.). */
  endpoint: string;
  /** Clé p256dh de l'utilisateur (chiffrement). */
  p256dh: string;
  /** Auth secret de l'utilisateur. */
  auth: string;
  /** User-Agent au moment de l'inscription (pour identifier l'appareil). */
  user_agent: string;
  /** Description humaine optionnelle ("iPhone Bibi", "MacBook"). */
  label: string | null;
  /** Date d'inscription (ISO). */
  created_at: string;
  /** Dernier push envoyé avec succès. */
  last_used_at: string | null;
}

/** Payload d'une notification push. */
export interface PushNotificationPayload {
  /** Titre court affiché. */
  title: string;
  /** Corps du message. */
  body: string;
  /** URL à ouvrir au clic (relative à boby ou absolue). */
  url?: string;
  /**
   * Tag pour éviter les doublons. Plusieurs notifs avec le même tag
   * sont collapsed dans le système.
   */
  tag?: string;
  /** Type sémantique pour le SW (work-order-approval, error, info, ...). */
  type?: PushNotificationType;
  /** Données arbitraires (ID work order, run id, etc.). */
  data?: Record<string, unknown>;
}

export type PushNotificationType =
  | "work-order-approval"   // un WO attend ton approval
  | "work-order-completed"  // un WO a fini d'exécuter
  | "execution-error"       // un run a échoué
  | "security-alert"        // détection prompt injection dangerous
  | "info";                 // info générique

/** Résultat d'un envoi de push. */
export interface PushSendResult {
  subscriptionId: string;
  ok: boolean;
  statusCode?: number;
  error?: string;
  /** Si true, l'abonnement est invalide (410 Gone) → à supprimer. */
  expired?: boolean;
}

/** Clés VAPID stockées dans le Keychain. */
export interface VapidKeyPair {
  publicKey: string;
  privateKey: string;
  /** Sujet RFC 8292 — par convention mailto: ou URL. */
  subject: string;
}
