// 6.A.5 — La chaîne d'audit (audit_events) DOIT détecter une altération.
// On prouve : (1) chaîne saine → ok ; (2) édition directe d'une ligne (= un
// attaquant qui touche la DB sans recalculer la suite) → rupture détectée.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-auditchain-")), "test.sqlite");

const { db, insertAuditEvent, verifyAuditChain } = await import("./db.ts");

describe("verifyAuditChain (6.A.5)", () => {
  it("chaîne saine → ok, zéro rupture", () => {
    insertAuditEvent("test.one", "system", { a: 1 });
    insertAuditEvent("test.two", "system", { b: 2 });
    insertAuditEvent("test.three", "system", { c: 3 });
    const r = verifyAuditChain();
    assert.equal(r.ok, true, "chaîne fraîchement écrite doit être saine");
    assert.equal(r.breaks, 0);
    assert.ok(r.hashedOk >= 3);
    assert.equal(r.firstBreak, null);
  });

  // Helper : simule un attaquant FILE-LEVEL (au-delà du trigger append-only
  // SQLite qui bloque déjà les UPDATE via l'API). On drop le trigger, on
  // tamper, on le remet : la défense restante = le hash chain.
  function tamperBypassingTrigger(fn: () => void): void {
    db.exec("DROP TRIGGER IF EXISTS audit_events_no_update");
    try {
      fn();
    } finally {
      db.exec(
        "CREATE TRIGGER IF NOT EXISTS audit_events_no_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit_events est append-only'); END",
      );
    }
  }

  it("le trigger SQLite bloque déjà tout UPDATE via l'API (défense #1)", () => {
    insertAuditEvent("test.victim", "system", { v: "orig" });
    const id = (db.prepare("SELECT id FROM audit_events WHERE kind='test.victim' ORDER BY rowid DESC LIMIT 1").get() as { id: string }).id;
    assert.throws(
      () => db.prepare("UPDATE audit_events SET actor='x' WHERE id=?").run(id),
      /append-only/,
    );
  });

  it("édition file-level du payload (trigger contourné) → hash chain détecte (défense #2)", () => {
    insertAuditEvent("test.payload", "system", { v: "orig" });
    const id = (db.prepare("SELECT id FROM audit_events WHERE kind='test.payload' ORDER BY rowid DESC LIMIT 1").get() as { id: string }).id;
    tamperBypassingTrigger(() => {
      db.prepare("UPDATE audit_events SET payload_json = ? WHERE id = ?").run(JSON.stringify({ v: "FALSIFIE" }), id);
    });
    const r = verifyAuditChain();
    assert.equal(r.ok, false, "une altération de payload DOIT casser la vérif");
    assert.ok(r.breaks >= 1);
    assert.ok(r.firstBreak);
    assert.equal(r.firstBreak!.id, id);
    assert.match(r.firstBreak!.reason, /mismatch/);
  });

  it("réécriture de l'acteur (qui a fait quoi) → hash chain détecte", () => {
    insertAuditEvent("test.actor", "bibi", { x: 1 });
    const id = (db.prepare("SELECT id FROM audit_events WHERE kind='test.actor' ORDER BY rowid DESC LIMIT 1").get() as { id: string }).id;
    tamperBypassingTrigger(() => {
      db.prepare("UPDATE audit_events SET actor='attacker' WHERE id=?").run(id);
    });
    assert.equal(verifyAuditChain().ok, false, "réécrire l'acteur DOIT casser la vérif");
  });

  it("event_hash mis à NULL après le début de chaîne → rupture (régression Codex HIGH #1)", () => {
    insertAuditEvent("test.nullify", "system", { v: 1 });
    const id = (db.prepare("SELECT id FROM audit_events WHERE kind='test.nullify' ORDER BY rowid DESC LIMIT 1").get() as { id: string }).id;
    // Attaquant : tente de rendre un event "invisible" en effaçant son hash.
    tamperBypassingTrigger(() => {
      db.prepare("UPDATE audit_events SET event_hash = NULL WHERE id = ?").run(id);
    });
    const r = verifyAuditChain();
    assert.equal(r.ok, false, "un event_hash null APRÈS des events hashés DOIT être une rupture");
    assert.ok(r.breaks >= 1);
  });

  it("réécriture de prev_event_hash (pointeur de chaînage) → rupture (régression Codex HIGH #2)", () => {
    insertAuditEvent("test.ptr.a", "system", { v: 1 });
    insertAuditEvent("test.ptr.b", "system", { v: 2 });
    const id = (db.prepare("SELECT id FROM audit_events WHERE kind='test.ptr.b' ORDER BY rowid DESC LIMIT 1").get() as { id: string }).id;
    tamperBypassingTrigger(() => {
      db.prepare("UPDATE audit_events SET prev_event_hash = ? WHERE id = ?").run("f".repeat(64), id);
    });
    assert.equal(verifyAuditChain().ok, false, "altérer prev_event_hash DOIT casser la vérif");
  });
});
