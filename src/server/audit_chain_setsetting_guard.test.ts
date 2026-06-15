// Audit sécu 2026-06-15 (F4) — verrou du setter public sur les clés réservées
// `audit.chain.*`. Prouve : (1) setSetting REFUSE audit.chain.* (intégrité de la
// chaîne d'audit non bypassable par une route / du code applicatif) ; (2) une clé
// normale passe toujours ; (3) activateHmacChain (seul writer légitime, via
// writeSettingRaw interne) bascule quand même hmac_active=1.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-f4-guard-")), "test.sqlite");

const { setSetting, getSetting, activateHmacChain } = await import("./db.ts");
const { setAuditKeyResolver } = await import("./audit_key.ts");

describe("setSetting : verrou audit.chain.* (F4)", () => {
  it("REFUSE setSetting sur les clés audit.chain.* (downgrade/forge impossible)", () => {
    for (const key of [
      "audit.chain.hmac_active",
      "audit.chain.hmac_from_rowid",
      "audit.chain.genesis_rowid",
    ]) {
      assert.throws(() => setSetting(key, "0"), /réservée|audit\.chain/, `${key} doit être refusée`);
      // La valeur ne doit PAS avoir été écrite.
      assert.equal(getSetting(key), null, `${key} ne doit pas être posée`);
    }
  });

  it("autorise une clé de settings normale", () => {
    setSetting("ui.theme", "claude");
    assert.equal(getSetting("ui.theme"), "claude");
  });

  it("activateHmacChain (writer légitime) bascule hmac_active malgré le verrou", () => {
    setAuditKeyResolver(() => Buffer.alloc(32, 0xcd)); // master de test
    const res = activateHmacChain("test-f4");
    assert.equal(res.ok, true, `activation doit réussir : ${res.error ?? ""}`);
    assert.equal(getSetting("audit.chain.hmac_active"), "1");
    assert.ok((Number(getSetting("audit.chain.hmac_from_rowid")) || 0) > 0);
  });
});
