import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Le frontend vit dans src/web. En dev, Vite sert l'UI sur :5173 et
// relaie /api + /ws vers le backend Node (:8787).
// Tailwind v4 : plugin Vite + config CSS via @theme dans styles.css.
export default defineConfig({
  root: "src/web",
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      // 127.0.0.1 explicite : le backend bind cette adresse (évite ::1 / IPv6).
      "/api": "http://127.0.0.1:8787",
      "/ws": { target: "ws://127.0.0.1:8787", ws: true },
    },
  },
  build: {
    outDir: "../../dist/web",
    // Les assets de la build PRÉCÉDENTE sont conservés volontairement.
    //
    // Les panneaux sont chargés en `lazy()` : un onglet ouvert avant un
    // déploiement garde en mémoire l'ancien manifeste et demandera un chunk
    // hashé qui n'existe plus. Vider le dossier à chaque build casse donc
    // toutes les sessions ouvertes (audit ticket unique 2026-08-10, P0 #2).
    // `main.tsx` recharge automatiquement dans ce cas, mais laisser les
    // anciens fichiers évite le rechargement pour un simple lazy-load.
    //
    // Le ménage est fait par `scripts/prune-stale-assets.mjs` (assets non
    // référencés ET plus vieux que 24 h), pas par le build.
    emptyOutDir: false,
  },
});
