import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { canonicalJson, sha256Canonical, type JsonValue } from "./canonical.ts";

export const FOUNDATION_MIGRATION_ID = "v3.29.001-continuity-foundation";
export const RUNTIME_MIGRATION_ID = "v3.29.002-continuity-runtime";
export const RECOVERY_CLOSURE_MIGRATION_ID = "v3.29.003-recovery-semantics-closure";
export const MODE_GATE_MIGRATION_ID = "v3.29.004-continuity-mode-gate";

interface ReversibleMigration {
  id: string;
  up: readonly string[];
  down: readonly string[];
  dataTables: readonly string[];
}

// Variante autonome du trigger Foundation. La migration Runtime remplace ce
// trigger par sa version renforcée qui consulte writers/receipts ; son down
// doit restaurer cette version après avoir supprimé les tables Runtime.
const FOUNDATION_CONTRACT_STATUS_GUARD = `CREATE TRIGGER continuity_contract_status_guard
  BEFORE UPDATE OF status, activated_at, activation_confirm_id ON continuity_contracts
  WHEN (OLD.status='DRAFT' AND NEW.status NOT IN ('DRAFT','ACTIVE'))
    OR (OLD.status='ACTIVE' AND NEW.status NOT IN ('ACTIVE','SUPERSEDED'))
    OR (OLD.status='SUPERSEDED' AND NEW.status != 'SUPERSEDED')
    OR (OLD.status='DRAFT' AND NEW.status='DRAFT' AND (
         NEW.activated_at IS NOT NULL OR NEW.activation_confirm_id IS NOT NULL))
    OR (OLD.status='DRAFT' AND NEW.status='ACTIVE' AND (
         NEW.activated_at IS NULL OR NEW.activation_confirm_id IS NULL
         OR NOT EXISTS (
           SELECT 1 FROM tools_pending_confirm c
           WHERE c.id=NEW.activation_confirm_id
             AND c.tool_id='continuity.contract.activate'
             AND c.status='used'
         )))
    OR (OLD.status='ACTIVE' AND NEW.status='SUPERSEDED' AND NOT EXISTS (
         SELECT 1 FROM continuity_contracts successor
         JOIN tools_pending_confirm approval
           ON approval.tool_id='continuity.contract.activate'
          AND approval.status='used'
          AND json_extract(approval.args_json, '$.args.contract_id')=successor.contract_id
          AND json_extract(approval.args_json, '$.args.contract_sha256')=successor.contract_sha256
         WHERE successor.mission_id=OLD.mission_id
           AND successor.status='DRAFT'
           AND successor.supersedes_contract_id=OLD.contract_id
           AND successor.version=OLD.version+1
       ))
    OR (OLD.status IN ('ACTIVE','SUPERSEDED') AND (
         NEW.activated_at IS NOT OLD.activated_at
         OR NEW.activation_confirm_id IS NOT OLD.activation_confirm_id))
  BEGIN SELECT RAISE(ABORT, 'Mission Contract status transition is immutable'); END`;

const FOUNDATION: ReversibleMigration = {
  id: FOUNDATION_MIGRATION_ID,
  up: [
    `CREATE TABLE continuity_contracts (
      contract_id                 TEXT PRIMARY KEY,
      mission_id                  TEXT NOT NULL REFERENCES engine_runs(id) ON DELETE RESTRICT,
      project_id                  TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
      version                     INTEGER NOT NULL CHECK(version > 0),
      objective                   TEXT NOT NULL CHECK(length(objective) > 0),
      scope_json                  TEXT NOT NULL CHECK(json_valid(scope_json) AND json_type(scope_json)='array'),
      out_of_scope_json           TEXT NOT NULL CHECK(json_valid(out_of_scope_json) AND json_type(out_of_scope_json)='array'),
      immutable_constraints_json  TEXT NOT NULL CHECK(json_valid(immutable_constraints_json) AND json_type(immutable_constraints_json)='array'),
      forbidden_actions_json      TEXT NOT NULL CHECK(json_valid(forbidden_actions_json) AND json_type(forbidden_actions_json)='array'),
      definition_of_done_json     TEXT NOT NULL CHECK(json_valid(definition_of_done_json) AND json_type(definition_of_done_json)='array'),
      acceptance_tests_json       TEXT NOT NULL CHECK(json_valid(acceptance_tests_json) AND json_type(acceptance_tests_json)='array'),
      budget_policy_json          TEXT NOT NULL CHECK(json_valid(budget_policy_json) AND json_type(budget_policy_json)='object'),
      human_approval_policy_json  TEXT NOT NULL CHECK(json_valid(human_approval_policy_json) AND json_type(human_approval_policy_json)='object'),
      status                      TEXT NOT NULL CHECK(status IN ('DRAFT','ACTIVE','SUPERSEDED')),
      contract_sha256             TEXT NOT NULL CHECK(length(contract_sha256) = 64 AND contract_sha256 NOT GLOB '*[^0-9a-f]*'),
      activated_at                TEXT,
      activation_confirm_id       TEXT REFERENCES tools_pending_confirm(id) ON DELETE RESTRICT,
      supersedes_contract_id      TEXT,
      created_at                  TEXT NOT NULL,
      UNIQUE(mission_id, version),
      UNIQUE(contract_id, mission_id),
      UNIQUE(activation_confirm_id),
      FOREIGN KEY(supersedes_contract_id, mission_id)
        REFERENCES continuity_contracts(contract_id, mission_id) ON DELETE RESTRICT,
      CHECK(
        (status='DRAFT' AND activated_at IS NULL AND activation_confirm_id IS NULL)
        OR
        (status IN ('ACTIVE','SUPERSEDED') AND activated_at IS NOT NULL AND activation_confirm_id IS NOT NULL)
      )
    )`,
    `CREATE UNIQUE INDEX continuity_contracts_one_active
       ON continuity_contracts(mission_id) WHERE status='ACTIVE'`,
    `CREATE INDEX continuity_contracts_project
       ON continuity_contracts(project_id, version)`,
    `CREATE TABLE continuity_memory_qualifications (
      memory_id             TEXT PRIMARY KEY REFERENCES memory_items(id) ON DELETE RESTRICT,
      tier                  TEXT NOT NULL CHECK(tier IN ('CORE','VERIFIED')),
      evidence_ref_json     TEXT NOT NULL CHECK(json_valid(evidence_ref_json) AND json_type(evidence_ref_json)='array'),
      content_sha256        TEXT NOT NULL CHECK(length(content_sha256) = 64 AND content_sha256 NOT GLOB '*[^0-9a-f]*'),
      confirmation_id       TEXT NOT NULL UNIQUE REFERENCES tools_pending_confirm(id) ON DELETE RESTRICT,
      qualified_by          TEXT NOT NULL CHECK(length(qualified_by) > 0),
      qualified_at          TEXT NOT NULL
    )`,
    `CREATE TABLE continuity_capsules (
      capsule_id          TEXT PRIMARY KEY,
      mission_id          TEXT NOT NULL REFERENCES engine_runs(id) ON DELETE RESTRICT,
      parent_capsule_id   TEXT,
      contract_id         TEXT NOT NULL,
      contract_sha256     TEXT NOT NULL CHECK(length(contract_sha256) = 64),
      source_event_cursor INTEGER NOT NULL CHECK(source_event_cursor >= 0),
      payload_json        TEXT NOT NULL CHECK(json_valid(payload_json) AND json_type(payload_json)='object'),
      capsule_sha256      TEXT NOT NULL UNIQUE CHECK(length(capsule_sha256) = 64 AND capsule_sha256 NOT GLOB '*[^0-9a-f]*'),
      created_at          TEXT NOT NULL,
      UNIQUE(capsule_id, mission_id),
      UNIQUE(parent_capsule_id),
      FOREIGN KEY(parent_capsule_id, mission_id)
        REFERENCES continuity_capsules(capsule_id, mission_id) ON DELETE RESTRICT,
      FOREIGN KEY(contract_id, mission_id)
        REFERENCES continuity_contracts(contract_id, mission_id) ON DELETE RESTRICT
    )`,
    `CREATE UNIQUE INDEX continuity_capsules_one_root
       ON continuity_capsules(mission_id) WHERE parent_capsule_id IS NULL`,
    `CREATE INDEX continuity_capsules_mission
       ON continuity_capsules(mission_id, source_event_cursor DESC, capsule_id)`,
    `CREATE TRIGGER continuity_contract_insert_draft_only
       BEFORE INSERT ON continuity_contracts
       WHEN NEW.status != 'DRAFT'
       BEGIN SELECT RAISE(ABORT, 'Mission Contract must be inserted as DRAFT'); END`,
    `CREATE TRIGGER continuity_contract_content_immutable
       BEFORE UPDATE ON continuity_contracts
       WHEN (
         NEW.contract_id IS NOT OLD.contract_id OR
         NEW.mission_id IS NOT OLD.mission_id OR
         NEW.project_id IS NOT OLD.project_id OR
         NEW.version IS NOT OLD.version OR
         NEW.objective IS NOT OLD.objective OR
         NEW.scope_json IS NOT OLD.scope_json OR
         NEW.out_of_scope_json IS NOT OLD.out_of_scope_json OR
         NEW.immutable_constraints_json IS NOT OLD.immutable_constraints_json OR
         NEW.forbidden_actions_json IS NOT OLD.forbidden_actions_json OR
         NEW.definition_of_done_json IS NOT OLD.definition_of_done_json OR
         NEW.acceptance_tests_json IS NOT OLD.acceptance_tests_json OR
         NEW.budget_policy_json IS NOT OLD.budget_policy_json OR
         NEW.human_approval_policy_json IS NOT OLD.human_approval_policy_json OR
         NEW.contract_sha256 IS NOT OLD.contract_sha256 OR
         NEW.supersedes_contract_id IS NOT OLD.supersedes_contract_id OR
         NEW.created_at IS NOT OLD.created_at
       )
       BEGIN SELECT RAISE(ABORT, 'Mission Contract content is immutable'); END`,
    `CREATE TRIGGER continuity_contract_status_guard
       BEFORE UPDATE OF status, activated_at, activation_confirm_id ON continuity_contracts
       WHEN (OLD.status='DRAFT' AND NEW.status NOT IN ('DRAFT','ACTIVE'))
         OR (OLD.status='ACTIVE' AND NEW.status NOT IN ('ACTIVE','SUPERSEDED'))
         OR (OLD.status='SUPERSEDED' AND NEW.status != 'SUPERSEDED')
         OR (OLD.status='DRAFT' AND NEW.status='DRAFT' AND (
              NEW.activated_at IS NOT NULL OR NEW.activation_confirm_id IS NOT NULL))
         OR (OLD.status='DRAFT' AND NEW.status='ACTIVE' AND (
              NEW.activated_at IS NULL OR NEW.activation_confirm_id IS NULL
              OR NOT EXISTS (
                SELECT 1 FROM tools_pending_confirm c
                WHERE c.id=NEW.activation_confirm_id
                  AND c.tool_id='continuity.contract.activate'
                  AND c.status='used'
              )))
         OR (OLD.status='ACTIVE' AND NEW.status='SUPERSEDED' AND NOT EXISTS (
              SELECT 1 FROM continuity_contracts successor
              JOIN tools_pending_confirm approval
                ON approval.tool_id='continuity.contract.activate'
               AND approval.status='used'
               AND json_extract(approval.args_json, '$.args.contract_id')=successor.contract_id
               AND json_extract(approval.args_json, '$.args.contract_sha256')=successor.contract_sha256
              WHERE successor.mission_id=OLD.mission_id
                AND successor.status='DRAFT'
                AND successor.supersedes_contract_id=OLD.contract_id
                AND successor.version=OLD.version+1
            ))
         OR (NEW.status IN ('ACTIVE','SUPERSEDED') AND NEW.status IS NOT OLD.status
             AND (
               EXISTS (
                 SELECT 1 FROM continuity_mission_runs r
                 WHERE r.mission_id=OLD.mission_id AND r.access_mode='WRITE'
               )
               OR EXISTS (
                 SELECT 1 FROM continuity_action_receipts receipt
                 WHERE receipt.mission_id=OLD.mission_id AND receipt.status='PREPARED'
               )
             ))
         OR (OLD.status IN ('ACTIVE','SUPERSEDED') AND (
              NEW.activated_at IS NOT OLD.activated_at
              OR NEW.activation_confirm_id IS NOT OLD.activation_confirm_id))
       BEGIN SELECT RAISE(ABORT, 'Mission Contract status transition is immutable'); END`,
    `CREATE TRIGGER continuity_contract_no_delete
       BEFORE DELETE ON continuity_contracts
       WHEN OLD.status IN ('ACTIVE','SUPERSEDED')
       BEGIN SELECT RAISE(ABORT, 'active Mission Contract is immutable'); END`,
    `CREATE TRIGGER continuity_engine_run_project_lock
       BEFORE UPDATE OF project_id ON engine_runs
       WHEN EXISTS (
         SELECT 1 FROM continuity_contracts c WHERE c.mission_id=OLD.id
       ) AND NEW.project_id IS NOT OLD.project_id
       BEGIN SELECT RAISE(ABORT, 'Mission Contract locks engine_run project'); END`,
    `CREATE TRIGGER continuity_capsule_no_update
       BEFORE UPDATE ON continuity_capsules
       BEGIN SELECT RAISE(ABORT, 'Mission Capsule is immutable'); END`,
    `CREATE TRIGGER continuity_capsule_no_delete
       BEFORE DELETE ON continuity_capsules
       BEGIN SELECT RAISE(ABORT, 'Mission Capsule is immutable'); END`,
    `CREATE TRIGGER continuity_memory_qualification_no_update
       BEFORE UPDATE ON continuity_memory_qualifications
       BEGIN SELECT RAISE(ABORT, 'qualified memory is immutable'); END`,
    `CREATE TRIGGER continuity_memory_qualification_no_delete
       BEFORE DELETE ON continuity_memory_qualifications
       BEGIN SELECT RAISE(ABORT, 'qualified memory is immutable'); END`,
    `CREATE TRIGGER continuity_memory_qualification_confirmed
       BEFORE INSERT ON continuity_memory_qualifications
       WHEN NOT EXISTS (
         SELECT 1 FROM tools_pending_confirm c
         WHERE c.id=NEW.confirmation_id
           AND c.tool_id='continuity.memory.qualify'
           AND c.status='used'
           AND json_extract(c.args_json, '$.args.memory_id')=NEW.memory_id
           AND json_extract(c.args_json, '$.args.tier')=NEW.tier
           AND json_extract(c.args_json, '$.args.content_sha256')=NEW.content_sha256
       )
       BEGIN SELECT RAISE(ABORT, 'memory qualification requires signed human confirmation'); END`,
  ],
  down: [
    "DROP TRIGGER IF EXISTS continuity_memory_qualification_confirmed",
    "DROP TRIGGER IF EXISTS continuity_memory_qualification_no_delete",
    "DROP TRIGGER IF EXISTS continuity_memory_qualification_no_update",
    "DROP TRIGGER IF EXISTS continuity_capsule_no_delete",
    "DROP TRIGGER IF EXISTS continuity_capsule_no_update",
    "DROP TRIGGER IF EXISTS continuity_contract_no_delete",
    "DROP TRIGGER IF EXISTS continuity_contract_status_guard",
    "DROP TRIGGER IF EXISTS continuity_contract_content_immutable",
    "DROP TRIGGER IF EXISTS continuity_contract_insert_draft_only",
    "DROP TRIGGER IF EXISTS continuity_engine_run_project_lock",
    "DROP INDEX IF EXISTS continuity_capsules_mission",
    "DROP INDEX IF EXISTS continuity_capsules_one_root",
    "DROP TABLE IF EXISTS continuity_capsules",
    "DROP TABLE IF EXISTS continuity_memory_qualifications",
    "DROP INDEX IF EXISTS continuity_contracts_project",
    "DROP INDEX IF EXISTS continuity_contracts_one_active",
    "DROP TABLE IF EXISTS continuity_contracts",
  ],
  dataTables: [
    "continuity_capsules",
    "continuity_memory_qualifications",
    "continuity_contracts",
  ],
};

const RUNTIME: ReversibleMigration = {
  id: RUNTIME_MIGRATION_ID,
  up: [
    `CREATE TABLE continuity_mission_runs (
      run_id                TEXT PRIMARY KEY,
      mission_id            TEXT NOT NULL REFERENCES engine_runs(id) ON DELETE RESTRICT,
      provider              TEXT NOT NULL CHECK(length(provider)>0),
      cli                   TEXT NOT NULL CHECK(length(cli)>0),
      provider_session_id   TEXT,
      state                 TEXT NOT NULL CHECK(state IN (
                              'CREATED','AWAITING_GATE','ACTIVE','GATE_REJECTED',
                              'INTERRUPTED','COMPLETED','FAILED','QUARANTINED'
                            )),
      access_mode           TEXT NOT NULL CHECK(access_mode IN ('READ_ONLY','WRITE')),
      fencing_token         INTEGER CHECK(fencing_token IS NULL OR fencing_token>0),
      worker_instance_id    TEXT NOT NULL CHECK(length(worker_instance_id)>0),
      worker_pid            INTEGER NOT NULL CHECK(worker_pid>0),
      worker_start_token    TEXT NOT NULL CHECK(length(worker_start_token)>0),
      recovered_from_run_id TEXT,
      started_at            TEXT NOT NULL,
      last_heartbeat_at     TEXT NOT NULL,
      finished_at           TEXT,
      interruption_reason   TEXT,
      UNIQUE(run_id, mission_id),
      FOREIGN KEY(recovered_from_run_id, mission_id)
        REFERENCES continuity_mission_runs(run_id, mission_id) ON DELETE RESTRICT,
      CHECK(
        (access_mode='READ_ONLY' AND fencing_token IS NULL)
        OR (access_mode='WRITE' AND state='ACTIVE' AND fencing_token IS NOT NULL)
      )
    )`,
    `CREATE INDEX continuity_mission_runs_mission
       ON continuity_mission_runs(mission_id, started_at, run_id)`,
    `CREATE UNIQUE INDEX continuity_mission_runs_provider_session
       ON continuity_mission_runs(provider, cli, provider_session_id)
       WHERE provider_session_id IS NOT NULL`,
    `CREATE TABLE continuity_mission_leases (
      mission_id       TEXT PRIMARY KEY REFERENCES engine_runs(id) ON DELETE RESTRICT,
      fencing_token    INTEGER NOT NULL DEFAULT 0 CHECK(fencing_token>=0),
      lease_id         TEXT UNIQUE,
      holder_run_id    TEXT,
      expires_at_ms    INTEGER,
      acquired_at      TEXT,
      renewed_at       TEXT,
      FOREIGN KEY(holder_run_id, mission_id)
        REFERENCES continuity_mission_runs(run_id, mission_id) ON DELETE RESTRICT,
      CHECK(
        (lease_id IS NULL AND holder_run_id IS NULL AND expires_at_ms IS NULL)
        OR
        (lease_id IS NOT NULL AND holder_run_id IS NOT NULL AND expires_at_ms IS NOT NULL)
      )
    )`,
    `CREATE TABLE continuity_lease_events (
      lease_event_id TEXT PRIMARY KEY,
      mission_id     TEXT NOT NULL REFERENCES engine_runs(id) ON DELETE RESTRICT,
      run_id         TEXT NOT NULL,
      lease_id       TEXT NOT NULL,
      fencing_token  INTEGER NOT NULL CHECK(fencing_token>0),
      kind           TEXT NOT NULL CHECK(kind IN ('ACQUIRED','RENEWED','RELEASED','EXPIRED','REJECTED')),
      payload_json   TEXT NOT NULL CHECK(json_valid(payload_json) AND json_type(payload_json)='object'),
      event_sha256   TEXT NOT NULL CHECK(length(event_sha256)=64 AND event_sha256 NOT GLOB '*[^0-9a-f]*'),
      created_at     TEXT NOT NULL,
      FOREIGN KEY(run_id, mission_id)
        REFERENCES continuity_mission_runs(run_id, mission_id) ON DELETE RESTRICT
    )`,
    `CREATE INDEX continuity_lease_events_mission
       ON continuity_lease_events(mission_id, fencing_token, lease_event_id)`,
    `CREATE TABLE continuity_action_receipts (
      mission_id               TEXT NOT NULL REFERENCES engine_runs(id) ON DELETE RESTRICT,
      action_id                TEXT NOT NULL,
      action_key               TEXT NOT NULL CHECK(length(action_key)=64 AND action_key NOT GLOB '*[^0-9a-f]*'),
      request_json             TEXT NOT NULL CHECK(json_valid(request_json) AND json_type(request_json)='object'),
      request_sha256           TEXT NOT NULL CHECK(length(request_sha256)=64 AND request_sha256 NOT GLOB '*[^0-9a-f]*'),
      prepared_by_run_id       TEXT NOT NULL,
      prepared_fencing_token   INTEGER NOT NULL CHECK(prepared_fencing_token>0),
      status                   TEXT NOT NULL CHECK(status IN ('PREPARED','COMPLETED','FAILED','UNKNOWN')),
      result_json              TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
      result_sha256            TEXT CHECK(result_sha256 IS NULL OR (length(result_sha256)=64 AND result_sha256 NOT GLOB '*[^0-9a-f]*')),
      resolution_proof_json    TEXT CHECK(resolution_proof_json IS NULL OR json_valid(resolution_proof_json)),
      prepared_at              TEXT NOT NULL,
      finished_at              TEXT,
      PRIMARY KEY(mission_id, action_id),
      UNIQUE(mission_id, action_key),
      FOREIGN KEY(prepared_by_run_id, mission_id)
        REFERENCES continuity_mission_runs(run_id, mission_id) ON DELETE RESTRICT
    )`,
    `CREATE TABLE continuity_checkpoints (
      checkpoint_id          TEXT PRIMARY KEY,
      mission_id             TEXT NOT NULL REFERENCES engine_runs(id) ON DELETE RESTRICT,
      run_id                 TEXT NOT NULL,
      seq                    INTEGER NOT NULL CHECK(seq>0),
      previous_checkpoint_id TEXT,
      lease_id               TEXT NOT NULL,
      fencing_token          INTEGER NOT NULL CHECK(fencing_token>0),
      capsule_id             TEXT NOT NULL,
      capsule_sha256         TEXT NOT NULL CHECK(length(capsule_sha256)=64 AND capsule_sha256 NOT GLOB '*[^0-9a-f]*'),
      source_event_cursor    INTEGER NOT NULL CHECK(source_event_cursor>=0),
      status                 TEXT NOT NULL CHECK(status IN ('CLEAN','DIRTY_RECOVERABLE','DIRTY_QUARANTINED')),
      storage_state          TEXT NOT NULL CHECK(storage_state IN ('PREPARING','FINALIZED','ABANDONED')),
      payload_json           TEXT NOT NULL CHECK(json_valid(payload_json) AND json_type(payload_json)='object'),
      checkpoint_sha256      TEXT NOT NULL CHECK(length(checkpoint_sha256)=64 AND checkpoint_sha256 NOT GLOB '*[^0-9a-f]*'),
      blob_sha256            TEXT NOT NULL CHECK(length(blob_sha256)=64 AND blob_sha256 NOT GLOB '*[^0-9a-f]*'),
      storage_relpath        TEXT NOT NULL,
      idempotency_key        TEXT NOT NULL CHECK(length(idempotency_key)=64 AND idempotency_key NOT GLOB '*[^0-9a-f]*'),
      created_at             TEXT NOT NULL,
      finalized_at           TEXT,
      abandoned_reason       TEXT,
      UNIQUE(checkpoint_id, mission_id),
      UNIQUE(mission_id, seq),
      UNIQUE(mission_id, idempotency_key),
      FOREIGN KEY(run_id, mission_id)
        REFERENCES continuity_mission_runs(run_id, mission_id) ON DELETE RESTRICT,
      FOREIGN KEY(previous_checkpoint_id, mission_id)
        REFERENCES continuity_checkpoints(checkpoint_id, mission_id) ON DELETE RESTRICT,
      FOREIGN KEY(capsule_id, mission_id)
        REFERENCES continuity_capsules(capsule_id, mission_id) ON DELETE RESTRICT,
      CHECK(
        (storage_state='PREPARING' AND finalized_at IS NULL AND abandoned_reason IS NULL)
        OR (storage_state='FINALIZED' AND finalized_at IS NOT NULL AND abandoned_reason IS NULL)
        OR (storage_state='ABANDONED' AND abandoned_reason IS NOT NULL)
      )
    )`,
    `CREATE TABLE continuity_checkpoint_heads (
      mission_id            TEXT PRIMARY KEY REFERENCES engine_runs(id) ON DELETE RESTRICT,
      current_checkpoint_id TEXT,
      head_generation       INTEGER NOT NULL DEFAULT 0 CHECK(head_generation>=0),
      continuity_status     TEXT NOT NULL CHECK(continuity_status IN ('ACTIVE','RECOVERING','QUARANTINED','COMPLETED')),
      updated_at            TEXT NOT NULL,
      FOREIGN KEY(current_checkpoint_id, mission_id)
        REFERENCES continuity_checkpoints(checkpoint_id, mission_id) ON DELETE RESTRICT
    )`,
    `CREATE TABLE continuity_recoveries (
      recovery_id            TEXT PRIMARY KEY,
      mission_id             TEXT NOT NULL REFERENCES engine_runs(id) ON DELETE RESTRICT,
      previous_run_id        TEXT NOT NULL,
      recovery_run_id        TEXT NOT NULL,
      checkpoint_id          TEXT NOT NULL,
      head_generation        INTEGER NOT NULL CHECK(head_generation>=0),
      rebuilt_capsule_id     TEXT NOT NULL,
      rebuilt_capsule_sha256 TEXT NOT NULL CHECK(length(rebuilt_capsule_sha256)=64 AND rebuilt_capsule_sha256 NOT GLOB '*[^0-9a-f]*'),
      provider               TEXT NOT NULL,
      cli                    TEXT NOT NULL,
      provider_session_id    TEXT,
      raw_comprehension_json TEXT CHECK(raw_comprehension_json IS NULL OR json_valid(raw_comprehension_json)),
      previous_stop_proof_json TEXT NOT NULL CHECK(json_valid(previous_stop_proof_json) AND json_type(previous_stop_proof_json)='object'),
      status                 TEXT NOT NULL CHECK(status IN ('PENDING_GATE','GRANTED','DENIED','QUARANTINED','ABANDONED')),
      created_at             TEXT NOT NULL,
      decided_at             TEXT,
      FOREIGN KEY(previous_run_id, mission_id)
        REFERENCES continuity_mission_runs(run_id, mission_id) ON DELETE RESTRICT,
      FOREIGN KEY(recovery_run_id, mission_id)
        REFERENCES continuity_mission_runs(run_id, mission_id) ON DELETE RESTRICT,
      FOREIGN KEY(checkpoint_id, mission_id)
        REFERENCES continuity_checkpoints(checkpoint_id, mission_id) ON DELETE RESTRICT,
      FOREIGN KEY(rebuilt_capsule_id, mission_id)
        REFERENCES continuity_capsules(capsule_id, mission_id) ON DELETE RESTRICT
    )`,
    `CREATE UNIQUE INDEX continuity_one_pending_recovery
       ON continuity_recoveries(mission_id) WHERE status='PENDING_GATE'`,
    `CREATE TABLE continuity_gate_results (
      gate_result_id  TEXT PRIMARY KEY,
      recovery_id     TEXT NOT NULL UNIQUE REFERENCES continuity_recoveries(recovery_id) ON DELETE RESTRICT,
      mission_id      TEXT NOT NULL REFERENCES engine_runs(id) ON DELETE RESTRICT,
      run_id          TEXT NOT NULL,
      contract_sha256 TEXT NOT NULL CHECK(length(contract_sha256)=64 AND contract_sha256 NOT GLOB '*[^0-9a-f]*'),
      capsule_id      TEXT NOT NULL,
      capsule_sha256  TEXT NOT NULL CHECK(length(capsule_sha256)=64 AND capsule_sha256 NOT GLOB '*[^0-9a-f]*'),
      response_json   TEXT NOT NULL CHECK(json_valid(response_json) AND json_type(response_json)='object'),
      checks_json     TEXT NOT NULL CHECK(json_valid(checks_json) AND json_type(checks_json)='array'),
      passed          INTEGER NOT NULL CHECK(passed IN (0,1)),
      result_sha256   TEXT NOT NULL CHECK(length(result_sha256)=64 AND result_sha256 NOT GLOB '*[^0-9a-f]*'),
      created_at      TEXT NOT NULL,
      FOREIGN KEY(run_id, mission_id)
        REFERENCES continuity_mission_runs(run_id, mission_id) ON DELETE RESTRICT,
      FOREIGN KEY(capsule_id, mission_id)
        REFERENCES continuity_capsules(capsule_id, mission_id) ON DELETE RESTRICT
    )`,
    `CREATE TABLE continuity_shadow_events (
      shadow_event_id TEXT PRIMARY KEY,
      mission_id      TEXT NOT NULL REFERENCES engine_runs(id) ON DELETE RESTRICT,
      run_id          TEXT NOT NULL,
      seq             INTEGER NOT NULL CHECK(seq>0),
      source_key      TEXT NOT NULL,
      kind            TEXT NOT NULL CHECK(kind IN (
                        'run.started','run.finished','run.interrupted','tool.observed',
                        'command.executed','file.modified','test.executed','error.observed',
                        'context.compacted','session.changed','usage.observed','checkpoint.created'
                      )),
      payload_json    TEXT NOT NULL CHECK(json_valid(payload_json) AND json_type(payload_json)='object'),
      payload_sha256  TEXT NOT NULL CHECK(length(payload_sha256)=64 AND payload_sha256 NOT GLOB '*[^0-9a-f]*'),
      source_refs_json TEXT NOT NULL DEFAULT '[]'
                       CHECK(json_valid(source_refs_json) AND json_type(source_refs_json)='array'),
      event_sha256    TEXT NOT NULL CHECK(length(event_sha256)=64 AND event_sha256 NOT GLOB '*[^0-9a-f]*'),
      observed_at     TEXT NOT NULL,
      UNIQUE(run_id, seq),
      UNIQUE(run_id, source_key),
      FOREIGN KEY(run_id, mission_id)
        REFERENCES continuity_mission_runs(run_id, mission_id) ON DELETE RESTRICT
    )`,
    `CREATE INDEX continuity_shadow_timeline
       ON continuity_shadow_events(mission_id, run_id, seq)`,
    `CREATE TABLE continuity_artifacts (
      artifact_id              TEXT PRIMARY KEY,
      mission_id               TEXT NOT NULL REFERENCES engine_runs(id) ON DELETE RESTRICT,
      run_id                   TEXT,
      idempotency_key          TEXT NOT NULL,
      logical_key              TEXT NOT NULL,
      kind                     TEXT NOT NULL CHECK(kind IN ('FILE','DIFF','SNAPSHOT','MANIFEST','TEST_OUTPUT','AUDIT_BUNDLE','PROOF_INPUT')),
      storage_kind             TEXT NOT NULL CHECK(storage_kind IN ('FILE','CONTENT_ADDRESS')),
      storage_ref              TEXT NOT NULL CHECK(length(storage_ref)>0),
      media_type               TEXT NOT NULL,
      byte_size                INTEGER CHECK(byte_size IS NULL OR byte_size>=0),
      content_sha256           TEXT CHECK(content_sha256 IS NULL OR (length(content_sha256)=64 AND content_sha256 NOT GLOB '*[^0-9a-f]*')),
      state                    TEXT NOT NULL CHECK(state IN ('CANDIDATE','VERIFIED','QUARANTINED')),
      source_refs_json         TEXT NOT NULL CHECK(json_valid(source_refs_json) AND json_type(source_refs_json)='array'),
      verification_refs_json  TEXT NOT NULL CHECK(json_valid(verification_refs_json) AND json_type(verification_refs_json)='array'),
      artifact_sha256          TEXT NOT NULL CHECK(length(artifact_sha256)=64 AND artifact_sha256 NOT GLOB '*[^0-9a-f]*'),
      created_at               TEXT NOT NULL,
      UNIQUE(artifact_id, mission_id),
      UNIQUE(mission_id, idempotency_key),
      UNIQUE(mission_id, logical_key),
      FOREIGN KEY(run_id, mission_id)
        REFERENCES continuity_mission_runs(run_id, mission_id) ON DELETE RESTRICT,
      CHECK(state!='VERIFIED' OR (content_sha256 IS NOT NULL AND byte_size IS NOT NULL AND json_array_length(verification_refs_json)>0))
    )`,
    `CREATE TABLE continuity_test_runs (
      test_run_id           TEXT PRIMARY KEY,
      mission_id            TEXT NOT NULL REFERENCES engine_runs(id) ON DELETE RESTRICT,
      run_id                TEXT NOT NULL,
      contract_id           TEXT NOT NULL,
      contract_sha256       TEXT NOT NULL CHECK(length(contract_sha256)=64 AND contract_sha256 NOT GLOB '*[^0-9a-f]*'),
      acceptance_test_id    TEXT,
      idempotency_key       TEXT NOT NULL,
      command_argv_json     TEXT NOT NULL CHECK(json_valid(command_argv_json) AND json_type(command_argv_json)='array' AND json_array_length(command_argv_json)>0),
      cwd_ref               TEXT NOT NULL,
      input_manifest_sha256 TEXT CHECK(input_manifest_sha256 IS NULL OR (length(input_manifest_sha256)=64 AND input_manifest_sha256 NOT GLOB '*[^0-9a-f]*')),
      ran                   INTEGER NOT NULL CHECK(ran IN (0,1)),
      outcome               TEXT NOT NULL CHECK(outcome IN ('PASS','FAIL','ERROR','INTERRUPTED','NOT_RUN')),
      exit_code             INTEGER,
      signal                TEXT,
      timed_out             INTEGER NOT NULL CHECK(timed_out IN (0,1)),
      isolated              INTEGER NOT NULL CHECK(isolated IN (0,1)),
      duration_ms           INTEGER CHECK(duration_ms IS NULL OR duration_ms>=0),
      stdout_truncated      INTEGER NOT NULL CHECK(stdout_truncated IN (0,1)),
      stderr_truncated      INTEGER NOT NULL CHECK(stderr_truncated IN (0,1)),
      output_artifact_id    TEXT,
      source_event_id       TEXT NOT NULL REFERENCES audit_events(id) ON DELETE RESTRICT,
      test_run_sha256       TEXT NOT NULL CHECK(length(test_run_sha256)=64 AND test_run_sha256 NOT GLOB '*[^0-9a-f]*'),
      started_at            TEXT NOT NULL,
      finished_at           TEXT,
      UNIQUE(test_run_id, mission_id),
      UNIQUE(mission_id, idempotency_key),
      FOREIGN KEY(run_id, mission_id)
        REFERENCES continuity_mission_runs(run_id, mission_id) ON DELETE RESTRICT,
      FOREIGN KEY(contract_id, mission_id)
        REFERENCES continuity_contracts(contract_id, mission_id) ON DELETE RESTRICT,
      FOREIGN KEY(output_artifact_id, mission_id)
        REFERENCES continuity_artifacts(artifact_id, mission_id) ON DELETE RESTRICT,
      CHECK((ran=0 AND outcome='NOT_RUN') OR (ran=1 AND outcome!='NOT_RUN')),
      CHECK(outcome!='PASS' OR (ran=1 AND exit_code=0 AND timed_out=0 AND isolated=1 AND finished_at IS NOT NULL AND input_manifest_sha256 IS NOT NULL AND output_artifact_id IS NOT NULL)),
      CHECK(outcome!='NOT_RUN' OR (ran=0 AND exit_code IS NULL AND input_manifest_sha256 IS NULL))
    )`,
    `CREATE TABLE continuity_evidence (
      evidence_id            TEXT PRIMARY KEY,
      mission_id             TEXT NOT NULL REFERENCES engine_runs(id) ON DELETE RESTRICT,
      idempotency_key        TEXT NOT NULL,
      claim_key              TEXT NOT NULL,
      claim_json             TEXT NOT NULL CHECK(json_valid(claim_json) AND json_type(claim_json)='object'),
      classification         TEXT NOT NULL CHECK(classification IN ('VERIFIED','REJECTED','UNPROVEN','QUARANTINED','CANDIDATE')),
      authority_kind         TEXT NOT NULL CHECK(authority_kind IN ('DETERMINISTIC_TEST','ARTIFACT_HASH','CHECKPOINT_HASH','CANONICAL_STATE','CANONICAL_DECISION','AI_REVIEW','SEMANTIC_SUGGESTION')),
      authority_ref_id       TEXT,
      source_refs_json       TEXT NOT NULL CHECK(json_valid(source_refs_json) AND json_type(source_refs_json)='array'),
      supersedes_evidence_id TEXT,
      evidence_sha256        TEXT NOT NULL CHECK(length(evidence_sha256)=64 AND evidence_sha256 NOT GLOB '*[^0-9a-f]*'),
      created_at             TEXT NOT NULL,
      UNIQUE(mission_id, idempotency_key),
      UNIQUE(evidence_id, mission_id),
      FOREIGN KEY(supersedes_evidence_id, mission_id)
        REFERENCES continuity_evidence(evidence_id, mission_id) ON DELETE RESTRICT,
      CHECK(classification!='VERIFIED' OR (authority_kind IN ('DETERMINISTIC_TEST','ARTIFACT_HASH','CHECKPOINT_HASH') AND authority_ref_id IS NOT NULL AND json_array_length(source_refs_json)>0)),
      CHECK(authority_kind NOT IN ('AI_REVIEW','SEMANTIC_SUGGESTION') OR classification IN ('CANDIDATE','UNPROVEN'))
    )`,
    `CREATE UNIQUE INDEX continuity_evidence_single_successor
       ON continuity_evidence(supersedes_evidence_id) WHERE supersedes_evidence_id IS NOT NULL`,
    `CREATE TRIGGER continuity_mission_run_write_guard
       BEFORE UPDATE OF access_mode, fencing_token, state ON continuity_mission_runs
       WHEN NEW.access_mode='WRITE' AND NOT EXISTS (
         SELECT 1 FROM continuity_mission_leases l
         WHERE l.mission_id=NEW.mission_id AND l.holder_run_id=NEW.run_id
           AND l.fencing_token=NEW.fencing_token AND l.lease_id IS NOT NULL
       )
       BEGIN SELECT RAISE(ABORT, 'WRITE requires matching fenced lease'); END`,
    `CREATE TRIGGER continuity_mission_run_insert_guard
       BEFORE INSERT ON continuity_mission_runs
       WHEN NEW.access_mode!='READ_ONLY' OR NEW.fencing_token IS NOT NULL
       BEGIN SELECT RAISE(ABORT, 'mission run must start READ_ONLY'); END`,
    `CREATE TRIGGER continuity_mission_run_identity_immutable
       BEFORE UPDATE ON continuity_mission_runs
       WHEN NEW.run_id IS NOT OLD.run_id OR NEW.mission_id IS NOT OLD.mission_id
         OR NEW.provider IS NOT OLD.provider OR NEW.cli IS NOT OLD.cli
         OR NEW.worker_instance_id IS NOT OLD.worker_instance_id
         OR NEW.worker_pid IS NOT OLD.worker_pid
         OR NEW.worker_start_token IS NOT OLD.worker_start_token
         OR NEW.recovered_from_run_id IS NOT OLD.recovered_from_run_id
         OR NEW.started_at IS NOT OLD.started_at
       BEGIN SELECT RAISE(ABORT, 'mission run identity is immutable'); END`,
    `CREATE TRIGGER continuity_lease_event_no_update BEFORE UPDATE ON continuity_lease_events
       BEGIN SELECT RAISE(ABORT, 'lease event is append-only'); END`,
    `CREATE TRIGGER continuity_lease_event_no_delete BEFORE DELETE ON continuity_lease_events
       BEGIN SELECT RAISE(ABORT, 'lease event is append-only'); END`,
    `CREATE TRIGGER continuity_checkpoint_content_immutable
       BEFORE UPDATE ON continuity_checkpoints
       WHEN NEW.checkpoint_id IS NOT OLD.checkpoint_id OR NEW.mission_id IS NOT OLD.mission_id
         OR NEW.run_id IS NOT OLD.run_id OR NEW.seq IS NOT OLD.seq
         OR NEW.previous_checkpoint_id IS NOT OLD.previous_checkpoint_id
         OR NEW.lease_id IS NOT OLD.lease_id OR NEW.fencing_token IS NOT OLD.fencing_token
         OR NEW.capsule_id IS NOT OLD.capsule_id OR NEW.capsule_sha256 IS NOT OLD.capsule_sha256
         OR NEW.source_event_cursor IS NOT OLD.source_event_cursor OR NEW.status IS NOT OLD.status
         OR NEW.payload_json IS NOT OLD.payload_json OR NEW.checkpoint_sha256 IS NOT OLD.checkpoint_sha256
         OR NEW.blob_sha256 IS NOT OLD.blob_sha256 OR NEW.storage_relpath IS NOT OLD.storage_relpath
         OR NEW.idempotency_key IS NOT OLD.idempotency_key OR NEW.created_at IS NOT OLD.created_at
       BEGIN SELECT RAISE(ABORT, 'checkpoint content is immutable'); END`,
    `CREATE TRIGGER continuity_checkpoint_final_no_update
       BEFORE UPDATE ON continuity_checkpoints WHEN OLD.storage_state='FINALIZED'
       BEGIN SELECT RAISE(ABORT, 'finalized checkpoint is immutable'); END`,
    `CREATE TRIGGER continuity_checkpoint_storage_transition_guard
       BEFORE UPDATE OF storage_state ON continuity_checkpoints
       WHEN OLD.storage_state!='PREPARING'
         OR NEW.storage_state NOT IN ('FINALIZED','ABANDONED')
       BEGIN SELECT RAISE(ABORT, 'invalid checkpoint storage transition'); END`,
    `CREATE TRIGGER continuity_checkpoint_no_delete
       BEFORE DELETE ON continuity_checkpoints
       BEGIN SELECT RAISE(ABORT, 'checkpoint is append-only'); END`,
    `CREATE TRIGGER continuity_head_promote_guard
       BEFORE UPDATE OF current_checkpoint_id ON continuity_checkpoint_heads
       WHEN NEW.current_checkpoint_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM continuity_checkpoints c
         WHERE c.checkpoint_id=NEW.current_checkpoint_id AND c.mission_id=NEW.mission_id
           AND c.storage_state='FINALIZED' AND c.status!='DIRTY_QUARANTINED'
       )
       BEGIN SELECT RAISE(ABORT, 'checkpoint head requires finalized non-quarantined state'); END`,
    `CREATE TRIGGER continuity_head_insert_guard
       BEFORE INSERT ON continuity_checkpoint_heads
       WHEN NEW.current_checkpoint_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM continuity_checkpoints c
         WHERE c.checkpoint_id=NEW.current_checkpoint_id AND c.mission_id=NEW.mission_id
           AND c.storage_state='FINALIZED' AND c.status!='DIRTY_QUARANTINED'
       )
       BEGIN SELECT RAISE(ABORT, 'checkpoint head requires finalized non-quarantined state'); END`,
    `CREATE TRIGGER continuity_head_generation_guard
       BEFORE UPDATE ON continuity_checkpoint_heads
       WHEN (NEW.current_checkpoint_id IS OLD.current_checkpoint_id AND NEW.head_generation!=OLD.head_generation)
         OR (NEW.current_checkpoint_id IS NOT OLD.current_checkpoint_id AND NEW.head_generation!=OLD.head_generation+1)
       BEGIN SELECT RAISE(ABORT, 'checkpoint head generation must be monotone'); END`,
    `CREATE TRIGGER continuity_recovery_content_immutable
       BEFORE UPDATE ON continuity_recoveries
       WHEN NEW.recovery_id IS NOT OLD.recovery_id OR NEW.mission_id IS NOT OLD.mission_id
         OR NEW.previous_run_id IS NOT OLD.previous_run_id OR NEW.recovery_run_id IS NOT OLD.recovery_run_id
         OR NEW.checkpoint_id IS NOT OLD.checkpoint_id OR NEW.head_generation IS NOT OLD.head_generation
         OR NEW.rebuilt_capsule_id IS NOT OLD.rebuilt_capsule_id
         OR NEW.rebuilt_capsule_sha256 IS NOT OLD.rebuilt_capsule_sha256
         OR NEW.provider IS NOT OLD.provider OR NEW.cli IS NOT OLD.cli
         OR NEW.previous_stop_proof_json IS NOT OLD.previous_stop_proof_json
         OR NEW.created_at IS NOT OLD.created_at
       BEGIN SELECT RAISE(ABORT, 'recovery content is immutable'); END`,
    `CREATE TRIGGER continuity_recovery_transition_guard
       BEFORE UPDATE OF status ON continuity_recoveries
       WHEN OLD.status!='PENDING_GATE' OR NEW.status NOT IN ('GRANTED','DENIED','QUARANTINED','ABANDONED')
       BEGIN SELECT RAISE(ABORT, 'invalid recovery status transition'); END`,
    `CREATE TRIGGER continuity_recovery_session_once
       BEFORE UPDATE OF provider_session_id, raw_comprehension_json ON continuity_recoveries
       WHEN OLD.provider_session_id IS NOT NULL OR OLD.raw_comprehension_json IS NOT NULL
         OR NEW.provider_session_id IS NULL OR NEW.raw_comprehension_json IS NULL
       BEGIN SELECT RAISE(ABORT, 'recovery session may be persisted exactly once'); END`,
    `CREATE TRIGGER continuity_recovery_no_delete BEFORE DELETE ON continuity_recoveries
       BEGIN SELECT RAISE(ABORT, 'recovery is append-only'); END`,
    `CREATE TRIGGER continuity_action_terminal_immutable
       BEFORE UPDATE ON continuity_action_receipts WHEN OLD.status IN ('COMPLETED','FAILED','UNKNOWN')
       BEGIN SELECT RAISE(ABORT, 'terminal action receipt is immutable'); END`,
    `CREATE TRIGGER continuity_action_no_delete
       BEFORE DELETE ON continuity_action_receipts
       BEGIN SELECT RAISE(ABORT, 'action receipt is append-only'); END`,
    `CREATE TRIGGER continuity_gate_no_update BEFORE UPDATE ON continuity_gate_results
       BEGIN SELECT RAISE(ABORT, 'gate result is immutable'); END`,
    `CREATE TRIGGER continuity_gate_no_delete BEFORE DELETE ON continuity_gate_results
       BEGIN SELECT RAISE(ABORT, 'gate result is immutable'); END`,
    `CREATE TRIGGER continuity_shadow_no_update BEFORE UPDATE ON continuity_shadow_events
       BEGIN SELECT RAISE(ABORT, 'shadow event is append-only'); END`,
    `CREATE TRIGGER continuity_shadow_no_delete BEFORE DELETE ON continuity_shadow_events
       BEGIN SELECT RAISE(ABORT, 'shadow event is append-only'); END`,
    `CREATE TRIGGER continuity_artifact_no_update BEFORE UPDATE ON continuity_artifacts
       BEGIN SELECT RAISE(ABORT, 'artifact is append-only'); END`,
    `CREATE TRIGGER continuity_artifact_no_delete BEFORE DELETE ON continuity_artifacts
       BEGIN SELECT RAISE(ABORT, 'artifact is append-only'); END`,
    `CREATE TRIGGER continuity_test_pass_guard
       BEFORE INSERT ON continuity_test_runs
       WHEN NEW.outcome='PASS' AND NOT EXISTS (
         SELECT 1 FROM continuity_artifacts a
         JOIN continuity_contracts c
           ON c.contract_id=NEW.contract_id AND c.mission_id=NEW.mission_id
         WHERE a.artifact_id=NEW.output_artifact_id AND a.mission_id=NEW.mission_id
           AND a.state='VERIFIED' AND a.content_sha256 IS NOT NULL
           AND c.status='ACTIVE' AND c.contract_sha256=NEW.contract_sha256
           AND NEW.stdout_truncated=0 AND NEW.stderr_truncated=0
       )
       BEGIN SELECT RAISE(ABORT, 'PASS requires verified output artifact'); END`,
    `CREATE TRIGGER continuity_test_no_update BEFORE UPDATE ON continuity_test_runs
       BEGIN SELECT RAISE(ABORT, 'test run is append-only'); END`,
    `CREATE TRIGGER continuity_test_no_delete BEFORE DELETE ON continuity_test_runs
       BEGIN SELECT RAISE(ABORT, 'test run is append-only'); END`,
    `CREATE TRIGGER continuity_evidence_no_update BEFORE UPDATE ON continuity_evidence
       BEGIN SELECT RAISE(ABORT, 'evidence is append-only'); END`,
    `CREATE TRIGGER continuity_evidence_no_delete BEFORE DELETE ON continuity_evidence
       BEGIN SELECT RAISE(ABORT, 'evidence is append-only'); END`,
    `CREATE TRIGGER continuity_verified_test_evidence_guard
       BEFORE INSERT ON continuity_evidence
       WHEN NEW.classification='VERIFIED' AND NEW.authority_kind='DETERMINISTIC_TEST'
         AND NOT EXISTS (
           SELECT 1 FROM continuity_test_runs t
           JOIN continuity_artifacts a ON a.artifact_id=t.output_artifact_id AND a.mission_id=t.mission_id
           JOIN continuity_contracts c ON c.contract_id=t.contract_id AND c.mission_id=t.mission_id
           WHERE t.test_run_id=NEW.authority_ref_id AND t.mission_id=NEW.mission_id
             AND t.ran=1 AND t.outcome='PASS' AND t.exit_code=0
             AND t.timed_out=0 AND t.isolated=1 AND t.stdout_truncated=0 AND t.stderr_truncated=0
             AND a.state='VERIFIED' AND c.status='ACTIVE' AND c.contract_sha256=t.contract_sha256
             AND (
               NEW.claim_key='test:' || t.acceptance_test_id
               OR EXISTS (
                 SELECT 1
                 FROM json_each(c.definition_of_done_json) criterion,
                      json_each(json_extract(criterion.value,'$.acceptance_test_ids')) mapped_test
                 WHERE NEW.claim_key='criterion:' || json_extract(criterion.value,'$.criterion_id')
                   AND mapped_test.value=t.acceptance_test_id
               )
             )
             AND EXISTS (
               SELECT 1 FROM json_each(NEW.source_refs_json) ref
               WHERE json_extract(ref.value,'$.test_run_id')=t.test_run_id
             )
         )
       BEGIN SELECT RAISE(ABORT, 'VERIFIED test evidence requires canonical PASS'); END`,
    `CREATE TRIGGER continuity_verified_artifact_evidence_guard
       BEFORE INSERT ON continuity_evidence
       WHEN NEW.classification='VERIFIED' AND NEW.authority_kind='ARTIFACT_HASH'
         AND NOT EXISTS (
           SELECT 1 FROM continuity_artifacts a
           WHERE a.artifact_id=NEW.authority_ref_id AND a.mission_id=NEW.mission_id
             AND a.state='VERIFIED' AND a.content_sha256 IS NOT NULL
         )
       BEGIN SELECT RAISE(ABORT, 'VERIFIED artifact evidence requires canonical artifact'); END`,
    `CREATE TRIGGER continuity_verified_checkpoint_evidence_guard
       BEFORE INSERT ON continuity_evidence
       WHEN NEW.classification='VERIFIED' AND NEW.authority_kind='CHECKPOINT_HASH'
         AND NOT EXISTS (
           SELECT 1 FROM continuity_checkpoints c
           WHERE c.checkpoint_id=NEW.authority_ref_id AND c.mission_id=NEW.mission_id
             AND c.storage_state='FINALIZED' AND c.status!='DIRTY_QUARANTINED'
         )
       BEGIN SELECT RAISE(ABORT, 'VERIFIED checkpoint evidence requires canonical checkpoint'); END`,
    `CREATE TRIGGER continuity_engine_done_guard
       BEFORE UPDATE OF status ON engine_runs
       WHEN NEW.status='done' AND EXISTS (
         SELECT 1 FROM continuity_contracts c WHERE c.mission_id=NEW.id AND c.status='ACTIVE'
       ) AND (
         EXISTS (
           SELECT 1 FROM continuity_contracts c, json_each(c.definition_of_done_json) criterion
           WHERE c.mission_id=NEW.id AND c.status='ACTIVE'
             AND json_extract(criterion.value,'$.required')=1
             AND NOT EXISTS (
               SELECT 1 FROM continuity_evidence e
               JOIN continuity_test_runs t ON t.test_run_id=e.authority_ref_id AND t.mission_id=e.mission_id
               WHERE e.mission_id=NEW.id AND e.claim_key='criterion:' || json_extract(criterion.value,'$.criterion_id')
                 AND e.classification='VERIFIED' AND e.authority_kind='DETERMINISTIC_TEST'
                 AND t.contract_id=c.contract_id AND t.contract_sha256=c.contract_sha256
                 AND EXISTS (
                   SELECT 1 FROM json_each(json_extract(criterion.value,'$.acceptance_test_ids')) mapped_test
                   WHERE mapped_test.value=t.acceptance_test_id
                 )
                 AND NOT EXISTS (SELECT 1 FROM continuity_evidence successor WHERE successor.supersedes_evidence_id=e.evidence_id)
             )
         ) OR EXISTS (
           SELECT 1 FROM continuity_contracts c, json_each(c.acceptance_tests_json) required_test
           WHERE c.mission_id=NEW.id AND c.status='ACTIVE'
             AND json_extract(required_test.value,'$.required')=1
             AND NOT EXISTS (
               SELECT 1 FROM continuity_evidence e
               JOIN continuity_test_runs t ON t.test_run_id=e.authority_ref_id AND t.mission_id=e.mission_id
               WHERE e.mission_id=NEW.id
                 AND e.claim_key='test:' || json_extract(required_test.value,'$.test_id')
                 AND e.classification='VERIFIED' AND e.authority_kind='DETERMINISTIC_TEST'
                 AND t.acceptance_test_id=json_extract(required_test.value,'$.test_id') AND t.outcome='PASS'
                 AND t.contract_id=c.contract_id AND t.contract_sha256=c.contract_sha256
                 AND NOT EXISTS (SELECT 1 FROM continuity_evidence successor WHERE successor.supersedes_evidence_id=e.evidence_id)
             )
         )
       )
       BEGIN SELECT RAISE(ABORT, 'Mission Contract completion evidence missing'); END`,
  ],
  down: [
    "DROP TRIGGER IF EXISTS continuity_contract_status_guard",
    "DROP TRIGGER IF EXISTS continuity_engine_done_guard",
    "DROP TRIGGER IF EXISTS continuity_verified_checkpoint_evidence_guard",
    "DROP TRIGGER IF EXISTS continuity_verified_artifact_evidence_guard",
    "DROP TRIGGER IF EXISTS continuity_verified_test_evidence_guard",
    "DROP TRIGGER IF EXISTS continuity_evidence_no_delete",
    "DROP TRIGGER IF EXISTS continuity_evidence_no_update",
    "DROP TRIGGER IF EXISTS continuity_test_no_delete",
    "DROP TRIGGER IF EXISTS continuity_test_no_update",
    "DROP TRIGGER IF EXISTS continuity_test_pass_guard",
    "DROP TRIGGER IF EXISTS continuity_artifact_no_delete",
    "DROP TRIGGER IF EXISTS continuity_artifact_no_update",
    "DROP TRIGGER IF EXISTS continuity_shadow_no_delete",
    "DROP TRIGGER IF EXISTS continuity_shadow_no_update",
    "DROP TRIGGER IF EXISTS continuity_gate_no_delete",
    "DROP TRIGGER IF EXISTS continuity_gate_no_update",
    "DROP TRIGGER IF EXISTS continuity_action_no_delete",
    "DROP TRIGGER IF EXISTS continuity_action_terminal_immutable",
    "DROP TRIGGER IF EXISTS continuity_recovery_no_delete",
    "DROP TRIGGER IF EXISTS continuity_recovery_session_once",
    "DROP TRIGGER IF EXISTS continuity_recovery_transition_guard",
    "DROP TRIGGER IF EXISTS continuity_recovery_content_immutable",
    "DROP TRIGGER IF EXISTS continuity_head_generation_guard",
    "DROP TRIGGER IF EXISTS continuity_head_insert_guard",
    "DROP TRIGGER IF EXISTS continuity_head_promote_guard",
    "DROP TRIGGER IF EXISTS continuity_checkpoint_no_delete",
    "DROP TRIGGER IF EXISTS continuity_checkpoint_storage_transition_guard",
    "DROP TRIGGER IF EXISTS continuity_checkpoint_final_no_update",
    "DROP TRIGGER IF EXISTS continuity_checkpoint_content_immutable",
    "DROP TRIGGER IF EXISTS continuity_lease_event_no_delete",
    "DROP TRIGGER IF EXISTS continuity_lease_event_no_update",
    "DROP TRIGGER IF EXISTS continuity_mission_run_identity_immutable",
    "DROP TRIGGER IF EXISTS continuity_mission_run_insert_guard",
    "DROP TRIGGER IF EXISTS continuity_mission_run_write_guard",
    "DROP INDEX IF EXISTS continuity_evidence_single_successor",
    "DROP TABLE IF EXISTS continuity_evidence",
    "DROP TABLE IF EXISTS continuity_test_runs",
    "DROP TABLE IF EXISTS continuity_artifacts",
    "DROP INDEX IF EXISTS continuity_shadow_timeline",
    "DROP TABLE IF EXISTS continuity_shadow_events",
    "DROP TABLE IF EXISTS continuity_gate_results",
    "DROP INDEX IF EXISTS continuity_one_pending_recovery",
    "DROP TABLE IF EXISTS continuity_recoveries",
    "DROP TABLE IF EXISTS continuity_checkpoint_heads",
    "DROP TABLE IF EXISTS continuity_checkpoints",
    "DROP TABLE IF EXISTS continuity_action_receipts",
    "DROP INDEX IF EXISTS continuity_lease_events_mission",
    "DROP TABLE IF EXISTS continuity_lease_events",
    "DROP TABLE IF EXISTS continuity_mission_leases",
    "DROP INDEX IF EXISTS continuity_mission_runs_provider_session",
    "DROP INDEX IF EXISTS continuity_mission_runs_mission",
    "DROP TABLE IF EXISTS continuity_mission_runs",
    FOUNDATION_CONTRACT_STATUS_GUARD,
  ],
  dataTables: [
    "continuity_evidence", "continuity_test_runs", "continuity_artifacts",
    "continuity_shadow_events", "continuity_gate_results", "continuity_recoveries",
    "continuity_checkpoint_heads", "continuity_checkpoints", "continuity_action_receipts",
    "continuity_lease_events", "continuity_mission_leases", "continuity_mission_runs",
  ],
};

const TERMINAL_MISSION_OPERATION_INSERT_GUARD =
  `CREATE TRIGGER continuity_terminal_mission_operation_insert_guard
     BEFORE INSERT ON continuity_operations
     WHEN EXISTS (
       SELECT 1 FROM engine_runs mission
       WHERE mission.id=NEW.mission_id AND mission.status IN ('done','aborted','error')
     ) OR EXISTS (
       SELECT 1 FROM continuity_checkpoint_heads head
       WHERE head.mission_id=NEW.mission_id AND head.continuity_status='COMPLETED'
     ) OR EXISTS (
       SELECT 1 FROM continuity_mission_runs run
       WHERE run.run_id=NEW.run_id AND run.mission_id=NEW.mission_id
         AND (run.state!='ACTIVE' OR run.access_mode!='WRITE')
     )
     BEGIN SELECT RAISE(ABORT, 'run non inscriptible rejects operation (terminal mission rejects operation)'); END`;

const TERMINAL_MISSION_OPERATION_UPDATE_GUARD =
  `CREATE TRIGGER continuity_terminal_mission_operation_update_guard
     BEFORE UPDATE ON continuity_operations
     WHEN EXISTS (
       SELECT 1 FROM engine_runs mission
       WHERE mission.id=NEW.mission_id AND mission.status IN ('done','aborted','error')
     ) OR EXISTS (
       SELECT 1 FROM continuity_checkpoint_heads head
       WHERE head.mission_id=NEW.mission_id AND head.continuity_status='COMPLETED'
     ) OR (NEW.state='PREPARED' AND NOT EXISTS (
       SELECT 1 FROM continuity_mission_runs run
       WHERE run.run_id=NEW.run_id AND run.mission_id=NEW.mission_id
         AND run.state='ACTIVE' AND run.access_mode='WRITE'
     ))
     BEGIN SELECT RAISE(ABORT, 'run non inscriptible rejects operation update'); END`;

const RECOVERY_CLOSURE: ReversibleMigration = {
  id: RECOVERY_CLOSURE_MIGRATION_ID,
  up: [
    `CREATE UNIQUE INDEX continuity_one_live_run
       ON continuity_mission_runs(mission_id)
       WHERE state IN ('CREATED','AWAITING_GATE','ACTIVE')`,
    `CREATE TRIGGER continuity_recovery_initial_status_guard
       BEFORE INSERT ON continuity_recoveries
       WHEN NEW.status!='PENDING_GATE' OR NEW.decided_at IS NOT NULL
       BEGIN SELECT RAISE(ABORT, 'recovery must start PENDING_GATE'); END`,
    `CREATE TRIGGER continuity_recovery_capsule_lineage_insert_guard
       BEFORE INSERT ON continuity_recoveries
       WHEN NEW.rebuilt_capsule_sha256 IS NOT (
         SELECT capsule_sha256 FROM continuity_capsules
         WHERE capsule_id=NEW.rebuilt_capsule_id AND mission_id=NEW.mission_id
       ) OR NOT EXISTS (
         WITH RECURSIVE ancestors(capsule_id, parent_capsule_id) AS (
           SELECT capsule_id, parent_capsule_id FROM continuity_capsules
           WHERE capsule_id=NEW.rebuilt_capsule_id AND mission_id=NEW.mission_id
           UNION ALL
           SELECT parent.capsule_id, parent.parent_capsule_id
           FROM continuity_capsules parent
           JOIN ancestors child ON parent.capsule_id=child.parent_capsule_id
           WHERE parent.mission_id=NEW.mission_id
         )
         SELECT 1 FROM ancestors
         WHERE capsule_id=(
           SELECT capsule_id FROM continuity_checkpoints
           WHERE checkpoint_id=NEW.checkpoint_id AND mission_id=NEW.mission_id
         )
       )
       BEGIN SELECT RAISE(ABORT, 'recovery rebuilt capsule lineage invalid'); END`,
    `CREATE TRIGGER continuity_recovery_checkpoint_lineage_insert_guard
       BEFORE INSERT ON continuity_checkpoints
       WHEN EXISTS (
         SELECT 1 FROM continuity_recoveries recovery
         WHERE recovery.mission_id=NEW.mission_id
           AND recovery.recovery_run_id=NEW.run_id
           AND recovery.status='GRANTED'
           AND (
             NEW.capsule_sha256 IS NOT (
               SELECT capsule_sha256 FROM continuity_capsules
               WHERE capsule_id=NEW.capsule_id AND mission_id=NEW.mission_id
             )
             OR NOT EXISTS (
               WITH RECURSIVE ancestors(capsule_id, parent_capsule_id) AS (
                 SELECT capsule_id, parent_capsule_id FROM continuity_capsules
                 WHERE capsule_id=NEW.capsule_id AND mission_id=NEW.mission_id
                 UNION ALL
                 SELECT parent.capsule_id, parent.parent_capsule_id
                 FROM continuity_capsules parent
                 JOIN ancestors child ON parent.capsule_id=child.parent_capsule_id
                 WHERE parent.mission_id=NEW.mission_id
               )
               SELECT 1 FROM ancestors WHERE capsule_id=recovery.rebuilt_capsule_id
             )
           )
       )
       BEGIN SELECT RAISE(ABORT, 'recovery checkpoint capsule lineage invalid'); END`,
    `CREATE TRIGGER continuity_recovery_checkpoint_lineage_grant_guard
       BEFORE UPDATE OF status ON continuity_recoveries
       WHEN NEW.status='GRANTED' AND (
         NEW.rebuilt_capsule_sha256 IS NOT (
           SELECT capsule_sha256 FROM continuity_capsules
           WHERE capsule_id=NEW.rebuilt_capsule_id AND mission_id=NEW.mission_id
         )
         OR EXISTS (
           SELECT 1 FROM continuity_checkpoints checkpoint
           WHERE checkpoint.mission_id=NEW.mission_id
             AND checkpoint.run_id=NEW.recovery_run_id
             AND (
               checkpoint.capsule_sha256 IS NOT (
                 SELECT capsule_sha256 FROM continuity_capsules
                 WHERE capsule_id=checkpoint.capsule_id AND mission_id=checkpoint.mission_id
               )
               OR NOT EXISTS (
                 WITH RECURSIVE ancestors(capsule_id, parent_capsule_id) AS (
                   SELECT capsule_id, parent_capsule_id FROM continuity_capsules
                   WHERE capsule_id=checkpoint.capsule_id AND mission_id=checkpoint.mission_id
                   UNION ALL
                   SELECT parent.capsule_id, parent.parent_capsule_id
                   FROM continuity_capsules parent
                   JOIN ancestors child ON parent.capsule_id=child.parent_capsule_id
                   WHERE parent.mission_id=checkpoint.mission_id
                 )
                 SELECT 1 FROM ancestors WHERE capsule_id=NEW.rebuilt_capsule_id
               )
             )
         )
       )
       BEGIN SELECT RAISE(ABORT, 'recovery checkpoint capsule lineage invalid at GRANTED'); END`,
    `CREATE TRIGGER continuity_completed_head_immutable
       BEFORE UPDATE ON continuity_checkpoint_heads
       WHEN OLD.continuity_status='COMPLETED' AND (
         NEW.current_checkpoint_id IS NOT OLD.current_checkpoint_id
         OR NEW.head_generation!=OLD.head_generation
         OR NEW.continuity_status IS NOT OLD.continuity_status
       )
       BEGIN SELECT RAISE(ABORT, 'completed checkpoint head is immutable'); END`,
    `CREATE TRIGGER continuity_checkpoint_head_no_delete
       BEFORE DELETE ON continuity_checkpoint_heads
       BEGIN SELECT RAISE(ABORT, 'checkpoint head is durable'); END`,
    `CREATE TRIGGER continuity_engine_done_recovery_guard
       BEFORE UPDATE OF status ON engine_runs
       WHEN NEW.status='done' AND OLD.status IS NOT NEW.status AND EXISTS (
         SELECT 1 FROM continuity_checkpoint_heads head
         WHERE head.mission_id=NEW.id
           AND head.continuity_status IN ('RECOVERING','QUARANTINED')
       )
       BEGIN SELECT RAISE(ABORT, 'engine completion blocked by recovery'); END`,
    `CREATE TRIGGER continuity_checkpoint_head_engine_consistency_insert
       BEFORE INSERT ON continuity_checkpoint_heads
       WHEN (NEW.continuity_status='COMPLETED' AND COALESCE((
                SELECT status FROM engine_runs WHERE id=NEW.mission_id
              ), '')!='done')
         OR (NEW.continuity_status!='COMPLETED' AND (
                SELECT status FROM engine_runs WHERE id=NEW.mission_id
              )='done')
       BEGIN SELECT RAISE(ABORT, 'checkpoint head conflicts with terminal engine'); END`,
    `CREATE TRIGGER continuity_checkpoint_head_engine_consistency_update
       BEFORE UPDATE ON continuity_checkpoint_heads
       WHEN (NEW.continuity_status='COMPLETED' AND COALESCE((
                SELECT status FROM engine_runs WHERE id=NEW.mission_id
              ), '')!='done')
         OR (NEW.continuity_status!='COMPLETED' AND (
                SELECT status FROM engine_runs WHERE id=NEW.mission_id
              )='done')
       BEGIN SELECT RAISE(ABORT, 'checkpoint head conflicts with terminal engine'); END`,
    `CREATE TRIGGER continuity_completed_run_immutable
       BEFORE UPDATE ON continuity_mission_runs
       WHEN OLD.state IN ('GATE_REJECTED','COMPLETED','FAILED','QUARANTINED')
         OR (OLD.state='INTERRUPTED' AND NEW.state NOT IN ('INTERRUPTED','QUARANTINED'))
       BEGIN SELECT RAISE(ABORT, 'terminal run is immutable (completed run is immutable)'); END`,
    `CREATE TRIGGER continuity_terminal_run_artifact_insert_guard
       BEFORE INSERT ON continuity_artifacts
       WHEN (EXISTS (
         SELECT 1 FROM continuity_mission_runs run
         WHERE run.run_id=NEW.run_id AND run.mission_id=NEW.mission_id
           AND (run.state!='ACTIVE' OR run.access_mode!='WRITE')
       ) AND NOT EXISTS (
         SELECT 1 FROM continuity_operations operation
         WHERE operation.mission_id=NEW.mission_id
           AND operation.action_type='continuity.artifact.register'
           AND operation.action_class='RECONCILABLE'
           AND operation.state='EFFECT_OBSERVED'
           AND json_extract(operation.target_json, '$.artifact_id')=NEW.artifact_id
           AND json_extract(operation.target_json, '$.artifact_sha256')=NEW.artifact_sha256
           AND json_extract(operation.target_json, '$.logical_key')=NEW.logical_key
           AND json_extract(operation.target_json, '$.storage_ref')=NEW.storage_ref
           AND json_extract(operation.target_json, '$.content_sha256')=NEW.content_sha256
           AND json_extract(operation.target_json, '$.byte_size')=NEW.byte_size
           AND json_extract(operation.target_json, '$.artifact.mission_id')=NEW.mission_id
           AND json_extract(operation.target_json, '$.artifact.run_id') IS NEW.run_id
           AND json_extract(operation.target_json, '$.artifact.idempotency_key')=NEW.idempotency_key
           AND json_extract(operation.target_json, '$.artifact.logical_key')=NEW.logical_key
           AND json_extract(operation.target_json, '$.artifact.kind')=NEW.kind
           AND json_extract(operation.target_json, '$.artifact.storage_kind')=NEW.storage_kind
           AND json_extract(operation.target_json, '$.artifact.storage_ref')=NEW.storage_ref
           AND json_extract(operation.target_json, '$.artifact.media_type')=NEW.media_type
           AND json_extract(operation.target_json, '$.artifact.byte_size')=NEW.byte_size
           AND json_extract(operation.target_json, '$.artifact.content_sha256')=NEW.content_sha256
           AND json_extract(operation.target_json, '$.artifact.state')=NEW.state
           AND json(json_extract(operation.target_json, '$.artifact.source_references'))
             =json(NEW.source_refs_json)
           AND json(json_extract(operation.target_json, '$.artifact.verification_references'))
             =json(NEW.verification_refs_json)
           AND json_extract(operation.target_json, '$.artifact.created_at')=NEW.created_at
           AND json_extract(operation.effect_evidence_json, '$.storage_ref')=NEW.storage_ref
           AND json_extract(operation.effect_evidence_json, '$.content_sha256')=NEW.content_sha256
           AND json_extract(operation.effect_evidence_json, '$.byte_size')=NEW.byte_size
           AND operation.origin_run_id=NEW.run_id
           AND EXISTS (
             SELECT 1 FROM continuity_mission_runs interrupted
             WHERE interrupted.run_id=operation.origin_run_id
               AND interrupted.mission_id=operation.mission_id
               AND interrupted.state='INTERRUPTED'
           )
           AND (
             operation.run_id=NEW.run_id
             OR EXISTS (
               SELECT 1 FROM continuity_mission_runs writer
               JOIN continuity_mission_leases lease
                 ON lease.mission_id=writer.mission_id
               WHERE writer.run_id=operation.run_id
                 AND writer.mission_id=operation.mission_id
                 AND writer.state='ACTIVE' AND writer.access_mode='WRITE'
                 AND lease.holder_run_id=writer.run_id
                 AND lease.lease_id=operation.lease_id
             )
           )
       )) OR EXISTS (
         SELECT 1 FROM engine_runs mission
         WHERE mission.id=NEW.mission_id AND mission.status IN ('done','aborted','error')
       ) OR EXISTS (
         SELECT 1 FROM continuity_checkpoint_heads head
         WHERE head.mission_id=NEW.mission_id AND head.continuity_status='COMPLETED'
       )
       BEGIN SELECT RAISE(ABORT, 'run non inscriptible rejects artifact (terminal run rejects artifact)'); END`,
    `CREATE TRIGGER continuity_terminal_run_checkpoint_insert_guard
       BEFORE INSERT ON continuity_checkpoints
       WHEN EXISTS (
         SELECT 1 FROM continuity_mission_runs run
         WHERE run.run_id=NEW.run_id AND run.mission_id=NEW.mission_id
           AND (run.state!='ACTIVE' OR run.access_mode!='WRITE')
       ) OR EXISTS (
         SELECT 1 FROM engine_runs mission
         WHERE mission.id=NEW.mission_id AND mission.status IN ('done','aborted','error')
       ) OR EXISTS (
         SELECT 1 FROM continuity_checkpoint_heads head
         WHERE head.mission_id=NEW.mission_id AND head.continuity_status='COMPLETED'
       )
       BEGIN SELECT RAISE(ABORT, 'run non inscriptible rejects checkpoint (terminal run rejects checkpoint)'); END`,
    `CREATE TRIGGER continuity_terminal_run_test_insert_guard
       BEFORE INSERT ON continuity_test_runs
       WHEN EXISTS (
         SELECT 1 FROM continuity_mission_runs run
         WHERE run.run_id=NEW.run_id AND run.mission_id=NEW.mission_id
           AND (run.state!='ACTIVE' OR run.access_mode!='WRITE')
       ) OR EXISTS (
         SELECT 1 FROM engine_runs mission
         WHERE mission.id=NEW.mission_id AND mission.status IN ('done','aborted','error')
       ) OR EXISTS (
         SELECT 1 FROM continuity_checkpoint_heads head
         WHERE head.mission_id=NEW.mission_id AND head.continuity_status='COMPLETED'
       )
       BEGIN SELECT RAISE(ABORT, 'run non inscriptible rejects test (terminal run rejects test)'); END`,
    `CREATE TRIGGER continuity_terminal_mission_action_receipt_insert_guard
       BEFORE INSERT ON continuity_action_receipts
       WHEN EXISTS (
         SELECT 1 FROM engine_runs mission
         WHERE mission.id=NEW.mission_id AND mission.status IN ('done','aborted','error')
       ) OR EXISTS (
         SELECT 1 FROM continuity_checkpoint_heads head
         WHERE head.mission_id=NEW.mission_id AND head.continuity_status='COMPLETED'
       ) OR EXISTS (
         SELECT 1 FROM continuity_mission_runs run
         WHERE run.run_id=NEW.prepared_by_run_id AND run.mission_id=NEW.mission_id
           AND (run.state!='ACTIVE' OR run.access_mode!='WRITE')
       )
       BEGIN SELECT RAISE(ABORT, 'run non inscriptible rejects action receipt (terminal mission rejects action receipt)'); END`,
    `CREATE TRIGGER continuity_terminal_mission_capsule_insert_guard
       BEFORE INSERT ON continuity_capsules
       WHEN EXISTS (
         SELECT 1 FROM engine_runs mission
         WHERE mission.id=NEW.mission_id AND mission.status IN ('done','aborted','error')
       ) OR EXISTS (
         SELECT 1 FROM continuity_checkpoint_heads head
         WHERE head.mission_id=NEW.mission_id AND head.continuity_status='COMPLETED'
       )
       BEGIN SELECT RAISE(ABORT, 'terminal mission rejects capsule'); END`,
    `CREATE TABLE continuity_operations (
      operation_id               TEXT PRIMARY KEY,
      idempotency_key            TEXT NOT NULL,
      project_id                 TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
      mission_id                 TEXT NOT NULL REFERENCES engine_runs(id) ON DELETE RESTRICT,
      run_id                     TEXT NOT NULL,
      origin_run_id              TEXT NOT NULL,
      action_class               TEXT NOT NULL CHECK(action_class IN (
                                   'REPLAY_SAFE','IDEMPOTENT','RECONCILABLE',
                                   'NON_REPLAYABLE','DESTRUCTIVE'
                                 )),
      action_type                TEXT NOT NULL CHECK(length(action_type)>0),
      target_json                TEXT NOT NULL
                                 CHECK(json_valid(target_json) AND json_type(target_json)='object'),
      precondition_hashes_json   TEXT NOT NULL
                                 CHECK(json_valid(precondition_hashes_json)
                                   AND json_type(precondition_hashes_json)='object'),
      lease_id                   TEXT NOT NULL CHECK(length(lease_id)>0),
      state                      TEXT NOT NULL CHECK(state IN (
                                   'PREPARED','STARTED','EFFECT_OBSERVED','COMMITTED',
                                   'UNCERTAIN','QUARANTINED','REJECTED'
                                 )),
      prepared_at                TEXT NOT NULL,
      started_at                 TEXT,
      effect_evidence_json       TEXT
                                 CHECK(effect_evidence_json IS NULL
                                   OR (json_valid(effect_evidence_json)
                                     AND json_type(effect_evidence_json)='object')),
      reconciliation_result_json TEXT
                                 CHECK(reconciliation_result_json IS NULL
                                   OR (json_valid(reconciliation_result_json)
                                     AND json_type(reconciliation_result_json)='object')),
      committed_at               TEXT,
      failure_reason             TEXT,
      UNIQUE(mission_id, idempotency_key),
      UNIQUE(operation_id, mission_id),
      FOREIGN KEY(run_id, mission_id)
        REFERENCES continuity_mission_runs(run_id, mission_id) ON DELETE RESTRICT,
      FOREIGN KEY(origin_run_id, mission_id)
        REFERENCES continuity_mission_runs(run_id, mission_id) ON DELETE RESTRICT,
      CHECK(state!='EFFECT_OBSERVED'
        OR (started_at IS NOT NULL AND effect_evidence_json IS NOT NULL)),
      CHECK(state!='COMMITTED'
        OR (started_at IS NOT NULL AND effect_evidence_json IS NOT NULL AND committed_at IS NOT NULL)),
      CHECK(committed_at IS NULL OR state='COMMITTED')
    )`,
    `CREATE TRIGGER continuity_operation_initial_origin_guard
       BEFORE INSERT ON continuity_operations
       WHEN NEW.origin_run_id IS NOT NEW.run_id
       BEGIN SELECT RAISE(ABORT, 'operation origin must match initial run'); END`,
    `CREATE INDEX continuity_operations_recovery
       ON continuity_operations(mission_id, run_id, state, operation_id)`,
    `CREATE UNIQUE INDEX continuity_operations_artifact_logical
       ON continuity_operations(mission_id, json_extract(target_json, '$.logical_key'))
       WHERE action_type='continuity.artifact.register' AND state!='REJECTED'`,
    TERMINAL_MISSION_OPERATION_INSERT_GUARD,
    TERMINAL_MISSION_OPERATION_UPDATE_GUARD,
    `CREATE TRIGGER continuity_operation_artifact_target_guard
       BEFORE INSERT ON continuity_operations
       WHEN NEW.action_type='continuity.artifact.register' AND (
         json_type(NEW.target_json, '$.logical_key') IS NOT 'text'
         OR json_type(NEW.target_json, '$.artifact_sha256') IS NOT 'text'
         OR json_type(NEW.target_json, '$.content_sha256') IS NOT 'text'
         OR json_type(NEW.target_json, '$.storage_ref') IS NOT 'text'
       )
       BEGIN SELECT RAISE(ABORT, 'artifact operation target incomplete'); END`,
    `CREATE TRIGGER continuity_operation_identity_immutable
       BEFORE UPDATE ON continuity_operations
       WHEN NEW.operation_id IS NOT OLD.operation_id
         OR NEW.idempotency_key IS NOT OLD.idempotency_key
         OR NEW.project_id IS NOT OLD.project_id
         OR NEW.mission_id IS NOT OLD.mission_id
         OR NEW.origin_run_id IS NOT OLD.origin_run_id
         OR NEW.action_class IS NOT OLD.action_class
         OR NEW.action_type IS NOT OLD.action_type
         OR NEW.target_json IS NOT OLD.target_json
         OR NEW.precondition_hashes_json IS NOT OLD.precondition_hashes_json
       BEGIN SELECT RAISE(ABORT, 'operation identity is immutable'); END`,
    `CREATE TRIGGER continuity_operation_attempt_transfer_guard
       BEFORE UPDATE ON continuity_operations
       WHEN (NEW.run_id IS NOT OLD.run_id OR NEW.lease_id IS NOT OLD.lease_id
             OR NEW.prepared_at IS NOT OLD.prepared_at)
         AND NOT (
           OLD.state='REJECTED' AND NEW.state='PREPARED'
           AND json_extract(OLD.reconciliation_result_json, '$.decision') IN (
             'NO_EFFECT_STARTED','AUTO_REPLAY_ALLOWED','EFFECT_ABSENT_RETRY_SAFE'
           )
         )
       BEGIN SELECT RAISE(ABORT, 'operation attempt ownership is immutable'); END`,
    `CREATE TRIGGER continuity_operation_transition_guard
       BEFORE UPDATE OF state ON continuity_operations
       WHEN NOT (
         (OLD.state='PREPARED' AND NEW.state IN ('STARTED','REJECTED','QUARANTINED'))
         OR (OLD.state='STARTED' AND NEW.state IN ('EFFECT_OBSERVED','UNCERTAIN','QUARANTINED'))
         OR (OLD.state='EFFECT_OBSERVED' AND NEW.state IN ('COMMITTED','QUARANTINED'))
         OR (OLD.state='UNCERTAIN' AND NEW.state IN ('EFFECT_OBSERVED','QUARANTINED'))
         OR (OLD.state IN ('STARTED','UNCERTAIN') AND NEW.state='REJECTED' AND (
              (OLD.action_class IN ('REPLAY_SAFE','IDEMPOTENT')
                AND json_extract(NEW.reconciliation_result_json, '$.decision')='AUTO_REPLAY_ALLOWED')
              OR (OLD.action_class='RECONCILABLE'
                AND json_extract(NEW.reconciliation_result_json, '$.decision')='EFFECT_ABSENT_RETRY_SAFE')
            ))
         OR (OLD.state='REJECTED' AND NEW.state='PREPARED'
             AND json_extract(OLD.reconciliation_result_json, '$.decision') IN (
               'NO_EFFECT_STARTED','AUTO_REPLAY_ALLOWED','EFFECT_ABSENT_RETRY_SAFE'
             ))
       )
       BEGIN SELECT RAISE(ABORT, 'invalid operation transition'); END`,
    `CREATE TRIGGER continuity_operation_terminal_immutable
       BEFORE UPDATE ON continuity_operations
       WHEN OLD.state IN ('COMMITTED','QUARANTINED')
       BEGIN SELECT RAISE(ABORT, 'terminal operation is immutable'); END`,
    `CREATE TRIGGER continuity_operation_no_delete
       BEFORE DELETE ON continuity_operations
       BEGIN SELECT RAISE(ABORT, 'operation journal is append-only'); END`,
    `CREATE TRIGGER continuity_operation_contract_guard
       BEFORE UPDATE OF status ON continuity_contracts
       WHEN NEW.status IS NOT OLD.status AND NEW.status IN ('ACTIVE','SUPERSEDED')
         AND EXISTS (
           SELECT 1 FROM continuity_operations operation
           WHERE operation.mission_id=NEW.mission_id
             AND operation.state IN (
               'PREPARED','STARTED','EFFECT_OBSERVED','UNCERTAIN','QUARANTINED'
             )
         )
       BEGIN SELECT RAISE(ABORT, 'operation journal blocks contract transition'); END`,
    `CREATE TRIGGER continuity_operation_clean_checkpoint_insert_guard
       BEFORE INSERT ON continuity_checkpoints
       WHEN NEW.status='CLEAN' AND EXISTS (
         SELECT 1 FROM continuity_operations operation
         WHERE operation.mission_id=NEW.mission_id
           AND operation.state IN (
             'PREPARED','STARTED','EFFECT_OBSERVED','UNCERTAIN','QUARANTINED'
           )
       )
       BEGIN SELECT RAISE(ABORT, 'operation journal blocks CLEAN checkpoint'); END`,
    `CREATE TRIGGER continuity_operation_clean_checkpoint_finalize_guard
       BEFORE UPDATE OF storage_state ON continuity_checkpoints
       WHEN NEW.status='CLEAN' AND NEW.storage_state='FINALIZED' AND EXISTS (
         SELECT 1 FROM continuity_operations operation
         WHERE operation.mission_id=NEW.mission_id
           AND operation.state IN (
             'PREPARED','STARTED','EFFECT_OBSERVED','UNCERTAIN','QUARANTINED'
           )
       )
       BEGIN SELECT RAISE(ABORT, 'operation journal blocks CLEAN checkpoint finalization'); END`,
    `CREATE TRIGGER continuity_operation_lease_release_guard
       BEFORE UPDATE OF lease_id, holder_run_id, expires_at_ms ON continuity_mission_leases
       WHEN OLD.lease_id IS NOT NULL AND NEW.lease_id IS NULL AND EXISTS (
         SELECT 1 FROM continuity_operations operation
         WHERE operation.mission_id=OLD.mission_id
           AND operation.state IN ('PREPARED','STARTED','EFFECT_OBSERVED','UNCERTAIN')
       )
       BEGIN SELECT RAISE(ABORT, 'operation journal blocks lease release'); END`,
    `CREATE TRIGGER continuity_operation_engine_done_guard
       BEFORE UPDATE OF status ON engine_runs
       WHEN NEW.status='done' AND OLD.status IS NOT NEW.status AND EXISTS (
         SELECT 1 FROM continuity_operations operation
         WHERE operation.mission_id=NEW.id
           AND operation.state IN (
             'PREPARED','STARTED','EFFECT_OBSERVED','UNCERTAIN','QUARANTINED'
           )
       )
       BEGIN SELECT RAISE(ABORT, 'operation journal blocks engine completion'); END`,
    `CREATE TRIGGER continuity_action_receipt_clean_checkpoint_insert_guard
       BEFORE INSERT ON continuity_checkpoints
       WHEN NEW.status='CLEAN' AND EXISTS (
         SELECT 1 FROM continuity_action_receipts receipt
         WHERE receipt.mission_id=NEW.mission_id AND receipt.status!='COMPLETED'
       )
       BEGIN SELECT RAISE(ABORT, 'action receipt blocks CLEAN checkpoint'); END`,
    `CREATE TRIGGER continuity_action_receipt_clean_checkpoint_finalize_guard
       BEFORE UPDATE OF storage_state ON continuity_checkpoints
       WHEN NEW.status='CLEAN' AND NEW.storage_state='FINALIZED' AND EXISTS (
         SELECT 1 FROM continuity_action_receipts receipt
         WHERE receipt.mission_id=NEW.mission_id AND receipt.status!='COMPLETED'
       )
       BEGIN SELECT RAISE(ABORT, 'action receipt blocks CLEAN checkpoint finalization'); END`,
    `CREATE TRIGGER continuity_action_receipt_engine_done_guard
       BEFORE UPDATE OF status ON engine_runs
       WHEN NEW.status='done' AND OLD.status IS NOT NEW.status AND EXISTS (
         SELECT 1 FROM continuity_action_receipts receipt
         WHERE receipt.mission_id=NEW.id AND receipt.status!='COMPLETED'
       )
       BEGIN SELECT RAISE(ABORT, 'action receipt blocks engine completion'); END`,
    `CREATE TABLE continuity_run_lifecycle_events (
      lifecycle_event_id TEXT PRIMARY KEY,
      mission_id         TEXT NOT NULL REFERENCES engine_runs(id) ON DELETE RESTRICT,
      run_id             TEXT NOT NULL,
      seq                INTEGER NOT NULL CHECK(seq>0),
      from_state         TEXT CHECK(from_state IS NULL OR from_state IN (
                           'ACTIVE_READ_ONLY','ACTIVE_WRITE','FINALIZING','COMPLETED'
                         )),
      to_state           TEXT NOT NULL CHECK(to_state IN (
                           'ACTIVE_READ_ONLY','ACTIVE_WRITE','FINALIZING','COMPLETED'
                         )),
      evidence_json      TEXT NOT NULL
                           CHECK(json_valid(evidence_json) AND json_type(evidence_json)='object'),
      event_sha256       TEXT NOT NULL
                           CHECK(length(event_sha256)=64 AND event_sha256 NOT GLOB '*[^0-9a-f]*'),
      created_at         TEXT NOT NULL,
      UNIQUE(run_id, seq),
      FOREIGN KEY(run_id, mission_id)
        REFERENCES continuity_mission_runs(run_id, mission_id) ON DELETE RESTRICT
    )`,
    `CREATE INDEX continuity_run_lifecycle_mission
       ON continuity_run_lifecycle_events(mission_id, run_id, seq)`,
    `CREATE TRIGGER continuity_run_lifecycle_insert_guard
       BEFORE INSERT ON continuity_run_lifecycle_events
       WHEN NEW.seq != COALESCE((
              SELECT MAX(e.seq)+1 FROM continuity_run_lifecycle_events e WHERE e.run_id=NEW.run_id
            ), 1)
         OR NEW.from_state IS NOT (
              SELECT e.to_state FROM continuity_run_lifecycle_events e
              WHERE e.run_id=NEW.run_id ORDER BY e.seq DESC LIMIT 1
            )
         OR (NEW.seq=1 AND (NEW.from_state IS NOT NULL OR NEW.to_state!='ACTIVE_READ_ONLY'))
         OR (NEW.seq>1 AND NOT (
              (NEW.from_state='ACTIVE_READ_ONLY' AND NEW.to_state='ACTIVE_WRITE')
              OR (NEW.from_state='ACTIVE_WRITE' AND NEW.to_state IN ('ACTIVE_READ_ONLY','FINALIZING'))
              OR (NEW.from_state='FINALIZING' AND NEW.to_state='COMPLETED')
            ))
       BEGIN SELECT RAISE(ABORT, 'invalid run lifecycle transition'); END`,
    `CREATE TRIGGER continuity_run_lifecycle_no_update
       BEFORE UPDATE ON continuity_run_lifecycle_events
       BEGIN SELECT RAISE(ABORT, 'run lifecycle is append-only'); END`,
    `CREATE TRIGGER continuity_run_lifecycle_no_delete
       BEFORE DELETE ON continuity_run_lifecycle_events
       BEGIN SELECT RAISE(ABORT, 'run lifecycle is append-only'); END`,
  ],
  down: [
    "DROP TRIGGER IF EXISTS continuity_run_lifecycle_no_delete",
    "DROP TRIGGER IF EXISTS continuity_run_lifecycle_no_update",
    "DROP TRIGGER IF EXISTS continuity_run_lifecycle_insert_guard",
    "DROP INDEX IF EXISTS continuity_run_lifecycle_mission",
    "DROP TABLE IF EXISTS continuity_run_lifecycle_events",
    "DROP TRIGGER IF EXISTS continuity_terminal_mission_operation_insert_guard",
    "DROP TRIGGER IF EXISTS continuity_terminal_mission_operation_update_guard",
    "DROP TRIGGER IF EXISTS continuity_terminal_mission_capsule_insert_guard",
    "DROP TRIGGER IF EXISTS continuity_terminal_mission_action_receipt_insert_guard",
    "DROP TRIGGER IF EXISTS continuity_terminal_run_test_insert_guard",
    "DROP TRIGGER IF EXISTS continuity_terminal_run_checkpoint_insert_guard",
    "DROP TRIGGER IF EXISTS continuity_terminal_run_artifact_insert_guard",
    "DROP TRIGGER IF EXISTS continuity_completed_run_immutable",
    "DROP TRIGGER IF EXISTS continuity_checkpoint_head_engine_consistency_update",
    "DROP TRIGGER IF EXISTS continuity_checkpoint_head_engine_consistency_insert",
    "DROP TRIGGER IF EXISTS continuity_engine_done_recovery_guard",
    "DROP TRIGGER IF EXISTS continuity_checkpoint_head_no_delete",
    "DROP TRIGGER IF EXISTS continuity_action_receipt_engine_done_guard",
    "DROP TRIGGER IF EXISTS continuity_action_receipt_clean_checkpoint_finalize_guard",
    "DROP TRIGGER IF EXISTS continuity_action_receipt_clean_checkpoint_insert_guard",
    "DROP TRIGGER IF EXISTS continuity_operation_engine_done_guard",
    "DROP TRIGGER IF EXISTS continuity_operation_lease_release_guard",
    "DROP TRIGGER IF EXISTS continuity_operation_clean_checkpoint_finalize_guard",
    "DROP TRIGGER IF EXISTS continuity_operation_clean_checkpoint_insert_guard",
    "DROP TRIGGER IF EXISTS continuity_operation_contract_guard",
    "DROP TRIGGER IF EXISTS continuity_operation_no_delete",
    "DROP TRIGGER IF EXISTS continuity_operation_terminal_immutable",
    "DROP TRIGGER IF EXISTS continuity_operation_transition_guard",
    "DROP TRIGGER IF EXISTS continuity_operation_attempt_transfer_guard",
    "DROP TRIGGER IF EXISTS continuity_operation_identity_immutable",
    "DROP TRIGGER IF EXISTS continuity_operation_artifact_target_guard",
    "DROP TRIGGER IF EXISTS continuity_operation_initial_origin_guard",
    "DROP INDEX IF EXISTS continuity_operations_artifact_logical",
    "DROP INDEX IF EXISTS continuity_operations_recovery",
    "DROP TABLE IF EXISTS continuity_operations",
    "DROP TRIGGER IF EXISTS continuity_completed_head_immutable",
    "DROP TRIGGER IF EXISTS continuity_recovery_checkpoint_lineage_grant_guard",
    "DROP TRIGGER IF EXISTS continuity_recovery_checkpoint_lineage_insert_guard",
    "DROP TRIGGER IF EXISTS continuity_recovery_capsule_lineage_insert_guard",
    "DROP TRIGGER IF EXISTS continuity_recovery_initial_status_guard",
    "DROP INDEX IF EXISTS continuity_one_live_run",
  ],
  dataTables: ["continuity_run_lifecycle_events", "continuity_operations"],
};

const MODE_GATE_TRIGGER_NAMES = [
  "continuity_engine_run_project_lock",
  "continuity_engine_done_guard",
  "continuity_engine_done_recovery_guard",
  "continuity_operation_engine_done_guard",
  "continuity_action_receipt_engine_done_guard",
] as const;

function migrationTrigger(migration: ReversibleMigration, name: string): string {
  const prefix = `CREATE TRIGGER ${name}\n`;
  const statement = migration.up.find((candidate) => candidate.startsWith(prefix));
  if (!statement) throw new Error(`migration ${migration.id}: trigger ${name} absent`);
  return statement;
}

function modeGatedTrigger(statement: string, missionRef: "OLD.id" | "NEW.id"): string {
  const whenMarker = "\n       WHEN ";
  const beginMarker = "\n       BEGIN ";
  const whenIndex = statement.indexOf(whenMarker);
  const beginIndex = statement.indexOf(beginMarker, whenIndex + whenMarker.length);
  if (whenIndex < 0 || beginIndex < 0) {
    throw new Error("continuity mode gate: forme de trigger inattendue");
  }
  const condition = statement.slice(whenIndex + whenMarker.length, beginIndex).trim();
  return `${statement.slice(0, whenIndex)}
       WHEN CASE
         WHEN boby_continuity_authoritative()!=1 THEN 0
         ELSE boby_continuity_mission_enforced(${missionRef}, (
           SELECT c.project_id FROM continuity_contracts c
           WHERE c.mission_id=${missionRef} AND c.status='ACTIVE'
         ))=1 AND (
           ${condition}
         )
       END${statement.slice(beginIndex)}`;
}

const MODE_GATE_TRIGGER_SOURCES = [
  {
    name: MODE_GATE_TRIGGER_NAMES[0],
    statement: migrationTrigger(FOUNDATION, MODE_GATE_TRIGGER_NAMES[0]),
    missionRef: "OLD.id" as const,
  },
  {
    name: MODE_GATE_TRIGGER_NAMES[1],
    statement: migrationTrigger(RUNTIME, MODE_GATE_TRIGGER_NAMES[1]),
    missionRef: "NEW.id" as const,
  },
  ...MODE_GATE_TRIGGER_NAMES.slice(2).map((name) => ({
    name,
    statement: migrationTrigger(RECOVERY_CLOSURE, name),
    missionRef: "NEW.id" as const,
  })),
];

const MODE_GATE_ACTIVATION_PROJECT_GUARD = `CREATE TRIGGER continuity_contract_activation_project_guard
  BEFORE UPDATE OF status ON continuity_contracts
  WHEN NEW.status='ACTIVE' AND NEW.project_id IS NOT (
    SELECT project_id FROM engine_runs WHERE id=NEW.mission_id
  )
  BEGIN SELECT RAISE(ABORT, 'Mission Contract project mismatch at activation'); END`;

const MODE_GATE: ReversibleMigration = {
  id: MODE_GATE_MIGRATION_ID,
  up: [
    ...MODE_GATE_TRIGGER_SOURCES.flatMap(({ name, statement, missionRef }) => [
      `DROP TRIGGER IF EXISTS ${name}`,
      modeGatedTrigger(statement, missionRef),
    ]),
    MODE_GATE_ACTIVATION_PROJECT_GUARD,
  ],
  down: [
    "DROP TRIGGER IF EXISTS continuity_contract_activation_project_guard",
    ...MODE_GATE_TRIGGER_SOURCES.flatMap(({ name, statement }) => [
      `DROP TRIGGER IF EXISTS ${name}`,
      statement,
    ]),
  ],
  dataTables: [],
};

function checksum(migration: ReversibleMigration): string {
  return createHash("sha256")
    .update(JSON.stringify({ id: migration.id, up: migration.up, down: migration.down }))
    .digest("hex");
}

function ensureJournal(database: DatabaseSync): void {
  database.exec(`CREATE TABLE IF NOT EXISTS continuity_schema_migrations (
    migration_id TEXT PRIMARY KEY,
    checksum     TEXT NOT NULL CHECK(length(checksum) = 64),
    applied_at   TEXT NOT NULL
  )`);
}

interface ForeignKeyViolation {
  table: string;
  rowid: number | null;
  parent: string;
  fkid: number;
}

function foreignKeyViolationKeys(database: DatabaseSync): Set<string> {
  const rows = database.prepare("PRAGMA foreign_key_check").all() as unknown as ForeignKeyViolation[];
  return new Set(rows.map((row) => JSON.stringify([row.table, row.rowid, row.parent, row.fkid])));
}

function assertNoNewForeignKeyViolation(
  before: Set<string>,
  database: DatabaseSync,
  operation: string,
): void {
  const added = [...foreignKeyViolationKeys(database)].filter((key) => !before.has(key));
  if (added.length > 0) throw new Error(`${operation}: nouvelles violations FK=${added.length}`);
}

interface LegacyReceiptBackfillRow {
  mission_id: string;
  action_id: string;
  action_key: string;
  request_json: string;
  request_sha256: string;
  prepared_by_run_id: string;
  status: "PREPARED" | "COMPLETED" | "FAILED" | "UNKNOWN";
  result_json: string | null;
  result_sha256: string | null;
  prepared_at: string;
  finished_at: string | null;
  project_id: string;
  lease_id: string | null;
}

function insertLegacyLifecycleEvent(
  database: DatabaseSync,
  input: {
    mission_id: string;
    run_id: string;
    seq: number;
    from_state: "ACTIVE_READ_ONLY" | null;
    to_state: "ACTIVE_READ_ONLY" | "ACTIVE_WRITE";
    evidence: Record<string, JsonValue>;
    created_at: string;
  },
): void {
  const logical = {
    mission_id: input.mission_id,
    run_id: input.run_id,
    seq: input.seq,
    from_state: input.from_state,
    to_state: input.to_state,
    evidence: input.evidence,
    created_at: input.created_at,
  };
  const eventSha256 = sha256Canonical(logical as unknown as JsonValue);
  database.prepare(
    `INSERT INTO continuity_run_lifecycle_events
       (lifecycle_event_id, mission_id, run_id, seq, from_state, to_state,
        evidence_json, event_sha256, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    `lifecycle-${eventSha256}`,
    input.mission_id,
    input.run_id,
    input.seq,
    input.from_state,
    input.to_state,
    canonicalJson(input.evidence as unknown as JsonValue),
    eventSha256,
    input.created_at,
  );
}

function backfillRecoveryClosure(database: DatabaseSync): void {
  const runs = database.prepare(
    `SELECT mission_id, run_id, state, access_mode, fencing_token, started_at, last_heartbeat_at
     FROM continuity_mission_runs ORDER BY mission_id, started_at, run_id`,
  ).all() as unknown as Array<{
    mission_id: string;
    run_id: string;
    state: string;
    access_mode: "READ_ONLY" | "WRITE";
    fencing_token: number | null;
    started_at: string;
    last_heartbeat_at: string;
  }>;
  for (const run of runs) {
    insertLegacyLifecycleEvent(database, {
      mission_id: run.mission_id,
      run_id: run.run_id,
      seq: 1,
      from_state: null,
      to_state: "ACTIVE_READ_ONLY",
      evidence: {
        decision: "LEGACY_MIGRATION_BACKFILL",
        legacy_state: run.state,
        legacy_access_mode: run.access_mode,
      },
      created_at: run.started_at,
    });
    if (run.access_mode === "WRITE") {
      insertLegacyLifecycleEvent(database, {
        mission_id: run.mission_id,
        run_id: run.run_id,
        seq: 2,
        from_state: "ACTIVE_READ_ONLY",
        to_state: "ACTIVE_WRITE",
        evidence: {
          decision: "LEGACY_WRITE_STATE_OBSERVED",
          fencing_token: run.fencing_token,
        },
        created_at: run.last_heartbeat_at,
      });
    }
  }

  const receipts = database.prepare(
    `SELECT receipt.mission_id, receipt.action_id, receipt.action_key,
            receipt.request_json, receipt.request_sha256,
            receipt.prepared_by_run_id, receipt.status, receipt.result_json,
            receipt.result_sha256, receipt.prepared_at, receipt.finished_at,
            mission.project_id,
            COALESCE((
              SELECT event.lease_id FROM continuity_lease_events event
              WHERE event.mission_id=receipt.mission_id
                AND event.run_id=receipt.prepared_by_run_id
                AND event.kind='ACQUIRED'
              ORDER BY event.fencing_token DESC, event.created_at DESC LIMIT 1
            ), (
              SELECT lease.lease_id FROM continuity_mission_leases lease
              WHERE lease.mission_id=receipt.mission_id
                AND lease.holder_run_id=receipt.prepared_by_run_id
            )) AS lease_id
     FROM continuity_action_receipts receipt
     JOIN engine_runs mission ON mission.id=receipt.mission_id
     ORDER BY receipt.mission_id, receipt.prepared_at, receipt.action_id`,
  ).all() as unknown as LegacyReceiptBackfillRow[];
  const contractHashes = database.prepare(
    `SELECT contract_sha256 FROM continuity_contracts
     WHERE mission_id=? AND status IN ('ACTIVE','SUPERSEDED')`,
  );
  const terminalMission = database.prepare(
    `SELECT 1 AS terminal FROM engine_runs
     WHERE id=? AND status IN ('done','aborted','error')
     UNION ALL
     SELECT 1 FROM continuity_checkpoint_heads
     WHERE mission_id=? AND continuity_status='COMPLETED'
     UNION ALL
     SELECT 1 FROM continuity_mission_runs
     WHERE mission_id=? AND state='COMPLETED'
     LIMIT 1`,
  );
  for (const receipt of receipts) {
    const request = JSON.parse(receipt.request_json) as Record<string, JsonValue>;
    const result = receipt.result_json === null
      ? null
      : JSON.parse(receipt.result_json) as JsonValue;
    const computedRequestSha256 = sha256Canonical(request);
    const requestSha256Valid = computedRequestSha256 === receipt.request_sha256;
    const actionKeyValid = (contractHashes.all(receipt.mission_id) as unknown as Array<{
      contract_sha256: string;
    }>).some(({ contract_sha256: contractSha256 }) => sha256Canonical({
      mission_id: receipt.mission_id,
      contract_sha256: contractSha256,
      action_id: receipt.action_id,
      request_sha256: computedRequestSha256,
    }) === receipt.action_key);
    const requestedActionType = typeof request.tool_id === "string" && request.tool_id.trim() !== ""
      ? request.tool_id
      : "legacy.unknown";
    const validCompleted = receipt.status === "COMPLETED"
      && requestSha256Valid
      && actionKeyValid
      && receipt.finished_at !== null
      && receipt.result_json !== null
      && typeof receipt.result_sha256 === "string"
      && sha256Canonical(result) === receipt.result_sha256;
    const state = validCompleted
      ? "COMMITTED"
      : receipt.status === "FAILED"
        ? "REJECTED"
        : receipt.status === "COMPLETED" || receipt.status === "UNKNOWN"
          ? "QUARANTINED"
          : "UNCERTAIN";
    const effectEvidence = validCompleted
      ? { legacy_receipt: true, result, result_sha256: receipt.result_sha256 }
      : null;
    const reconciliationResult = validCompleted
      ? { decision: "LEGACY_TERMINAL_RECEIPT_PROVED" }
      : receipt.status === "FAILED"
        ? { decision: "LEGACY_REJECTED" }
        : receipt.status === "COMPLETED"
          ? {
            decision: "LEGACY_TERMINAL_RECEIPT_INVALID",
            request_sha256_valid: requestSha256Valid,
            action_key_valid: actionKeyValid,
          }
          : receipt.status === "UNKNOWN"
            ? { decision: "LEGACY_SAFE_QUARANTINED" }
            : { decision: "LEGACY_EFFECT_WINDOW_UNCERTAIN" };
    const operationId = `operation-${sha256Canonical({
      mission_id: receipt.mission_id,
      idempotency_key: receipt.action_key,
    })}`;
    const actionType = requestedActionType === "continuity.artifact.register"
      ? "legacy.continuity.artifact.register"
      : requestedActionType;
    const target = { ...request, action_id: receipt.action_id };
    database.prepare(
      `INSERT INTO continuity_operations
         (operation_id, idempotency_key, project_id, mission_id, run_id, origin_run_id, action_class,
          action_type, target_json, precondition_hashes_json, lease_id, state,
          prepared_at, started_at, effect_evidence_json, reconciliation_result_json,
          committed_at, failure_reason)
       VALUES (?, ?, ?, ?, ?, ?, 'NON_REPLAYABLE', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      operationId,
      receipt.action_key,
      receipt.project_id,
      receipt.mission_id,
      receipt.prepared_by_run_id,
      receipt.prepared_by_run_id,
      actionType,
      canonicalJson(target as unknown as JsonValue),
      canonicalJson({ request_sha256: receipt.request_sha256 }),
      receipt.lease_id ?? "legacy-unavailable",
      state,
      receipt.prepared_at,
      receipt.prepared_at,
      effectEvidence === null ? null : canonicalJson(effectEvidence as unknown as JsonValue),
      canonicalJson(reconciliationResult),
      validCompleted ? receipt.finished_at : null,
      state === "REJECTED"
        ? "legacy terminal failure"
        : state === "QUARANTINED"
          ? "legacy terminal receipt ambiguous or invalid"
          : state === "UNCERTAIN"
            ? "legacy PREPARED effect window unknown"
            : null,
    );
    const terminal = terminalMission.get(
      receipt.mission_id,
      receipt.mission_id,
      receipt.mission_id,
    );
    if ((state === "UNCERTAIN" || state === "QUARANTINED") && !terminal) {
      database.prepare(
        `INSERT INTO continuity_checkpoint_heads
           (mission_id, current_checkpoint_id, head_generation, continuity_status, updated_at)
         VALUES (?, NULL, 0, 'QUARANTINED', ?)
         ON CONFLICT(mission_id) DO UPDATE SET
           continuity_status='QUARANTINED', updated_at=excluded.updated_at`,
      ).run(receipt.mission_id, receipt.finished_at ?? receipt.prepared_at);
    }
  }
}

export function applyContinuityMigrations(database: DatabaseSync): void {
  database.function("boby_continuity_authoritative", () => {
    const mode = process.env.BOBY_CONTINUITY_MODE;
    return mode === "enforce" || mode === "canary" ? 1 : 0;
  });
  database.function("boby_continuity_mission_enforced", (missionId, projectId) => {
    if (typeof missionId !== "string" || typeof projectId !== "string") return 0;
    const mode = process.env.BOBY_CONTINUITY_MODE;
    if (mode === "enforce") return 1;
    if (mode !== "canary") return 0;
    const projects = new Set((process.env.BOBY_CONTINUITY_CANARY_PROJECTS ?? "")
      .split(",").map((item) => item.trim()).filter(Boolean));
    const missions = new Set((process.env.BOBY_CONTINUITY_CANARY_MISSIONS ?? "")
      .split(",").map((item) => item.trim()).filter(Boolean));
    return projects.has(projectId) && missions.has(missionId) ? 1 : 0;
  });
  ensureJournal(database);
  applyOne(database, FOUNDATION);
  applyOne(database, RUNTIME);
  applyOne(database, RECOVERY_CLOSURE);
  applyOne(database, MODE_GATE);
}

function applyOne(database: DatabaseSync, migration: ReversibleMigration): void {
  const expected = checksum(migration);
  database.exec("BEGIN IMMEDIATE");
  try {
    const current = database
      .prepare("SELECT checksum FROM continuity_schema_migrations WHERE migration_id=?")
      .get(migration.id) as { checksum: string } | undefined;
    if (current) {
      if (current.checksum !== expected) {
        throw new Error(`migration ${migration.id}: checksum incohérent`);
      }
      database.exec("COMMIT");
      return;
    }
    const violationsBefore = foreignKeyViolationKeys(database);
    const deferredOperationGuard = migration.id === RECOVERY_CLOSURE.id
      ? TERMINAL_MISSION_OPERATION_INSERT_GUARD
      : null;
    for (const statement of migration.up) {
      if (statement !== deferredOperationGuard) database.exec(statement);
    }
    if (migration.id === RECOVERY_CLOSURE.id) {
      backfillRecoveryClosure(database);
      database.exec(TERMINAL_MISSION_OPERATION_INSERT_GUARD);
    }
    assertNoNewForeignKeyViolation(violationsBefore, database, `migration ${migration.id}`);
    database.prepare(
      "INSERT INTO continuity_schema_migrations (migration_id, checksum, applied_at) VALUES (?, ?, ?)",
    ).run(migration.id, expected, new Date().toISOString());
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function rollbackContinuityMigration(
  database: DatabaseSync,
  migrationId: string,
  options: { allow_data_loss: boolean },
): void {
  const migration = migrationId === MODE_GATE.id
    ? MODE_GATE
    : migrationId === RECOVERY_CLOSURE.id
      ? RECOVERY_CLOSURE
      : migrationId === RUNTIME.id
        ? RUNTIME
        : migrationId === FOUNDATION.id
          ? FOUNDATION
          : null;
  if (!migration) throw new Error(`migration inconnue: ${migrationId}`);
  ensureJournal(database);
  database.exec("BEGIN IMMEDIATE");
  try {
    const applied = database
      .prepare("SELECT checksum FROM continuity_schema_migrations WHERE migration_id=?")
      .get(migrationId) as { checksum: string } | undefined;
    if (!applied) {
      database.exec("COMMIT");
      return;
    }
    if (applied.checksum !== checksum(migration)) {
      throw new Error(`migration ${migrationId}: checksum incohérent`);
    }
    if (migration.id === FOUNDATION.id) {
      const dependent = database.prepare(
        "SELECT 1 AS present FROM continuity_schema_migrations WHERE migration_id=?",
      ).get(RUNTIME.id);
      if (dependent) throw new Error(`rollback ${migrationId}: migration dépendante ${RUNTIME.id} encore appliquée`);
    }
    if (migration.id === RUNTIME.id) {
      const dependent = database.prepare(
        "SELECT 1 AS present FROM continuity_schema_migrations WHERE migration_id=?",
      ).get(RECOVERY_CLOSURE.id);
      if (dependent) {
        throw new Error(`rollback ${migrationId}: migration dépendante ${RECOVERY_CLOSURE.id} encore appliquée`);
      }
    }
    if (migration.id === RECOVERY_CLOSURE.id) {
      const dependent = database.prepare(
        "SELECT 1 AS present FROM continuity_schema_migrations WHERE migration_id=?",
      ).get(MODE_GATE.id);
      if (dependent) {
        throw new Error(`rollback ${migrationId}: migration dépendante ${MODE_GATE.id} encore appliquée`);
      }
    }
    if (!options.allow_data_loss) {
      for (const table of migration.dataTables) {
        const row = database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number };
        if (row.count > 0) throw new Error(`rollback ${migrationId}: données présentes dans ${table}`);
      }
    }
    const violationsBefore = foreignKeyViolationKeys(database);
    // SQLite traite DROP TABLE comme une suppression implicite des lignes. Les
    // chaînes append-only auto-référentes (Capsules, recoveries, evidence) ne
    // peuvent donc être démontées sous RESTRICT qu'en différant les contrôles
    // jusqu'à la fin de ce rollback transactionnel complet.
    database.exec("PRAGMA defer_foreign_keys=ON");
    for (const statement of migration.down) database.exec(statement);
    database.prepare("DELETE FROM continuity_schema_migrations WHERE migration_id=?").run(migrationId);
    assertNoNewForeignKeyViolation(violationsBefore, database, `rollback ${migrationId}`);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}
