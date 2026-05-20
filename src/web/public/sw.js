/**
 * Service Worker minimal pour boby PWA.
 *
 * Rôle :
 * - rend la PWA installable sur iOS Safari (un SW est requis pour
 *   « Ajouter à l'écran d'accueil » avec splash screen + standalone mode)
 * - cache les assets statiques (HTML shell, JS, CSS, icônes) → ouverture
 *   instantanée même quand le tunnel Tailscale est lent
 *
 * Volontairement minimal :
 * - on ne touche PAS aux requêtes /api ou /ws (toujours network, sinon
 *   on aurait des réponses staliques côté chat)
 * - on n'essaie pas de gérer le offline pour le chat — boby a besoin du
 *   backend de toute façon
 *
 * Quand on update boby, le SW se réactive automatiquement au prochain
 * navigation (registration.update() est appelé côté client au boot).
 */

const CACHE_NAME = "boby-shell-v1";
const SHELL_ASSETS = [
  "/",
  "/manifest.webmanifest",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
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
        keys
          .filter((k) => k !== CACHE_NAME)
          .map((k) => caches.delete(k)),
      ),
    ),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // API + WebSocket + tout ce qui n'est pas un GET HTTP → on laisse passer
  // sans toucher (sinon on casserait l'auth, le streaming, etc.).
  if (
    event.request.method !== "GET" ||
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/ws") ||
    url.protocol === "ws:" ||
    url.protocol === "wss:"
  ) {
    return;
  }

  // Pour les assets du shell : network-first avec fallback cache.
  // Comme ça les mises à jour boby sont immédiates quand le réseau marche.
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        // Met à jour le cache de façon best-effort sur les 200 OK.
        if (res && res.status === 200 && res.type === "basic") {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(event.request).then((r) => r ?? Response.error())),
  );
});
