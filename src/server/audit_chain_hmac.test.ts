// Item 3 (audit Codex 6-juin) — chaîne d'audit HMAC-keyed.
// Prouve : (1) inerte avant activation (SHA-256, comportement historique) ;
// (2) activation transactionnelle (sentinelle + hmac_from + verify ok) ;
// (3) nouveaux events signés HMAC (≠ SHA-256) avec sous-clé DÉRIVÉE (≠ master) ;
// (4) vérif dual-algo (segment SHA-256 + segment HMAC) ; (5) altération d'un
// payload du segment HMAC détectée ; (6) FAIL-CLOSED si clé absente après
// activation (verif KO + insert throw) ; (7) activation idempotente / refusée
// sans clé.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, createHmac, hkdfSync } from "node:crypto";
import { describe, it } from "node:test";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-hmacchain-")), "test.sqlite");

const { db, insertAuditEvent, verifyAuditChain, activateHmacChain, getSetting } = await import("./db.ts");
const { setAuditKeyResolver, getAuditKey, hmacEventHash, resetAuditKeyForTest } = await import("./audit_key.ts");

const TEST_MASTER = Buffer.alloc(32, 0xab); // master de test fixe (32 bytes)
const sha256 = (m: string) => createHash("sha256").update(m).digest("hex");
function msgOf(id: string): string {
  const r = db
    .prepare("SELECT id, ts, kind, actor, payload_json, prev_event_hash FROM audit_events WHERE id = ?")
    .get(id) as { id: string; ts: string; kind: string; actor: string; payload_json: string; prev_event_hash: string | null };
  return (r.prev_event_hash ?? "") + r.id + r.ts + r.kind + r.actor + r.payload_json;
}
function tamperBypassingTrigger(fn: () => void): void {
  db.exec("DROP TRIGGER IF EXISTS audit_events_no_update");
  try { fn(); } finally {
    db.exec("CREATE TRIGGER IF NOT EXISTS audit_events_no_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit_events est append-only'); END");
  }
}

describe("audit chain HMAC-keyed (item 3)", () => {
  it("AVANT activation : SHA-256, hmac_from absent, chaîne saine", () => {
    setAuditKeyResolver(() => TEST_MASTER);
    const e = insertAuditEvent("pre.one", "system", { a: 1 });
    insertAuditEvent("pre.two", "system", { b: 2 });
    assert.equal(getSetting("audit.chain.hmac_active"), null);
    // event pré-activation = SHA-256 pur
    const eh = (db.prepare("SELECT event_hash FROM audit_events WHERE id=?").get(e.id) as { event_hash: string }).event_hash;
    assert.equal(eh, sha256(msgOf(e.id)));
    assert.equal(verifyAuditChain().ok, true);
  });

  it("activation REFUSÉE sans clé (fail-closed)", () => {
    resetAuditKeyForTest();
    const r = activateHmacChain("test");
    assert.equal(r.ok, false);
    assert.match(r.error ?? "", /clé audit indisponible/);
    assert.equal(getSetting("audit.chain.hmac_active"), null, "ne doit RIEN poser si refusée");
    setAuditKeyResolver(() => TEST_MASTER); // restaure
  });

  it("activation transactionnelle : sentinelle + hmac_from + verify ok", () => {
    const before = (db.prepare("SELECT MAX(rowid) m FROM audit_events").get() as { m: number }).m;
    const r = activateHmacChain("bibi");
    assert.equal(r.ok, true, `activation doit réussir: ${r.error ?? ""}`);
    assert.equal(r.hmacFromRowid, before + 1);
    assert.equal(getSetting("audit.chain.hmac_active"), "1");
    assert.equal(getSetting("audit.chain.hmac_from_rowid"), String(before + 1));
    // sentinelle = 1er event HMAC, à rowid hmacFrom
    const sent = db.prepare("SELECT rowid, kind FROM audit_events WHERE id=?").get(r.sentinelId) as { rowid: number; kind: string };
    assert.equal(sent.rowid, r.hmacFromRowid);
    assert.equal(sent.kind, "audit.chain.hmac_started");
    assert.equal(r.verify?.ok, true);
  });

  it("activation idempotente : déjà actif → succès (renvoie l'état existant)", () => {
    const from = Number(getSetting("audit.chain.hmac_from_rowid"));
    const r = activateHmacChain("bibi");
    assert.equal(r.ok, true, "relance après succès = succès idempotent");
    assert.equal(r.alreadyActive, true);
    assert.equal(r.hmacFromRowid, from, "renvoie le hmac_from existant");
    assert.equal(r.verify?.ok, true);
  });

  it("APRÈS activation : nouvel event signé HMAC (sous-clé dérivée), PAS SHA-256", () => {
    const e = insertAuditEvent("post.one", "system", { z: 9 });
    const stored = (db.prepare("SELECT event_hash FROM audit_events WHERE id=?").get(e.id) as { event_hash: string }).event_hash;
    const m = msgOf(e.id);
    assert.equal(stored, hmacEventHash(m), "doit être HMAC(sous-clé, message)");
    assert.notEqual(stored, sha256(m), "ne doit PAS être SHA-256 pur");
    // sous-clé = HKDF(master, label) ≠ HMAC avec master brut (isolation de rôle)
    const sub = Buffer.from(hkdfSync("sha256", TEST_MASTER, Buffer.alloc(0), "boby.audit-chain.v1", 32));
    assert.equal(stored, createHmac("sha256", sub).update(m).digest("hex"));
    assert.notEqual(stored, createHmac("sha256", TEST_MASTER).update(m).digest("hex"), "ne doit PAS utiliser la master brute");
  });

  it("vérif dual-algo : segment SHA-256 + segment HMAC tous OK ensemble", () => {
    const r = verifyAuditChain();
    assert.equal(r.ok, true, "la chaîne mixte SHA256→HMAC doit vérifier");
    assert.equal(r.breaks, 0);
  });

  it("altération d'un payload du segment HMAC → rupture détectée", () => {
    const e = insertAuditEvent("post.victim", "system", { v: "orig" });
    tamperBypassingTrigger(() => {
      db.prepare("UPDATE audit_events SET payload_json=? WHERE id=?").run(JSON.stringify({ v: "FALSIFIE" }), e.id);
    });
    const r = verifyAuditChain();
    assert.equal(r.ok, false);
    assert.ok(r.breaks >= 1);
    // restaure le payload pour ne pas polluer les tests suivants
    tamperBypassingTrigger(() => {
      db.prepare("UPDATE audit_events SET payload_json=? WHERE id=?").run(JSON.stringify({ v: "orig" }), e.id);
    });
    assert.equal(verifyAuditChain().ok, true, "chaîne ré-assainie après restauration");
  });

  it("FAIL-CLOSED : clé absente après activation → verif KO + insert throw", () => {
    resetAuditKeyForTest();
    const r = verifyAuditChain();
    assert.equal(r.ok, false, "sans clé, le segment HMAC ne peut PAS être vérifié → KO");
    assert.match(r.firstBreak?.reason ?? "", /clé audit indisponible/);
    assert.throws(() => insertAuditEvent("post.fail", "system", { x: 1 }), /fail-closed|indisponible/);
    setAuditKeyResolver(() => TEST_MASTER); // restaure pour la suite
    assert.equal(verifyAuditChain().ok, true, "clé restaurée → vérif de nouveau OK");
  });
});
