# Mobile Push Notifications — Setup

> **Document historique.** Il décrit une version antérieure de boby et ne fait plus foi pour l'usage. Version actuelle : [guide utilisateur](guide/README.md).

**Phase** : mobile-push (mai 2026, demande Bibi)
**Statut** : backend posé. Frontend (SW + UI) à brancher dans une PR séparée.

---

## Vue d'ensemble

Boby peut envoyer des notifs push sur ton tel (PWA installée) via le standard
Web Push API + VAPID (RFC 8292).

Compatible :
- ✅ **Android** (Chrome, Firefox) — natif
- ✅ **iOS 16.4+** (Safari) — uniquement quand la PWA est ajoutée à
  l'écran d'accueil
- ✅ **macOS/Windows desktop** (Chrome, Safari, Firefox)

Triggers naturels dans boby :
- Un work order décidé "approved" attend exécution → "à exécuter"
- `verifyRun` retourne FAIL → "vérification échouée"
- Prompt injection détecté `dangerous` → alerte sécurité

---

## Architecture backend (posée dans ce PR)

| Fichier | Rôle |
|---|---|
| `src/server/push/types.ts` | `PushSubscription`, `PushNotificationPayload`, `PushSendResult` |
| `src/server/push/vapid.ts` | `ensureVapidKeys()`, `getPublicVapidKey()`, stockage Keychain |
| `src/server/push/notify.ts` | `sendPushTo()`, `sendPushToAll()`, `sendPushFireAndForget()` |
| `src/server/db.ts` (extensions) | Table `push_subscriptions` + CRUD |

Les clés VAPID sont générées une fois et stockées dans le **Keychain
macOS** (service `council-chat`, account `vapid-keypair`). Pas de fichier
.env. Pas de clé en clair sur disque.

---

## Endpoints HTTP à ajouter (TODO dans PR suivante)

```
GET  /api/push/public-key
  → { publicKey: "BFG6..." }
  Le frontend l'utilise pour pushManager.subscribe(...).

POST /api/push/subscribe
  Body : { endpoint, p256dh, auth, label?, user_agent? }
  → { id, ok: true }
  L'UI appelle ça après obtention d'une subscription native.

POST /api/push/test
  Body : { title, body, url? }
  → { sent: N, expired: M }
  Pour vérifier que les notifs marchent depuis Settings.

DELETE /api/push/subscriptions/:id
  → { ok: true }
  Permet à Bibi de désinscrire un appareil depuis l'UI.
```

---

## Service Worker (à étendre)

Le SW actuel (`dist/web/sw.js`) gère le cache de l'app shell.
Pour les notifs, **ajouter à la fin** :

```javascript
// --- Web Push handler ---
self.addEventListener("push", (event) => {
  const data = event.data ? event.data.json() : {};
  const title = data.title || "boby";
  const options = {
    body: data.body || "",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: data.tag,
    data: { url: data.url || "/", ...(data.data || {}) },
    requireInteraction: data.type === "work-order-approval",
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    clients.matchAll({ type: "window" }).then((list) => {
      for (const c of list) {
        if (c.url.includes(url) && "focus" in c) return c.focus();
      }
      return clients.openWindow(url);
    }),
  );
});
```

---

## UI côté Settings (à ajouter)

Un bouton "Activer notifications" qui appelle ce code :

```typescript
async function subscribePush(): Promise<void> {
  const reg = await navigator.serviceWorker.ready;
  const r = await fetch("/api/push/public-key", { credentials: "include" });
  const { publicKey } = await r.json();
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey),
  });
  await fetch("/api/push/subscribe", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      endpoint: sub.endpoint,
      p256dh: btoa(String.fromCharCode(...new Uint8Array(sub.getKey("p256dh")!))),
      auth:   btoa(String.fromCharCode(...new Uint8Array(sub.getKey("auth")!))),
      user_agent: navigator.userAgent,
      label: "iPhone Bibi", // ou prompt user
    }),
  });
}
```

`urlBase64ToUint8Array` est un helper standard à recopier (voir
[doc MDN Web Push](https://developer.mozilla.org/en-US/docs/Web/API/Push_API)).

---

## Triggers dans le code boby (à brancher)

Pour qu'un WO en attente d'approval déclenche une notif :

```typescript
// dans src/server/workorder.ts après decideWorkOrder("approved", ...)
import { sendPushFireAndForget } from "./push/notify.ts";
sendPushFireAndForget({
  title: "Work order à exécuter",
  body: `${wo.project_name} — ${wo.goal.slice(0, 80)}`,
  url: `/?wo=${row.id}`,
  type: "work-order-approval",
  tag: `wo-${row.id}`,
});
```

Idem pour `verifyRun` FAIL, `chat.injection.detected.dangerous`, etc.

---

## iOS 16.4+ : spécificités

- Web Push ne marche **que** si la PWA est ajoutée à l'écran d'accueil
- L'utilisateur doit lancer la PWA depuis cette icône au moins une fois
- Permission doit être demandée explicitement depuis un geste utilisateur
  (clic bouton "Activer notifications", pas auto au boot)

---

## Sécurité

- ✅ Clés VAPID dans Keychain macOS (Secure Enclave sur Mac Apple Silicon)
- ✅ Endpoint push subscription stocké côté serveur, pas exposé
- ✅ `urgency: "high"` réservé aux alertes sécurité (économie batterie)
- ✅ `TTL: 60s` — pas de stockage prolongé chez Apple/Google
- ✅ Auto-suppression des abonnements 404/410 (Gone)

---

## TODO pour activer (résumé)

1. [ ] Merger ce PR (backend posé)
2. [ ] Démarrer le serveur → `ensureVapidKeys()` génère la paire (1 fois)
3. [ ] Ajouter les 4 endpoints HTTP dans `src/server/index.ts`
4. [ ] Étendre `dist/web/sw.js` avec les handlers `push` + `notificationclick`
5. [ ] Ajouter le bouton "Activer notifs" dans `SettingsPanel.tsx`
6. [ ] Brancher `sendPushFireAndForget` dans `workorder.ts` / `executor.ts`
7. [ ] Test bout-en-bout : Bibi clique "Activer" sur son iPhone, reçoit une notif
