// Policy Engine branché en mode CONSULTATIF sur l'approbation d'un work order,
// derrière la gate `workorder.policy.enabled` (OFF par défaut) : le verdict est
// audité, la décision humaine n'est jamais modifiée.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-workorder-policy-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const db = await import("../db.ts");
const { auditWorkOrderPolicy, isWorkOrderPolicyEnabled } = await import("./workorder_audit.ts");

const BASE_WO = {
  project_name: "demo",
  project_path: "/tmp/demo",
  goal: "Ajouter un test unitaire",
  executor: "claude-code",
  tasks: ["écrire le test"],
  constraints: [],
  files_to_create: ["test/a.test.ts"],
  files_to_modify: [],
  acceptance_criteria: ["le test passe"],
  risk_level: "low",
  requires_human_approval: true,
};

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  const built = await buildApp({ port: 9997 });
  app = built.app;
  await app.ready();
  cookie = `${SESSION_COOKIE}=${db.createAuthSession(SESSION_TTL).id}`;
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

beforeEach(() => {
  db.setSetting("workorder.policy.enabled", "false");
});

function policyEvents(workOrderId: string): Array<Record<string, unknown>> {
  return db.listAuditEvents(1000)
    .filter((e) => e.kind === "workorder.policy")
    .map((e) => e.payload as Record<string, unknown>)
    .filter((p) => p.workOrderId === workOrderId);
}

async function approve(id: string, key: string) {
  return app.inject({
    method: "POST",
    url: `/api/workorder/${id}/decision`,
    headers: { cookie, "idempotency-key": key },
    payload: { decision: "approved" },
  });
}

describe("gate workorder.policy.enabled", () => {
  it("est OFF par défaut", () => {
    db.setSetting("workorder.policy.enabled", "");
    assert.equal(isWorkOrderPolicyEnabled(), false);
    db.setSetting("workorder.policy.enabled", "true");
    assert.equal(isWorkOrderPolicyEnabled(), true);
  });
});

describe("auditWorkOrderPolicy", () => {
  it("gate OFF : n'évalue rien et n'écrit aucun audit", () => {
    const wo = db.insertWorkOrder(null, { ...BASE_WO, files_to_modify: [".env"] });
    assert.equal(auditWorkOrderPolicy(wo.id), null);
    assert.deepEqual(policyEvents(wo.id), []);
  });

  it("gate ON : audite le verdict refuse d'un WO qui touche un chemin sensible", () => {
    db.setSetting("workorder.policy.enabled", "true");
    const wo = db.insertWorkOrder(null, { ...BASE_WO, files_to_modify: [".env"] });
    const evaluation = auditWorkOrderPolicy(wo.id);
    assert.equal(evaluation?.verdict.decision, "refuse");
    const [event] = policyEvents(wo.id);
    assert.equal(event?.decision, "refuse");
    assert.deepEqual(event?.blockingRules, ["block-sensitive-paths"]);
    assert.equal(event?.level, "L1");
  });

  it("gate ON : ignore un payload qui n'est pas un work order complet", () => {
    db.setSetting("workorder.policy.enabled", "true");
    const wo = db.insertWorkOrder(null, {});
    assert.equal(auditWorkOrderPolicy(wo.id), null);
    assert.equal(auditWorkOrderPolicy("wo-inconnu"), null);
    assert.deepEqual(policyEvents(wo.id), []);
  });

  it("gate ON : une erreur d'évaluation est journalisée, jamais propagée", () => {
    db.setSetting("workorder.policy.enabled", "true");
    const wo = db.insertWorkOrder(null, BASE_WO);
    db.db.prepare("UPDATE work_orders SET payload = ? WHERE id = ?").run("{json cassé", wo.id);
    assert.equal(auditWorkOrderPolicy(wo.id), null);
    assert.deepEqual(policyEvents(wo.id), []);
  });
});

describe("POST /api/workorder/:id/decision", () => {
  it("gate OFF : approbation inchangée, aucun audit policy", async () => {
    const wo = db.insertWorkOrder(null, { ...BASE_WO, files_to_modify: [".env"] });
    const res = await approve(wo.id, "policy-off-0001");
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { ok: true });
    assert.equal(db.getWorkOrder(wo.id)?.status, "approved");
    assert.deepEqual(policyEvents(wo.id), []);
  });

  it("gate ON : approbation inchangée même sur verdict refuse, verdict audité", async () => {
    db.setSetting("workorder.policy.enabled", "true");
    const wo = db.insertWorkOrder(null, { ...BASE_WO, files_to_modify: [".env"] });
    const res = await approve(wo.id, "policy-on-00001");
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { ok: true });
    assert.equal(db.getWorkOrder(wo.id)?.status, "approved");
    assert.equal(policyEvents(wo.id)[0]?.decision, "refuse");
  });

  it("gate ON : un rejet n'est pas évalué", async () => {
    db.setSetting("workorder.policy.enabled", "true");
    const wo = db.insertWorkOrder(null, BASE_WO);
    const res = await app.inject({
      method: "POST",
      url: `/api/workorder/${wo.id}/decision`,
      headers: { cookie, "idempotency-key": "policy-rej-00001" },
      payload: { decision: "rejected" },
    });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(policyEvents(wo.id), []);
  });
});
