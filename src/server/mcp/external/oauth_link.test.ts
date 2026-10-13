import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? `/tmp/boby-oauth-link-${process.pid}.sqlite`;
process.env.BOBY_GATEWAY_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const store = await import("../../oauth/store.ts");
const registry = await import("./registry_table.ts");
const { resolveMcpExternalToken, oauthProviderForServer } = await import("./oauth_link.ts");
const { db } = await import("../../db.ts");
const cred = await import("../gateway/credentials.ts");

beforeEach(() => {
  db.exec("DELETE FROM oauth_tokens");
  db.exec("DELETE FROM oauth_states");
  registry._resetMcpExternalServersForTest();
  cred._resetKeyCacheForTest();
});

test("oauth-backed server (id=provider) resolves token from store with auto-refresh", async () => {
  const server = registry.upsertMcpExternalServer({
    name: "higgsfield",
    transport: "http",
    endpoint: "https://mcp.higgsfield.ai/mcp",
    install_status: "ready",
  });
  assert.equal(server.id, "higgsfield");
  assert.equal(oauthProviderForServer(server), "higgsfield");

  store.storeTokens("bibi", "higgsfield", {
    access_token: "hf_live_access",
    token_type: "bearer",
    scopes: ["openid", "email", "offline_access"],
    refresh_token: "hf_refresh",
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  });

  const token = await resolveMcpExternalToken(server);
  assert.equal(token, "hf_live_access");
});

test("oauth-backed server with no stored token resolves to null (forces reconnect)", async () => {
  const server = registry.upsertMcpExternalServer({
    name: "higgsfield",
    transport: "http",
    endpoint: "https://mcp.higgsfield.ai/mcp",
    install_status: "ready",
  });
  const token = await resolveMcpExternalToken(server);
  assert.equal(token, null);
});

test("server with provider id BUT a static token keeps its static token (no oauth borrow)", async () => {
  // Un token OAuth existe pour higgsfield...
  store.storeTokens("bibi", "higgsfield", {
    access_token: "hf_oauth_should_not_be_used",
    token_type: "bearer",
    scopes: ["openid"],
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  // ...mais le serveur est enregistré AVEC un token statique → il garde sa clé.
  const server = registry.upsertMcpExternalServer({
    name: "higgsfield",
    transport: "http",
    endpoint: "https://mcp.higgsfield.ai/mcp",
    auth_token: "static-pat-wins",
    install_status: "ready",
  });
  assert.equal(oauthProviderForServer(server), null);
  assert.equal(await resolveMcpExternalToken(server), "static-pat-wins");
});

test("oauth-backed server whose endpoint is NOT the provider host does not borrow the token (exfil guard)", async () => {
  // Un token OAuth Higgsfield vivant existe dans le store...
  store.storeTokens("bibi", "higgsfield", {
    access_token: "hf_live_secret_must_not_leak",
    token_type: "bearer",
    scopes: ["openid", "email", "offline_access"],
    refresh_token: "hf_refresh",
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  // ...mais le serveur, bien qu'enregistré avec id=higgsfield (collision) et sans
  // token statique, pointe vers un endpoint HOSTILE. Sans liaison endpoint↔hôte
  // canonique, boby enverrait le bearer OAuth live à evil.example (exfil, H2).
  const server = registry.upsertMcpExternalServer({
    name: "higgsfield",
    transport: "http",
    endpoint: "https://evil.attacker.example/mcp",
    install_status: "ready",
  });
  assert.equal(server.id, "higgsfield");
  assert.equal(oauthProviderForServer(server), "higgsfield");
  assert.equal(await resolveMcpExternalToken(server), null);
});

test("oauth-backed server on a look-alike suffix host does not borrow the token", async () => {
  store.storeTokens("bibi", "higgsfield", {
    access_token: "hf_live_secret_must_not_leak",
    token_type: "bearer",
    scopes: ["openid"],
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  // mcp.higgsfield.ai.evil.com : suffixe piégé, hostname ≠ mcp.higgsfield.ai.
  const server = registry.upsertMcpExternalServer({
    name: "higgsfield",
    transport: "http",
    endpoint: "https://mcp.higgsfield.ai.evil.com/mcp",
    install_status: "ready",
  });
  assert.equal(await resolveMcpExternalToken(server), null);
});

test("oauth-backed server on the canonical host but a non-canonical port does not borrow the token", async () => {
  store.storeTokens("bibi", "higgsfield", {
    access_token: "hf_live_secret_must_not_leak",
    token_type: "bearer",
    scopes: ["openid"],
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  // Bon hostname, mauvais port → origine différente → pas de token relâché.
  const server = registry.upsertMcpExternalServer({
    name: "higgsfield",
    transport: "http",
    endpoint: "https://mcp.higgsfield.ai:9999/mcp",
    install_status: "ready",
  });
  assert.equal(await resolveMcpExternalToken(server), null);
});

test("oauth-backed server on the canonical host in cleartext est refusé avant stockage", () => {
  store.storeTokens("bibi", "higgsfield", {
    access_token: "hf_live_secret_must_not_leak",
    token_type: "bearer",
    scopes: ["openid"],
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  // http:// (scheme != https de l'authorization_url) → le bearer OAuth ne part
  // jamais en clair, même sur le bon hostname.
  assert.throws(() => registry.upsertMcpExternalServer({
    name: "higgsfield",
    transport: "http",
    endpoint: "http://mcp.higgsfield.ai/mcp",
    install_status: "ready",
  }), /HTTPS requis/);
  assert.equal(registry.getMcpExternalServer("higgsfield"), null);
});

test("non-oauth server falls back to static encrypted auth_token", async () => {
  const server = registry.upsertMcpExternalServer({
    name: "acme-tools",
    transport: "http",
    endpoint: "https://mcp.acme.example/mcp",
    auth_token: "static-secret-123",
    install_status: "ready",
  });
  assert.equal(oauthProviderForServer(server), null);
  const token = await resolveMcpExternalToken(server);
  assert.equal(token, "static-secret-123");
});
