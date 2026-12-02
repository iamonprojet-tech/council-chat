// Régression : scripts/backup.sh n'était exécutable que sur macOS.
//
// La passphrase était lue via `security` (Keychain macOS). Sur le VPS Linux ce
// binaire n'existe pas : `security add-generic-password` sortait en 127 sous
// `set -e`, AVANT toute écriture. Résultat, aucune sauvegarde n'a jamais été
// produite en production, alors que docs/OPS.md décrivait la procédure comme
// acquise. Personne ne s'en est aperçu parce que le script ne pouvait être
// exercé que contre la base de PROD — donc jamais testé.
//
// Ce test exerce la chaîne complète sur une arborescence jetable
// (BOBY_BACKUP_ROOT) : sauvegarde → HMAC → déchiffrement → intégrité SQLite →
// données identiques. Il échoue si le script redevient non exécutable ici.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..");
const SCRIPT = join(REPO, "scripts", "backup.sh");
// Tirée au hasard à chaque run : rien à coder en dur, et deux exécutions
// concurrentes ne partagent pas de secret.
const PASSPHRASE = randomBytes(24).toString("base64");

test("scripts/backup.sh produit une sauvegarde restaurable sur cette plateforme", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-backup-test-"));
  try {
    mkdirSync(join(root, "data"), { recursive: true });
    const db = join(root, "data", "council.sqlite");
    execFileSync("sqlite3", [db, "CREATE TABLE t(x); INSERT INTO t VALUES('temoin-boby');"]);

    execFileSync("bash", [SCRIPT], {
      env: {
        ...process.env,
        BOBY_BACKUP_ROOT: root,
        BACKUP_PASSPHRASE: PASSPHRASE,
        // Pas d'off-site en test : le script doit rester en succès local.
        BACKUP_REQUIRE_OFFSITE: "0",
      },
      stdio: "pipe",
    });

    const backups = join(root, "data", "backups");
    const enc = readdirSync(backups).filter((f) => f.endsWith(".sqlite.enc"));
    assert.equal(enc.length, 1, "une archive chiffrée doit avoir été produite");

    // 1. Le HMAC sidecar authentifie l'archive (détection d'altération).
    const encPath = join(backups, enc[0]);
    const expected = readFileSync(`${encPath}.hmac`, "utf8").trim();
    const got = createHmac("sha256", PASSPHRASE).update(readFileSync(encPath)).digest("base64");
    assert.equal(got, expected, "le HMAC sidecar doit correspondre à l'archive");

    // 2. L'archive se déchiffre et la base restaurée est saine et complète.
    const restored = join(root, "restored.sqlite");
    execFileSync("openssl", [
      "enc", "-d", "-aes-256-cbc", "-pbkdf2", "-iter", "200000",
      "-in", encPath, "-out", restored, "-pass", "env:PASS",
    ], { env: { ...process.env, PASS: PASSPHRASE } });

    const integrity = execFileSync("sqlite3", [restored, "PRAGMA integrity_check;"], {
      encoding: "utf8",
    }).trim();
    assert.equal(integrity, "ok", "la base restaurée doit passer integrity_check");

    const row = execFileSync("sqlite3", [restored, "SELECT x FROM t;"], {
      encoding: "utf8",
    }).trim();
    assert.equal(row, "temoin-boby", "les données doivent survivre à l'aller-retour");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("backup.sh refuse de générer une passphrase neuve si des archives existent", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-backup-guard-"));
  try {
    mkdirSync(join(root, "data", "backups"), { recursive: true });
    const db = join(root, "data", "council.sqlite");
    execFileSync("sqlite3", [db, "CREATE TABLE t(x);"]);
    // Archive antérieure, chiffrée avec une passphrase désormais introuvable.
    execFileSync("bash", ["-c", `: > "${join(root, "data", "backups", "20260101-000000.sqlite.enc")}"`]);

    assert.throws(
      () => execFileSync("bash", [SCRIPT], {
        env: {
          ...process.env,
          BOBY_BACKUP_ROOT: root,
          BACKUP_PASSPHRASE: "",
          BACKUP_PASSPHRASE_FILE: join(root, "passphrase-absente"),
          PATH: "/usr/bin:/bin", // pas de `security` : on simule le VPS Linux
        },
        stdio: "pipe",
      }),
      "générer une passphrase neuve rendrait les archives existantes indéchiffrables",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("un ancien verrou de répertoire abandonné ne bloque pas la sauvegarde", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-backup-ancien-verrou-"));
  try {
    const dest = join(root, "data", "backups");
    mkdirSync(join(dest, ".backup.lock"), { recursive: true });
    execFileSync("sqlite3", [join(root, "data", "council.sqlite"), "CREATE TABLE t(x)"]);
    execFileSync("bash", [SCRIPT], {
      env: { ...process.env, BOBY_BACKUP_ROOT: root, BACKUP_PASSPHRASE: PASSPHRASE, BACKUP_REQUIRE_OFFSITE: "0" },
      stdio: "pipe",
    });
    const files = readdirSync(dest).filter(f => f.endsWith(".sqlite.enc"));
    assert.equal(files.length, 1);
    assert.ok(readFileSync(join(dest, files[0]+".hmac")).length);
  } finally { rmSync(root, {recursive: true, force: true}); }
});

test("une sauvegarde concurrente est signalée et le verrou se libère après la fin du détenteur", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-backup-concurrence-"));
  try {
    const dest = join(root, "data", "backups");
    mkdirSync(dest, {recursive: true});
    execFileSync("sqlite3", [join(root, "data", "council.sqlite"), "CREATE TABLE t(x)"]);
    const env = {...process.env, BOBY_BACKUP_ROOT: root, BACKUP_PASSPHRASE: PASSPHRASE, BACKUP_REQUIRE_OFFSITE: "0"};
    const run = spawnSync("python3", ["-c", [
      "import fcntl, os, subprocess, sys",
      "fd = os.open(sys.argv[1], os.O_RDONLY)",
      "fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)",
      "sys.exit(subprocess.run(['bash', sys.argv[2]]).returncode)",
    ].join("\n"), dest, SCRIPT], {env, encoding:"utf8"});
    assert.equal(run.status, 75, run.stderr);
    assert.equal(readdirSync(dest).filter(f=>f.endsWith(".sqlite.enc")).length, 0);
    execFileSync("bash", [SCRIPT], {env, stdio: "pipe"});
    assert.equal(readdirSync(dest).filter(f=>f.endsWith(".sqlite.enc")).length, 1);
  } finally { rmSync(root, {recursive: true, force: true}); }
});

test("l’absence de la base demandée fait échouer la sauvegarde", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-backup-absente-"));
  try {
    const run = spawnSync("bash", [SCRIPT], {env:{...process.env, BOBY_BACKUP_ROOT:root}, encoding:"utf8"});
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /introuvable/);
  } finally { rmSync(root, {recursive: true, force: true}); }
});
