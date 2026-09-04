// Migration `engine_runs.mode` FAIL-CLOSED (finding cross-review MEDIUM) : la
// seule erreur tolérée est « la colonne existe déjà » ; toute autre erreur SQLite
// est relancée TELLE QUELLE et interrompt le démarrage, au lieu de laisser le
// serveur continuer avec un schéma que le store va aussitôt lire/écrire.
//
// Deux niveaux de preuve :
//   - unitaire : la fonction de migration sur la base réelle du module (erreurs
//     SQLite réelles, pas simulées) ;
//   - processus : un vrai démarrage de db.ts (a) deux fois sur la même base →
//     idempotent, (b) sous un verrou d'écriture tenu par un autre processus →
//     « database is locked » n'est plus avalé : le démarrage s'arrête dans la
//     migration elle-même, colonne absente, erreur d'origine intacte.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCRATCH = mkdtempSync(join(tmpdir(), "boby-db-migrate-"));
process.env.BOBY_DB_PATH = join(SCRATCH, "unit.sqlite");

const { db, migrateAddColumn } = await import("./db.ts");

const DB_TS = resolve(import.meta.dirname, "db.ts");
const MODE_SQL = "ALTER TABLE engine_runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'engine'";

function modeColumnCount(database: DatabaseSync): number {
  return (database.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('engine_runs') WHERE name = 'mode'").get() as { n: number }).n;
}

/** Démarre db.ts dans un processus neuf sur `dbPath` (import seul, comme index.ts). */
function bootDb(dbPath: string) {
  return spawnSync(
    process.execPath,
    ["--input-type=module", "-e", `await import(${JSON.stringify(DB_TS)});`],
    { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", BOBY_DB_PATH: dbPath }, encoding: "utf8", timeout: 120_000 },
  );
}

test.after(() => {
  db.close();
  rmSync(SCRATCH, { recursive: true, force: true });
});

test("colonne déjà présente → migration idempotente, aucune erreur", () => {
  assert.equal(modeColumnCount(db), 1, "la colonne mode existe après le démarrage du module");
  assert.doesNotThrow(() => migrateAddColumn(MODE_SQL, "mode"));
  assert.doesNotThrow(() => migrateAddColumn(MODE_SQL, "mode"));
  assert.equal(modeColumnCount(db), 1);
});

test("autre erreur SQLite → l'erreur originale est propagée intacte (message, code, errcode)", () => {
  // SQLite 3.51 accepte une colonne NOT NULL sans défaut sur une table vide ;
  // « Cannot add a PRIMARY KEY column » est refusé quel que soit le contenu.
  assert.throws(
    () => migrateAddColumn("ALTER TABLE engine_runs ADD COLUMN mode_bis TEXT PRIMARY KEY", "mode_bis"),
    (e: unknown) =>
      e instanceof Error &&
      e.message === "Cannot add a PRIMARY KEY column" &&
      (e as { code?: string }).code === "ERR_SQLITE_ERROR" &&
      (e as { errcode?: number }).errcode === 1,
  );
  assert.throws(
    () => migrateAddColumn("ALTER TABLE table_absente ADD COLUMN mode TEXT", "mode"),
    (e: unknown) => e instanceof Error && e.message === "no such table: table_absente",
  );
  // Un doublon sur une AUTRE colonne que celle attendue n'est pas « déjà là ».
  assert.throws(
    () => migrateAddColumn("ALTER TABLE engine_runs ADD COLUMN goal TEXT", "mode"),
    (e: unknown) => e instanceof Error && e.message === "duplicate column name: goal",
  );
});

test("démarrage réel deux fois sur la même base → idempotent (exit 0, une seule colonne mode)", () => {
  const dbPath = join(SCRATCH, "twice.sqlite");
  const first = bootDb(dbPath);
  assert.equal(first.status, 0, first.stderr);
  const second = bootDb(dbPath);
  assert.equal(second.status, 0, second.stderr);
  const probe = new DatabaseSync(dbPath);
  try {
    assert.equal(modeColumnCount(probe), 1);
  } finally {
    probe.close();
  }
});

test("démarrage réel sous verrou d'écriture → interrompu DANS la migration mode, erreur d'origine intacte", () => {
  const dbPath = join(SCRATCH, "locked.sqlite");
  assert.equal(bootDb(dbPath).status, 0, "base initialisée");
  const holder = new DatabaseSync(dbPath);
  try {
    holder.exec("ALTER TABLE engine_runs DROP COLUMN mode");
    holder.exec("BEGIN IMMEDIATE"); // verrou d'écriture tenu pendant tout le démarrage enfant
    const boot = bootDb(dbPath);
    assert.notEqual(boot.status, 0, "le démarrage doit s'interrompre");
    assert.match(boot.stderr, /database is locked/, "erreur SQLite d'origine, non remplacée");
    assert.match(boot.stderr, /migrateAddColumn/, "l'interruption vient de la migration mode elle-même");
    assert.doesNotMatch(boot.stderr, /applyContinuityMigrations/, "pas d'échec plus tardif : la migration mode a coupé avant");
    holder.exec("ROLLBACK");
    assert.equal(modeColumnCount(holder), 0, "aucune colonne ajoutée pendant l'échec");
  } finally {
    holder.close();
  }
});
