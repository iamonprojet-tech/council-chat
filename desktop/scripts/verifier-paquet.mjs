// Après electron-builder : l'application construite doit contenir son code. Le 2 décembre 2026, un
// remplacement de dépendance de l'outil de fabrication a produit une app signée mais vide, qui ne
// démarrait pas sans rien dire. On refuse donc toute app dont le paquet principal est incomplet.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { listPackage } = require("@electron/asar");
const REQUIS = ["/package.json", "/dist/main.cjs", "/dist/preload.cjs", "/pages/choose.html", "/pages/offline.html"];

export function manquants(fichiers) {
  return REQUIS.filter((f) => !fichiers.includes(f));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const release = new URL("../release/", import.meta.url).pathname;
  const apps = readdirSync(release).filter((d) => d.startsWith("mac")).map((d) => join(release, d, "boby.app/Contents/Resources/app.asar")).filter(existsSync);
  if (apps.length === 0) throw new Error("aucune application construite dans release/");
  for (const asar of apps) {
    const absents = manquants(listPackage(asar));
    if (absents.length > 0) {
      console.error(`Application incomplète (${asar}) : manquent ${absents.join(", ")}`);
      process.exit(1);
    }
    console.log(`Application complète : ${asar}`);
  }
}
