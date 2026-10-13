import "../../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { db } from "../../db.ts";
import {
  ensureServiceHonestySchema,
  getServiceHonesty,
  honestyAfterToolTest,
  isServiceProofFresh,
  markActivationOk,
  markCredentialOnly,
  markVerified,
  SERVICE_ACTIVATION_MIGRATE_TEMP,
  SERVICE_PROOF_MAX_AGE_MS,
} from "./service_honesty.ts";

const SRC = resolve(import.meta.dirname, "service_honesty.ts");

test("clé seule et adapter_error persistent hors session UI", () => {
  markCredentialOnly("bibi", "svc-lab", "connect failed");
  const a = getServiceHonesty("bibi", "svc-lab");
  assert.equal(a.credential_only, true);
  assert.equal(a.adapter_error, "connect failed");
  assert.equal(a.verified, false);
  assert.equal(a.probe_verified, false);
  markActivationOk("bibi", "svc-lab");
  const b = getServiceHonesty("bibi", "svc-lab");
  assert.equal(b.credential_only, false);
  assert.equal(b.adapter_error, null);
  assert.equal(b.verified, false, "connect/activation n'est pas une sonde");
});

test("défaut non vérifié ; markVerified seulement après sonde", () => {
  assert.deepEqual(getServiceHonesty("bibi", "inconnu-lab"), {
    credential_only: false,
    adapter_error: null,
    verified: false,
    probe_verified: false,
    verified_at: null,
    proof_fresh: false,
  });
  markVerified("bibi", "svc-probe");
  const v = getServiceHonesty("bibi", "svc-probe");
  assert.equal(v.verified, true);
  assert.equal(v.probe_verified, true);
  assert.equal(v.credential_only, false);
  assert.equal(v.proof_fresh, true);
  assert.ok(v.verified_at);
  markCredentialOnly("bibi", "svc-probe");
  assert.equal(getServiceHonesty("bibi", "svc-probe").verified, false);
  assert.equal(getServiceHonesty("bibi", "svc-probe").proof_fresh, false);
});

test("honestyAfterToolTest : LIVE ok seul → verified", () => {
  assert.deepEqual(honestyAfterToolTest({ isLiveIntegration: true, probeOk: true }), {
    verified: true,
    probe_verified: true,
  });
  assert.deepEqual(honestyAfterToolTest({ isLiveIntegration: true, probeOk: false }), {
    verified: false,
    probe_verified: false,
  });
  assert.deepEqual(honestyAfterToolTest({ isLiveIntegration: false, probeOk: true }), {
    verified: false,
    probe_verified: false,
  });
});

test("migration user_id + verified_at idempotente", () => {
  ensureServiceHonestySchema();
  ensureServiceHonestySchema();
  const cols = db.prepare("PRAGMA table_info(service_activation)").all() as Array<{
    name: string;
    pk: number;
  }>;
  const names = cols.map((c) => c.name);
  assert.ok(names.includes("user_id"));
  assert.ok(names.includes("verified"));
  assert.ok(names.includes("probe_verified"));
  assert.ok(names.includes("verified_at"));
  assert.equal(cols.find((c) => c.name === "user_id")?.pk, 1);
  assert.equal(cols.find((c) => c.name === "service_name")?.pk, 2);
  const src = readFileSync(SRC, "utf8");
  assert.match(src, /SELECT 'bibi'/);
  assert.match(src, /PRIMARY KEY \(user_id, service_name\)/);
  assert.match(src, /BEGIN IMMEDIATE/);
  assert.match(src, /INSERT OR IGNORE/);
});

test("migration réutilise une transaction SQLite déjà ouverte", () => {
  db.exec("DROP TABLE IF EXISTS service_activation");
  db.exec(`DROP TABLE IF EXISTS ${SERVICE_ACTIVATION_MIGRATE_TEMP}`);
  db.exec(`
    CREATE TABLE service_activation (
      service_name TEXT PRIMARY KEY,
      credential_only INTEGER NOT NULL DEFAULT 1,
      adapter_error TEXT,
      verified INTEGER NOT NULL DEFAULT 0,
      probe_verified INTEGER NOT NULL DEFAULT 0,
      verified_at TEXT,
      updated_at TEXT NOT NULL
    );
  `);
  db.exec("BEGIN IMMEDIATE");
  try {
    assert.equal(db.isTransaction, true);
    ensureServiceHonestySchema();
    assert.equal(db.isTransaction, true);
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
  const cols = db.prepare("PRAGMA table_info(service_activation)").all() as Array<{ name: string }>;
  assert.ok(cols.some((column) => column.name === "user_id"));
});

test("migration per-user : reprise crash temp table + drop, idempotente", () => {
  const now = new Date().toISOString();
  db.exec("DROP TABLE IF EXISTS service_activation");
  db.exec(`DROP TABLE IF EXISTS ${SERVICE_ACTIVATION_MIGRATE_TEMP}`);
  db.exec(`
    CREATE TABLE service_activation (
      service_name    TEXT PRIMARY KEY,
      credential_only INTEGER NOT NULL DEFAULT 1,
      adapter_error   TEXT,
      verified        INTEGER NOT NULL DEFAULT 0,
      probe_verified  INTEGER NOT NULL DEFAULT 0,
      verified_at     TEXT,
      updated_at      TEXT NOT NULL
    );
  `);
  db.prepare(
    `INSERT INTO service_activation
       (service_name, credential_only, adapter_error, verified, probe_verified, verified_at, updated_at)
     VALUES ('slack-crash', 0, NULL, 1, 1, ?, ?)`,
  ).run(now, now);
  db.exec(`
    CREATE TABLE ${SERVICE_ACTIVATION_MIGRATE_TEMP} (
      user_id         TEXT NOT NULL,
      service_name    TEXT NOT NULL,
      credential_only INTEGER NOT NULL DEFAULT 1,
      adapter_error   TEXT,
      verified        INTEGER NOT NULL DEFAULT 0,
      probe_verified  INTEGER NOT NULL DEFAULT 0,
      verified_at     TEXT,
      updated_at      TEXT NOT NULL,
      PRIMARY KEY (user_id, service_name)
    );
  `);
  ensureServiceHonestySchema();
  ensureServiceHonestySchema();
  const cols = db.prepare("PRAGMA table_info(service_activation)").all() as Array<{ name: string }>;
  assert.ok(cols.some((c) => c.name === "user_id"));
  const leftover = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
    .get(SERVICE_ACTIVATION_MIGRATE_TEMP);
  assert.equal(leftover, undefined);
  const row = getServiceHonesty("bibi", "slack-crash");
  assert.equal(row.verified, true);
  assert.equal(row.proof_fresh, true);

  db.exec("DROP TABLE IF EXISTS service_activation");
  db.exec(`
    CREATE TABLE ${SERVICE_ACTIVATION_MIGRATE_TEMP} (
      user_id         TEXT NOT NULL,
      service_name    TEXT NOT NULL,
      credential_only INTEGER NOT NULL DEFAULT 1,
      adapter_error   TEXT,
      verified        INTEGER NOT NULL DEFAULT 0,
      probe_verified  INTEGER NOT NULL DEFAULT 0,
      verified_at     TEXT,
      updated_at      TEXT NOT NULL,
      PRIMARY KEY (user_id, service_name)
    );
  `);
  db.prepare(
    `INSERT INTO ${SERVICE_ACTIVATION_MIGRATE_TEMP}
       (user_id, service_name, credential_only, adapter_error, verified, probe_verified, verified_at, updated_at)
     VALUES ('bibi', 'after-drop', 0, NULL, 1, 1, ?, ?)`,
  ).run(now, now);
  ensureServiceHonestySchema();
  assert.equal(getServiceHonesty("bibi", "after-drop").verified, true);
  const leftover2 = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
    .get(SERVICE_ACTIVATION_MIGRATE_TEMP);
  assert.equal(leftover2, undefined);
});

test("user B n'hérite jamais de la preuve READY de A", () => {
  markVerified("alice", "slack");
  const a = getServiceHonesty("alice", "slack");
  const b = getServiceHonesty("bob", "slack");
  assert.equal(a.verified, true);
  assert.equal(a.proof_fresh, true);
  assert.equal(b.verified, false);
  assert.equal(b.proof_fresh, false);
});

test("preuve trop ancienne ou sans verified_at : fail-closed", () => {
  assert.equal(isServiceProofFresh({ verified: true, verified_at: null }), false);
  assert.equal(isServiceProofFresh({ verified: false, verified_at: new Date().toISOString() }), false);
  const stale = new Date(Date.now() - SERVICE_PROOF_MAX_AGE_MS - 1).toISOString();
  assert.equal(isServiceProofFresh({ verified: true, verified_at: stale }), false);
  const fresh = new Date().toISOString();
  assert.equal(isServiceProofFresh({ verified: true, verified_at: fresh }), true);
  markVerified("bibi", "svc-stale");
  db.prepare("UPDATE service_activation SET verified_at=? WHERE user_id=? AND service_name=?").run(
    stale,
    "bibi",
    "svc-stale",
  );
  assert.equal(getServiceHonesty("bibi", "svc-stale").proof_fresh, false);
});
