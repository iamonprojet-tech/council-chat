// Anti-régression BOBY-AUDIT-0009 (effet de bord) — cohérence des racines runtime.
//
// Les trois racines `sandbox-gw-tmp`, `sandbox-results`, `sandbox-runtime`
// composent l'IDENTITÉ RUNTIME du lifecycle sandbox. Elles sont calculées à deux
// endroits : au démarrage (`src/server/index.ts`) et à chaque exécution
// (`src/server/sandbox/executor_cage.ts`, `src/server/jobs/docker-sandbox.ts`).
//
// Si les deux calculs divergent, le serveur démarre normalement puis TOUTE
// mission échoue en phase `execute` sur « identité runtime modifiée après
// initialisation ». C'est arrivé pendant cette remédiation : `index.ts`
// résolvait `resolve("data", …)` — relatif au cwd, sans `process.cwd()`
// explicite — pendant que les autres passaient déjà par la racine
// configurable. Le défaut ne se voit sur AUCUN test unitaire : il faut une
// mission réelle avec `BOBY_DATA_ROOT` pointant ailleurs que le cwd.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const REPO = resolve(import.meta.dirname, "..", "..", "..");

const SOURCES = [
  "src/server/index.ts",
  "src/server/sandbox/executor_cage.ts",
  "src/server/jobs/docker-sandbox.ts",
];

const RACINES = ["sandbox-gw-tmp", "sandbox-results", "sandbox-runtime"];

test("aucune racine runtime n'est résolue relativement au cwd", () => {
  for (const fichier of SOURCES) {
    const source = readFileSync(resolve(REPO, fichier), "utf8");
    for (const racine of RACINES) {
      // Motifs interdits : chemin relatif au répertoire courant, sous toutes
      // les formes rencontrées dans ce dépôt.
      const interdits = [
        new RegExp(`resolve\\(\\s*"data"\\s*,\\s*"${racine}"`),
        new RegExp(`join\\(\\s*"data"\\s*,\\s*"${racine}"`),
        new RegExp(`process\\.cwd\\(\\)[^)]*"${racine}"`),
        new RegExp(`"data/${racine}"`),
      ];
      for (const motif of interdits) {
        assert.equal(
          motif.test(source),
          false,
          `${fichier} résout « ${racine} » depuis le cwd (${motif}) : ` +
            "l'identité runtime divergera de celle du boot et toute mission " +
            "échouera en phase execute. Utiliser dataPath().",
        );
      }
    }
  }
});

test("les trois sources passent toutes par la racine de données configurable", () => {
  for (const fichier of SOURCES) {
    const source = readFileSync(resolve(REPO, fichier), "utf8");
    for (const racine of RACINES) {
      if (!source.includes(racine)) continue;
      assert.match(
        source,
        new RegExp(`dataPath\\(\\s*"${racine}"\\s*\\)`),
        `${fichier} nomme « ${racine} » sans passer par dataPath()`,
      );
    }
  }
});
