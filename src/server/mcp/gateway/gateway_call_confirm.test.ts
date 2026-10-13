import "../../test_helpers/force_test_db.ts";

process.env.BOBY_GATEWAY_KEY =
  process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import assert from "node:assert/strict";
import { after, test } from "node:test";
import Fastify from "fastify";

import { setSetting } from "../../db.ts";
import {
  _mcpExternalDispatchAttempts,
  _mcpExternalDispatchCalls,
  _resetMcpExternalDispatchAttempts,
  _setDispatchToMcpExternalForTest,
} from "../external/dispatcher.ts";
import {
  _resetMcpExternalServersForTest,
  setMcpExternalServerStatus,
  upsertMcpExternalServer,
} from "../external/registry_table.ts";
import { createPendingConfirm, decideConfirm, getPendingConfirm } from "./human_confirm.ts";
import { checkRateLimit, _resetRateLimitForTest } from "./policy.ts";
import { registerMcpGatewayRoutes } from "./routes.ts";
import { registerToolsV2Routes } from "./routes_v2.ts";
import { getAdapter, setServerStateForConv } from "./gateway.ts";
import { enforceToolConfirmGate } from "./tool_confirm_gate.ts";
import type { McpServerId } from "./types.ts";
import { upsertEntry } from "./tools_registry.ts";

after(() => {
  _setDispatchToMcpExternalForTest(null);
});

async function withApp<T>(fn: (app: ReturnType<typeof Fastify>) => Promise<T>): Promise<T> {
  const app = Fastify({ logger: false });
  registerMcpGatewayRoutes(app);
  registerToolsV2Routes(app);
  await app.ready();
  try {
    return await fn(app);
  } finally {
    await app.close();
  }
}

function setupExternalMutator(): { serverId: `mcp:${string}`; toolId: string } {
  _resetMcpExternalServersForTest();
  _resetMcpExternalDispatchAttempts();
  _setDispatchToMcpExternalForTest(() => ({ ok: true, data: { lab: true } }));
  setSetting("mcp.external.routes.enabled", "true");
  const saved = upsertMcpExternalServer({
    name: "confirm-lab",
    transport: "http",
    endpoint: "https://mcp.example.test/mcp",
    install_status: "ready",
  });
  const serverId = `mcp:${saved.id}` as const;
  const toolId = `${serverId}.mutate`;
  upsertEntry({
    tool_id: toolId,
    server_id: serverId,
    description: "lab mutate",
    install_status: "ready",
    requires_confirm: true,
    required_scopes: [],
  });
  setMcpExternalServerStatus(saved.id, "ready", { tools_count: 1, touchLastSeen: true });
  setServerStateForConv("conv-confirm-lab", serverId as McpServerId, { enabled: true, grantedScopes: [] });
  return { serverId, toolId };
}

test("POST /api/mcp/gateway/call : refus sans confirm, reuse, succès seulement avec confirm, zéro dispatch au refus", async () => {
  const { serverId, toolId } = setupExternalMutator();
  await withApp(async (app) => {
    const denied = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      headers: { "x-boby-user": "bibi" },
      payload: {
        server: serverId,
        tool: toolId,
        args: { x: 1 },
        conversationId: "conv-confirm-lab",
      },
    });
    assert.equal(denied.statusCode, 202);
    const pending = denied.json() as { requires_confirm?: boolean; confirm_id?: string };
    assert.equal(pending.requires_confirm, true);
    assert.ok(pending.confirm_id);
    assert.equal(_mcpExternalDispatchAttempts(), 0, "aucun dispatch sans confirm");

    const reuseDenied = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      headers: { "x-boby-user": "bibi" },
      payload: {
        server: serverId,
        tool: toolId,
        args: { x: 1 },
        conversationId: "conv-confirm-lab",
        confirm_id: pending.confirm_id,
      },
    });
    assert.equal(reuseDenied.statusCode, 403);
    assert.match(String((reuseDenied.json() as { error?: string }).error), /status=pending|confirm/);
    assert.equal(_mcpExternalDispatchAttempts(), 0, "aucun dispatch si confirm non approuvé");

    const approved = decideConfirm(pending.confirm_id!, "bibi", "approved");
    assert.equal(approved.ok, true);

    const first = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      headers: { "x-boby-user": "bibi" },
      payload: {
        server: serverId,
        tool: toolId,
        args: { x: 1 },
        conversationId: "conv-confirm-lab",
        confirm_id: pending.confirm_id,
      },
    });
    assert.equal(first.statusCode, 200);
    assert.deepEqual((first.json() as { data?: unknown }).data, { lab: true });
    const used = getPendingConfirm(pending.confirm_id!);
    assert.equal(used?.status, "used");
    const afterFirst = _mcpExternalDispatchAttempts();
    assert.equal(afterFirst, 1, "un seul dispatch après confirm valide");
    assert.deepEqual(_mcpExternalDispatchCalls(), [{
      tool_id: toolId,
      args: { x: 1 },
      server_id: serverId,
      conversationId: "conv-confirm-lab",
    }]);

    const replay = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      headers: { "x-boby-user": "bibi" },
      payload: {
        server: serverId,
        tool: toolId,
        args: { x: 1 },
        conversationId: "conv-confirm-lab",
        confirm_id: pending.confirm_id,
      },
    });
    assert.equal(replay.statusCode, 403);
    assert.equal(_mcpExternalDispatchAttempts(), afterFirst, "reuse : pas de nouveau dispatch");
  });
});

test("enforceToolConfirmGate : policy deny avant proceed, aucune exception externe", () => {
  const { toolId, serverId } = setupExternalMutator();
  const guest = enforceToolConfirmGate({
    user_id: "guest",
    tool_id: toolId,
    server: serverId,
    args: { x: 1 },
  });
  assert.equal(guest.kind, "halt");
  if (guest.kind === "halt") {
    assert.equal(guest.status, 403);
    assert.match(String(guest.body.error), /policy:/);
  }
  assert.equal(_mcpExternalDispatchAttempts(), 0);
});

test("enforceToolConfirmGate : une confirmation ancienne sans contexte exige une nouvelle approbation", () => {
  const { toolId, serverId } = setupExternalMutator();
  const legacy = createPendingConfirm({
    user_id: "bibi",
    tool_id: toolId,
    args: { x: 1 },
    risk_level: "high",
    reason: "legacy",
  });
  assert.equal(decideConfirm(legacy.id, "bibi", "approved").ok, true);
  const result = enforceToolConfirmGate({
    user_id: "bibi",
    tool_id: toolId,
    server: serverId,
    conversationId: "conv-confirm-lab",
    args: { x: 1 },
    confirm_id: legacy.id,
  });
  assert.equal(result.kind, "halt");
  if (result.kind === "halt") {
    assert.equal(result.status, 403);
    assert.equal(result.body.requires_confirm, true);
    assert.match(String(result.body.error), /ancienne confirmation|nouvelle confirmation/i);
  }
  assert.equal(getPendingConfirm(legacy.id)?.status, "approved", "la preuve legacy reste non consommée");
  assert.equal(_mcpExternalDispatchAttempts(), 0);
});

test("POST /api/mcp/gateway/call : non-bibi / pending / disabled / failed / inconnu => 403, zéro dispatch", async () => {
  const { serverId, toolId } = setupExternalMutator();
  const pending = createPendingConfirm({
    user_id: "guest",
    tool_id: toolId,
    args: { x: 1 },
    risk_level: "high",
    reason: "lab",
  });
  assert.equal(decideConfirm(pending.id, "guest", "approved").ok, true);

  await withApp(async (app) => {
    const guestNoConfirm = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      headers: { "x-boby-user": "guest" },
      payload: { server: serverId, tool: toolId, args: { x: 1 }, conversationId: "conv-confirm-lab" },
    });
    assert.equal(guestNoConfirm.statusCode, 403);
    assert.equal((guestNoConfirm.json() as { confirm_id?: string }).confirm_id, undefined);
    assert.equal(_mcpExternalDispatchAttempts(), 0);

    const guestWithConfirm = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      headers: { "x-boby-user": "guest" },
      payload: {
        server: serverId,
        tool: toolId,
        args: { x: 1 },
        conversationId: "conv-confirm-lab",
        confirm_id: pending.id,
      },
    });
    assert.equal(guestWithConfirm.statusCode, 403);
    assert.match(String((guestWithConfirm.json() as { error?: string }).error), /policy:/);
    assert.equal(getPendingConfirm(pending.id)?.status, "approved", "policy deny ne consomme pas le confirm");
    assert.equal(_mcpExternalDispatchAttempts(), 0);

    const unknown = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      headers: { "x-boby-user": "bibi" },
      payload: {
        server: serverId,
        tool: `${serverId}.inconnu`,
        args: {},
        conversationId: "conv-confirm-lab",
      },
    });
    assert.equal(unknown.statusCode, 403);
    assert.equal(_mcpExternalDispatchAttempts(), 0);
  });

  for (const status of ["pending", "disabled", "failed"] as const) {
    _resetMcpExternalDispatchAttempts();
    upsertEntry({
      tool_id: toolId,
      server_id: serverId,
      description: "lab mutate",
      install_status: status,
      requires_confirm: true,
      required_scopes: [],
    });
    const deniedConfirm = createPendingConfirm({
      user_id: "bibi",
      tool_id: toolId,
      args: { x: 1 },
      risk_level: "high",
      reason: "lab",
    });
    assert.equal(decideConfirm(deniedConfirm.id, "bibi", "approved").ok, true);
    await withApp(async (app) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/mcp/gateway/call",
        headers: { "x-boby-user": "bibi" },
        payload: {
          server: serverId,
          tool: toolId,
          args: { x: 1 },
          conversationId: "conv-confirm-lab",
          confirm_id: deniedConfirm.id,
        },
      });
      assert.equal(res.statusCode, 403, status);
      assert.match(String((res.json() as { error?: string }).error), /policy:|install_status|not visible/);
      assert.equal(getPendingConfirm(deniedConfirm.id)?.status, "approved", `${status}: confirm intact`);
      assert.equal(_mcpExternalDispatchAttempts(), 0, `${status}: zéro dispatch`);
    });
  }
});

test("POST /api/mcp/gateway/call : rate limit => 429, zéro dispatch, confirm non consommé", async () => {
  const { serverId, toolId } = setupExternalMutator();
  _resetRateLimitForTest();
  const pending = createPendingConfirm({
    user_id: "bibi",
    tool_id: toolId,
    args: { x: 1 },
    risk_level: "high",
    reason: "lab",
  });
  assert.equal(decideConfirm(pending.id, "bibi", "approved").ok, true);
  for (let i = 0; i < 60; i++) checkRateLimit("bibi", toolId);
  await withApp(async (app) => {
    const res = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      headers: { "x-boby-user": "bibi" },
      payload: {
        server: serverId,
        tool: toolId,
        args: { x: 1 },
        conversationId: "conv-confirm-lab",
        confirm_id: pending.id,
      },
    });
    assert.equal(res.statusCode, 429);
    assert.equal(getPendingConfirm(pending.id)?.status, "approved");
    assert.equal(_mcpExternalDispatchAttempts(), 0);
  });
  _resetRateLimitForTest();
});

test("POST /api/mcp/gateway/call : mismatch server/conversation => 403, zéro dispatch, confirm intact", async () => {
  const { serverId, toolId } = setupExternalMutator();
  const other = upsertMcpExternalServer({
    name: "confirm-other",
    transport: "http",
    endpoint: "https://mcp.example.test/other",
    install_status: "ready",
  });
  const otherServer = `mcp:${other.id}` as const;
  setServerStateForConv("conv-other", serverId as McpServerId, { enabled: true, grantedScopes: [] });
  setServerStateForConv("conv-confirm-lab", otherServer as McpServerId, { enabled: true, grantedScopes: [] });
  await withApp(async (app) => {
    const created = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      headers: { "x-boby-user": "bibi" },
      payload: {
        server: serverId,
        tool: toolId,
        args: { x: 1 },
        conversationId: "conv-confirm-lab",
      },
    });
    assert.equal(created.statusCode, 202);
    const confirmId = (created.json() as { confirm_id: string }).confirm_id;
    assert.equal(decideConfirm(confirmId, "bibi", "approved").ok, true);
    const bound = getPendingConfirm(confirmId);
    assert.equal(bound?.server, serverId);
    assert.equal(bound?.conversationId, "conv-confirm-lab");

    const convMismatch = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      headers: { "x-boby-user": "bibi" },
      payload: {
        server: serverId,
        tool: toolId,
        args: { x: 1 },
        conversationId: "conv-other",
        confirm_id: confirmId,
      },
    });
    assert.equal(convMismatch.statusCode, 403);
    assert.match(String((convMismatch.json() as { error?: string }).error), /context mismatch/);
    assert.equal(getPendingConfirm(confirmId)?.status, "approved");
    assert.equal(_mcpExternalDispatchAttempts(), 0);
    assert.deepEqual(_mcpExternalDispatchCalls(), []);

    const serverMismatch = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      headers: { "x-boby-user": "bibi" },
      payload: {
        server: otherServer,
        tool: toolId,
        args: { x: 1 },
        conversationId: "conv-confirm-lab",
        confirm_id: confirmId,
      },
    });
    assert.equal(serverMismatch.statusCode, 403);
    assert.match(String((serverMismatch.json() as { error?: string }).error), /context mismatch/);
    assert.equal(getPendingConfirm(confirmId)?.status, "approved");
    assert.equal(_mcpExternalDispatchAttempts(), 0);
    assert.deepEqual(_mcpExternalDispatchCalls(), []);
  });
  _setDispatchToMcpExternalForTest(null);
});

test("POST /api/mcp/gateway/call : safety refuse avant de consommer la confirmation", async () => {
  const { serverId, toolId } = setupExternalMutator();
  const pending = createPendingConfirm({
    user_id: "bibi",
    tool_id: toolId,
    args: { x: 1 },
    server: serverId,
    conversationId: "conv-confirm-lab",
    risk_level: "high",
    reason: "lab",
  });
  assert.equal(decideConfirm(pending.id, "bibi", "approved").ok, true);
  setServerStateForConv("conv-confirm-lab", serverId as McpServerId, {
    enabled: false,
    grantedScopes: [],
  });

  await withApp(async (app) => {
    const res = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      headers: { "x-boby-user": "bibi" },
      payload: {
        server: serverId,
        tool: toolId,
        args: { x: 1 },
        conversationId: "conv-confirm-lab",
        confirm_id: pending.id,
      },
    });
    assert.equal(res.statusCode, 403);
    assert.match(String((res.json() as { error?: string }).error), /not enabled/);
  });
  assert.equal(getPendingConfirm(pending.id)?.status, "approved", "confirmation non consommée");
  assert.equal(_mcpExternalDispatchAttempts(), 0);
});

test("POST /api/tools/invoke : refuse un appel sans conversation_id avant toute confirmation", async () => {
  const { toolId } = setupExternalMutator();
  await withApp(async (app) => {
    const res = await app.inject({
      method: "POST",
      url: "/api/tools/invoke",
      headers: { "x-boby-user": "bibi" },
      payload: { tool_id: toolId, args: { x: 1 } },
    });
    assert.equal(res.statusCode, 400);
    const body = res.json() as { error?: string };
    assert.match(String(body.error), /conversation_id requis/);
  });
  assert.equal(_mcpExternalDispatchAttempts(), 0);
});

test("POST /api/tools/invoke : un outil pending ne connecte ni ne dispatche", async () => {
  const { serverId, toolId } = setupExternalMutator();
  upsertEntry({
    tool_id: toolId,
    server_id: serverId,
    description: "pending lab",
    install_status: "pending",
    requires_confirm: true,
    required_scopes: [],
  });
  await withApp(async (app) => {
    const response = await app.inject({
      method: "POST",
      url: "/api/tools/invoke",
      headers: { "x-boby-user": "bibi" },
      payload: {
        tool_id: toolId,
        args: { x: 1 },
        conversation_id: "conv-confirm-lab",
      },
    });
    assert.equal(response.statusCode, 403);
    assert.match(String((response.json() as { error?: string }).error), /install_status|policy|visible/);
    assert.equal((response.json() as { confirm_id?: string }).confirm_id, undefined);
  });
  assert.equal(_mcpExternalDispatchAttempts(), 0);
});

test("POST /api/tools/invoke : builtin pending produit zéro connect et zéro call", async () => {
  const toolId = "tavily.pending-probe";
  upsertEntry({
    tool_id: toolId,
    server_id: "tavily",
    description: "pending builtin",
    install_status: "pending",
    requires_confirm: false,
    required_scopes: [],
  });
  setServerStateForConv("conv-pending-builtin", "tavily", { enabled: true, grantedScopes: [] });
  const adapter = getAdapter("tavily");
  assert.ok(adapter);
  const originalConnect = adapter.connect;
  const originalCall = adapter.call;
  let connects = 0;
  let calls = 0;
  adapter.connect = async () => { connects += 1; return { ok: true }; };
  adapter.call = async () => { calls += 1; return { ok: true }; };
  try {
    await withApp(async (app) => {
      const response = await app.inject({
        method: "POST",
        url: "/api/tools/invoke",
        headers: { "x-boby-user": "bibi" },
        payload: {
          tool_id: toolId,
          args: { query: "x" },
          conversation_id: "conv-pending-builtin",
        },
      });
      assert.equal(response.statusCode, 403);
    });
    assert.equal(connects, 0);
    assert.equal(calls, 0);
  } finally {
    adapter.connect = originalConnect;
    adapter.call = originalCall;
  }
});

test("POST /api/tools/invoke : MCP externe dynamique attend le juge puis produit un seul effet", async () => {
  const { toolId } = setupExternalMutator();
  await withApp(async (app) => {
    const pendingResponse = await app.inject({
      method: "POST",
      url: "/api/tools/invoke",
      headers: { "x-boby-user": "bibi" },
      payload: {
        tool_id: toolId,
        args: { x: 1 },
        conversation_id: "conv-confirm-lab",
      },
    });
    assert.equal(pendingResponse.statusCode, 202);
    const pending = pendingResponse.json() as { confirm_id?: string };
    assert.ok(pending.confirm_id);
    assert.equal(_mcpExternalDispatchAttempts(), 0);
    assert.equal(decideConfirm(pending.confirm_id!, "bibi", "approved").ok, true);

    const invoked = await app.inject({
      method: "POST",
      url: "/api/tools/invoke",
      headers: { "x-boby-user": "bibi" },
      payload: {
        tool_id: toolId,
        args: { x: 1 },
        conversation_id: "conv-confirm-lab",
        confirm_id: pending.confirm_id,
      },
    });
    assert.equal(invoked.statusCode, 200, invoked.body);
    assert.equal(_mcpExternalDispatchAttempts(), 1);
    assert.equal(getPendingConfirm(pending.confirm_id!)?.status, "used");

    const replay = await app.inject({
      method: "POST",
      url: "/api/tools/invoke",
      headers: { "x-boby-user": "bibi" },
      payload: {
        tool_id: toolId,
        args: { x: 1 },
        conversation_id: "conv-confirm-lab",
        confirm_id: pending.confirm_id,
      },
    });
    assert.equal(replay.statusCode, 403);
    assert.equal(_mcpExternalDispatchAttempts(), 1, "rejeu sans second effet");
  });
});
