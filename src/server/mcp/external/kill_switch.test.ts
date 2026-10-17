import "../../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";

import { db, setSetting } from "../../db.ts";
import { getServerStatus, setServerStateForConv } from "../gateway/gateway.ts";
import type { McpServerId } from "../gateway/types.ts";
import { upsertEntry } from "../gateway/tools_registry.ts";
import { registerMcpGatewayRoutes } from "../gateway/routes.ts";
import {
  _mcpExternalDispatchAttempts,
  _resetMcpExternalDispatchAttempts,
  dispatchToMcpExternal,
} from "./dispatcher.ts";
import { mcpExternalRoutesEnabled } from "./kill_switch.ts";
import {
  _resetMcpExternalServersForTest,
  setMcpExternalServerStatus,
  upsertMcpExternalServer,
} from "./registry_table.ts";
import { registerMcpExternalRoutes } from "./routes.ts";
import { discoverTools } from "./discovery.ts";
import { installFromSnapshot } from "../marketplace/install.ts";
import { registerMcpMarketplaceRoutes } from "../marketplace/routes.ts";
import { registerMarketplaceRoutes } from "../../connectors_marketplace/routes.ts";

async function withApp<T>(fn: (app: ReturnType<typeof Fastify>) => Promise<T>): Promise<T> {
  const app = Fastify({ logger: false });
  registerMcpExternalRoutes(app);
  registerMcpGatewayRoutes(app);
  registerMcpMarketplaceRoutes(app);
  registerMarketplaceRoutes(app);
  await app.ready();
  try {
    return await fn(app);
  } finally {
    await app.close();
  }
}

test("kill switch off : bloque add/test/refresh/call/dispatch ; delete reste permis", async () => {
  _resetMcpExternalServersForTest();
  _resetMcpExternalDispatchAttempts();
  const saved = upsertMcpExternalServer({
    name: "kill-lab",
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
    required_scopes: [],
  });
  setServerStateForConv("conv-kill", serverId as McpServerId, { enabled: true, grantedScopes: [] });
  setSetting("mcp.external.routes.enabled", "false");
  assert.equal(mcpExternalRoutesEnabled(), false);

  await withApp(async (app) => {
    const add = await app.inject({
      method: "POST",
      url: "/api/mcp/external/servers",
      payload: { name: "x", transport: "http", endpoint: "https://mcp.example.test/mcp" },
    });
    assert.equal(add.statusCode, 403);

    const testRes = await app.inject({
      method: "POST",
      url: `/api/mcp/external/servers/${saved.id}/test`,
    });
    assert.equal(testRes.statusCode, 403);

    const refresh = await app.inject({
      method: "POST",
      url: `/api/mcp/external/servers/${saved.id}/refresh-tools`,
    });
    assert.equal(refresh.statusCode, 403);

    const call = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/call",
      payload: {
        server: serverId,
        tool: toolId,
        args: {},
        conversationId: "conv-kill",
      },
    });
    assert.equal(call.statusCode, 403);
    assert.match(String((call.json() as { error?: string }).error), /kill switch/);

    const dispatched = await dispatchToMcpExternal(toolId, {}, { server_id: serverId });
    assert.equal(dispatched.ok, false);
    assert.match(String(dispatched.error), /kill switch/);
    assert.equal(_mcpExternalDispatchAttempts(), 0);

    const state = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/state",
      payload: { conversationId: "conv-kill", server: serverId, enabled: true },
    });
    assert.equal(state.statusCode, 403);

    const connect = await app.inject({
      method: "POST",
      url: "/api/mcp/gateway/connect",
      payload: { server: serverId, conv_id: "conv-kill" },
    });
    assert.equal(connect.statusCode, 403);

    const snap = await app.inject({
      method: "POST",
      url: "/api/mcp/marketplace/install/notion",
      payload: { args: { NOTION_API_KEY: "lab" } },
    });
    assert.equal(snap.statusCode, 403);

    const stored = () => [db.prepare("SELECT * FROM mcp_external_servers").all(),
      db.prepare("SELECT * FROM tools_credentials").all(), db.prepare("SELECT * FROM service_activation").all()];
    const beforeInstall = stored();
    const market = await app.inject({
      method: "POST",
      url: "/api/connectors/marketplace/install/gitlab",
      payload: { mcp_url: "https://mcp.example.test/gitlab" },
    });
    assert.equal(market.statusCode, 403);
    assert.equal(market.json().ok, false);
    assert.match(market.json().message, /kill switch/);
    assert.deepEqual(stored(), beforeInstall);

    const del = await app.inject({
      method: "DELETE",
      url: `/api/mcp/external/servers/${saved.id}`,
    });
    assert.equal(del.statusCode, 200);
    assert.equal((del.json() as { ok: boolean }).ok, true);
  });

  setSetting("mcp.external.routes.enabled", "true");
});

test("kill switch off : discoverTools / installFromSnapshot bloqués, zéro réseau", async () => {
  _resetMcpExternalServersForTest();
  setSetting("mcp.external.routes.enabled", "false");
  upsertMcpExternalServer({
    name: "kill-discover",
    transport: "http",
    endpoint: "https://mcp.example.test/mcp",
    install_status: "ready",
  });
  await assert.rejects(() => discoverTools("kill-discover"), /kill switch/);
  const installed = await installFromSnapshot({
    entry_id: "notion",
    args: { NOTION_API_KEY: "lab" },
  });
  assert.equal(installed.ok, false);
  assert.match(String(installed.error), /kill switch/);
  setSetting("mcp.external.routes.enabled", "true");
});

test("kill switch off : externe ready+tools => NOT_SUPPORTED / non-connected", () => {
  _resetMcpExternalServersForTest();
  const saved = upsertMcpExternalServer({
    name: "kill-status",
    transport: "http",
    endpoint: "https://mcp.example.test/mcp",
    install_status: "ready",
  });
  setMcpExternalServerStatus(saved.id, "ready", { tools_count: 4, touchLastSeen: true });
  const serverId = `mcp:${saved.id}`;
  upsertEntry({
    tool_id: `${serverId}.ping`,
    server_id: serverId,
    description: "ping",
    install_status: "ready",
    required_scopes: [],
  });
  setSetting("mcp.external.routes.enabled", "false");
  const row = getServerStatus("conv-kill-status").find((s) => s.id === serverId);
  assert.ok(row);
  assert.equal(row.call_state, "NOT_SUPPORTED");
  assert.equal(row.connected, false);
  assert.equal(row.enabledForConv, false);
  setSetting("mcp.external.routes.enabled", "true");
});
