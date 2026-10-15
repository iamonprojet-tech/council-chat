// Génère les icônes de l'app (PNG) depuis un SVG : « b » Newsreader terracotta sur ivoire.
// Rendu par le Chromium de Playwright (dépendance déjà présente à la racine du dépôt).
// Usage : node desktop/scripts/icons.mjs  (depuis la racine du dépôt)
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const DIR = join(import.meta.dirname, "..");
const font = readFileSync(join(DIR, "pages/fonts/newsreader-v26-latin_latin-ext-600.woff2")).toString("base64");
const face = `@font-face{font-family:N;font-weight:600;src:url(data:font/woff2;base64,${font})}`;

// Grille d'icône macOS : carré arrondi de 824 px centré dans 1024, ombre légère.
const app = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
<defs><filter id="s" x="-10%" y="-10%" width="120%" height="125%"><feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#1A1A18" flood-opacity=".18"/></filter></defs>
<rect x="100" y="100" width="824" height="824" rx="186" fill="#FAF8F4" filter="url(#s)"/>
<rect x="100.5" y="100.5" width="823" height="823" rx="185.5" fill="none" stroke="#E8E4DC"/>
<text x="526" y="700" text-anchor="middle" font-family="N" font-weight="600" font-size="620" fill="#B5512F">b</text></svg>`;
// Barre des menus : gabarit noir sur transparent (macOS le recolore).
const tray = (px) => `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 16 16">
<text x="8" y="13.4" text-anchor="middle" font-family="N" font-weight="600" font-size="17" fill="#000">b</text></svg>`;

const browser = await chromium.launch();
const page = await browser.newPage();
async function shot(svg, px, out) {
  await page.setViewportSize({ width: px, height: px });
  await page.setContent(`<style>${face}html,body{margin:0;background:transparent}</style>${svg}`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(DIR, "assets", out), omitBackground: true });
}
await shot(app, 1024, "icon.png");
await shot(tray(16), 16, "trayTemplate.png");
await shot(tray(32), 32, "trayTemplate@2x.png");
await browser.close();
