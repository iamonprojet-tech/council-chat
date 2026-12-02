import { lazy, Suspense, useState } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import BobyClaudeThemeV2 from "./components/theme-v2/BobyClaudeThemeV2.tsx";
import "./styles.css";
import "./styles/cockpit.css";
import "./styles/claude.css";
import "./styles/v2.css";
import "./styles/v2-a-valider.css";
import "./styles/bureau.css";
import { setupSwUpdateToast, setupIosInstallHint } from "./lib/pwaUi.ts";
import { installSessionGuard } from "./lib/session_lost.ts";

installSessionGuard();

// Route minimaliste via hash : pas de react-router, on regarde juste
// `location.hash` au boot. Ajouter d'autres routes ici si besoin.
// - `#theme-v2` → mockup UI Claude.ai (démo de design, données mockées)
// - `?echantillons` → primitives v3 dans leurs états (page interne)
// - défaut    → App principale boby
const Echantillons = lazy(() => import("./components/ui/Echantillons.tsx"));
function canReadLocalStorage(): boolean {
  try {
    window.localStorage.getItem("boby.currentConversationId");
    return true;
  } catch {
    return false;
  }
}

function Cockpit(): React.ReactElement {
  const [available, setAvailable] = useState(canReadLocalStorage);
  const [retried, setRetried] = useState(false);
  if (available) return <App />;
  return (
    <main aria-labelledby="storage-title" className="mx-auto max-w-lg space-y-4 p-6">
      <h1 id="storage-title" className="text-2xl font-semibold">Stockage du site bloqué</h1>
      <p>Boby utilise le stockage de ce navigateur pour conserver tes brouillons et reprendre les envois interrompus. Autorise le stockage pour ce site dans les paramètres de ton navigateur, puis réessaie.</p>
      <button type="button" className="btn btn--primary" onClick={() => {
        setAvailable(canReadLocalStorage());
        setRetried(true);
      }}>Réessayer</button>
      <p role="status">{retried && "Le stockage est toujours bloqué."}</p>
    </main>
  );
}

function pickRoot(): React.ReactElement {
  const inner =
    typeof window !== "undefined" && new URLSearchParams(window.location.search).has("echantillons") ? (
      <Suspense fallback={null}><Echantillons /></Suspense>
    ) : typeof window !== "undefined" && window.location.hash === "#theme-v2" ? (
      <BobyClaudeThemeV2 />
    ) : (
      <Cockpit />
    );
  // ErrorBoundary racine : un crash de rendu affiche un fallback au lieu de
  // white-screener tout le cockpit.
  return <ErrorBoundary label="app">{inner}</ErrorBoundary>;
}

// Chunks obsolètes après un redéploiement.
//
// Les panneaux lourds sont chargés en `lazy()`. Après un déploiement, les
// fichiers hashés de la version précédente n'existent plus : la première
// navigation vers un onglet non encore chargé échoue en
// « Failed to fetch dynamically imported module », l'ErrorBoundary racine
// prend le relais et propose « Réessayer » — un bouton qui ne PEUT pas
// marcher, puisque le chunk demandé a disparu du serveur. Seul un
// rechargement complet récupère le nouveau manifeste.
//
// Vite émet `vite:preloadError` précisément dans ce cas : on recharge une
// seule fois. Le drapeau de session évite la boucle de rechargement si
// l'échec vient d'autre chose (réseau coupé, asset réellement absent).
const RELOAD_FLAG = "boby.chunkReloadedAt";
function reloadOnceForStaleChunk(): void {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_FLAG) ?? 0);
    // 30 s : au-delà, un nouvel échec est un nouvel incident, pas une boucle.
    if (Date.now() - last < 30_000) return;
    sessionStorage.setItem(RELOAD_FLAG, String(Date.now()));
  } catch {
    /* sessionStorage indisponible : on recharge quand même, une fois. */
  }
  window.location.reload();
}
if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (e) => {
    e.preventDefault(); // sinon Vite relance l'erreur non gérée
    reloadOnceForStaleChunk();
  });
  // Filet : certains navigateurs remontent l'échec d'import dynamique en
  // rejet de promesse non catché sans passer par `vite:preloadError`.
  window.addEventListener("unhandledrejection", (e) => {
    const msg = String((e.reason as Error | undefined)?.message ?? e.reason ?? "");
    if (/dynamically imported module|Importing a module script failed/i.test(msg)) {
      reloadOnceForStaleChunk();
    }
  });
}

// Pas de StrictMode : éviter le double-montage des effets (double WebSocket)
// en développement.
const rootEl = document.getElementById("root");
const reactRoot = rootEl ? createRoot(rootEl) : null;
if (reactRoot) reactRoot.render(pickRoot());

// Re-render au changement de hash pour switch entre routes sans refresh.
if (typeof window !== "undefined") {
  window.addEventListener("hashchange", () => {
    if (reactRoot) reactRoot.render(pickRoot());
  });
}

// Enregistre le Service Worker boby (PWA + Web Push).
// Pas en dev (Vite a son propre HMR qui se confond avec le SW).
if ("serviceWorker" in navigator && location.protocol !== "http:") {
  // Note : Web Push exige HTTPS sauf sur localhost. En dev on enregistre
  // quand même pour pouvoir tester la PWA, mais la subscription échouera.
  navigator.serviceWorker
    .register("/sw.js", { scope: "/" })
    .then((reg) => {
      // Met à jour le SW au boot si une nouvelle version est dispo.
      void reg.update();
      // Toast quand une nouvelle version prend le contrôle (maj après deploy).
      setupSwUpdateToast(reg);
    })
    .catch((err) => {
      console.warn("Service Worker registration failed:", err);
    });
} else if ("serviceWorker" in navigator) {
  // Localhost (dev) : on enregistre quand même mais on log.
  navigator.serviceWorker
    .register("/sw.js", { scope: "/" })
    .catch(() => { /* silencieux en dev */ });
}

// Hint d'installation iOS Safari (pas de prompt natif). No-op hors iOS Safari,
// si déjà installé (standalone), ou si déjà rejeté.
setupIosInstallHint();
