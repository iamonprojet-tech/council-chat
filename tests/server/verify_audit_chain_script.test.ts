// scripts/verify_audit_chain.ts doit vérifier la chaîne d'audit telle que le
// serveur l'écrit : segment SHA-256 puis segment HMAC-SHA256 (sous-clé HKDF).
// On construit une vraie chaîne (insertAuditEvent + activateHmacChain), on en
// fait des copies, on altère chaque copie, puis on lance le script en
// sous-processus sur la copie : chaîne valide → exit 0 ; événement modifié,
// supprimé ou inséré → exit 1.

import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-verify-script-"));
process.env.BOBY_DB_PATH = join(TMP, "source.sqlite");

const { db, insertAuditEvent, activateHmacChain } = await import("../../src/server/db.ts");
const { setAuditKeyResolver } = await import("../../src/server/audit_key.ts");

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = join(ROOT, "scripts/verify_audit_chain.ts");
const MASTER_HEX = "ab".repeat(32);

setAuditKeyResolver(() => Buffer.from(MASTER_HEX, "hex"));
insertAuditEvent("sha.one", "system", { a: 1 });
insertAuditEvent("sha.two", "system", { b: 2 });
assert.equal(activateHmacChain("test").ok, true);
insertAuditEvent("hmac.one", "system", { c: 3 });
insertAuditEvent("hmac.two", "system", { d: 4 });
insertAuditEvent("hmac.three", "system", { e: 5 });

let copies = 0;
/** Copie de la chaîne source, altérée par `tamper` (triggers append-only retirés). */
function copyChain(tamper?: (copy: DatabaseSync) => void): string {
  const path = join(TMP, `copy-${++copies}.sqlite`);
  db.exec(`VACUUM INTO '${path}'`);
  if (tamper) {
    const copy = new DatabaseSync(path);
    copy.exec("DROP TRIGGER IF EXISTS audit_events_no_update; DROP TRIGGER IF EXISTS audit_events_no_delete;");
    tamper(copy);
    copy.close();
  }
  return path;
}

function runScript(dbPath: string, withKey = true) {
  const env: NodeJS.ProcessEnv = { ...process.env, BOBY_DB_PATH: dbPath, BOBY_DATA_ROOT: join(TMP, "data"),
    BOBY_KEYCHAIN_FILE: join(TMP, "coffre-vide.json") }; // coffre propre : une clé laissée par une autre suite fausserait « sans clé »
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_ENV;
  if (withKey) env.BOBY_GATEWAY_KEY = MASTER_HEX;
  else delete env.BOBY_GATEWAY_KEY;
  const r = spawnSync(process.execPath, [SCRIPT], { env, encoding: "utf8" });
  return { status: r.status, out: r.stdout + r.stderr };
}

function hmacRowid(offset: number): number {
  const from = (db.prepare("SELECT value FROM settings WHERE key='audit.chain.hmac_from_rowid'").get() as { value: string }).value;
  return Number(from) + offset;
}

describe("scripts/verify_audit_chain.ts", () => {
  it("chaîne valide SHA-256 + HMAC → exit 0", () => {
    const r = runScript(copyChain());
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /OK/);
  });

  it("événement HMAC modifié → rupture, exit 1", () => {
    const r = runScript(copyChain((c) => {
      c.prepare("UPDATE audit_events SET payload_json = ? WHERE rowid = ?").run('{"c":999}', hmacRowid(1));
    }));
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /mismatch/);
  });

  it("événement supprimé → rupture, exit 1", () => {
    const r = runScript(copyChain((c) => {
      c.prepare("DELETE FROM audit_events WHERE rowid = ?").run(hmacRowid(1));
    }));
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /mismatch/);
  });

  it("événement inséré sans la clé (hash SHA-256 bien chaîné) → rupture, exit 1", () => {
    const r = runScript(copyChain((c) => {
      const tip = c.prepare("SELECT id, event_hash FROM audit_events ORDER BY rowid DESC LIMIT 1").get() as { id: string; event_hash: string };
      const e = { id: "forged-0001", ts: new Date().toISOString(), kind: "forged", actor: "attacker", payload_json: "{}" };
      const hash = createHash("sha256").update(tip.event_hash + e.id + e.ts + e.kind + e.actor + e.payload_json).digest("hex");
      c.prepare(
        "INSERT INTO audit_events (id, ts, kind, actor, payload_json, prev_event_id, prev_event_hash, event_hash) VALUES (?,?,?,?,?,?,?,?)",
      ).run(e.id, e.ts, e.kind, e.actor, e.payload_json, tip.id, tip.event_hash, hash);
    }));
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /mismatch/);
  });

  for (const stored of [undefined, "", "pas-une-cle"]) {
    it(`segment HMAC sans clé valide (clé en base : ${JSON.stringify(stored)}) → rupture, base non modifiée`, () => {
      const path = copyChain(stored === undefined ? undefined : (c) => {
        c.prepare("INSERT INTO settings (key, value) VALUES ('gateway.master_key', ?)").run(stored);
      });
      const r = runScript(path, false);
      assert.equal(r.status, 1, r.out);
      assert.match(r.out, /clé audit indisponible/);
      const copy = new DatabaseSync(path);
      const row = copy.prepare("SELECT value FROM settings WHERE key = 'gateway.master_key'").get() as { value: string } | undefined;
      copy.close();
      assert.equal(row?.value, stored, "le script ne doit ni créer ni remplacer de clé");
    });
  }
});
