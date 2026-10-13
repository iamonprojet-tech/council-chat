import "../../test_helpers/force_test_db.ts";

process.env.BOBY_GATEWAY_KEY =
  process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import assert from "node:assert/strict";
import { after, test } from "node:test";
import Fastify from "fastify";

import { db, setSetting } from "../../db.ts";
import { callTool, setServerStateForConv } from "../gateway/gateway.ts";
import { createPendingConfirm, decideConfirm } from "../gateway/human_confirm.ts";
import { registerMcpGatewayRoutes } from "../gateway/routes.ts";
import { upsertEntry } from "../gateway/tools_registry.ts";
import type { McpServerId } from "../gateway/types.ts";
import { MCP_LAST_SEEN_MAX_AGE_MS } from "./callable.ts";
import {
  _mcpExternalDispatchAttempts,
  _mcpExternalDispatchCalls,
  _resetMcpExternalDispatchAttempts,
  _setDispatchToMcpExternalForTest,
  dispatchToMcpExternal,
} from "./dispatcher.ts";
import {
  _resetMcpExternalServersForTest,
  setMcpExternalServerStatus,
  upsertMcpExternalServer,
} from "./registry_table.ts";

after(() => {
  _setDispatchToMcpExternalForTest(null);
});

const LAB = "https://mcp.example.test/mcp";

function seedExternal(name: string): { serverId: `mcp:${string}`; toolId: string; id: string } {
  _resetMcpExternalServersForTest();
  _resetMcpExternalDispatchAttempts();
  _setDispatchToMcpExternalForTest(() => ({ ok: true, data: { lab: true } }));
  setSetting("mcp.external.routes.enabled", "true");
  const saved = upsertMcpExternalServer({
    name,
    transport: "http",
    endpoint: LAB,
    install_status: "ready",
  });
  const serverId = `mcp:${saved.id}` as const;
  const toolId = `${serverId}.ping`;
  upsertEntry({
    tool_id: toolId,
    server_id: serverId,
    description: "ping",
    install_status: "ready",
    required_scopes: [],
  });
  setMcpExternalServerStatus(saved.id, "ready", { tools_count: 1, touchLastSeen: true });
  setServerStateForConv("conv-bound", serverId as McpServerId, { enabled: true, grantedScopes: [] });
  return { serverId, toolId, id: saved.id };
}

test("dispatcher : stale / disabled / failed / pending entry => zéro dispatch", async () => {
  const stale = seedExternal("bound-stale");
  const staleAt = new Date(Date.now() - MCP_LAST_SEEN_MAX_AGE_MS - 1000).toISOString();
  db.prepare("UPDATE mcp_external_servers SET last_seen=? WHERE id=?").run(staleAt, stale.id);
  const staleR = await dispatchToMcpExternal(stale.toolId, {}, { server_id: stale.serverId });
  assert.equal(staleR.ok, false);
  assert.match(String(staleR.error), /last_seen|not callable/);
  assert.equal(_mcpExternalDispatchAttempts(), 0);

  const disabled = seedExternal("bound-disabled");
  setMcpExternalServerStatus(disabled.id, "disabled", { touchLastSeen: true });
  const disR = await dispatchToMcpExternal(disabled.toolId, {}, { server_id: disabled.serverId });
  assert.equal(disR.ok, false);
  assert.equal(_mcpExternalDispatchAttempts(), 0);

  const failed = seedExternal("bound-failed");
  setMcpExternalServerStatus(failed.id, "failed", { touchLastSeen: true });
  const failR = await dispatchToMcpExternal(failed.toolId, {}, { server_id: failed.serverId });
  assert.equal(failR.ok, false);
  assert.equal(_mcpExternalDispatchAttempts(), 0);

  const pendingTool = seedExternal("bound-pending-tool");
  upsertEntry({
    tool_id: pendingTool.toolId,
    server_id: pendingTool.serverId,
    description: "ping",
    install_status: "pending",
    required_scopes: [],
  });
  const pendR = await dispatchToMcpExternal(pendingTool.toolId, {}, { server_id: pendingTool.serverId });
  assert.equal(pendR.ok, false);
  assert.equal(_mcpExternalDispatchAttempts(), 0);
  assert.deepEqual(_mcpExternalDispatchCalls(), []);
});

test("dispatcher : ancienne ligne HTTP authentifiée => zéro dispatch", async () => {
  const legacy = seedExternal("legacy-cleartext-dispatch");
  upsertMcpExternalServer({
    id: legacy.id,
    name: "Legacy cleartext dispatch",
    transport: "http",
    endpoint: "https://mcp.example.test/mcp",
    auth_token: "legacy-secret",
    install_status: "ready",
  });
  db.prepare("UPDATE mcp_external_servers SET endpoint=? WHERE id=?")
    .run("http://93.184.216.34/mcp", legacy.id);
  const result = await dispatchToMcpExternal(
    legacy.toolId,
    {},
    { server_id: legacy.serverId },
  );
  assert.equal(result.ok, false);
  assert.match(String(result.error), /not callable/);
  assert.equal(_mcpExternalDispatchAttempts(), 0);
  assert.deepEqual(_mcpExternalDispatchCalls(), []);
});

test("callTool : conv enabled + last_seen stale => 403, zéro dispatch", async () => {
  const { serverId, toolId, id } = seedExternal("bound-calltool");
  const staleAt = new Date(Date.now() - MCP_LAST_SEEN_MAX_AGE_MS - 1000).toISOString();
  db.prepare("UPDATE mcp_external_servers SET last_seen=? WHERE id=?").run(staleAt, id);
  const r = await callTool({
    server: serverId as McpServerId,
    tool: toolId,
    args: {},
    conversationId: "conv-bound",
  });
  assert.equal(r.status, 403);
  assert.equal(r.body.ok, false);
  assert.equal(_mcpExternalDispatchAttempts(), 0);
});

test("gateway/call : confirm valide + conv enabled + MCP stale => 403, zéro dispatch", async () => {
  const { serverId, toolId, id } = seedExternal("bound-confirm");
  const staleAt = new Date(Date.now() - MCP_LAST_SEEN_MAX_AGE_MS - 1000).toISOString();
  db.prepare("UPDATE mcp_external_servers SET last_seen=? WHERE id=?").run(staleAt, id);
  const pending = createPendingConfirm({
    user_id: "bibi",
    tool_id: toolId,
    args: { x: 1 },
    server: serverId,
    conversationId: "conv-bound",
    risk_level: "high",
    reason: "lab",
  });
  assert.equal(decideConfirm(pending.id, "bibi", "approved").ok, true);
  const app = Fastify({ logger: false });
  registerMcpGatewayRoutes(app);
  await app.ready();
  try {
    const res = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      headers: { "x-boby-user": "bibi" },
      payload: {
        server: serverId,
        tool: toolId,
        args: { x: 1 },
        conversationId: "conv-bound",
        confirm_id: pending.id,
      },
    });
    assert.equal(res.statusCode, 403);
    assert.equal(_mcpExternalDispatchAttempts(), 0);
    assert.deepEqual(_mcpExternalDispatchCalls(), []);
  } finally {
    await app.close();
  }
});
