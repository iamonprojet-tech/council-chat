import "../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { after, test } from "node:test";

import { db, setSetting } from "../db.ts";
import { MCP_LAST_SEEN_MAX_AGE_MS } from "../mcp/external/callable.ts";
import {
  _mcpExternalDispatchAttempts,
  _resetMcpExternalDispatchAttempts,
  _setDispatchToMcpExternalForTest,
} from "../mcp/external/dispatcher.ts";
import {
  _resetMcpExternalServersForTest,
  setMcpExternalServerStatus,
  upsertMcpExternalServer,
} from "../mcp/external/registry_table.ts";
import { setServerStateForConv } from "../mcp/gateway/gateway.ts";
import { decideConfirm } from "../mcp/gateway/human_confirm.ts";
import { upsertEntry } from "../mcp/gateway/tools_registry.ts";
import type { McpServerId } from "../mcp/gateway/types.ts";
import { execute, _setDispatchForTest } from "./executor.ts";
import { createWorkflow, listSteps } from "./store.ts";

// Ces tests exercent la frontière LIVE de `invokeTool` : en mode mock
// (BOBY_WORKFLOWS_MOCK=1) invokeTool retourne un résultat synthétique avant
// d'atteindre le registry, et la garde defense-in-depth ne serait jamais lue.
delete process.env.BOBY_WORKFLOWS_MOCK;

after(() => {
  _setDispatchForTest(null);
  _setDispatchToMcpExternalForTest(null);
});

test("workflow : entry disabled/failed/pending => zéro dispatch override", async () => {
  let calls = 0;
  _setDispatchForTest(async () => {
    calls += 1;
    return { ok: true, data: { lab: true } };
  });
  for (const status of ["disabled", "failed", "pending"] as const) {
    calls = 0;
    const toolId = `lab.${status}`;
    upsertEntry({
      tool_id: toolId,
      server_id: "lab",
      description: status,
      install_status: status,
      requires_confirm: false,
      required_scopes: [],
    });
    const wf = createWorkflow({
      user_id: "bibi",
      title: `refuse ${status}`,
      goal: "lab",
      test_mode: false,
      dag: [{
        index: 0,
        tool_id: toolId,
        args: {},
        depends_on: [],
        description: status,
        requires_confirm: false,
      }],
    });
    const r = await execute(wf.id);
    assert.equal(r.ok, false, status);
    assert.match(String(r.error), /not callable/);
    assert.equal(calls, 0, status);
  }
});

test("workflow : MCP stale => zéro dispatch même si conv enabled", async () => {
  _resetMcpExternalServersForTest();
  _resetMcpExternalDispatchAttempts();
  _setDispatchToMcpExternalForTest(() => ({ ok: true, data: { lab: true } }));
  setSetting("mcp.external.routes.enabled", "true");
  const saved = upsertMcpExternalServer({
    name: "wf-stale",
    transport: "http",
    endpoint: "https://mcp.example.test/mcp",
    install_status: "ready",
  });
  const serverId = `mcp:${saved.id}` as const;
  const toolId = `${serverId}.ping`;
  upsertEntry({
    tool_id: toolId,
    server_id: serverId,
    description: "ping",
    install_status: "ready",
    requires_confirm: false,
    required_scopes: [],
  });
  setMcpExternalServerStatus(saved.id, "ready", { tools_count: 1, touchLastSeen: true });
  const stale = new Date(Date.now() - MCP_LAST_SEEN_MAX_AGE_MS - 1000).toISOString();
  db.prepare("UPDATE mcp_external_servers SET last_seen=? WHERE id=?").run(stale, saved.id);
  setServerStateForConv(`workflow:pending`, serverId as McpServerId, { enabled: true, grantedScopes: [] });

  const wf = createWorkflow({
    user_id: "bibi",
    title: "mcp stale",
    goal: "lab",
    test_mode: false,
    dag: [{
      index: 0,
      tool_id: toolId,
      args: {},
      depends_on: [],
      description: "ping",
      requires_confirm: false,
    }],
  });
  const r = await execute(wf.id);
  assert.equal(r.ok, false);
  assert.match(String(r.error), /last_seen|not callable/);
  assert.equal(_mcpExternalDispatchAttempts(), 0);
});

// --- Frontière defense-in-depth DANS invokeTool (executor.ts:113-123) ---
//
// La pré-validation d'`execute()` relit le registry AVANT la vague, `invokeTool`
// le relit JUSTE AVANT le dispatch. Les deux lectures sont séparées dans le
// temps : ce test ouvre réellement cette fenêtre et prouve que la 2e lecture
// refuse un outil rétrogradé entre-temps.
test("workflow : outil rétrogradé pendant la vague => invokeTool refuse (2e lecture registry)", async () => {
  const calls: string[] = [];
  // Injection UNIQUE : le vrai dispatcher est remplacé une fois, et la seule
  // chose que le faux fait en plus de rendre un résultat, c'est une mutation
  // RÉELLE et synchrone du registry SQLite (aucun délai, aucun sleep).
  _setDispatchForTest(async (tool_id) => {
    calls.push(tool_id);
    if (tool_id === "lab.wave_a") {
      upsertEntry({
        tool_id: "lab.wave_b",
        server_id: "lab",
        description: "b",
        install_status: "pending",
        requires_confirm: false,
        required_scopes: [],
        capabilities: [],
        risk_level: "low",
      });
    }
    return { ok: true, data: { dispatched: tool_id } };
  });

  // Deux outils NON sensibles (capabilities vides + requires_confirm false) et
  // indépendants : la vague n'est pas scindée, les deux steps partent ensemble.
  for (const name of ["wave_a", "wave_b"] as const) {
    upsertEntry({
      tool_id: `lab.${name}`,
      server_id: "lab",
      description: name,
      install_status: "ready",
      requires_confirm: false,
      required_scopes: [],
      capabilities: [],
      risk_level: "low",
    });
  }

  const wf = createWorkflow({
    user_id: "bibi",
    title: "registry rétrogradé en cours de vague",
    goal: "lab",
    test_mode: false,
    dag: [
      {
        index: 0,
        tool_id: "lab.wave_a",
        args: {},
        depends_on: [],
        description: "a",
        requires_confirm: false,
      },
      {
        index: 1,
        tool_id: "lab.wave_b",
        args: {},
        depends_on: [],
        description: "b",
        requires_confirm: false,
      },
    ],
  });

  const r = await execute(wf.id);

  // Le step 1 a passé la pré-validation (il était `ready`) mais N'EST PAS
  // dispatché : seule la 2e lecture registry, dans invokeTool, l'arrête.
  assert.deepEqual(calls, ["lab.wave_a"]);
  assert.equal(r.ok, false);
  assert.match(String(r.error), /install_status not callable/);
  // Conséquence persistée, pas seulement la valeur de retour.
  assert.equal(r.workflow.status, "failed");
  assert.match(String(r.workflow.error), /install_status not callable/);
  const steps = listSteps(wf.id);
  assert.equal(steps[0]!.status, "done");
  assert.equal(steps[1]!.status, "failed");
  assert.match(String(steps[1]!.error), /install_status not callable/);
});

// Contre-épreuve du test « MCP stale » ci-dessus : serveur externe frais et
// ready => la frontière MCP d'invokeTool (allowExternalMcpDispatch) autorise, et
// le dispatch n'a lieu qu'APRÈS approbation humaine explicite.
test("workflow : MCP externe frais + approbation => dispatch réel après reprise", async () => {
  _resetMcpExternalServersForTest();
  _resetMcpExternalDispatchAttempts();
  setSetting("mcp.external.routes.enabled", "true");
  const saved = upsertMcpExternalServer({
    name: "wf-fresh",
    transport: "http",
    endpoint: "https://mcp.example.test/mcp",
    install_status: "ready",
  });
  const serverId = `mcp:${saved.id}` as const;
  const toolId = `${serverId}.ping`;
  upsertEntry({
    tool_id: toolId,
    server_id: serverId,
    description: "ping",
    install_status: "ready",
    requires_confirm: false,
    required_scopes: [],
    capabilities: [],
    risk_level: "low",
  });
  // last_seen frais : c'est l'unique différence avec le cas stale.
  setMcpExternalServerStatus(saved.id, "ready", { tools_count: 1, touchLastSeen: true });
  setServerStateForConv(`workflow:fresh`, serverId as McpServerId, { enabled: true, grantedScopes: [] });

  const calls: string[] = [];
  _setDispatchForTest(async (tool_id) => {
    calls.push(tool_id);
    return { ok: true, data: { pong: true } };
  });

  const wf = createWorkflow({
    user_id: "bibi",
    title: "mcp frais",
    goal: "lab",
    test_mode: false,
    dag: [{
      index: 0,
      tool_id: toolId,
      args: {},
      depends_on: [],
      description: "ping",
      requires_confirm: false,
    }],
  });

  // 1er execute : tout outil MCP externe exige une confirmation humaine.
  const r1 = await execute(wf.id);
  assert.equal(r1.ok, false);
  assert.ok(r1.needs_human, "un outil mcp: doit toujours passer par un checkpoint");
  assert.equal(r1.workflow.status, "paused");
  assert.deepEqual(calls, [], "aucun dispatch avant approbation");

  // Approbation humaine, puis reprise.
  assert.equal(decideConfirm(r1.needs_human!.confirm_id, "bibi", "approved").ok, true);
  const r2 = await execute(wf.id);

  assert.equal(r2.ok, true);
  assert.deepEqual(calls, [toolId]);
  assert.equal(r2.workflow.status, "done");
  const steps = listSteps(wf.id);
  assert.equal(steps[0]!.status, "done");
  assert.deepEqual(steps[0]!.result, { pong: true });
  // Le confirm est single-use : il a été consommé, pas laissé rejouable.
  assert.equal(r2.workflow.confirm_id, null);
});
