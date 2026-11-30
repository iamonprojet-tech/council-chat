import "../../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { buildToolSpecs, selectReadyTools } from "../../agentic/tool_specs.ts";
import { buildAgencySection, _invalidateAgencyCache } from "../../connectors/prompt.ts";
import { db, setSetting } from "../../db.ts";
import { upsertEntry } from "../gateway/tools_registry.ts";
import {
  MCP_LAST_SEEN_MAX_AGE_MS,
  isToolSelectableForAgents,
} from "./callable.ts";
import {
  _resetMcpExternalServersForTest,
  getMcpExternalServer,
  setMcpExternalServerStatus,
  upsertMcpExternalServer,
} from "./registry_table.ts";

test("un MCP expiré disparaît des specs et du prompt agentique", () => {
  _resetMcpExternalServersForTest();
  setSetting("mcp.external.routes.enabled", "true");
  const saved = upsertMcpExternalServer({
    name: "agent-selection",
    transport: "http",
    endpoint: "https://mcp.example.test/selection",
    install_status: "ready",
  });
  const serverId = `mcp:${saved.id}`;
  const toolId = `${serverId}.ping`;
  const entry = upsertEntry({
    tool_id: toolId,
    server_id: serverId,
    description: "ping selection",
    install_status: "ready",
    required_scopes: [],
  });
  setMcpExternalServerStatus(saved.id, "ready", { tools_count: 1, touchLastSeen: true });

  assert.equal(isToolSelectableForAgents(entry), true);
  assert.ok(selectReadyTools(100).some((tool) => tool.tool_id === toolId));
  assert.ok([...buildToolSpecs(100).reverseMap.values()].includes(toolId));
  _invalidateAgencyCache();
  // L'outil est listé par son identifiant ; sa description distante n'entre pas dans la consigne.
  assert.match(buildAgencySection(), /mcp:agent-selection\.ping/);
  assert.doesNotMatch(buildAgencySection(), /ping selection/);

  const staleAt = new Date(Date.now() - MCP_LAST_SEEN_MAX_AGE_MS - 1_000).toISOString();
  db.prepare("UPDATE mcp_external_servers SET last_seen=? WHERE id=?").run(staleAt, saved.id);
  assert.ok(getMcpExternalServer(saved.id));
  assert.equal(isToolSelectableForAgents(entry), false);
  assert.equal(selectReadyTools(100).some((tool) => tool.tool_id === toolId), false);
  assert.equal([...buildToolSpecs(100).reverseMap.values()].includes(toolId), false);
  _invalidateAgencyCache();
  assert.doesNotMatch(buildAgencySection(), /mcp:agent-selection\.ping/);
});
