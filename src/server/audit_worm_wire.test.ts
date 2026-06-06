// Tests du câblage WORM — deps INJECTÉES (0 réseau, 0 DB réelle ; la DB ouverte à
// l'import est isolée par BOBY_DB_PATH tmp via test-all.mjs). Verrouille : GATED OFF
// = aucune lecture DB/réseau ; dédup AVANT full-verify ; persist last_hash seulement
// sur succès ; fail-safe (put qui throw → error, pas de persist) ; single-flight.
import { test } from "node:test";
import assert from "node:assert/strict";
import { wormAnchorTick, maybeStartWormAnchor, _resetForTest } from "./audit_worm_wire.ts";
import type { WormAnchorConfig } from "./audit_worm_anchor.ts";

const ACTIVE: WormAnchorConfig = {
  enabled: true,
  bucket: "b",
  endpoint: null,
  accountId: "a",
  accessKeyId: "k",
  secretAccessKey: "s",
  objectLockDays: 30,
  keyPrefix: "audit-checkpoints/",
};
const INACTIVE: WormAnchorConfig = { ...ACTIVE, enabled: false };

const VERIFY_OK = { ok: true, total: 6500, hashedOk: 6400, unhashed: 0, breaks: 0, firstBreak: null };
const settingsRead = (extra: Record<string, string | null> = {}) => {
  const map: Record<string, string | null> = {
    "audit.chain.hmac_active": "1",
    "audit.chain.hmac_from_rowid": "6428",
    "audit.chain.genesis_rowid": "6178",
    ...extra,
  };
  return (k: string): string | null => (k in map ? map[k] : null);
};

test("tick : GATED OFF → disabled, AUCUNE lecture tip / put / verify", async () => {
  _resetForTest();
  let touched = false;
  const r = await wormAnchorTick({
    cfg: INACTIVE,
    getTip: () => { touched = true; return { rowid: 1, eventHash: "h" }; },
    verify: () => { touched = true; return VERIFY_OK; },
    putObjectWorm: async () => { touched = true; },
  });
  assert.equal(r.status, "disabled");
  assert.equal(touched, false);
});

test("tick : chaîne vide → empty-chain (pas de verify ni put)", async () => {
  _resetForTest();
  let verified = false;
  const r = await wormAnchorTick({
    cfg: ACTIVE,
    getTip: () => null,
    read: settingsRead(),
    verify: () => { verified = true; return VERIFY_OK; },
  });
  assert.equal(r.status, "empty-chain");
  assert.equal(verified, false);
});

test("tick : tête INCHANGÉE → skipped-unchanged, dédup AVANT verify (perf)", async () => {
  _resetForTest();
  let verified = false;
  let put = false;
  const r = await wormAnchorTick({
    cfg: ACTIVE,
    getTip: () => ({ rowid: 6500, eventHash: "TIPHASH" }),
    read: settingsRead({ "audit.worm.last_hash": "TIPHASH" }),
    verify: () => { verified = true; return VERIFY_OK; },
    putObjectWorm: async () => { put = true; },
  });
  assert.equal(r.status, "skipped-unchanged");
  assert.equal(verified, false, "pas de full-verify si tête inchangée");
  assert.equal(put, false);
});

test("tick : NOUVELLE tête + put OK → anchored, persiste last_hash = tip", async () => {
  _resetForTest();
  let wrote: { k: string; v: string } | null = null;
  const r = await wormAnchorTick({
    cfg: ACTIVE,
    getTip: () => ({ rowid: 6600, eventHash: "NEWHASH" }),
    read: settingsRead({ "audit.worm.last_hash": "OLDHASH" }),
    verify: () => VERIFY_OK,
    write: (k, v) => { wrote = { k, v }; },
    putObjectWorm: async () => { /* succès */ },
  });
  assert.equal(r.status, "anchored");
  assert.deepEqual(wrote, { k: "audit.worm.last_hash", v: "NEWHASH" });
});

test("tick : put qui THROW → error (fail-safe), last_hash NON persisté", async () => {
  _resetForTest();
  let wrote = false;
  const r = await wormAnchorTick({
    cfg: ACTIVE,
    getTip: () => ({ rowid: 6600, eventHash: "NEWHASH" }),
    read: settingsRead({ "audit.worm.last_hash": "OLDHASH" }),
    verify: () => VERIFY_OK,
    write: () => { wrote = true; },
    putObjectWorm: async () => { throw new Error("R2 5xx scrubé"); },
  });
  assert.equal(r.status, "error");
  assert.equal(wrote, false, "ne persiste pas la tête si l'ancrage échoue");
});

test("tick : single-flight — un 2e tick concurrent → skipped-busy", async () => {
  _resetForTest();
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  const slow = wormAnchorTick({
    cfg: ACTIVE,
    getTip: () => ({ rowid: 6600, eventHash: "NEWHASH" }),
    read: settingsRead({ "audit.worm.last_hash": "OLDHASH" }),
    verify: () => VERIFY_OK,
    write: () => {},
    putObjectWorm: async () => { await gate; },
  });
  const busy = await wormAnchorTick({ cfg: ACTIVE, getTip: () => ({ rowid: 6600, eventHash: "NEWHASH" }), read: settingsRead() });
  assert.equal(busy.status, "skipped-busy");
  release();
  const first = await slow;
  assert.equal(first.status, "anchored");
});

test("maybeStartWormAnchor : GATED OFF (env sans flag/creds) → null, AUCUN scheduler", () => {
  // Pas de WORM_R2_ENABLED dans l'env de test → isAnchoringActive=false.
  const handle = maybeStartWormAnchor();
  assert.equal(handle, null);
});
