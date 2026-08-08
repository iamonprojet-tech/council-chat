import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { WorkspaceApp } from "./WorkspaceApp.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import BobyClaudeThemeV2 from "./components/theme-v2/BobyClaudeThemeV2.tsx";
import "./styles.css";
import "./styles/cockpit.css";
import "./styles/claude.css";
import { setupSwUpdateToast, setupIosInstallHint } from "./lib/pwaUi.ts";

/**
 * Routage de transition sans dépendance supplémentaire :
 * - défaut : Workspace V1, interface de travail resserrée ;
 * - #legacy : ancien cockpit complet pour retour arrière immédiat ;
 * - #theme-v2 : ancienne maquette visuelle conservée pour comparaison.
 */
function pickRoot(): React.ReactElement {
  let inner: React.ReactElement;
  if (typeof window !== "undefined" && window.location.hash === "#legacy") {
    inner = <App />;
  } else if (
    typeof window !== "undefined" &&
    window.location.hash === "#theme-v2"
  ) {
    inner = <BobyClaudeThemeV2 />;
  } else {
    inner = <WorkspaceApp />;
  }

  return <ErrorBoundary label="app">{inner}</ErrorBoundary>;
}

// Pas de StrictMode : éviter le double-montage des effets et WebSockets en dev.
const rootEl = document.getElementById("root");
const reactRoot = rootEl ? createRoot(rootEl) : null;
if (reactRoot) reactRoot.render(pickRoot());

if (typeof window !== "undefined") {
  window.addEventListener("hashchange", () => {
    if (reactRoot) reactRoot.render(pickRoot());
  });
}

if ("serviceWorker" in navigator && location.protocol !== "http:") {
  navigator.serviceWorker
    .register("/sw.js", { scope: "/" })
    .then((registration) => {
      void registration.update();
      setupSwUpdateToast(registration);
    })
    .catch((error) => {
      console.warn("Service Worker registration failed:", error);
    });
} else if ("serviceWorker" in navigator) {
  navigator.serviceWorker
    .register("/sw.js", { scope: "/" })
    .catch(() => undefined);
}

setupIosInstallHint();
