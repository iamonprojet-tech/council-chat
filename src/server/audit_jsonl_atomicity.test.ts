// Atomicité miroir JSONL / transaction (audit Codex MED, fix 7-juin).
// Prouve : (1) un insert bufferisé n'écrit RIEN tant qu'on n'a pas flush ;
// (2) discard → AUCUN phantom dans le JSONL ; (3) flush → la ligne apparaît ;
// (4) begin ré-entrant → throw ; (5) SCÉNARIO RÉEL : activateHmacChain avec
// verify KO → ROLLBACK → sentinelle ABSENTE du JSONL (pas de phantom) ;
// (6) nominal : activation OK → sentinelle DANS le JSONL après COMMIT.
// Miroir JSONL isolé via BOBY_AUDIT_JSONL_PATH (sinon les tests pollueraient
// data/audit.jsonl du repo — finding Codex).

import { strict as assert } from "node:assert";
import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-jsonl-atom-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_AUDIT_JSONL_PATH = join(TMP, "audit.jsonl");
const JSONL_PATH = process.env.BOBY_AUDIT_JSONL_PATH;

const {
  db,
  insertAuditEvent,
  verifyAuditChain,
  activateHmacChain,
  getSetting,
  beginAuditJsonlBuffering,
  flushAuditJsonlBuffer,
  discardAuditJsonlBuffer,
} = await import("./db.ts");
const { setAuditKeyResolver } = await import("./audit_key.ts");

setAuditKeyResolver(() => Buffer.alloc(32, 0xab)); // master de test fixe

function jsonlLines(): string[] {
  if (!existsSync(JSONL_PATH)) return [];
  return readFileSync(JSONL_PATH, "utf8").split("\n").filter(Boolean);
}
/** Tamper un event en contournant le trigger append-only (comme audit_chain_hmac.test). */
function bypassTrigger(fn: () => void): void {
  db.exec("DROP TRIGGER IF EXISTS audit_events_no_update");
  try { fn(); } finally {
    db.exec("CREATE TRIGGER IF NOT EXISTS audit_events_no_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit_events est append-only'); END");
  }
}

describe("atomicité miroir JSONL / transaction (Codex MED)", () => {
  it("insert bufferisé n'écrit pas tout de suite ; discard → aucun phantom", () => {
    insertAuditEvent("warmup", "system", { a: 0 }); // crée le fichier (écriture immédiate hors buffer)
    const before = jsonlLines().length;
    beginAuditJsonlBuffering();
    insertAuditEvent("tx.discard", "system", { a: 1 });
    assert.equal(jsonlLines().length, before, "rien écrit pendant le buffer");
    discardAuditJsonlBuffer();
    assert.equal(jsonlLines().length, before, "discard → pas de phantom JSONL");
    assert.equal(verifyAuditChain().ok, true, "la DB (authoritative) reste saine");
  });

  it("insert bufferisé puis flush → la ligne apparaît dans le JSONL", () => {
    const before = jsonlLines().length;
    beginAuditJsonlBuffering();
    const e = insertAuditEvent("tx.flush", "system", { a: 2 });
    assert.equal(jsonlLines().length, before, "différé jusqu'au flush");
    flushAuditJsonlBuffer();
    const lines = jsonlLines();
    assert.equal(lines.length, before + 1, "flush écrit exactement 1 ligne");
    assert.ok(lines.some((l) => l.includes(e.id)), "la ligne flushée contient l'event");
  });

  it("beginAuditJsonlBuffering : throw si déjà actif (anti ré-entrance)", () => {
    beginAuditJsonlBuffering();
    assert.throws(() => beginAuditJsonlBuffering(), /déjà actif/);
    discardAuditJsonlBuffer();
  });

  it("flush/discard idempotents quand aucun buffer actif (ne throw pas)", () => {
    const before = jsonlLines().length;
    flushAuditJsonlBuffer(); // buffer null → no-op
    discardAuditJsonlBuffer(); // buffer null → no-op
    assert.equal(jsonlLines().length, before);
  });

  it("activateHmacChain avec buffer déjà actif → throw SANS laisser de transaction ouverte (Codex APRÈS MED)", () => {
    assert.equal(getSetting("audit.chain.hmac_active"), null, "pré-condition : pas encore actif");
    beginAuditJsonlBuffering(); // simule un buffer laissé ouvert par un appelant
    assert.throws(() => activateHmacChain("reentrance"), /déjà actif/);
    assert.equal(db.isTransaction, false, "aucune transaction SQLite fuitée (BEGIN après begin, hors try)");
    discardAuditJsonlBuffer(); // nettoie le buffer de test
    assert.equal(verifyAuditChain().ok, true, "DB toujours opérationnelle");
  });

  it("SCÉNARIO RÉEL : activateHmacChain verify KO → ROLLBACK → sentinelle ABSENTE du JSONL", () => {
    // chaîne saine non-active, puis on casse un event existant pour faire échouer
    // le verify DANS la transaction d'activation → ROLLBACK attendu.
    insertAuditEvent("pre.a", "system", { k: 1 });
    insertAuditEvent("pre.b", "system", { k: 2 });
    assert.equal(getSetting("audit.chain.hmac_active"), null);
    assert.equal(verifyAuditChain().ok, true);

    const last = db.prepare("SELECT id, event_hash FROM audit_events ORDER BY rowid DESC LIMIT 1").get() as { id: string; event_hash: string };
    const original = last.event_hash;
    bypassTrigger(() => {
      db.prepare("UPDATE audit_events SET event_hash = ? WHERE id = ?").run("deadbeef_tampered", last.id);
    });
    assert.equal(verifyAuditChain().ok, false, "chaîne cassée après tamper");

    const before = jsonlLines().length;
    const r = activateHmacChain("test-rollback");
    assert.equal(r.ok, false, "activation refusée (verify KO)");
    assert.equal(getSetting("audit.chain.hmac_active"), null, "ROLLBACK → pas d'activation commitée");
    const lines = jsonlLines();
    assert.equal(lines.length, before, "AUCUNE ligne écrite (pas de sentinelle phantom)");
    assert.ok(!lines.some((l) => l.includes("hmac_started")), "pas de sentinelle hmac_started dans le JSONL");

    // restaure le hash original → chaîne saine pour le test nominal suivant
    bypassTrigger(() => {
      db.prepare("UPDATE audit_events SET event_hash = ? WHERE id = ?").run(original, last.id);
    });
    assert.equal(verifyAuditChain().ok, true, "chaîne réparée");
  });

  it("nominal : activateHmacChain OK → sentinelle DANS le JSONL après COMMIT", () => {
    const before = jsonlLines().length;
    const r = activateHmacChain("test-nominal");
    assert.equal(r.ok, true, "activation réussie");
    assert.equal(getSetting("audit.chain.hmac_active"), "1");
    const lines = jsonlLines();
    assert.equal(lines.length, before + 1, "1 ligne flushée après COMMIT (la sentinelle)");
    assert.ok(lines.some((l) => l.includes("hmac_started")), "sentinelle hmac_started présente");
  });
});
