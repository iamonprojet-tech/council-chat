import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? `/tmp/boby-oauth-store-${process.pid}.sqlite`;
process.env.BOBY_GATEWAY_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.SLACK_OAUTH_CLIENT_ID = "slack-client";
process.env.SLACK_OAUTH_CLIENT_SECRET = "slack-secret";

const store = await import("./store.ts");
const { oauthProviders } = await import("./providers.ts");
const { db } = await import("../db.ts");
const cred = await import("../mcp/gateway/credentials.ts");

beforeEach(() => {
  db.exec("DELETE FROM oauth_tokens");
  db.exec("DELETE FROM oauth_states");
  cred._resetKeyCacheForTest();
});

test("consumeOAuthState: expires_at corrompu (Date.parse NaN) → rejet fail-closed (fix audit)", () => {
  const st = store.createOAuthState({
    user_id: "bibi", provider: "github", redirect_uri: "https://x/cb", scopes: ["repo"],
  });
  // Corrompt la date d'expiration : Date.parse(...) renvoie NaN, et `NaN <= now`
  // était false → l'état contournait l'expiration. Doit désormais être rejeté.
  db.prepare("UPDATE oauth_states SET expires_at = ? WHERE state = ?").run("pas-une-date", st.state);
  assert.equal(store.consumeOAuthState(st.state, "github"), null);
});

test("oauth store encrypts token set and reads it back", async () => {
  store.storeTokens("bibi", "github", {
    access_token: "gho_plaintext_should_not_appear",
    token_type: "bearer",
    scopes: ["repo", "workflow"],
    refresh_token: "refresh_secret",
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
  });

  const row = db
    .prepare("SELECT ciphertext_b64, iv_b64, auth_tag_b64 FROM oauth_tokens WHERE user_id = ? AND provider = ?")
    .get("bibi", "github") as { ciphertext_b64: string; iv_b64: string; auth_tag_b64: string };
  assert.ok(row.ciphertext_b64);
  assert.ok(row.iv_b64);
  assert.ok(row.auth_tag_b64);
  assert.doesNotMatch(row.ciphertext_b64, /gho_plaintext/);

  const token = await store.getValidToken("bibi", "github");
  assert.equal(token?.access_token, "gho_plaintext_should_not_appear");
  assert.deepEqual(token?.scopes, ["repo", "workflow"]);
});

test("getValidToken refreshes expired token and preserves refresh token when omitted", async () => {
  store.storeTokens("bibi", "slack", {
    access_token: "old-token",
    token_type: "bot",
    scopes: ["chat:write"],
    refresh_token: "refresh-1",
    expires_at: new Date(Date.now() - 60_000).toISOString(),
  });

  const originalRefresh = oauthProviders.slack.refreshToken;
  oauthProviders.slack.refreshToken = async (refreshToken: string) => {
    assert.equal(refreshToken, "refresh-1");
    return {
      access_token: "new-token",
      token_type: "bot",
      scopes: ["chat:write", "channels:read"],
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
    };
  };
  try {
    const refreshed = await store.getValidToken("bibi", "slack");
    assert.equal(refreshed?.access_token, "new-token");
    assert.equal(refreshed?.refresh_token, "refresh-1");
    assert.deepEqual(refreshed?.scopes, ["chat:write", "channels:read"]);
  } finally {
    oauthProviders.slack.refreshToken = originalRefresh;
  }
});

test("oauth state is single-use and expires through consume", () => {
  const state = store.createOAuthState({
    user_id: "bibi",
    provider: "github",
    redirect_uri: "https://boby.example.com/api/oauth/callback/github",
    scopes: ["repo"],
  });
  assert.ok(state.code_verifier);
  assert.ok(state.code_challenge);

  const consumed = store.consumeOAuthState(state.state, "github");
  assert.equal(consumed?.state, state.state);
  assert.equal(store.consumeOAuthState(state.state, "github"), null);
});

test("revokeToken marks token disconnected", async () => {
  store.storeTokens("bibi", "notion", {
    access_token: "secret_access",
    token_type: "bearer",
    scopes: [],
  });
  assert.equal((await store.getValidToken("bibi", "notion"))?.access_token, "secret_access");
  assert.equal(store.revokeToken("bibi", "notion"), true);
  assert.equal(await store.getValidToken("bibi", "notion"), null);
});

test("consumeOAuthState round-trips for higgsfield (regression: store.normalizeProvider drift)", () => {
  const state = store.createOAuthState({
    user_id: "bibi",
    provider: "higgsfield",
    redirect_uri: "https://myboby.org/api/oauth/callback/higgsfield",
    scopes: ["openid", "email", "offline_access"],
  });
  // Avant le fix, store.normalizeProvider ignorait "higgsfield" → consume
  // renvoyait null APRÈS avoir consommé le state (callback cassé, non-retryable).
  const consumed = store.consumeOAuthState(state.state, "higgsfield");
  assert.equal(consumed?.provider, "higgsfield");
  assert.equal(consumed?.state, state.state);
});
