import "../../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";

import { db, setSetting } from "../../db.ts";
import { MCP_LAST_SEEN_MAX_AGE_MS } from "../external/callable.ts";
import {
  _resetMcpExternalServersForTest,
  setMcpExternalServerStatus,
  upsertMcpExternalServer,
} from "../external/registry_table.ts";
import { getServerStatus } from "./gateway.ts";
import { registerMcpGatewayRoutes } from "./routes.ts";
import { upsertEntry } from "./tools_registry.ts";

const LAB_MCP = "https://mcp.example.test/mcp";

test("builtin : callable seulement si connected et tools", () => {
  const status = getServerStatus("conv-builtin");
  const builtins = status.filter((s) => !String(s.id).startsWith("mcp:"));
  assert.ok(builtins.length > 0);
  for (const b of builtins) {
    if (b.connected && b.tools.length > 0) {
      assert.equal(b.call_state, "callable");
    } else {
      assert.equal(b.call_state, "NOT_SUPPORTED");
    }
  }
});

test("externe pending / 0 outil : NOT_SUPPORTED, pas d'activation", () => {
  _resetMcpExternalServersForTest();
  const pending = upsertMcpExternalServer({
    name: "ext-pending",
    transport: "http",
    endpoint: LAB_MCP,
    install_status: "pending",
  });
  const failed = upsertMcpExternalServer({
    name: "ext-failed",
    transport: "http",
    endpoint: `${LAB_MCP}-fail`,
    install_status: "failed",
  });
  const status = getServerStatus("conv-call-state");
  const p = status.find((s) => s.id === `mcp:${pending.id}`);
  const f = status.find((s) => s.id === `mcp:${failed.id}`);
  assert.ok(p, "externe pending listé");
  assert.ok(f, "externe failed listé");
  assert.equal(p.call_state, "NOT_SUPPORTED");
  assert.equal(f.call_state, "NOT_SUPPORTED");
  assert.equal(p.enabledForConv, false);
  assert.equal(p.connected, false);
  assert.equal(p.tools.length, 0);
});

test("externe ready sans outil : NOT_SUPPORTED", () => {
  _resetMcpExternalServersForTest();
  const readyZero = upsertMcpExternalServer({
    name: "ext-ready-zero",
    transport: "http",
    endpoint: `${LAB_MCP}-zero`,
    install_status: "ready",
  });
  setMcpExternalServerStatus(readyZero.id, "ready", { tools_count: 0 });
  const row = getServerStatus("conv-zero").find((s) => s.id === `mcp:${readyZero.id}`);
  assert.ok(row);
  assert.equal(row.call_state, "NOT_SUPPORTED");
  assert.equal(row.connected, false);
});

test("GET /api/mcp/gateway/status expose call_state des externes", async () => {
  _resetMcpExternalServersForTest();
  const saved = upsertMcpExternalServer({
    name: "ext-route",
    transport: "http",
    endpoint: `${LAB_MCP}-route`,
    install_status: "pending",
  });
  const app = Fastify({ logger: false });
  registerMcpGatewayRoutes(app);
  await app.ready();
  try {
    const res = await app.inject({
      method: "GET",
      url: "/api/mcp/gateway/status?conversationId=conv-route",
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      servers: Array<{ id: string; call_state?: string }>;
    };
    const ext = body.servers.find((s) => s.id === `mcp:${saved.id}`);
    assert.ok(ext, "externe dans le contrat status");
    assert.equal(ext.call_state, "NOT_SUPPORTED");
  } finally {
    await app.close();
  }
});

test("externe : tools_count historique sans tool registry READY => NOT_SUPPORTED", () => {
  _resetMcpExternalServersForTest();
  setSetting("mcp.external.routes.enabled", "true");
  const saved = upsertMcpExternalServer({
    name: "ext-hist-count",
    transport: "http",
    endpoint: LAB_MCP,
    install_status: "ready",
  });
  setMcpExternalServerStatus(saved.id, "ready", { tools_count: 7, touchLastSeen: true });
  const row = getServerStatus("conv-hist").find((s) => s.id === `mcp:${saved.id}`);
  assert.ok(row);
  assert.equal(row.call_state, "NOT_SUPPORTED");
  assert.equal(row.connected, false);
});

test("externe : last_seen stale ou absent => NOT_SUPPORTED malgré tool READY", () => {
  _resetMcpExternalServersForTest();
  setSetting("mcp.external.routes.enabled", "true");
  const saved = upsertMcpExternalServer({
    name: "ext-stale",
    transport: "http",
    endpoint: LAB_MCP,
    install_status: "ready",
  });
  const serverId = `mcp:${saved.id}`;
  upsertEntry({
    tool_id: `${serverId}.ping`,
    server_id: serverId,
    description: "ping",
    install_status: "ready",
    required_scopes: [],
  });
  setMcpExternalServerStatus(saved.id, "ready", { tools_count: 1, touchLastSeen: false });
  const absent = getServerStatus("conv-absent").find((s) => s.id === serverId);
  assert.equal(absent?.call_state, "NOT_SUPPORTED");

  setMcpExternalServerStatus(saved.id, "ready", { tools_count: 1, touchLastSeen: true });
  const stale = new Date(Date.now() - MCP_LAST_SEEN_MAX_AGE_MS - 1000).toISOString();
  db.prepare("UPDATE mcp_external_servers SET last_seen=? WHERE id=?").run(stale, saved.id);
  const staleRow = getServerStatus("conv-stale").find((s) => s.id === serverId);
  assert.equal(staleRow?.call_state, "NOT_SUPPORTED");
  assert.equal(staleRow?.connected, false);
});

test("externe : last_seen frais + tool registry READY/callable => callable", () => {
  _resetMcpExternalServersForTest();
  setSetting("mcp.external.routes.enabled", "true");
  const saved = upsertMcpExternalServer({
    name: "ext-fresh",
    transport: "http",
    endpoint: LAB_MCP,
    install_status: "ready",
  });
  const serverId = `mcp:${saved.id}`;
  upsertEntry({
    tool_id: `${serverId}.ping`,
    server_id: serverId,
    description: "ping",
    install_status: "ready",
    required_scopes: [],
  });
  setMcpExternalServerStatus(saved.id, "ready", { tools_count: 1, touchLastSeen: true });
  const row = getServerStatus("conv-fresh").find((s) => s.id === serverId);
  assert.ok(row);
  assert.equal(row.call_state, "callable");
  assert.equal(row.connected, true);
  assert.equal(row.tools.length, 1);
});
