import { createRoot } from "react-dom/client";

import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { setupIosInstallHint, setupSwUpdateToast } from "./lib/pwaUi.ts";
import { WorkspaceApp } from "./WorkspaceApp.tsx";
import "./styles.css";
import "./styles/cockpit.css";
import "./styles/claude.css";
import "./styles/workspace.css";
import "./styles/workspace-settings.css";
import "./styles/classroom.css";

function rootView(): React.ReactElement {
  return (
    <ErrorBoundary label="workspace">
      <WorkspaceApp />
    </ErrorBoundary>
  );
}

// Pas de StrictMode : évite le double montage des effets et des WebSockets en
// développement.
const rootElement = document.getElementById("root");
const reactRoot = rootElement ? createRoot(rootElement) : null;
if (reactRoot) reactRoot.render(rootView());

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
