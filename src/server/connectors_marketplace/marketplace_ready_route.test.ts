import "../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";

import { db, setSetting } from "../db.ts";
import { MCP_LAST_SEEN_MAX_AGE_MS } from "../mcp/external/callable.ts";
import {
  _resetMcpExternalServersForTest,
  setMcpExternalServerStatus,
  upsertMcpExternalServer,
} from "../mcp/external/registry_table.ts";
import { upsertEntry } from "../mcp/gateway/tools_registry.ts";
import { registerMarketplaceRoutes } from "./routes.ts";

async function getGitlabStatus(): Promise<string | undefined> {
  const app = Fastify({ logger: false });
  registerMarketplaceRoutes(app);
  await app.ready();
  try {
    const res = await app.inject({ method: "GET", url: "/api/connectors/marketplace" });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { marketplace: Array<{ id: string; status: string }> };
    return body.marketplace.find((c) => c.id === "gitlab")?.status;
  } finally {
    await app.close();
  }
}

test("GET marketplace : mcp:gitlab tool READY + last_seen frais => carte READY ; stale/zero => non READY", async () => {
  _resetMcpExternalServersForTest();
  setSetting("mcp.external.routes.enabled", "true");
  const saved = upsertMcpExternalServer({
    id: "gitlab",
    name: "GitLab",
    transport: "http",
    endpoint: "https://mcp.example.test/gitlab",
    install_status: "ready",
  });
  assert.equal(saved.id, "gitlab");
  setMcpExternalServerStatus("gitlab", "ready", { tools_count: 2, touchLastSeen: true });
  upsertEntry({
    tool_id: "mcp:gitlab.list_projects",
    server_id: "mcp:gitlab",
    description: "list",
    install_status: "ready",
    required_scopes: [],
  });

  const row = db
    .prepare("SELECT server_id, tool_id, install_status FROM tools_registry WHERE tool_id=?")
    .get("mcp:gitlab.list_projects") as { server_id: string; tool_id: string; install_status: string };
  assert.equal(row.server_id, "mcp:gitlab");
  assert.equal(row.tool_id, "mcp:gitlab.list_projects");
  assert.equal(row.install_status, "ready");

  assert.equal(await getGitlabStatus(), "ready");

  const stale = new Date(Date.now() - MCP_LAST_SEEN_MAX_AGE_MS - 1000).toISOString();
  db.prepare("UPDATE mcp_external_servers SET last_seen=? WHERE id=?").run(stale, "gitlab");
  assert.notEqual(await getGitlabStatus(), "ready");

  setMcpExternalServerStatus("gitlab", "ready", { tools_count: 2, touchLastSeen: true });
  db.prepare("DELETE FROM tools_registry WHERE server_id=?").run("mcp:gitlab");
  assert.notEqual(await getGitlabStatus(), "ready");
});
