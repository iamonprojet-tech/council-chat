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
  },
});
