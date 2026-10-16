import "../test_helpers/force_test_db.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import Fastify from "fastify";
import { db, getSetting, setSetting } from "../db.ts";
import { storeCredential } from "../mcp/gateway/credentials.ts";
import { markVerified } from "../mcp/gateway/service_honesty.ts";
import { upsertEntry } from "../mcp/gateway/tools_registry.ts";
import { registerMarketplaceRoutes } from "./routes.ts";

const unavailable = ["fly_io", "railway", "discord", "sendgrid", "notion", "linear", "trello", "turso", "airtable", "fal", "midjourney", "elevenlabs", "brave_search", "exa", "stripe", "shopify", "zapier"];
const native = ["github", "supabase", "slack", "telegram", "tavily", "perplexity", "pennylane"];
const user = "audit-l01-local";
const app = Fastify({ logger: false });
registerMarketplaceRoutes(app);
before(() => app.ready());
after(() => app.close());
const install = (id: string) => app.inject({ method: "POST", url: `/api/connectors/marketplace/install/${id}`,
  headers: { "x-boby-user": user }, payload: { api_key: "valeur-factice-locale", mcp_url: "https://example.invalid/mcp" } });

for (const id of unavailable) test(`${id} : refus avant toute écriture`, async () => {
  const before = db.prepare("SELECT * FROM tools_credentials WHERE user_id=?").all(user);
  const response = await install(id);
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().ok, false);
  assert.match(response.json().message, /pas encore raccordé/);
  assert.deepEqual(db.prepare("SELECT * FROM tools_credentials WHERE user_id=?").all(user), before);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM service_activation WHERE user_id=?").get(user)?.n, 0);
});

test("les anciennes données restent intactes et ne réactivent pas une impasse", async () => {
  const legacyUser = "audit-l01-historique";
  storeCredential({ user_id: legacyUser, service_name: "notion", field_name: "api_key", value: "ancienne-valeur-factice" });
  markVerified(legacyUser, "notion");
  upsertEntry({ tool_id: "notion.search", server_id: "notion", description: "fixture locale", install_status: "ready" });
  const oldCredential = db.prepare("SELECT * FROM tools_credentials WHERE user_id=?").all(legacyUser);
  const oldActivation = db.prepare("SELECT * FROM service_activation WHERE user_id=?").all(legacyUser);
  const oldTools = db.prepare("SELECT * FROM tools_registry WHERE server_id=?").all("notion");
  const response = await app.inject({ method: "POST", url: "/api/connectors/marketplace/install/notion",
    headers: { "x-boby-user": legacyUser }, payload: { api_key: "nouvelle-valeur-factice" } });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(db.prepare("SELECT * FROM tools_credentials WHERE user_id=?").all(legacyUser), oldCredential);
  assert.deepEqual(db.prepare("SELECT * FROM service_activation WHERE user_id=?").all(legacyUser), oldActivation);
  assert.deepEqual(db.prepare("SELECT * FROM tools_registry WHERE server_id=?").all("notion"), oldTools);
  const entries = (await app.inject({ method: "GET", url: "/api/connectors/marketplace", headers: { "x-boby-user": legacyUser } })).json().marketplace;
  assert.equal(entries.find((e: { id: string }) => e.id === "notion").status, "disabled");
});

test("catalogue : les 17 impasses sont désactivées avant de demander une clé", async () => {
  const response = await app.inject({ method: "GET", url: "/api/connectors/marketplace" });
  const entries = response.json().marketplace;
  for (const id of unavailable) {
    const entry = entries.find((item: { id: string }) => item.id === id);
    assert.equal(entry.status, "disabled", id);
    assert.match(entry.install_unavailable, /pas encore raccordé/, id);
  }
});

test("stdio reste interdit même si MCP externe est activé ; HTTP garde son verrou", async () => {
  const previous = getSetting("mcp.external.routes.enabled");
  try {
    setSetting("mcp.external.routes.enabled", "true");
    for (const id of ["sqlite", "postgres"]) {
      assert.equal((await install(id)).statusCode, 403);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mcp_external_servers WHERE id=?").get(id)?.n, 0);
    }
    setSetting("mcp.external.routes.enabled", "false");
    assert.equal((await install("gitlab")).statusCode, 403);
    const entries = (await app.inject({ method: "GET", url: "/api/connectors/marketplace" })).json().marketplace;
    assert.match(entries.find((e: { id: string }) => e.id === "sqlite").install_unavailable, /sandbox MCP/);
    assert.ok(entries.find((e: { id: string }) => e.id === "gitlab").install_unavailable);
  } finally {
    if (previous === null) db.prepare("DELETE FROM settings WHERE key=?").run("mcp.external.routes.enabled");
    else setSetting("mcp.external.routes.enabled", previous);
  }
});

test("natifs : aucune installation fictive réussie ; coming_soon reste fermé", async () => {
  for (const id of [...native, "gmail", "calendar", "browser_agent", "inngest"]) {
    const response = await install(id);
    assert.equal(response.statusCode, 409, id);
    assert.equal(response.json().ok, false, id);
  }
});
