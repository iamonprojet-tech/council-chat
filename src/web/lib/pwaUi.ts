// UI PWA légères, en DOM vanilla (pas de framework, montées globalement depuis
// main.tsx) : toast de mise à jour du service worker + hint d'installation iOS.
// Volontairement minimal : aucun état React, aucune dépendance.

function makeBar(cls: string, role: string): HTMLDivElement {
  const el = document.createElement("div");
  el.className = cls;
  el.setAttribute("role", role);
  return el;
}

function closeButton(onClose: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.className = "pwa-bar__close";
  b.type = "button";
  b.setAttribute("aria-label", "Fermer");
  b.textContent = "✕";
  b.addEventListener("click", onClose);
  return b;
}

/**
 * Toast affiché quand un NOUVEAU service worker prend le contrôle (= mise à jour
 * après déploiement). Pas affiché au tout premier chargement (pas de controller
 * préalable → rien à signaler).
 */
export function setupSwUpdateToast(reg: ServiceWorkerRegistration): void {
  const hadController = !!navigator.serviceWorker.controller;
  reg.addEventListener("updatefound", () => {
    const nw = reg.installing;
    if (!nw) return;
    nw.addEventListener("statechange", () => {
      if (nw.state !== "activated" || !hadController) return;
      const el = makeBar("pwa-bar pwa-bar--toast", "status");
      const span = document.createElement("span");
      span.textContent = "Nouvelle version de boby disponible.";
      el.appendChild(span);
      const action = document.createElement("button");
      action.className = "pwa-bar__action";
      action.type = "button";
      action.textContent = "Recharger";
      action.addEventListener("click", () => location.reload());
      el.appendChild(action);
      el.appendChild(closeButton(() => el.remove()));
      document.body.appendChild(el);
    });
  });
}

/**
 * Hint d'installation iOS : iOS Safari n'a pas de prompt natif d'installation.
 * On affiche un bandeau dismissible (mémorisé) UNIQUEMENT sur iOS Safari et
 * hors mode déjà-installé (standalone).
 */
export function setupIosInstallHint(): void {
  const ua = navigator.userAgent;
  const isIos = /iPad|iPhone|iPod/.test(ua);
  // Safari iOS = iOS + token "Safari" (les webviews in-app l'omettent souvent)
  // et hors autres navigateurs iOS (Chrome/Firefox/Edge). Le flux "Sur l'écran
  // d'accueil" n'existe que dans le vrai Safari.
  const isSafari = isIos && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua);
  const standalone =
    ("standalone" in navigator &&
      (navigator as unknown as { standalone?: boolean }).standalone === true) ||
    window.matchMedia("(display-mode: standalone)").matches;
  const KEY = "boby-ios-install-hint-dismissed";
  let dismissed = false;
  try {
    dismissed = localStorage.getItem(KEY) === "1";
  } catch {
    /* localStorage indisponible (mode privé strict) */
  }
  if (!isSafari || standalone || dismissed) return;

  const el = makeBar("pwa-bar pwa-bar--hint", "note");
  const span = document.createElement("span");
  span.textContent = "Installe boby : appuie sur Partager puis « Sur l’écran d’accueil ».";
  el.appendChild(span);
  el.appendChild(
    closeButton(() => {
      el.remove();
      try {
        localStorage.setItem(KEY, "1");
      } catch {
        /* ignore */
      }
    }),
  );
  document.body.appendChild(el);
}
