/**
 * Service Worker boby PWA.
 *
 * Rôle :
 * - rend la PWA installable sur iOS Safari (un SW est requis pour
 *   « Ajouter à l'écran d'accueil » avec splash screen + standalone mode)
 * - cache les assets statiques (HTML shell, JS, CSS, icônes)
 * - reçoit les push notifications Web Push (PR #21, mai 2026)
 *
 * Volontairement minimal :
 * - on ne touche PAS aux requêtes /api ou /ws (toujours network)
 * - pas d'offline pour le chat — boby a besoin du backend
 *
 * Quand on update boby, le SW se réactive automatiquement au prochain
 * navigation (registration.update() côté client au boot).
 */

const CACHE_NAME = "boby-shell-v7";
const SHELL_ASSETS = [
  "/",
  "/manifest.webmanifest",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-512-maskable.png",
  "/favicon-32.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((c) => c.addAll(SHELL_ASSETS)).catch(() => {}),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)),
      ),
    ),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== "GET" ||
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/ws") ||
    url.protocol === "ws:" ||
    url.protocol === "wss:"
  ) {
    return;
  }
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.status === 200 && res.type === "basic") {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(event.request).then((r) => r ?? Response.error())),
  );
});

// --- Web Push (PR #21) ---------------------------------------------------
// type "work-order-approval" et "security-alert" → requireInteraction:true
// (notif persistante jusqu'au clic — c'est important).
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "boby", body: event.data ? event.data.text() : "" };
  }
  const title = data.title || "boby";
  const isUrgent = data.type === "work-order-approval" || data.type === "security-alert";
  const options = {
    body: data.body || "",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: data.tag,
    data: { url: data.url || "/", type: data.type || "info", ...(data.data || {}) },
    requireInteraction: isUrgent,
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url && "focus" in c) {
          c.focus();
          if ("navigate" in c && target !== "/") {
            try { c.navigate(target); } catch { /* ok */ }
          }
          return undefined;
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});
