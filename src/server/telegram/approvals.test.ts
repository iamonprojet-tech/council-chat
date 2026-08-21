// Approvals à ID déterministe : reprise après crash sans décision concurrente.
// Aucun client Telegram n'est configuré ici — seule la table `approvals` joue.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP_DIR = mkdtempSync(join(tmpdir(), "boby-approvals-test-"));
process.env.BOBY_DB_PATH = join(TMP_DIR, "test.sqlite");

const { db } = await import("../db.ts");
const { createApproval, ensureApproval, getApproval } = await import("./approvals.ts");

after(() => {
  try {
    db.close();
  } catch {
    /* ignore */
  }
  rmSync(TMP_DIR, { recursive: true, force: true });
});

const receipt = {
  kind: "deploy",
  ref_id: "job-1",
  subject: "Livrer le reçu figé",
  payload: { diff_sha256: "a".repeat(64) },
};

describe("approvals.ensureApproval", () => {
  it("rend l'approval existante quand le reçu est strictement identique", () => {
    const first = ensureApproval({ id: "deploy-job-1-g1", ...receipt });
    const second = ensureApproval({ id: "deploy-job-1-g1", ...receipt });
    assert.deepEqual(second, first);
    assert.equal(
      (db.prepare("SELECT COUNT(*) AS n FROM approvals WHERE id = ?")
        .get("deploy-job-1-g1") as { n: number }).n,
      1,
    );
  });

  it("rend l'existante aussi quand le reçu déterministe n'a ni ref_id ni payload", () => {
    const first = ensureApproval({ id: "plan-nu-g1", kind: "plan", subject: "Plan nu" });
    assert.equal(first.ref_id, null);
    assert.deepEqual(first.payload, {});
    assert.deepEqual(ensureApproval({ id: "plan-nu-g1", kind: "plan", subject: "Plan nu" }), first);
    assert.throws(
      () => ensureApproval({ id: "plan-nu-g1", kind: "plan", subject: "Plan nu", ref_id: "job-7" }),
      /liée à un autre reçu/,
    );
  });

  it("refuse de réutiliser un ID déterministe lié à un autre reçu", () => {
    ensureApproval({ id: "deploy-job-2-g1", ...receipt });
    for (const divergence of [
      { kind: "plan" },
      { ref_id: "job-999" },
      { subject: "Autre sujet" },
      { payload: { diff_sha256: "b".repeat(64) } },
    ]) {
      assert.throws(
        () => ensureApproval({ id: "deploy-job-2-g1", ...receipt, ...divergence }),
        /liée à un autre reçu/,
      );
    }
    assert.deepEqual(getApproval("deploy-job-2-g1")?.payload, receipt.payload);
  });

  it("propage une erreur d'insertion qui n'est pas une course sur le même ID", () => {
    assert.throws(
      () => ensureApproval({
        id: "deploy-job-3-g1",
        ...receipt,
        subject: undefined as unknown as string,
      }),
      /cannot be bound to SQLite parameter/,
    );
    assert.equal(getApproval("deploy-job-3-g1"), null);
  });

  it("réconcilie une approval matérialisée lorsque l'audit échoue juste après l'INSERT", () => {
    // `createApproval` persiste d'abord le reçu, puis ouvre une transaction
    // distincte pour l'audit. Ces triggers reproduisent sans timer un crash ou
    // une mutation DB entre ces deux frontières durables : le catch doit relire
    // le reçu effectivement présent et l'accepter uniquement s'il est exact.
    db.exec(`
      CREATE TRIGGER coverage_approval_mutation
      AFTER INSERT ON approvals
      WHEN NEW.id LIKE 'race-gate-%'
      BEGIN
        UPDATE approvals SET
          kind = CASE WHEN NEW.id = 'race-gate-kind' THEN 'other-kind' ELSE kind END,
          ref_id = CASE WHEN NEW.id = 'race-gate-ref' THEN 'job-other' ELSE ref_id END,
          subject = CASE WHEN NEW.id = 'race-gate-subject' THEN 'Autre sujet' ELSE subject END,
          payload_json = CASE WHEN NEW.id = 'race-gate-payload' THEN '{"changed":true}' ELSE payload_json END
        WHERE id = NEW.id;
      END;
      CREATE TRIGGER coverage_approval_audit_failure
      BEFORE INSERT ON audit_events
      WHEN NEW.kind = 'approval.created' AND NEW.payload_json LIKE '%race-gate-%'
      BEGIN
        SELECT RAISE(FAIL, 'faute audit synchronisée après approval');
      END;
    `);
    try {
      const matching = ensureApproval({ id: "race-gate-matching", ...receipt });
      assert.equal(matching.id, "race-gate-matching");
      assert.deepEqual(matching.payload, receipt.payload);

      const empty = ensureApproval({
        id: "race-gate-empty",
        kind: "plan",
        subject: "Plan sans payload",
      });
      assert.equal(empty.ref_id, null);
      assert.deepEqual(empty.payload, {});

      for (const id of [
        "race-gate-kind",
        "race-gate-ref",
        "race-gate-subject",
        "race-gate-payload",
      ]) {
        assert.throws(
          () => ensureApproval({ id, ...receipt }),
          /approval déterministe .* en conflit/,
          id,
        );
      }
    } finally {
      db.exec(`
        DROP TRIGGER coverage_approval_audit_failure;
        DROP TRIGGER coverage_approval_mutation;
      `);
    }
  });
});

describe("approvals.createApproval", () => {
  it("refuse un ID déterministe hors format sans écrire en base", () => {
    const rejected = ["court", "a".repeat(65), "id avec espace", "id/slash"];
    for (const id of rejected) {
      assert.throws(
        () => createApproval({ id, ...receipt }),
        /approval id déterministe invalide/,
      );
    }
    // Comptage CIBLÉ sur les ids refusés : indépendant des tests précédents,
    // et non satisfiable par des lignes écrites ailleurs.
    const placeholders = rejected.map(() => "?").join(",");
    assert.equal(
      (db.prepare(`SELECT COUNT(*) AS n FROM approvals WHERE id IN (${placeholders})`)
        .get(...rejected) as { n: number }).n,
      0,
    );
  });

  it("génère un ID court et un reçu vide par défaut", () => {
    const created = createApproval({ kind: "plan", subject: "Plan sans payload" });
    assert.match(created.id, /^[A-Za-z0-9_-]{4,64}$/);
    assert.equal(created.ref_id, null);
    assert.deepEqual(created.payload, {});
    assert.equal(created.status, "pending");
    assert.deepEqual(getApproval(created.id)?.payload, {});
  });
});
