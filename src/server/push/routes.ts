// Routes HTTP push notifications.
// Toutes les routes sont protégées par le hook onRequest global (auth
// session obligatoire) — voir src/server/index.ts §200.
//
// Suite à audit Codex 2026-05-21 (PR #18) :
// - Validation stricte du payload subscribe (HTTPS, présence clés, tailles)
// - Pas de body arbitraire sur /test : titre/body fixés en dur côté serveur
// - Audit explicite de chaque endpoint

import type { FastifyInstance } from "fastify";
import {
  insertPushSubscription,
  listPushSubscriptions,
  deletePushSubscription,
  insertAuditEvent,
} from "../db.ts";
import { getPublicVapidKey } from "./vapid.ts";
import { sendPushToAll } from "./notify.ts";
import { isPushTriggersEnabled, setPushTriggersEnabled } from "./triggers.ts";

const MAX_ENDPOINT_LEN = 1024;
const MAX_KEY_LEN = 512;
const MAX_LABEL_LEN = 64;
const MAX_UA_LEN = 256;

interface SubscribeBody {
  endpoint?: unknown;
  p256dh?: unknown;
  auth?: unknown;
  label?: unknown;
  user_agent?: unknown;
}

function isStr(v: unknown, max: number): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= max;
}

export function registerPushRoutes(app: FastifyInstance): void {
  /** Clé publique VAPID — utilisée par le frontend pour pushManager.subscribe(). */
  app.get("/api/push/public-key", async () => {
    return { publicKey: getPublicVapidKey() };
  });

  /**
   * Liste des abonnements actifs (pour panneau Settings).
   * Note : on expose `endpoint` pour permettre au client de matcher
   * sa subscription locale avec celle stockée serveur (UI : bouton
   * "Désactiver sur cet appareil"). Le risque de leak est limité —
   * boby ne sert que 127.0.0.1 + Tailscale + session auth obligatoire.
   * On ne renvoie JAMAIS p256dh ni auth (clés de chiffrement E2E).
   */
  app.get("/api/push/subscriptions", async () => {
    const subs = listPushSubscriptions().map((s) => ({
      id: s.id,
      endpoint: s.endpoint,
      label: s.label,
      user_agent: s.user_agent,
      created_at: s.created_at,
      last_used_at: s.last_used_at,
    }));
    return { subscriptions: subs };
  });

  /** Inscrit un appareil. Validation stricte. */
  app.post<{ Body: SubscribeBody }>("/api/push/subscribe", async (req, reply) => {
    const body = (req.body ?? {}) as SubscribeBody;

    // Endpoint : HTTPS, < 1024 chars (Codex audit)
    if (!isStr(body.endpoint, MAX_ENDPOINT_LEN)) {
      return reply.code(400).send({ error: "endpoint manquant ou trop long" });
    }
    if (!body.endpoint.startsWith("https://")) {
      return reply.code(400).send({ error: "endpoint doit être en HTTPS" });
    }
    // p256dh / auth : base64url courts
    if (!isStr(body.p256dh, MAX_KEY_LEN) || !isStr(body.auth, MAX_KEY_LEN)) {
      return reply.code(400).send({ error: "p256dh ou auth manquant" });
    }
    const label = isStr(body.label, MAX_LABEL_LEN) ? body.label : null;
    const userAgent = isStr(body.user_agent, MAX_UA_LEN) ? body.user_agent : "";

    const sub = insertPushSubscription({
      endpoint: body.endpoint,
      p256dh: body.p256dh,
      auth: body.auth,
      label,
      user_agent: userAgent,
    });
    insertAuditEvent("push.subscription.added", "user", {
      subscriptionId: sub.id,
      label: sub.label,
    });
    return { id: sub.id, ok: true };
  });

  /**
   * Désinscrit un appareil par id.
   * Volontairement par id (pas par endpoint) pour ne jamais réécho
   * l'endpoint complet dans une URL.
   */
  app.delete<{ Params: { id: string } }>(
    "/api/push/subscriptions/:id",
    async (req, reply) => {
      const ok = deletePushSubscription(req.params.id);
      if (!ok) return reply.code(404).send({ error: "abonnement introuvable" });
      insertAuditEvent("push.subscription.removed", "user", {
        subscriptionId: req.params.id,
      });
      return { ok: true };
    },
  );

  /** Spec 003 — interrupteur des notifications métier (approbations, confirmations, fins de run). */
  app.get("/api/push/triggers", async () => ({ ok: true, enabled: isPushTriggersEnabled() }));
  app.post("/api/push/triggers", async (req, reply) => {
    const b = (req.body ?? {}) as { enabled?: unknown };
    if (typeof b.enabled !== "boolean") {
      return reply.code(400).send({ ok: false, error: "champ 'enabled' (boolean) requis" });
    }
    setPushTriggersEnabled(b.enabled);
    return { ok: true, enabled: isPushTriggersEnabled() };
  });

  /**
   * Test broadcast — titre/body FIXES côté serveur (audit Codex : pas
   * de body arbitraire sinon abus). Bibi clique le bouton "Tester
   * notifications" depuis Settings → broadcast une notif de test.
   */
  app.post("/api/push/test", async () => {
    const results = await sendPushToAll({
      title: "boby test",
      body: "Si tu vois ça, les notifs marchent ✓",
      type: "info",
      url: "/",
      tag: "boby-push-test",
    });
    return {
      sent: results.filter((r) => r.ok).length,
      expired: results.filter((r) => r.expired).length,
      total: results.length,
    };
  });
}
