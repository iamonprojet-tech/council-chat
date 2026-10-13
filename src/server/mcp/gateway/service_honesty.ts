// État d'activation persistant, isolé par (user_id, service_name).
// verified / probe_verified : uniquement après une sonde LIVE_INTEGRATIONS réussie.
// Preuve trop ancienne ou sans verified_at → fail-closed (pas READY).

import { db } from "../../db.ts";

export const SERVICE_PROOF_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const SERVICE_ACTIVATION_MIGRATE_TEMP = "service_activation_per_user";

const PER_USER_DDL = `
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
`;

function tableExists(name: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
    .get(name) as { name: string } | undefined;
  return Boolean(row);
}

function columnNames(table: "service_activation" | "service_activation_per_user"): Set<string> {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return new Set(cols.map((c) => c.name));
}

function addHonestyColumnsIfMissing(table: "service_activation"): void {
  const names = columnNames(table);
  if (!names.has("verified")) {
    db.exec("ALTER TABLE service_activation ADD COLUMN verified INTEGER NOT NULL DEFAULT 0");
  }
  if (!names.has("probe_verified")) {
    db.exec("ALTER TABLE service_activation ADD COLUMN probe_verified INTEGER NOT NULL DEFAULT 0");
  }
  if (!names.has("verified_at")) {
    db.exec("ALTER TABLE service_activation ADD COLUMN verified_at TEXT");
  }
}

function createServiceActivationPerUser(): void {
  db.exec(`
    CREATE TABLE service_activation (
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
}

function finishServiceActivationPerUserMigration(): void {
  const run = (): void => {
    if (tableExists("service_activation") && columnNames("service_activation").has("user_id")) {
      if (tableExists(SERVICE_ACTIVATION_MIGRATE_TEMP)) {
        db.exec(`DROP TABLE ${SERVICE_ACTIVATION_MIGRATE_TEMP}`);
      }
      return;
    }
    if (!tableExists(SERVICE_ACTIVATION_MIGRATE_TEMP)) {
      db.exec(PER_USER_DDL);
    }
    if (tableExists("service_activation") && !columnNames("service_activation").has("user_id")) {
      addHonestyColumnsIfMissing("service_activation");
      db.exec(`
        INSERT OR IGNORE INTO ${SERVICE_ACTIVATION_MIGRATE_TEMP}
          (user_id, service_name, credential_only, adapter_error, verified, probe_verified, verified_at, updated_at)
        SELECT 'bibi', service_name, credential_only, adapter_error, verified, probe_verified,
               CASE WHEN verified = 1 THEN updated_at ELSE NULL END,
               updated_at
        FROM service_activation
      `);
      db.exec("DROP TABLE service_activation");
    }
    if (tableExists(SERVICE_ACTIVATION_MIGRATE_TEMP) && !tableExists("service_activation")) {
      db.exec(`ALTER TABLE ${SERVICE_ACTIVATION_MIGRATE_TEMP} RENAME TO service_activation`);
    }
  };
  if (db.isTransaction) {
    run();
    return;
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    run();
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function ensureServiceHonestySchema(): void {
  const hasMain = tableExists("service_activation");
  const hasTemp = tableExists(SERVICE_ACTIVATION_MIGRATE_TEMP);
  const mainHasUserId = hasMain && columnNames("service_activation").has("user_id");
  if (hasTemp || (hasMain && !mainHasUserId)) {
    finishServiceActivationPerUserMigration();
  }
  if (!tableExists("service_activation")) {
    createServiceActivationPerUser();
    return;
  }
  addHonestyColumnsIfMissing("service_activation");
}

ensureServiceHonestySchema();

export type ServiceHonesty = {
  credential_only: boolean;
  adapter_error: string | null;
  verified: boolean;
  probe_verified: boolean;
  verified_at: string | null;
  proof_fresh: boolean;
};

export function isServiceProofFresh(input: {
  verified: boolean;
  verified_at: string | null;
  nowMs?: number;
}): boolean {
  if (!input.verified) return false;
  if (!input.verified_at) return false;
  const ts = Date.parse(input.verified_at);
  if (!Number.isFinite(ts)) return false;
  const now = input.nowMs ?? Date.now();
  const age = now - ts;
  if (age < 0 || age > SERVICE_PROOF_MAX_AGE_MS) return false;
  return true;
}

function rowToHonesty(row:
  | {
      credential_only: number;
      adapter_error: string | null;
      verified: number;
      probe_verified: number;
      verified_at: string | null;
    }
  | undefined): ServiceHonesty {
  if (!row) {
    return {
      credential_only: false,
      adapter_error: null,
      verified: false,
      probe_verified: false,
      verified_at: null,
      proof_fresh: false,
    };
  }
  const verified = row.verified === 1;
  const verified_at = row.verified_at ?? null;
  return {
    credential_only: row.credential_only === 1,
    adapter_error: row.adapter_error ?? null,
    verified,
    probe_verified: row.probe_verified === 1,
    verified_at,
    proof_fresh: isServiceProofFresh({ verified, verified_at }),
  };
}

export function honestyAfterToolTest(input: {
  isLiveIntegration: boolean;
  probeOk: boolean;
}): { verified: boolean; probe_verified: boolean } {
  const ok = input.isLiveIntegration && input.probeOk === true;
  return { verified: ok, probe_verified: ok };
}

export function markCredentialOnly(
  userId: string,
  serviceName: string,
  adapterError?: string | null,
): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO service_activation
       (user_id, service_name, credential_only, adapter_error, verified, probe_verified, verified_at, updated_at)
     VALUES (?, ?, 1, ?, 0, 0, NULL, ?)
     ON CONFLICT(user_id, service_name) DO UPDATE SET
       credential_only = 1,
       adapter_error = excluded.adapter_error,
       verified = 0,
       probe_verified = 0,
       verified_at = NULL,
       updated_at = excluded.updated_at`,
  ).run(userId, serviceName, adapterError ?? null, now);
}

export function markActivationOk(userId: string, serviceName: string): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO service_activation
       (user_id, service_name, credential_only, adapter_error, verified, probe_verified, verified_at, updated_at)
     VALUES (?, ?, 0, NULL, 0, 0, NULL, ?)
     ON CONFLICT(user_id, service_name) DO UPDATE SET
       credential_only = 0,
       adapter_error = NULL,
       updated_at = excluded.updated_at`,
  ).run(userId, serviceName, now);
}

export function markVerified(userId: string, serviceName: string): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO service_activation
       (user_id, service_name, credential_only, adapter_error, verified, probe_verified, verified_at, updated_at)
     VALUES (?, ?, 0, NULL, 1, 1, ?, ?)
     ON CONFLICT(user_id, service_name) DO UPDATE SET
       credential_only = 0,
       adapter_error = NULL,
       verified = 1,
       probe_verified = 1,
       verified_at = excluded.verified_at,
       updated_at = excluded.updated_at`,
  ).run(userId, serviceName, now, now);
}

/**
 * Révoque la preuve utilisateur en même temps que ses identifiants.
 * Une suppression de secret ne doit jamais laisser une ancienne sonde verte.
 */
export function clearServiceHonesty(userId: string, serviceName: string): boolean {
  const result = db
    .prepare("DELETE FROM service_activation WHERE user_id=? AND service_name=?")
    .run(userId, serviceName);
  return result.changes > 0;
}

export function getServiceHonesty(userId: string, serviceName: string): ServiceHonesty {
  const row = db
    .prepare(
      `SELECT credential_only, adapter_error, verified, probe_verified, verified_at
         FROM service_activation WHERE user_id=? AND service_name=?`,
    )
    .get(userId, serviceName) as
    | {
        credential_only: number;
        adapter_error: string | null;
        verified: number;
        probe_verified: number;
        verified_at: string | null;
      }
    | undefined;
  return rowToHonesty(row);
}

export function listServiceHonesty(userId: string): Map<string, ServiceHonesty> {
  const rows = db
    .prepare(
      `SELECT service_name, credential_only, adapter_error, verified, probe_verified, verified_at
         FROM service_activation WHERE user_id=?`,
    )
    .all(userId) as Array<{
    service_name: string;
    credential_only: number;
    adapter_error: string | null;
    verified: number;
    probe_verified: number;
    verified_at: string | null;
  }>;
  return new Map(rows.map((r) => [r.service_name, rowToHonesty(r)]));
}
