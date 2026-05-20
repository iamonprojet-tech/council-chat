import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";

// Pas de StrictMode : éviter le double-montage des effets (double WebSocket)
// en développement.
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);

// Service Worker pour rendre boby installable comme PWA (Mac dock + iPhone
// home screen). Le SW est minimal : cache du shell uniquement, jamais des
// requêtes /api ou /ws — cf. src/web/public/sw.js. Best-effort : si
// l'enregistrement échoue (navigateur trop vieux, etc.), l'app marche
// toujours en mode classique.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then((reg) => {
        // Force la vérification d'update à chaque ouverture — pas de cache
        // « bloqué » sur une vieille version.
        void reg.update().catch(() => {});
      })
      .catch(() => {
        // Silencieux : l'app continue sans PWA features.
      });
  });
}
