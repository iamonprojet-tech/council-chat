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
import { storeCredential } from "../mcp/gateway/credentials.ts";
import { markVerified } from "../mcp/gateway/service_honesty.ts";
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

async function getMarketplaceStatus(id: string, userId = "bibi"): Promise<string | undefined> {
  const app = Fastify({ logger: false });
  registerMarketplaceRoutes(app);
  await app.ready();
  try {
    const res = await app.inject({
      method: "GET",
      url: "/api/connectors/marketplace",
      headers: { "x-boby-user": userId },
    });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { marketplace: Array<{ id: string; status: string }> };
    return body.marketplace.find((connector) => connector.id === id)?.status;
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

test("POST marketplace refuse une clé vide sans créer de credential", async () => {
  db.prepare("DELETE FROM tools_credentials WHERE user_id=? AND service_name=?")
    .run("blank-user", "e2b_sandbox");
  const previous = process.env.E2B_API_KEY;
  const app = Fastify({ logger: false });
  registerMarketplaceRoutes(app);
  await app.ready();
  try {
    const res = await app.inject({
      method: "POST",
      url: "/api/connectors/marketplace/install/e2b_sandbox",
      headers: { "x-boby-user": "blank-user" },
      payload: { api_key: "   " },
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().ok, false);
    assert.match(String(res.json().error), /clé API requise/i);
    const count = db.prepare(
      "SELECT COUNT(*) AS n FROM tools_credentials WHERE user_id=? AND service_name=?",
    ).get("blank-user", "e2b_sandbox") as { n: number };
    assert.equal(count.n, 0);

    const nonString = await app.inject({
      method: "POST",
      url: "/api/connectors/marketplace/install/e2b_sandbox",
      headers: { "x-boby-user": "blank-user" },
      payload: { api_key: 123 },
    });
    assert.equal(nonString.statusCode, 400);
    assert.equal(nonString.json().ok, false);
  } finally {
    if (previous === undefined) delete process.env.E2B_API_KEY;
    else process.env.E2B_API_KEY = previous;
    db.prepare("DELETE FROM tools_credentials WHERE user_id=? AND service_name=?")
      .run("blank-user", "e2b_sandbox");
    db.prepare("DELETE FROM service_activation WHERE user_id=? AND service_name=?")
      .run("blank-user", "e2b_sandbox");
    await app.close();
  }
});

test("GET marketplace ne compte pas un credential vide ou illisible comme présent", async () => {
  const userId = "corrupt-credential-user";
  db.prepare("DELETE FROM tools_credentials WHERE user_id=? AND service_name=?")
    .run(userId, "e2b_sandbox");
  db.prepare("DELETE FROM service_activation WHERE user_id=? AND service_name=?")
    .run(userId, "e2b_sandbox");
  db.prepare("DELETE FROM tools_registry WHERE server_id=?").run("e2b_sandbox");
  try {
    storeCredential({
      user_id: userId,
      service_name: "e2b_sandbox",
      field_name: "api_key",
      value: "credential-value-for-local-test",
    });
    markVerified(userId, "e2b_sandbox");
    upsertEntry({
      tool_id: "sandbox.run_code",
      server_id: "e2b_sandbox",
      description: "run",
      install_status: "ready",
    });
    assert.equal(await getMarketplaceStatus("e2b_sandbox", userId), "ready");

    db.prepare(
      "UPDATE tools_credentials SET ciphertext_b64='AAAA' WHERE user_id=? AND service_name=?",
    ).run(userId, "e2b_sandbox");
    assert.notEqual(await getMarketplaceStatus("e2b_sandbox", userId), "ready");
  } finally {
    db.prepare("DELETE FROM tools_credentials WHERE user_id=? AND service_name=?")
      .run(userId, "e2b_sandbox");
    db.prepare("DELETE FROM service_activation WHERE user_id=? AND service_name=?")
      .run(userId, "e2b_sandbox");
    db.prepare("DELETE FROM tools_registry WHERE server_id=?").run("e2b_sandbox");
  }
});

test("catalogue : `connectable` n'est vrai que pour les services qui se branchent depuis l'écran", async () => {
  const app = Fastify();
  registerMarketplaceRoutes(app);
  await app.ready();
  try {
    const res = await app.inject({ method: "GET", url: "/api/connectors/marketplace" });
    const items = res.json().marketplace as Array<{ id: string; connectable?: boolean; coming_soon?: boolean; install_unavailable?: string }>;
    const connectable = items.filter((i) => i.connectable === true).map((i) => i.id).sort();
    assert.deepEqual(connectable, ["pennylane", "slack", "telegram"]);
    // Ni un service « bientôt », ni un service sans rien derrière, ni un service à régler côté serveur.
    for (const id of ["gmail", "github", "tavily", "brave_search", "notion", "e2b_sandbox", "gitlab"]) {
      assert.equal(items.find((i) => i.id === id)?.connectable, false, id);
    }
  } finally {
    await app.close();
  }
});
