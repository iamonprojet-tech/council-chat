import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import "./styles.css";
import "./styles/cockpit.css";
import "./styles/claude.css";
import "./styles/workspace.css";
import { setupSwUpdateToast, setupIosInstallHint } from "./lib/pwaUi.ts";

// Une seule application réelle. L'ancienne route #theme-v2 affichait une
// maquette avec des données factices et entretenait une seconde interface.
function rootView(): React.ReactElement {
  return (
    <ErrorBoundary label="app">
      <App />
    </ErrorBoundary>
  );
}

// Pas de StrictMode : évite le double montage des effets et des WebSockets en
// développement.
const rootElement = document.getElementById("root");
const reactRoot = rootElement ? createRoot(rootElement) : null;
if (reactRoot) reactRoot.render(rootView());

// Enregistre le Service Worker Boby (PWA + Web Push).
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
    .catch(() => {
      // silencieux en développement
    });
}

setupIosInstallHint();
