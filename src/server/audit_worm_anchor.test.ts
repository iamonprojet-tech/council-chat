// Tests du module d'ancrage WORM/R2 — PURS (0 DB, 0 réseau, 0 cred). Verrouillent
// les invariants critiques : INERTE par défaut (flag OFF / creds absents = no-op,
// jamais de réseau) et FAIL-SAFE (anchorCheckpoint ne throw JAMAIS).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readWormAnchorConfig,
  hasAllCreds,
  isAnchoringActive,
  serializeCheckpoint,
  buildCheckpoint,
  anchorCheckpoint,
  startWormAnchorScheduler,
  DEFAULT_OBJECT_LOCK_DAYS,
  DEFAULT_KEY_PREFIX,
  type WormAnchorCheckpoint,
} from "./audit_worm_anchor.ts";

const FULL_CREDS = {
  WORM_R2_ENABLED: "true",
  R2_BUCKET: "boby-audit-worm",
  R2_ACCOUNT_ID: "acc123",
  R2_ACCESS_KEY_ID: "ak123",
  R2_SECRET_ACCESS_KEY: "sk123",
} as NodeJS.ProcessEnv;

const CP: WormAnchorCheckpoint = {
  tipRowid: 6428,
  tipEventHash: "abcdef0123456789aaaa",
  hmacActive: true,
  hmacFromRowid: 6428,
  genesisRowid: 6178,
  total: 6500,
  verifyOk: true,
  ts: "2026-06-06T20:00:00.000Z",
};

// ── Config : env-first, défauts ─────────────────────────────────────────────
test("readWormAnchorConfig : env vide → disabled + défauts (30j, prefix)", () => {
  const cfg = readWormAnchorConfig({} as NodeJS.ProcessEnv);
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.bucket, null);
  assert.equal(cfg.objectLockDays, DEFAULT_OBJECT_LOCK_DAYS);
  assert.equal(cfg.keyPrefix, DEFAULT_KEY_PREFIX);
});

test("readWormAnchorConfig : object_lock_days custom valide, sinon défaut", () => {
  assert.equal(readWormAnchorConfig({ WORM_R2_OBJECT_LOCK_DAYS: "7" } as NodeJS.ProcessEnv).objectLockDays, 7);
  assert.equal(readWormAnchorConfig({ WORM_R2_OBJECT_LOCK_DAYS: "0" } as NodeJS.ProcessEnv).objectLockDays, DEFAULT_OBJECT_LOCK_DAYS);
  assert.equal(readWormAnchorConfig({ WORM_R2_OBJECT_LOCK_DAYS: "x" } as NodeJS.ProcessEnv).objectLockDays, DEFAULT_OBJECT_LOCK_DAYS);
});

// ── Double garde flag + creds ───────────────────────────────────────────────
test("hasAllCreds : exige bucket + account + access + secret", () => {
  assert.equal(hasAllCreds(readWormAnchorConfig(FULL_CREDS)), true);
  const { R2_SECRET_ACCESS_KEY, ...partial } = FULL_CREDS as Record<string, string>;
  assert.equal(hasAllCreds(readWormAnchorConfig(partial as NodeJS.ProcessEnv)), false);
});

test("isAnchoringActive : flag ON + creds complets = true", () => {
  assert.equal(isAnchoringActive(readWormAnchorConfig(FULL_CREDS)), true);
});

test("isAnchoringActive : flag ON mais 1 cred manquant = false", () => {
  const { R2_ACCESS_KEY_ID, ...partial } = FULL_CREDS as Record<string, string>;
  assert.equal(isAnchoringActive(readWormAnchorConfig(partial as NodeJS.ProcessEnv)), false);
});

test("isAnchoringActive : creds complets mais flag OFF = false", () => {
  const off = { ...FULL_CREDS, WORM_R2_ENABLED: "false" } as NodeJS.ProcessEnv;
  assert.equal(isAnchoringActive(readWormAnchorConfig(off)), false);
});

// ── serializeCheckpoint : déterministe (clés triées) ────────────────────────
test("serializeCheckpoint : déterministe quel que soit l'ordre des clés", () => {
  const a = serializeCheckpoint(CP);
  const shuffled = { ts: CP.ts, total: CP.total, tipRowid: CP.tipRowid, verifyOk: CP.verifyOk, genesisRowid: CP.genesisRowid, hmacActive: CP.hmacActive, hmacFromRowid: CP.hmacFromRowid, tipEventHash: CP.tipEventHash } as WormAnchorCheckpoint;
  assert.equal(serializeCheckpoint(shuffled), a);
  assert.ok(a.startsWith("{") && a.includes("tipEventHash"));
});

// ── buildCheckpoint : null si chaîne vide ───────────────────────────────────
test("buildCheckpoint : tip null / sans hash → null (rien à ancrer)", () => {
  const meta = { hmacActive: true, hmacFromRowid: 1, genesisRowid: 1, total: 1, verifyOk: true };
  assert.equal(buildCheckpoint(null, meta, CP.ts), null);
  assert.equal(buildCheckpoint({ rowid: 5, eventHash: null }, meta, CP.ts), null);
  const cp = buildCheckpoint({ rowid: 5, eventHash: "h" }, meta, CP.ts);
  assert.equal(cp?.tipRowid, 5);
  assert.equal(cp?.verifyOk, true);
});

// ── anchorCheckpoint : INERTE + FAIL-SAFE ───────────────────────────────────
test("anchorCheckpoint : flag OFF → status disabled, AUCUN appel réseau", async () => {
  let called = false;
  const r = await anchorCheckpoint(CP, { putObjectWorm: async () => { called = true; } }, readWormAnchorConfig({} as NodeJS.ProcessEnv));
  assert.equal(r.status, "disabled");
  assert.equal(called, false); // le put n'est JAMAIS atteint
});

test("anchorCheckpoint : flag ON mais creds incomplets → no-creds, AUCUN put", async () => {
  let called = false;
  const cfg = readWormAnchorConfig({ WORM_R2_ENABLED: "true", R2_BUCKET: "b" } as NodeJS.ProcessEnv);
  const r = await anchorCheckpoint(CP, { putObjectWorm: async () => { called = true; } }, cfg);
  assert.equal(r.status, "no-creds");
  assert.equal(called, false);
});

test("anchorCheckpoint : actif + put OK → anchored avec objectKey déterministe", async () => {
  const seen: string[] = [];
  const cfg = readWormAnchorConfig(FULL_CREDS);
  const r = await anchorCheckpoint(CP, { putObjectWorm: async (k) => { seen.push(k); } }, cfg);
  assert.equal(r.status, "anchored");
  assert.equal(r.objectKey, `${DEFAULT_KEY_PREFIX}6428-abcdef0123456789.json`);
  assert.deepEqual(seen, [r.objectKey]);
});

test("anchorCheckpoint : tête inchangée → skipped-unchanged (dédup), pas de put", async () => {
  let called = false;
  const cfg = readWormAnchorConfig(FULL_CREDS);
  const r = await anchorCheckpoint(CP, { putObjectWorm: async () => { called = true; }, lastAnchoredHash: CP.tipEventHash }, cfg);
  assert.equal(r.status, "skipped-unchanged");
  assert.equal(called, false);
});

test("anchorCheckpoint : put qui throw → status error, NE PROPAGE PAS (fail-safe)", async () => {
  const cfg = readWormAnchorConfig(FULL_CREDS);
  const r = await anchorCheckpoint(CP, { putObjectWorm: async () => { throw new Error("R2 5xx"); } }, cfg);
  assert.equal(r.status, "error");
  assert.match(r.error ?? "", /R2 5xx/);
});

test("anchorCheckpoint : actif sans put injecté → stub throw capturé → error (jamais de crash)", async () => {
  const cfg = readWormAnchorConfig(FULL_CREDS);
  const r = await anchorCheckpoint(CP, {}, cfg);
  assert.equal(r.status, "error");
  assert.match(r.error ?? "", /non câblé/);
});

// ── scheduler : no-op sûr, stoppable ────────────────────────────────────────
test("startWormAnchorScheduler : retourne un handle stoppable (pas de tick immédiat)", () => {
  let ticks = 0;
  const h = startWormAnchorScheduler(async () => { ticks++; }, 3_600_000);
  assert.equal(typeof h.stop, "function");
  assert.equal(ticks, 0); // setInterval ne tire pas immédiatement
  h.stop();
});
