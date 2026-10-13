// Compatibilité de l'ancien code avec le rollback de cette release.
//
// LA STRATÉGIE DE ROLLBACK EST UNE RESTAURATION DE DONNÉES
// --------------------------------------------------------
// Ce dépôt ne fournit aucune commande de bascule : le runbook opérateur externe
// sauvegarde la base AVANT la bascule, et un retour arrière consiste à remettre
// cette sauvegarde en place. Deux propriétés doivent donc tenir, et sont
// vérifiées ici plutôt qu'affirmées dans un document :
//
//   1. **restauration** — remettre la sauvegarde pré-bascule rend une base
//      identique à celle d'avant, y compris la disparition des tables ajoutées ;
//   2. **cohabitation** — si l'opérateur remet seulement l'ANCIEN CODE sans
//      restaurer les données, les tables ajoutées par ce candidat doivent être
//      inertes : aucune clé étrangère, aucun trigger, aucune référence depuis
//      l'ancien schéma. Sinon `foreign_key_check` casserait au premier boot de
//      l'ancienne version, et le rollback serait piégé.
//
// Les tables concernées sont celles que ce candidat ajoute :
// `job_advance_state`, `job_quarantine_acks` et `approval_applications`.

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-rollback-compat-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");

const { db } = await import("../db.ts");
// L'import charge les DDL : c'est lui qui crée les tables du candidat.
const { getApplication, recordApplicationIntent } = await import("./approval_application.ts");
const { bumpAdvanceFailure, ackQuarantine } = await import("./quarantine.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

/** Tables ajoutées par ce candidat, et qui doivent survivre à un retour arrière. */
const CANDIDATE_TABLES = [
  "job_advance_state",
  "job_quarantine_acks",
  "approval_applications",
] as const;

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

describe("cohabitation avec l'ancien code", () => {
  it("les tables ajoutées existent et sont peuplables", () => {
    const present = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?, ?, ?)",
    ).all(...CANDIDATE_TABLES) as Array<{ name: string }>;
    assert.equal(present.length, CANDIDATE_TABLES.length, "une table du candidat manque");

    bumpAdvanceFailure({
      jobId: "job-compat",
      phase: "AWAITING_DEPLOY_APPROVAL",
      nextAtMs: 0,
      lastError: "compat",
      nowIso: "2026-08-20T12:00:00Z",
    });
    ackQuarantine({
      jobId: "job-compat",
      reason: "deploy_receipt_v2_absent",
      ackedBy: "release:compat",
      expiresAt: "2026-09-30T23:59:59Z",
      note: "",
      nowIso: "2026-08-20T12:00:00Z",
    });
    recordApplicationIntent({
      approvalId: "approval-compat",
      decision: "approve",
      jobId: "job-compat",
      target: "FROZEN",
      receiptKey: "0".repeat(64),
    });
    assert.equal(getApplication("approval-compat")?.state, "intended");
  });

  it("aucune n'a de clé étrangère : l'ancien code ne peut pas s'y casser", () => {
    for (const table of CANDIDATE_TABLES) {
      const keys = db.prepare(`PRAGMA foreign_key_list("${table}")`).all();
      assert.equal(keys.length, 0, `${table} porte une clé étrangère`);
    }
  });

  it("aucune n'est référencée par une AUTRE table, ni par un trigger", () => {
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    ).all() as Array<{ name: string }>;
    for (const table of tables) {
      const keys = db.prepare(`PRAGMA foreign_key_list("${table.name}")`).all() as Array<
        { table: string }
      >;
      for (const key of keys) {
        assert.ok(
          !(CANDIDATE_TABLES as readonly string[]).includes(key.table),
          `${table.name} référence ${key.table} : l'ancien code ne pourrait plus la supprimer`,
        );
      }
    }
    const triggers = db.prepare(
      "SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger'",
    ).all() as Array<{ name: string; tbl_name: string }>;
    for (const trigger of triggers) {
      assert.ok(
        !(CANDIDATE_TABLES as readonly string[]).includes(trigger.tbl_name),
        `trigger ${trigger.name} attaché à ${trigger.tbl_name}`,
      );
    }
  });

  it("la base reste intègre avec les tables du candidat en place", () => {
    const integrity = db.prepare("PRAGMA integrity_check").all() as Array<
      { integrity_check: string }
    >;
    assert.deepEqual(integrity.map(function toValue(row) { return row.integrity_check; }), ["ok"]);
    assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
  });
});

describe("rollback par restauration des données pré-bascule", () => {
  it("remettre la sauvegarde rend EXACTEMENT la base d'avant", () => {
    const live = join(TMP_DIR, "cutover.sqlite");
    const backup = join(TMP_DIR, "cutover.sqlite.pre");

    // 1. État « ancien code » : les tables du candidat n'existent pas.
    const before = new DatabaseSync(live);
    before.exec("PRAGMA journal_mode = DELETE");
    before.exec("CREATE TABLE jobs (id TEXT PRIMARY KEY, current_state TEXT NOT NULL)");
    before.prepare("INSERT INTO jobs VALUES (?, ?)").run("job-1", "PENDING");
    before.close();

    // 2. Sauvegarde prise par le runbook AVANT la bascule.
    copyFileSync(live, backup);
    const backupDigest = sha256(backup);

    // 3. Bascule : le candidat crée ses tables et écrit dedans.
    const after_ = new DatabaseSync(live);
    after_.exec(`
      CREATE TABLE approval_applications (approval_id TEXT PRIMARY KEY, state TEXT NOT NULL);
      CREATE TABLE job_advance_state (job_id TEXT NOT NULL, phase TEXT NOT NULL);
      CREATE TABLE job_quarantine_acks (job_id TEXT PRIMARY KEY);
    `);
    after_.prepare("INSERT INTO approval_applications VALUES (?, ?)").run("a-1", "applied");
    after_.prepare("UPDATE jobs SET current_state = ? WHERE id = ?").run("ROUTED", "job-1");
    after_.close();
    assert.notEqual(sha256(live), backupDigest, "la bascule n'a rien changé, test sans objet");

    // 4. Rollback : restauration de la sauvegarde.
    copyFileSync(backup, live);
    assert.equal(sha256(live), backupDigest, "la restauration n'est pas fidèle");

    const restored = new DatabaseSync(live);
    const survivors = restored.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?, ?, ?)",
    ).all(...CANDIDATE_TABLES) as Array<{ name: string }>;
    assert.deepEqual(survivors, [], "une table du candidat a survécu à la restauration");
    const job = restored.prepare("SELECT current_state FROM jobs WHERE id = ?").get("job-1") as
      | { current_state: string }
      | undefined;
    assert.equal(job?.current_state, "PENDING", "l'état pré-bascule n'est pas revenu");
    restored.close();
  });

  it("ne PAS restaurer les données laisse une base que l'ancien code accepte", () => {
    // L'autre issue possible : l'opérateur remet l'ancien arbre sans toucher aux
    // données. L'ancien schéma ignore les tables du candidat ; elles doivent donc
    // être inertes, pas seulement présentes.
    const live = join(TMP_DIR, "legacy-code.sqlite");
    const database = new DatabaseSync(live);
    database.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE jobs (id TEXT PRIMARY KEY, current_state TEXT NOT NULL);
      CREATE TABLE approval_applications (approval_id TEXT PRIMARY KEY, state TEXT NOT NULL);
      CREATE TABLE job_advance_state (job_id TEXT NOT NULL, phase TEXT NOT NULL);
      CREATE TABLE job_quarantine_acks (job_id TEXT PRIMARY KEY);
    `);
    database.prepare("INSERT INTO jobs VALUES (?, ?)").run("job-2", "PENDING");
    database.prepare("INSERT INTO approval_applications VALUES (?, ?)").run("a-2", "applied");

    // Ce que fait un ancien code : lire et écrire `jobs`, ignorer le reste.
    database.prepare("UPDATE jobs SET current_state = ? WHERE id = ?").run("CANCELLED", "job-2");
    assert.equal(database.prepare("PRAGMA foreign_key_check").all().length, 0);
    const integrity = database.prepare("PRAGMA integrity_check").all() as Array<
      { integrity_check: string }
    >;
    assert.deepEqual(integrity.map(function toValue(row) { return row.integrity_check; }), ["ok"]);
    // La ligne du candidat est toujours là, et n'a gêné personne.
    const orphan = database.prepare(
      "SELECT state FROM approval_applications WHERE approval_id = ?",
    ).get("a-2") as { state: string } | undefined;
    assert.equal(orphan?.state, "applied");
    database.close();
  });
});
