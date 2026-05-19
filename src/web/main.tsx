import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles.css";

// Pas de StrictMode : éviter le double-montage des effets (double WebSocket)
// en développement.
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
