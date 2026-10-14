#!/usr/bin/env node
// Découpage de la campagne `npm test` en morceaux parallèles (CI).
//
// Créé le 2026-10-14 (CI allégée). Avant : un seul job « Tests (node:test) »
// enchaînait ~45 dossiers en série (~15 min de mur). La campagne est désormais
// répartie sur plusieurs runners, SANS changer ce qui est exécuté :
//
//   * chaque dossier découvert par scripts/test-all.mjs appartient à
//     EXACTEMENT un morceau (règles ordonnées, la dernière attrape tout le
//     reste : un nouveau dossier ne peut pas tomber entre deux chaises) ;
//   * les dossiers qui exigent la cage Docker (listes de test-all.mjs) vont
//     tous dans le même morceau `cage-docker`, le seul qui construit les images ;
//   * tests/server, le plus long dossier, est réparti fichier par fichier
//     (ordre trié, donc identique sur chaque runner) entre deux morceaux ; chaque
//     moitié reste en série, avec sa propre base jetable ;
//   * la matrice de la CI est GÉNÉRÉE par `--matrix` à partir de TEST_SHARDS :
//     un morceau ajouté ici est automatiquement lancé par la CI.
//
// Le module est volontairement autonome (aucun import TypeScript) : la CI le
// lance avant toute installation de dépendances.

/** Morceaux, dans l'ordre d'affichage de la CI. `cage` = construit les images Docker. */
export const TEST_SHARDS = Object.freeze([
  Object.freeze({ name: "tests-server-1", cage: false }),
  Object.freeze({ name: "tests-server-2", cage: false }),
  Object.freeze({ name: "server-racine", cage: false }),
  Object.freeze({ name: "server-jobs", cage: false }),
  Object.freeze({ name: "cage-docker", cage: true }),
  Object.freeze({ name: "server-a-i", cage: false }),
  Object.freeze({ name: "reste", cage: false }),
]);

/** Dossiers répartis fichier par fichier, en round-robin sur ces morceaux. */
const SPLIT_DIRS = new Map([["tests/server", ["tests-server-1", "tests-server-2"]]]);

const SHARD_NAMES = new Set(TEST_SHARDS.map((s) => s.name));

function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Morceau d'un dossier entier (hors dossiers répartis fichier par fichier).
 * `cagePrefixes` : préfixes des dossiers exigeant la cage, fournis par test-all.mjs.
 */
export function shardOfDir(dir, cagePrefixes) {
  if (cagePrefixes.some((prefix) => dir.startsWith(prefix))) return "cage-docker";
  if (dir === "src/server") return "server-racine";
  if (dir === "src/server/jobs") return "server-jobs";
  if (dir.startsWith("src/server/") && compareCodeUnits(dir.slice("src/server/".length), "j") < 0) {
    return "server-a-i";
  }
  return "reste";
}

/**
 * Sous-ensemble [[dossier, fichiers]] exécuté par `shard`. Lève une erreur
 * pour un morceau inconnu : la CI ne doit jamais rester verte sur une faute de
 * frappe qui n'exécuterait rien.
 */
export function selectShard(dirs, shard, cagePrefixes) {
  if (!SHARD_NAMES.has(shard)) {
    throw new Error(`morceau inconnu : ${shard} (attendus : ${[...SHARD_NAMES].join(", ")})`);
  }
  const selected = [];
  for (const [dir, files] of dirs) {
    const split = SPLIT_DIRS.get(dir);
    if (split) {
      const index = split.indexOf(shard);
      if (index === -1) continue;
      // Tri explicite : l'ordre de readdir dépend du système de fichiers du
      // runner, et deux runners doivent calculer la même partition.
      const mine = [...files].sort(compareCodeUnits).filter((_file, i) => i % split.length === index);
      if (mine.length > 0) selected.push([dir, mine]);
      continue;
    }
    if (shardOfDir(dir, cagePrefixes) === shard) selected.push([dir, files]);
  }
  return selected;
}

/** Matrice GitHub Actions (`strategy.matrix`) générée depuis TEST_SHARDS. */
export function ciMatrix() {
  return { include: TEST_SHARDS.map(({ name, cage }) => ({ shard: name, cage })) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv[2] === "--matrix") {
    process.stdout.write(`${JSON.stringify(ciMatrix())}\n`);
  } else {
    console.error("usage: test-shards.mjs --matrix");
    process.exit(2);
  }
}
