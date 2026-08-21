// Politique de bascule — rendre compte des quarantaines ATTENDUES.
//
// La propriété qui compte : cet acquittement ne doit jamais devenir un tapis.
// Il est nominatif, lié au motif, et il expire. On le prouve dans les trois
// directions, plus le cas d'une politique elle-même périmée — qui ne doit
// acquitter RIEN, et donc laisser le candidat dégradé.

import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-quarantine-policy-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");

const { db } = await import("../db.ts");
const { appendRunEvent, createJob } = await import("../jobs/store.ts");
const { QUARANTINE_VIA, listQuarantineAcks, revokeQuarantineAck } =
  await import("../jobs/quarantine.ts");
const { invalidateDegradationCache, isDegraded } = await import("../health/degradation.ts");
const {
  QUARANTINE_POLICY_PATH,
  QUARANTINE_POLICY_SCHEMA,
  QuarantinePolicyError,
  applyQuarantinePolicy,
  loadQuarantinePolicy,
  parseQuarantinePolicy,
} = await import("./quarantine_policy.ts");

after(() => {
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

beforeEach(() => {
  invalidateDegradationCache();
});

const NOW_ISO = "2026-08-20T12:00:00Z";
const FUTURE_ISO = "2026-09-30T23:59:59Z";
const PAST_ISO = "2026-08-01T00:00:00Z";

function policyDocument(entries: Array<{ job_id: string; reason: string }>, expiresAt: string): string {
  return JSON.stringify({
    schema_version: QUARANTINE_POLICY_SCHEMA,
    release_id: "test-release",
    acked_by: "release:test",
    expires_at: expiresAt,
    expected: entries,
  });
}

function quarantinedJob(reason: string): string {
  const { job } = createJob({ policy: reason });
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "FROZEN", {
    quarantine: true, reason, via: QUARANTINE_VIA, frozen_at: NOW_ISO,
  });
  return job.id;
}

function cleanup(jobId: string): void {
  appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
  revokeQuarantineAck(jobId);
  invalidateDegradationCache();
}

function expectCode(action: () => unknown, code: string): void {
  assert.throws(action, function matches(error: unknown) {
    assert.ok(error instanceof QuarantinePolicyError, `attendu QuarantinePolicyError, reçu ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

describe("politique de bascule — validation du document", () => {
  it("accepte la politique versionnée du dépôt et décrit les cinq jobs réels", () => {
    const shipped = loadQuarantinePolicy(resolve(process.cwd(), QUARANTINE_POLICY_PATH));
    assert.equal(shipped.expected.length, 5, "les cinq jobs historiques doivent être déclarés");
    for (const entry of shipped.expected) {
      assert.equal(entry.reason, "deploy_receipt_v2_absent");
      assert.match(entry.jobId, /^[0-9a-f-]{36}$/);
    }
    // Le document porte aussi les payloads OBSERVÉS, qui ne sont pas tous
    // identiques : 600, 601, 508, 364, 371.
    const raw = JSON.parse(
      readFileSync(resolve(process.cwd(), QUARANTINE_POLICY_PATH), "utf8"),
    ) as { expected: Array<{ observed_diff_bytes: number }> };
    assert.deepEqual(
      raw.expected.map(function toBytes(entry) { return entry.observed_diff_bytes; }),
      [600, 601, 508, 364, 371],
    );
  });

  it("refuse un document malformé", () => {
    expectCode(function unreadable() { parseQuarantinePolicy("{"); }, "POLICY_UNREADABLE");
    expectCode(function notObject() { parseQuarantinePolicy("[]"); }, "POLICY_MALFORMED");
    expectCode(
      function badSchema() { parseQuarantinePolicy(JSON.stringify({ schema_version: "v0" })); },
      "POLICY_SCHEMA_UNEXPECTED",
    );
    expectCode(
      function badExpiry() {
        parseQuarantinePolicy(JSON.stringify({
          schema_version: QUARANTINE_POLICY_SCHEMA, expires_at: "bientôt",
        }));
      },
      "POLICY_FIELD_INVALID",
    );
    expectCode(
      function badExpected() {
        parseQuarantinePolicy(JSON.stringify({
          schema_version: QUARANTINE_POLICY_SCHEMA, expires_at: FUTURE_ISO, expected: {},
        }));
      },
      "POLICY_FIELD_INVALID",
    );
    expectCode(
      function badEntry() {
        parseQuarantinePolicy(JSON.stringify({
          schema_version: QUARANTINE_POLICY_SCHEMA, expires_at: FUTURE_ISO,
          release_id: "r", acked_by: "a", expected: ["x"],
        }));
      },
      "POLICY_MALFORMED",
    );
    expectCode(
      function duplicate() {
        parseQuarantinePolicy(policyDocument(
          [{ job_id: "j1", reason: "r" }, { job_id: "j1", reason: "r" }],
          FUTURE_ISO,
        ));
      },
      "POLICY_DUPLICATE",
    );
    expectCode(
      function missingField() {
        parseQuarantinePolicy(JSON.stringify({
          schema_version: QUARANTINE_POLICY_SCHEMA, expires_at: FUTURE_ISO, expected: [],
        }));
      },
      "POLICY_FIELD_INVALID",
    );
  });

  it("refuse un fichier absent", () => {
    expectCode(
      function missing() { loadQuarantinePolicy(join(TMP_DIR, "absente.json")); },
      "POLICY_MISSING",
    );
  });
});

describe("politique de bascule — application", () => {
  it("acquitte les jobs déclarés, et eux seuls", () => {
    const declared = quarantinedJob("deploy_receipt_v2_absent");
    const undeclared = quarantinedJob("deploy_receipt_v2_absent");
    invalidateDegradationCache();
    assert.equal(isDegraded(Date.parse(NOW_ISO)), true);

    const policy = parseQuarantinePolicy(policyDocument(
      [{ job_id: declared, reason: "deploy_receipt_v2_absent" }],
      FUTURE_ISO,
    ));
    const applied = applyQuarantinePolicy(policy, NOW_ISO);
    assert.deepEqual(applied.applied, [declared]);
    assert.equal(applied.expired, false);
    invalidateDegradationCache();
    // Le job NON déclaré reste dégradant : l'acquittement est nominatif.
    assert.equal(isDegraded(Date.parse(NOW_ISO)), true);
    cleanup(undeclared);
    invalidateDegradationCache();
    assert.equal(isDegraded(Date.parse(NOW_ISO)), false);
    cleanup(declared);
  });

  it("est idempotente et retire ce qui n'est plus déclaré", () => {
    const first = quarantinedJob("deploy_receipt_v2_absent");
    const second = quarantinedJob("deploy_receipt_v2_absent");
    const both = parseQuarantinePolicy(policyDocument(
      [
        { job_id: first, reason: "deploy_receipt_v2_absent" },
        { job_id: second, reason: "deploy_receipt_v2_absent" },
      ],
      FUTURE_ISO,
    ));
    applyQuarantinePolicy(both, NOW_ISO);
    const twice = applyQuarantinePolicy(both, NOW_ISO);
    assert.equal(twice.applied.length, 2, "application idempotente");
    assert.deepEqual(twice.revoked, []);

    // La release suivante ne déclare plus `second` : son acquittement tombe.
    const narrowed = parseQuarantinePolicy(policyDocument(
      [{ job_id: first, reason: "deploy_receipt_v2_absent" }],
      FUTURE_ISO,
    ));
    const applied = applyQuarantinePolicy(narrowed, NOW_ISO);
    assert.deepEqual(applied.revoked, [second]);
    invalidateDegradationCache();
    assert.equal(isDegraded(Date.parse(NOW_ISO)), true);
    cleanup(first);
    cleanup(second);
  });

  it("ne touche pas un acquittement posé par un autre acteur", () => {
    const jobId = quarantinedJob("deploy_receipt_v2_absent");
    const manual = parseQuarantinePolicy(policyDocument(
      [{ job_id: jobId, reason: "deploy_receipt_v2_absent" }],
      FUTURE_ISO,
    ));
    applyQuarantinePolicy({ ...manual, ackedBy: "operateur:bibi" }, NOW_ISO);
    // Une politique d'une AUTRE release ne doit pas révoquer l'acquittement
    // manuel de l'opérateur.
    const other = parseQuarantinePolicy(policyDocument([], FUTURE_ISO));
    const applied = applyQuarantinePolicy(other, NOW_ISO);
    assert.deepEqual(applied.revoked, [], "un acquittement d'un autre acteur est intouchable");
    assert.equal(
      listQuarantineAcks().some(function isJob(ack) { return ack.jobId === jobId; }),
      true,
    );
    cleanup(jobId);
  });

  it("une politique PÉRIMÉE n'acquitte rien et laisse le candidat dégradé", () => {
    const jobId = quarantinedJob("deploy_receipt_v2_absent");
    const stale = parseQuarantinePolicy(policyDocument(
      [{ job_id: jobId, reason: "deploy_receipt_v2_absent" }],
      PAST_ISO,
    ));
    const applied = applyQuarantinePolicy(stale, NOW_ISO);
    assert.equal(applied.expired, true);
    assert.deepEqual(applied.applied, [], "une politique périmée n'acquitte rien");
    invalidateDegradationCache();
    assert.equal(
      isDegraded(Date.parse(NOW_ISO)),
      true,
      "une politique périmée doit laisser la gate rouge",
    );
    cleanup(jobId);
  });

  it("refuse un horodatage d'application invalide", () => {
    const policy = parseQuarantinePolicy(policyDocument([], FUTURE_ISO));
    expectCode(function badNow() { applyQuarantinePolicy(policy, "hier"); }, "POLICY_FIELD_INVALID");
  });

  it("charge un document écrit sur disque", () => {
    const path = join(TMP_DIR, "policy.json");
    writeFileSync(path, policyDocument([{ job_id: "abc", reason: "r" }], FUTURE_ISO));
    const loaded = loadQuarantinePolicy(path);
    assert.equal(loaded.releaseId, "test-release");
    assert.equal(loaded.ackedBy, "release:test");
    assert.deepEqual(loaded.expected, [{ jobId: "abc", reason: "r" }]);
  });
});
