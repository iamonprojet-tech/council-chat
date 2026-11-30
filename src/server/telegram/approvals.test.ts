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
const { answerApproval, createApproval, ensureApproval, expireOldApprovalsOfKind, getApproval, listRecentApprovals } =
  await import("./approvals.ts");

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
      // Message selon la version de node:sqlite : undefined refusé au bind (22) ou lié NULL puis NOT NULL (26).
      /cannot be bound to SQLite parameter|NOT NULL constraint failed: approvals\.subject/,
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

// Spec 006 — une question est une approval de kind "question" : réponse libre
// atomique (pending → answered une seule fois) et expiration par kind.
describe("approvals.answerApproval (kind question)", () => {
  it("crée une question avec son texte et ses options dans le payload", () => {
    const q = createApproval({
      kind: "question",
      ref_id: "conv-q1",
      subject: "Quel ton pour la landing ?",
      payload: { conversation_id: "conv-q1", question: "Quel ton pour la landing ?", options: ["sobre", "punchy"] },
      push: { title: "Question de boby", tag: "question-x" },
    });
    assert.equal(q.kind, "question");
    assert.equal(q.status, "pending");
    assert.deepEqual(getApproval(q.id)?.payload, {
      conversation_id: "conv-q1",
      question: "Quel ton pour la landing ?",
      options: ["sobre", "punchy"],
    });
  });

  it("répond une seule fois : la seconde réponse est refusée et ne réécrit rien", () => {
    const q = createApproval({ kind: "question", subject: "Couleur ?", payload: { question: "Couleur ?" } });
    assert.equal(answerApproval(q.id, "bleu", { actor: "telegram:1" }), true);
    const answered = getApproval(q.id)!;
    assert.equal(answered.status, "answered");
    assert.equal(answered.decided_by, "telegram:1");
    assert.ok(answered.decided_at);
    assert.deepEqual(answered.payload, { question: "Couleur ?", answer: "bleu" });

    assert.equal(answerApproval(q.id, "rouge", { actor: "cockpit" }), false);
    assert.deepEqual(getApproval(q.id)?.payload, { question: "Couleur ?", answer: "bleu" });
    assert.equal(getApproval(q.id)?.decided_by, "telegram:1");
    assert.equal(answerApproval("inconnue-xyz", "x", { actor: "cockpit" }), false);
  });

  it("expire uniquement les questions pending plus vieilles que la limite, horloge injectée", () => {
    const old = createApproval({ kind: "question", subject: "Vieille ?" });
    const answered = createApproval({ kind: "question", subject: "Déjà répondue ?" });
    answerApproval(answered.id, "oui", { actor: "cockpit" });
    const otherKind = createApproval({ kind: "plan", subject: "Pas une question" });
    const createdMs = Date.parse(old.created_at);
    const ttl = 72 * 3600 * 1000;

    assert.deepEqual(expireOldApprovalsOfKind("question", ttl, createdMs + 71 * 3600 * 1000), []);
    assert.equal(getApproval(old.id)?.status, "pending");

    const expired = expireOldApprovalsOfKind("question", ttl, createdMs + 73 * 3600 * 1000);
    assert.ok(expired.includes(old.id));
    assert.equal(expired.includes(answered.id), false, "une question répondue n'expire pas");
    assert.equal(expired.includes(otherKind.id), false, "les autres kinds ne sont pas touchés");
    const row = getApproval(old.id)!;
    assert.equal(row.status, "expired");
    assert.equal(row.decided_by, "system");
    assert.equal(row.decided_at, new Date(createdMs + 73 * 3600 * 1000).toISOString());
    assert.equal(getApproval(otherKind.id)?.status, "pending");
    // Idempotent : plus rien à expirer au tick suivant.
    assert.deepEqual(expireOldApprovalsOfKind("question", ttl, createdMs + 74 * 3600 * 1000), []);
  });

  it("listRecentApprovals écarte un kind AVANT la limite : les questions ne consomment pas la place des décisions", () => {
    const decision = createApproval({ kind: "deploy", subject: "Livrer la landing" });
    // Six questions plus récentes que tout le reste (horodatage explicite : aucune
    // course sur la milliseconde avec les lignes des tests précédents).
    for (let i = 0; i < 6; i++) {
      const q = createApproval({ kind: "question", subject: `Question ${i} ?` });
      db.prepare("UPDATE approvals SET created_at = ? WHERE id = ?").run(`2999-01-01T00:00:0${i}.000Z`, q.id);
    }
    const decisions = listRecentApprovals({ status: "pending", limit: 200 }).filter((a) => a.kind !== "question");
    assert.ok(decisions.some((a) => a.id === decision.id));

    const naive = listRecentApprovals({ status: "pending", limit: 5 });
    assert.deepEqual(naive.map((a) => a.kind), ["question", "question", "question", "question", "question"],
      "sans exclusion, la limite ne rend que des questions : la décision est masquée");

    const listed = listRecentApprovals({ status: "pending", limit: decisions.length, excludeKind: "question" });
    assert.deepEqual(listed.map((a) => a.id), decisions.map((a) => a.id), "la limite est dépensée sur les décisions seulement");
    assert.ok(listed.some((a) => a.id === decision.id));
    assert.ok(listRecentApprovals({ limit: 200 }).some((a) => a.kind === "question"), "sans exclusion, rien ne change");
  });
});
