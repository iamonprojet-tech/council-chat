#!/usr/bin/env node
// Ménage des assets hashés obsolètes de dist/web.
//
// `vite.config.ts` met `emptyOutDir: false` pour qu'un onglet ouvert avant un
// déploiement puisse encore charger ses chunks (audit ticket unique
// 2026-08-10, P0 #2). Sans ménage, dist/web grossit indéfiniment.
//
// Règle : on supprime un asset SEULEMENT s'il est à la fois
//   1. non référencé par le index.html courant (ni transitivement par un JS
//      encore référencé — un chunk lazy n'apparaît pas dans le HTML) ;
//   2. plus vieux que RETENTION_HOURS.
// Les deux conditions sont nécessaires : le seul âge supprimerait un chunk
// rarement rebuilt mais toujours servi.
//
// DRY-RUN par défaut. `--apply` pour supprimer réellement.

import { readdir, readFile, stat, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist", "web");
const ASSETS = join(DIST, "assets");
const RETENTION_HOURS = Number(process.env.BOBY_ASSET_RETENTION_HOURS ?? 24);
const APPLY = process.argv.includes("--apply");

/** Noms de fichiers d'assets cités dans un contenu texte. */
function referencedIn(text) {
  const out = new Set();
  for (const m of text.matchAll(/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{6,}\.(?:js|css|woff2?|svg|png|jpg)/g)) {
    out.add(m[0]);
  }
  return out;
}

async function main() {
  if (!existsSync(ASSETS)) {
    console.log(`rien à faire : ${ASSETS} absent`);
    return;
  }
  const indexHtml = join(DIST, "index.html");
  if (!existsSync(indexHtml)) {
    console.error(`refus : ${indexHtml} absent — build incomplet, ménage annulé`);
    process.exitCode = 1;
    return;
  }

  // Fermeture transitive : le HTML cite l'entrée, l'entrée cite ses chunks.
  const live = referencedIn(await readFile(indexHtml, "utf8"));
  const queue = [...live];
  while (queue.length) {
    const name = queue.pop();
    const file = join(ASSETS, name);
    if (!existsSync(file) || !/\.(js|css)$/.test(name)) continue;
    for (const ref of referencedIn(await readFile(file, "utf8"))) {
      if (!live.has(ref)) {
        live.add(ref);
        queue.push(ref);
      }
    }
  }

  const cutoff = Date.now() - RETENTION_HOURS * 3600_000;
  const entries = await readdir(ASSETS);
  const doomed = [];
  let keptLive = 0;
  let keptYoung = 0;
  for (const name of entries) {
    if (live.has(name)) { keptLive++; continue; }
    const st = await stat(join(ASSETS, name));
    if (st.mtimeMs >= cutoff) { keptYoung++; continue; }
    doomed.push({ name, ageH: ((Date.now() - st.mtimeMs) / 3600_000).toFixed(1) });
  }

  console.log(`assets: ${entries.length} — référencés ${keptLive}, récents ${keptYoung}, obsolètes ${doomed.length}`);
  for (const d of doomed) console.log(`  ${APPLY ? "supprimé" : "à supprimer"} ${d.name} (${d.ageH} h)`);
  if (!APPLY) {
    console.log(doomed.length ? "\nDRY-RUN — relancer avec --apply pour supprimer." : "");
    return;
  }
  for (const d of doomed) await unlink(join(ASSETS, d.name));
}

await main();
