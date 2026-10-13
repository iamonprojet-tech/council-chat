import "../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { LIVE_INTEGRATIONS } from "../workflows/dispatch.ts";
import { marketplaceCardStatus, marketplaceRegistryToolsForCard } from "./marketplace_status.ts";

const ROUTES = resolve(import.meta.dirname, "routes.ts");

test("clé seule, no-op, adapter_error, native, zéro outil, bootstrap : jamais READY", () => {
  assert.equal(
    marketplaceCardStatus({
      auth_type: "api_key",
      readyToolCount: 0,
      mcpReady: false,
      mcpToolsCount: 0,
      hasCreds: true,
      adapterMapped: true,
      credential_only: true,
      verified: false,
    }),
    "pending",
  );
  assert.equal(
    marketplaceCardStatus({
      auth_type: "api_key",
      readyToolCount: 3,
      mcpReady: false,
      mcpToolsCount: 0,
      hasCreds: true,
      adapterMapped: true,
      verified: false,
    }),
    "pending",
    "readyToolCount bootstrap ne suffit pas",
  );
  assert.equal(
    marketplaceCardStatus({
      auth_type: "api_key",
      readyToolCount: 3,
      mcpReady: false,
      mcpToolsCount: 0,
      hasCreds: true,
      adapter_error: "connect failed",
      adapterMapped: true,
      verified: true,
    }),
    "pending",
  );
  assert.equal(
    marketplaceCardStatus({
      auth_type: "native",
      readyToolCount: 8,
      mcpReady: false,
      mcpToolsCount: 0,
      hasCreds: false,
      nativeWired: false,
      verified: false,
    }),
    "not_installed",
  );
  assert.equal(
    marketplaceCardStatus({
      auth_type: "mcp_url",
      readyToolCount: 4,
      mcpReady: true,
      mcpToolsCount: 0,
      mcpStatus: "ready",
      hasCreds: false,
    }),
    "not_installed",
  );
});

test("MCP failed/pending ou 0 outil : pas READY via tools stale", () => {
  assert.equal(
    marketplaceCardStatus({
      auth_type: "mcp_url",
      readyToolCount: 9,
      mcpReady: false,
      mcpToolsCount: 9,
      mcpStatus: "failed",
      hasCreds: false,
    }),
    "pending",
  );
  assert.equal(
    marketplaceCardStatus({
      auth_type: "mcp_url",
      readyToolCount: 9,
      mcpReady: false,
      mcpToolsCount: 0,
      mcpStatus: "pending",
      hasCreds: false,
    }),
    "pending",
  );
});

test("READY built-in exige hasCreds + verified + preuve fraîche + ≥1 tool callable", () => {
  assert.equal(
    marketplaceCardStatus({
      auth_type: "api_key",
      readyToolCount: 3,
      mcpReady: false,
      mcpToolsCount: 0,
      hasCreds: true,
      adapterMapped: true,
      verified: true,
    }),
    "pending",
    "verified sans fraîcheur ni tool callable → PENDING",
  );
  assert.equal(
    marketplaceCardStatus({
      auth_type: "api_key",
      readyToolCount: 3,
      mcpReady: false,
      mcpToolsCount: 0,
      hasCreds: true,
      adapterMapped: true,
      verified: true,
      proofFresh: false,
      callableToolCount: 2,
    }),
    "pending",
    "preuve trop ancienne → PENDING",
  );
  assert.equal(
    marketplaceCardStatus({
      auth_type: "api_key",
      readyToolCount: 3,
      mcpReady: false,
      mcpToolsCount: 0,
      hasCreds: true,
      adapterMapped: true,
      verified: true,
      proofFresh: true,
      callableToolCount: 0,
    }),
    "pending",
    "zéro tool callable → PENDING",
  );
  assert.equal(
    marketplaceCardStatus({
      auth_type: "api_key",
      readyToolCount: 0,
      mcpReady: false,
      mcpToolsCount: 0,
      hasCreds: true,
      adapterMapped: true,
      verified: true,
      proofFresh: true,
      callableToolCount: 1,
    }),
    "ready",
  );
  assert.equal(
    marketplaceCardStatus({
      auth_type: "mcp_url",
      readyToolCount: 0,
      mcpReady: true,
      mcpToolsCount: 3,
      mcpStatus: "ready",
      hasCreds: false,
    }),
    "not_installed",
    "tools_count historique sans last_seen ni tool registry → pas READY",
  );
  assert.equal(
    marketplaceCardStatus({
      auth_type: "mcp_url",
      readyToolCount: 0,
      mcpReady: true,
      mcpToolsCount: 3,
      mcpStatus: "ready",
      hasCreds: false,
      lastSeenFresh: true,
      callableToolCount: 0,
    }),
    "not_installed",
    "last_seen frais mais 0 tool registry READY → pas READY",
  );
  assert.equal(
    marketplaceCardStatus({
      auth_type: "mcp_url",
      readyToolCount: 0,
      mcpReady: true,
      mcpToolsCount: 3,
      mcpStatus: "ready",
      hasCreds: false,
      lastSeenFresh: false,
      callableToolCount: 2,
    }),
    "not_installed",
    "tool registry sans last_seen frais → pas READY",
  );
  assert.equal(
    marketplaceCardStatus({
      auth_type: "mcp_url",
      readyToolCount: 0,
      mcpReady: true,
      mcpToolsCount: 3,
      mcpStatus: "ready",
      hasCreds: false,
      lastSeenFresh: true,
      callableToolCount: 1,
      mcpExternalEnabled: false,
    }),
    "not_installed",
    "kill switch off → pas READY",
  );
  assert.equal(
    marketplaceCardStatus({
      auth_type: "mcp_url",
      readyToolCount: 0,
      mcpReady: true,
      mcpToolsCount: 3,
      mcpStatus: "ready",
      hasCreds: false,
      lastSeenFresh: true,
      callableToolCount: 1,
    }),
    "ready",
  );
});

test("Tavily / Perplexity / E2B : PENDING sans sonde — jamais READY inventé", () => {
  for (const id of ["tavily", "perplexity", "e2b_sandbox"]) {
    assert.equal(LIVE_INTEGRATIONS.has(id), false, `${id} n'a pas de sonde LIVE`);
    assert.equal(
      marketplaceCardStatus({
        auth_type: "api_key",
        readyToolCount: 8,
        mcpReady: false,
        mcpToolsCount: 0,
        hasCreds: true,
        adapterMapped: true,
        verified: false,
        proofFresh: false,
        callableToolCount: 3,
      }),
      "pending",
    );
  }
});

test("callableToolCount matche server_id mcp:<id> et tool_id mcp:<id>.*", () => {
  const tools = marketplaceRegistryToolsForCard(
    [
      { server_id: "mcp:gitlab", tool_id: "mcp:gitlab.list_projects", install_status: "ready" },
      { server_id: "slack", tool_id: "slack.post", install_status: "ready" },
    ],
    "gitlab",
    "mcp",
  );
  assert.equal(tools.length, 1);
  assert.equal(tools[0].tool_id, "mcp:gitlab.list_projects");
});

test("une carte MCP ignore un outil built-in qui partage le même identifiant", () => {
  const all = [
    { server_id: "gitlab", tool_id: "gitlab.list_projects", install_status: "ready" },
    { server_id: "mcp:gitlab", tool_id: "mcp:gitlab.search", install_status: "ready" },
  ];
  assert.deepEqual(
    marketplaceRegistryToolsForCard(all, "gitlab", "mcp").map((tool) => tool.tool_id),
    ["mcp:gitlab.search"],
  );
  assert.deepEqual(
    marketplaceRegistryToolsForCard(all, "gitlab", "builtin").map((tool) => tool.tool_id),
    ["gitlab.list_projects"],
  );
});

test("install MCP : contrat tools_installed + status PENDING si 0 outil", () => {
  const src = readFileSync(ROUTES, "utf8");
  assert.match(src, /tools_installed/);
  assert.match(src, /status = tools_installed > 0 \? "ready" : "pending"/);
  assert.match(src, /0 outil découvert — le connecteur reste PENDING/);
  assert.match(src, /getServiceHonesty\(userId, entry\.id\)/);
});
