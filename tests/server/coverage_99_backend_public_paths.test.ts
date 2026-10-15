import "../../src/server/test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";

process.env.BOBY_GATEWAY_KEY = process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.BOBY_WORKFLOWS_DIR = process.env.BOBY_WORKFLOWS_DIR ?? "/tmp/boby-coverage-99-workflows";

const { db, setSetting } = await import("../../src/server/db.ts");
const { registerMarketplaceRoutes } = await import("../../src/server/connectors_marketplace/routes.ts");
const { registerToolsV2Routes } = await import("../../src/server/mcp/gateway/routes_v2.ts");
const { _resetRateLimitForTest } = await import("../../src/server/mcp/gateway/policy.ts");
const {
  _resetMcpExternalServersForTest,
} = await import("../../src/server/mcp/external/registry_table.ts");
const registry = await import("../../src/server/mcp/gateway/tools_registry.ts");
const confirms = await import("../../src/server/mcp/gateway/human_confirm.ts");
const workflows = await import("../../src/server/workflows/store.ts");
const executor = await import("../../src/server/workflows/executor.ts");
const { createEngineRun } = await import("../../src/server/engine/store.ts");
const contracts = await import("../../src/server/continuity/contract.ts");

test("frontières publiques restantes : marketplace, continuité et expiration", async () => {
  const originalFetch = globalThis.fetch;
  const originalContinuity = process.env.BOBY_CONTINUITY_MODE;
  try {
    // Une découverte MCP réussie avec puis sans outil exerce les deux verdicts
    // de l'installation marketplace, sans aucun appel réseau réel.
    _resetMcpExternalServersForTest();
    registry._resetForTest();
    setSetting("mcp.external.routes.enabled", "true");
    let discoveryWithTool = true;
    globalThis.fetch = async () => new Response(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: {
        tools: discoveryWithTool
          ? [{ name: "coverage_search", description: "Recherche déterministe" }]
          : [],
      },
    }), { status: 200, headers: { "content-type": "application/json" } });

    const marketplace = Fastify({ logger: false });
    registerMarketplaceRoutes(marketplace);
    await marketplace.ready();
    try {
      const ready = await marketplace.inject({
        method: "POST",
        url: "/api/connectors/marketplace/install/gitlab",
        headers: { "x-boby-user": "coverage-user" },
        payload: { mcp_url: "https://93.184.216.34/mcp" },
      });
      assert.equal(ready.statusCode, 200, ready.body);
      assert.deepEqual(
        { ok: ready.json().ok, tools_installed: ready.json().tools_installed, status: ready.json().status },
        { ok: true, tools_installed: 1, status: "ready" },
      );

      discoveryWithTool = false;
      const pending = await marketplace.inject({
        method: "POST",
        url: "/api/connectors/marketplace/install/gitlab",
        headers: { "x-boby-user": "coverage-user" },
        payload: { mcp_url: "https://93.184.216.34/mcp" },
      });
      assert.equal(pending.statusCode, 200, pending.body);
      assert.deepEqual(
        { ok: pending.json().ok, tools_installed: pending.json().tools_installed, status: pending.json().status },
        { ok: false, tools_installed: 0, status: "pending" },
      );
      assert.match(pending.json().message, /0 outil découvert/);
    } finally {
      await marketplace.close();
    }

    // En mode enforce, une mission active sans contexte receipté est refusée
    // et auditée avant tout effet fournisseur.
    const missionId = "coverage-continuity-mission";
    const projectId = "coverage-continuity-project";
    const conversationId = `engine:${missionId}`;
    const now = new Date().toISOString();
    db.prepare("INSERT INTO projects(id,name,created_at,updated_at) VALUES(?,?,?,?)")
      .run(projectId, "Coverage continuity", now, now);
    createEngineRun({
      id: missionId,
      conversation_id: "coverage-source-conversation",
      project_id: projectId,
      goal: "prouver le refus avant effet",
      test_mode: true,
    });
    const draft = contracts.createMissionContractDraft({
      contract_id: "coverage-continuity-contract",
      mission_id: missionId,
      project_id: projectId,
      version: 1,
      objective: "prouver le refus avant effet",
      scope: ["coverage"],
      out_of_scope: ["production"],
      immutable_constraints: ["aucun effet"],
      forbidden_actions: ["deploy"],
      definition_of_done: [{
        criterion_id: "coverage-continuity",
        description: "le gateway refuse",
        required: true,
        acceptance_test_ids: ["coverage-test"],
      }],
      acceptance_tests: [{ test_id: "coverage-test", command: ["node", "--test"], required: true }],
      budget_policy: { max_context_bytes: 10_000 },
      human_approval_policy: { activation_required: true },
      supersedes_contract_id: null,
      created_at: now,
    });
    const activation = contracts.requestMissionContractActivation({
      contract_id: draft.contract_id,
      user_id: "bibi",
    });
    assert.equal(confirms.decideConfirm(activation.id, "bibi", "approved").ok, true);
    contracts.activateMissionContract({
      contract_id: draft.contract_id,
      confirm_id: activation.id,
      user_id: "bibi",
    });
    registry.upsertEntry({
      tool_id: "slack.coverage_regular",
      server_id: "slack",
      description: "preuve continuité sans mission",
      install_status: "ready",
      risk_level: "low",
      requires_confirm: false,
    });
    _resetRateLimitForTest();
    process.env.BOBY_CONTINUITY_MODE = "enforce";
    const gateway = Fastify({ logger: false });
    registerToolsV2Routes(gateway);
    await gateway.ready();
    try {
      const refused = await gateway.inject({
        method: "POST",
        url: "/api/tools/invoke",
        headers: { "x-boby-user": "bibi", "x-boby-agent": "human" },
        payload: {
          tool_id: "slack.coverage_regular",
          args: { text: "aucun effet" },
          conversation_id: conversationId,
        },
      });
      assert.equal(refused.statusCode, 403, refused.body);
      const audit = db.prepare(
        `SELECT payload_json FROM audit_events
         WHERE kind='continuity.dispatch.refused'
           AND json_extract(payload_json, '$.tool_id')='slack.coverage_regular'
         ORDER BY rowid DESC LIMIT 1`,
      ).get() as { payload_json: string } | undefined;
      assert.ok(audit, JSON.stringify({
        response: refused.json(),
        audit: db.prepare("SELECT kind,payload_json FROM audit_events ORDER BY rowid DESC LIMIT 8").all(),
      }));
      assert.equal(JSON.parse(audit.payload_json).mission_id, missionId);
    } finally {
      await gateway.close();
    }

    // Une vraie confirmation expirée annule le workflow au second passage et
    // n'appelle jamais le dispatcher.
    workflows._resetForTest();
    registry._resetForTest();
    confirms._resetForTest();
    let effects = 0;
    executor._setDispatchForTest(async () => {
      effects += 1;
      return { ok: true };
    });
    registry.upsertEntry({
      tool_id: "telegram.coverage_expired",
      server_id: "telegram",
      description: "écriture soumise à validation",
      install_status: "ready",
      capabilities: ["external_write"],
      risk_level: "high",
      requires_confirm: true,
    });
    const workflow = workflows.createWorkflow({
      id: "coverage-workflow-expired",
      user_id: "coverage-user",
      title: "Expiration déterministe",
      goal: "ne rien envoyer",
      dag: [{
        index: 0,
        tool_id: "telegram.coverage_expired",
        args: { text: "aucun effet" },
        depends_on: [],
        description: "attendre l'humain",
        requires_confirm: true,
      }],
      test_mode: false,
    });
    const paused = await executor.execute(workflow.id);
    assert.ok(paused.needs_human);
    db.prepare("UPDATE tools_pending_confirm SET expires_at=? WHERE id=?")
      .run("2000-01-01T00:00:00.000Z", paused.needs_human!.confirm_id);
    const expired = await executor.execute(workflow.id);
    assert.equal(expired.ok, false);
    // S.1 : à renouveler, pas annulé ; toujours aucun effet.
    assert.equal(expired.workflow.status, "paused");
    assert.match(expired.error ?? "", /expirée/);
    assert.equal(effects, 0);
  } finally {
    executor._setDispatchForTest(null);
    globalThis.fetch = originalFetch;
    if (originalContinuity === undefined) delete process.env.BOBY_CONTINUITY_MODE;
    else process.env.BOBY_CONTINUITY_MODE = originalContinuity;
  }
});
