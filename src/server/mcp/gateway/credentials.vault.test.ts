// D10 : la clé maître qui chiffre les secrets ne reste plus dans la base qui contient les secrets chiffrés.
import "../../test_helpers/force_test_db.ts";
import { strict as assert } from "node:assert";
import fs, { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "boby-vault-"));
process.env.BOBY_DB_PATH = join(dir, "test.sqlite");
process.env.BOBY_DATA_ROOT = dir;
process.env.BOBY_LOG_DIR = join(dir, "logs");
process.env.BOBY_KEYCHAIN_FILE = join(dir, "coffre.json");
delete process.env.BOBY_GATEWAY_KEY;
process.env.NODE_ENV = "test";

const cred = await import("./credentials.ts");
const { db } = await import("../../db.ts");
const { getSecret, setSecret, deleteSecret } = await import("../../keychain.ts");

const ACCOUNT = "gateway-master-key";
const OLD_KEY = "ab".repeat(32);
const rowKey = (): string | undefined =>
  (db.prepare("SELECT value FROM settings WHERE key = 'gateway.master_key'").get() as { value?: string } | undefined)?.value;

/** Chiffre avec une clé donnée, comme l'ancienne version (clé en base) le faisait. */
function encryptWith(hex: string, text: string) {
  const prev = process.env.BOBY_GATEWAY_KEY;
  process.env.BOBY_GATEWAY_KEY = hex;
  cred._resetKeyCacheForTest();
  const enc = cred.encryptValue(text);
  if (prev === undefined) delete process.env.BOBY_GATEWAY_KEY; else process.env.BOBY_GATEWAY_KEY = prev;
  cred._resetKeyCacheForTest();
  return enc;
}

beforeEach(() => {
  process.env.BOBY_KEYCHAIN_FILE = join(dir, "coffre.json");
  deleteSecret(ACCOUNT);
  db.prepare("DELETE FROM settings WHERE key = 'gateway.master_key'").run();
  cred._resetKeyCacheForTest();
});

test("clé neuve : rangée dans le coffre, jamais dans la base", () => {
  const enc = cred.encryptValue("jeton-1");
  assert.match(getSecret(ACCOUNT) ?? "", /^[0-9a-f]{64}$/);
  assert.equal(rowKey(), undefined);
  cred._resetKeyCacheForTest();
  assert.equal(cred.decryptValue(enc), "jeton-1", "même clé relue depuis le coffre");
});

test("migration : la clé trouvée en base passe dans le coffre, est retirée de la base, et les secrets restent lisibles", () => {
  const enc = encryptWith(OLD_KEY, "secret-deja-chiffre");
  db.prepare("INSERT INTO settings (key, value) VALUES ('gateway.master_key', ?)").run(OLD_KEY);
  assert.equal(cred.decryptValue(enc), "secret-deja-chiffre");
  assert.equal(getSecret(ACCOUNT), OLD_KEY);
  assert.equal(rowKey(), undefined, "plus de clé à côté des secrets");
  cred._resetKeyCacheForTest();
  assert.equal(cred.decryptValue(enc), "secret-deja-chiffre", "relue depuis le coffre au redémarrage");
});

test("coffre indisponible : rien n'est perdu, la clé reste en base", () => {
  const enc = encryptWith(OLD_KEY, "garde-moi");
  db.prepare("INSERT INTO settings (key, value) VALUES ('gateway.master_key', ?)").run(OLD_KEY);
  const notADir = join(dir, "fichier");
  writeFileSync(notADir, "x");
  process.env.BOBY_KEYCHAIN_FILE = join(notADir, "coffre.json"); // écriture impossible
  assert.equal(cred.decryptValue(enc), "garde-moi");
  assert.equal(rowKey(), OLD_KEY);
});

test("migration différée : diagnostic expurgé, ancienne copie préservée, nouvelle tentative sans redémarrage", () => {
  const marker = "FICTIF-EXERCICE-CARNET";
  const en = encryptWith(OLD_KEY, "fiche de test");
  db.prepare("INSERT INTO settings (key, value) VALUES ('gateway.master_key', ?)").run(OLD_KEY);
  const logs: string[] = [];
  const previous = console.log;
  console.log = (...parts) => { logs.push(parts.join(" ")); };
  try {
    const file = process.env.BOBY_KEYCHAIN_FILE!;
    writeFileSync(file, marker);
    assert.equal(cred.decryptValue(en), "fiche de test");
    assert.equal(readFileSync(file, "utf8"), marker);
    assert.equal(rowKey(), OLD_KEY);
    writeFileSync(file, "{}");
    assert.equal(cred.decryptValue(en), "fiche de test");
    assert.equal(rowKey(), undefined);
    assert.equal(getSecret(ACCOUNT), OLD_KEY);
    const events = logs.map(line => JSON.parse(line)).filter(e => e.event === "gateway.master_key.storage");
    assert.deepEqual(events.map(e => [e.state, e.code]), [["migration_pending", "vault_read_failed"], ["migrated", "vault_verified"]]);
    assert.ok(!logs.join("").includes(marker));
    assert.ok(!logs.join("").includes(OLD_KEY));
  } finally { console.log = previous; }
});

test("coffre neuf indisponible en écriture : aucune copie SQLite puis reprise au déverrouillage", (t) => {
  const marker = "FICTIF-ESSAI-ECRITURE";
  const file = join(mkdtempSync(join(dir, "lecture-seule-")), "coffre.json");
  process.env.BOBY_KEYCHAIN_FILE = file;
  const write = t.mock.method(fs, "writeFileSync", () => { throw new Error(marker); });
  syncBuiltinESMExports();
  try {
    assert.throws(() => cred.encryptValue("fiche fictive"), {
      message: "coffre de secrets indisponible, clé maître non créée (vault_write_failed)",
    });
    assert.equal(rowKey(), undefined);
  } finally { write.mock.restore(); syncBuiltinESMExports(); }
  const encrypted = cred.encryptValue("fiche fictive");
  cred._resetKeyCacheForTest();
  assert.equal(cred.decryptValue(encrypted), "fiche fictive");
});

test("copie relue mais base temporairement en lecture seule : nettoyage au prochain accès", () => {
  const encrypted = encryptWith(OLD_KEY, "fiche fictive");
  db.prepare("INSERT INTO settings (key, value) VALUES ('gateway.master_key', ?)").run(OLD_KEY);
  setSecret(ACCOUNT, OLD_KEY);
  db.exec("PRAGMA query_only=ON");
  try {
    assert.equal(cred.decryptValue(encrypted), "fiche fictive");
    assert.equal(rowKey(), OLD_KEY);
  } finally { db.exec("PRAGMA query_only=OFF"); }
  assert.equal(cred.decryptValue(encrypted), "fiche fictive");
  assert.equal(rowKey(), undefined);
});

test("le coffre porte la clé d'une autre base : la clé de cette base n'est ni écrasée ni perdue", () => {
  const enc = encryptWith(OLD_KEY, "propre-a-cette-base");
  db.prepare("INSERT INTO settings (key, value) VALUES ('gateway.master_key', ?)").run(OLD_KEY);
  setSecret(ACCOUNT, "cd".repeat(32)); // clé d'une autre base, posée dans le coffre partagé du Mac
  assert.equal(cred.decryptValue(enc), "propre-a-cette-base");
  assert.equal(getSecret(ACCOUNT), "cd".repeat(32));
  assert.equal(rowKey(), OLD_KEY);
});

test("coffre illisible et pas de clé en base : aucune clé neuve, le coffre n'est pas écrasé", () => {
  cred.encryptValue("premier"); // clé rangée dans le coffre
  setSecret("autre-secret", "valeur");
  const file = process.env.BOBY_KEYCHAIN_FILE!;
  writeFileSync(file, '{"tronq'); // écriture interrompue
  cred._resetKeyCacheForTest();
  assert.throws(() => cred.encryptValue("deuxieme"), /coffre de secrets illisible/);
  assert.equal(readFileSync(file, "utf8"), '{"tronq', "fichier du coffre intact");
  assert.equal(rowKey(), undefined);
});
