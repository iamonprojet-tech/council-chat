// Spec 025 §2 : tables du courtier ; aucun module serveur ne l'importe encore (gate OFF). §2.4 : PR 16.
import { db } from "../db.ts";
import { LIVE_EFFECT_STATUSES } from "./types.ts";

db.exec(`
  CREATE TABLE IF NOT EXISTS broker_effects (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, kind_version INTEGER NOT NULL,
    payload_json TEXT NOT NULL, target_json TEXT NOT NULL, account_json TEXT NOT NULL,
    origin_json TEXT NOT NULL, simulation INTEGER NOT NULL CHECK (simulation IN (0,1)),
    render_version INTEGER NOT NULL, envelope_hash TEXT NOT NULL, dedup_key TEXT NOT NULL,
    status TEXT NOT NULL, status_reason TEXT, superseded_by TEXT,
    created_at TEXT NOT NULL, expires_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ux_broker_effects_dedup_live
    ON broker_effects(dedup_key) WHERE status IN (${LIVE_EFFECT_STATUSES.map((s) => `'${s}'`).join(",")});
  CREATE TABLE IF NOT EXISTS broker_authorizations (
    id TEXT PRIMARY KEY, effect_id TEXT NOT NULL REFERENCES broker_effects(id),
    envelope_hash TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('individuelle','programmee','derivee')),
    not_before TEXT NOT NULL, not_after TEXT NOT NULL, approver_json TEXT NOT NULL, instance_id TEXT NOT NULL,
    key_version INTEGER NOT NULL, restore_epoch INTEGER NOT NULL, revocation_epoch INTEGER NOT NULL,
    signature TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active','consommee','revoquee','expiree')),
    created_at TEXT NOT NULL, consumed_at TEXT, revoked_reason TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS ux_broker_authorizations_active
    ON broker_authorizations(effect_id) WHERE status = 'active';
  CREATE TABLE IF NOT EXISTS broker_executions (
    id TEXT PRIMARY KEY, authorization_id TEXT NOT NULL UNIQUE REFERENCES broker_authorizations(id),
    effect_id TEXT NOT NULL REFERENCES broker_effects(id), seq INTEGER NOT NULL UNIQUE,
    state TEXT NOT NULL, refusal_code TEXT,
    worker_id TEXT NOT NULL, lease_gen INTEGER NOT NULL, lease_until TEXT NOT NULL,
    reserved_at TEXT NOT NULL, call_started_at TEXT, finished_at TEXT,
    live_target_hash TEXT, post_check_json TEXT, external_ref_json TEXT, evidence_json TEXT
  );
  CREATE TABLE IF NOT EXISTS broker_state (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
  INSERT OR IGNORE INTO broker_state (name, value) VALUES ('revocation_epoch', 0), ('key_version', 1);
`);
