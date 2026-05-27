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
    emptyOutDir: true,
    // PR-AUDIT-PRO P0.2 — chunk splitting :
    //  - 'react' = react + react-dom (rarement modifiés, gros cache hit cross-deploys)
    //  - 'markdown' = react-markdown + remark-gfm (gros, lazy si pas en hot path)
    //  - 'virtual' = @tanstack/react-virtual (utilisé surtout dans ChatThread)
    // Avant : index 574 KB / 172 KB gzip (warning Vite >500 KB).
    // Cible : index principal < 350 KB.
    rollupOptions: {
      output: {
        manualChunks: {
          react: ["react", "react-dom"],
          markdown: ["react-markdown", "remark-gfm"],
          virtual: ["@tanstack/react-virtual"],
        },
      },
    },
    // Garde-fou : warning par défaut à 500, on aligne sur le seuil CI (700).
    // Si le bundle re-grossit, CI fail avant que le warning ne sature les logs.
    chunkSizeWarningLimit: 700,
  },
});
