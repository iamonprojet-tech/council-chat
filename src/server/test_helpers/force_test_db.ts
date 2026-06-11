// Garde DB pour les tests : FORCE un BOBY_DB_PATH jetable si absent, AVANT que
// `db.ts` ne s'ouvre. À importer en TOUTE PREMIÈRE ligne d'un fichier de test qui
// touche la DB (getSetting/setSetting/insert…).
//
// Pourquoi un module séparé : en ESM, les `import` sont hoistés et évalués AVANT
// le code top-level du fichier importateur. Une garde écrite directement en tête
// du .test.ts s'exécute donc TROP TARD (db.ts déjà importé → DB prod ouverte).
// Placé comme PREMIER import, ce module-ci s'évalue avant `db.ts` (ordre de
// résolution profondeur-d'abord) → la garde prend effet à temps.
//
// Incident 11-juin : `node --test answer_grounding.test.ts` SANS BOBY_DB_PATH a
// muté `data/council.sqlite` (prod) via setSetting du cleanup. `npm test`
// (test-all.mjs) isole déjà par dossier ; cette garde couvre les runs ad-hoc.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.BOBY_DB_PATH) {
  process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-test-")), "t.sqlite");
}
