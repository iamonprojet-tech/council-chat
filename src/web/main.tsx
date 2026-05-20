import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";

// Pas de StrictMode : éviter le double-montage des effets (double WebSocket)
// en développement.
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);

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
