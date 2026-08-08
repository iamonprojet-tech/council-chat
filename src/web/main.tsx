import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import "./styles.css";
import "./styles/cockpit.css";
import "./styles/claude.css";
import { setupSwUpdateToast, setupIosInstallHint } from "./lib/pwaUi.ts";

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <ErrorBoundary label="app">
      <App />
    </ErrorBoundary>,
  );
}

// Enregistre le Service Worker pour la PWA et les notifications. En local,
// l'échec est silencieux afin de ne pas polluer l'espace de travail.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker
    .register("/sw.js", { scope: "/" })
    .then((registration) => {
      void registration.update();
      setupSwUpdateToast(registration);
    })
    .catch(() => {
      // Best effort : l'application reste entièrement utilisable sans PWA.
    });
}

setupIosInstallHint();
