import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { oauthProviders } from "./providers.ts";
import type { OAuthState } from "./types.ts";

const originalFetch = globalThis.fetch;

function testState(provider: "github" | "slack" | "notion" | "higgsfield"): OAuthState {
  return {
    state: "state-test",
    user_id: "bibi",
    provider,
    redirect_uri: `https://boby.example.com/api/oauth/callback/${provider}`,
    scopes: [],
    code_verifier: "verifier-test",
    code_challenge: "challenge-test",
    created_at: "2026-05-25T00:00:00.000Z",
    expires_at: "2026-05-25T00:10:00.000Z",
  };
}

beforeEach(() => {
  process.env.GITHUB_OAUTH_CLIENT_ID = "gh-client";
  process.env.GITHUB_OAUTH_CLIENT_SECRET = "gh-secret";
  process.env.SLACK_OAUTH_CLIENT_ID = "slack-client";
  process.env.SLACK_OAUTH_CLIENT_SECRET = "slack-secret";
  process.env.NOTION_OAUTH_CLIENT_ID = "notion-client";
  process.env.NOTION_OAUTH_CLIENT_SECRET = "notion-secret";
  process.env.HIGGSFIELD_OAUTH_CLIENT_ID = "hf-client";
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

test("github provider builds PKCE auth URL and exchanges code", async () => {
  const authUrl = new URL(oauthProviders.github.buildAuthUrl(
    testState("github"),
    "https://boby.example.com/api/oauth/callback/github",
  ));
  assert.equal(authUrl.origin + authUrl.pathname, "https://github.com/login/oauth/authorize");
  assert.equal(authUrl.searchParams.get("client_id"), "gh-client");
  assert.equal(authUrl.searchParams.get("scope"), "repo workflow read:user");
  assert.equal(authUrl.searchParams.get("code_challenge"), "challenge-test");
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://github.com/login/oauth/access_token");
    assert.equal(init?.method, "POST");
    const body = init?.body as URLSearchParams;
    assert.equal(body.get("code"), "code-1");
    assert.equal(body.get("code_verifier"), "verifier-test");
    return new Response(JSON.stringify({
      access_token: "gho_token",
      token_type: "bearer",
      scope: "repo,workflow",
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const tokens = await oauthProviders.github.exchangeCode(
    "code-1",
    "https://boby.example.com/api/oauth/callback/github",
    "verifier-test",
  );
  assert.equal(tokens.access_token, "gho_token");
  assert.deepEqual(tokens.scopes, ["repo", "workflow"]);
});

test("slack provider uses OAuth v2 token endpoint with Basic auth", async () => {
  const authUrl = new URL(oauthProviders.slack.buildAuthUrl(
    testState("slack"),
    "https://boby.example.com/api/oauth/callback/slack",
  ));
  assert.equal(authUrl.origin + authUrl.pathname, "https://slack.com/oauth/v2/authorize");
  assert.equal(authUrl.searchParams.get("scope"), "chat:write,channels:read");
  assert.equal(authUrl.searchParams.get("code_challenge"), "challenge-test");

  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), "https://slack.com/api/oauth.v2.access");
    const headers = init?.headers as Record<string, string>;
    assert.match(headers.authorization, /^Basic /);
    const body = init?.body as URLSearchParams;
    assert.equal(body.get("grant_type"), "authorization_code");
    assert.equal(body.get("code_verifier"), "verifier-test");
    return new Response(JSON.stringify({
      ok: true,
      access_token: "xoxb-token",
      token_type: "bot",
      scope: "chat:write,channels:read",
      expires_in: 43200,
      refresh_token: "xoxe-refresh",
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const tokens = await oauthProviders.slack.exchangeCode(
    "code-2",
    "https://boby.example.com/api/oauth/callback/slack",
    "verifier-test",
  );
  assert.equal(tokens.access_token, "xoxb-token");
  assert.equal(tokens.refresh_token, "xoxe-refresh");
  assert.deepEqual(tokens.scopes, ["chat:write", "channels:read"]);
  assert.ok(tokens.expires_at);
});

test("notion provider exchanges and refreshes with JSON body and Basic auth", async () => {
  const authUrl = new URL(oauthProviders.notion.buildAuthUrl(
    testState("notion"),
    "https://boby.example.com/api/oauth/callback/notion",
  ));
  assert.equal(authUrl.origin + authUrl.pathname, "https://api.notion.com/v1/oauth/authorize");
  assert.equal(authUrl.searchParams.get("owner"), "user");
  assert.equal(authUrl.searchParams.get("code_challenge"), null);

  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls++;
    assert.equal(String(url), "https://api.notion.com/v1/oauth/token");
    const headers = init?.headers as Record<string, string>;
    assert.match(headers.authorization, /^Basic /);
    const body = JSON.parse(String(init?.body)) as { grant_type: string; code?: string; refresh_token?: string };
    if (calls === 1) {
      assert.equal(body.grant_type, "authorization_code");
      assert.equal(body.code, "code-3");
      return new Response(JSON.stringify({
        access_token: "secret_access",
        token_type: "bearer",
        refresh_token: "nrt_refresh",
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    assert.equal(body.grant_type, "refresh_token");
    assert.equal(body.refresh_token, "nrt_refresh");
    return new Response(JSON.stringify({
      access_token: "secret_access_2",
      token_type: "bearer",
      refresh_token: "nrt_refresh_2",
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const exchanged = await oauthProviders.notion.exchangeCode(
    "code-3",
    "https://boby.example.com/api/oauth/callback/notion",
  );
  assert.equal(exchanged.access_token, "secret_access");

  const refreshed = await oauthProviders.notion.refreshToken("nrt_refresh");
  assert.equal(refreshed.access_token, "secret_access_2");
  assert.equal(refreshed.refresh_token, "nrt_refresh_2");
});

test("higgsfield provider: public PKCE client, no client_secret in exchange/refresh", async () => {
  assert.equal(oauthProviders.higgsfield.publicClient, true);
  const authUrl = new URL(oauthProviders.higgsfield.buildAuthUrl(
    testState("higgsfield"),
    "https://myboby.org/api/oauth/callback/higgsfield",
  ));
  assert.equal(authUrl.origin + authUrl.pathname, "https://mcp.higgsfield.ai/oauth2/authorize");
  assert.equal(authUrl.searchParams.get("client_id"), "hf-client");
  assert.equal(authUrl.searchParams.get("scope"), "openid email offline_access");
  assert.equal(authUrl.searchParams.get("code_challenge"), "challenge-test");
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");

  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls++;
    assert.equal(String(url), "https://mcp.higgsfield.ai/oauth2/token");
    const headers = (init?.headers ?? {}) as Record<string, string>;
    assert.equal(headers.authorization, undefined); // client public : pas de Basic auth
    const body = init?.body as URLSearchParams;
    assert.equal(body.get("client_id"), "hf-client");
    assert.equal(body.get("client_secret"), null); // jamais de secret
    if (calls === 1) {
      assert.equal(body.get("grant_type"), "authorization_code");
      assert.equal(body.get("code"), "code-hf");
      assert.equal(body.get("code_verifier"), "verifier-test");
      return new Response(JSON.stringify({
        access_token: "hf_access", token_type: "bearer", refresh_token: "hf_refresh",
        expires_in: 86399, scope: "openid email offline_access",
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    assert.equal(body.get("grant_type"), "refresh_token");
    assert.equal(body.get("refresh_token"), "hf_refresh");
    return new Response(JSON.stringify({
      access_token: "hf_access_2", token_type: "bearer", refresh_token: "hf_refresh_2",
      expires_in: 86399,
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const exchanged = await oauthProviders.higgsfield.exchangeCode(
    "code-hf", "https://myboby.org/api/oauth/callback/higgsfield", "verifier-test",
  );
  assert.equal(exchanged.access_token, "hf_access");
  assert.equal(exchanged.refresh_token, "hf_refresh");
  assert.ok(exchanged.expires_at);

  const refreshed = await oauthProviders.higgsfield.refreshToken("hf_refresh");
  assert.equal(refreshed.access_token, "hf_access_2");
  assert.equal(refreshed.refresh_token, "hf_refresh_2");
});

// Régression (audit 2026-08-21) : les deux revokeToken ignoraient le statut HTTP
// et avalaient jusqu'aux erreurs réseau via `.catch(() => undefined)`. Ils ne
// pouvaient donc JAMAIS échouer, et POST /api/oauth/revoke/:provider annonçait
// `provider_revoked: true` alors que le jeton restait vivant chez le
// fournisseur — mensonge d'autant plus grave que le jeton local est révoqué
// dans la foulée, ce qui interdit tout réessai depuis Boby.

const jetonTest = { access_token: "tok-abc", scopes: [] };

test("github revokeToken échoue quand le fournisseur refuse", async () => {
  globalThis.fetch = async () => new Response(null, { status: 404 });
  await assert.rejects(
    () => oauthProviders.github.revokeToken!(jetonTest),
    /GitHub OAuth revoke failed: HTTP 404/,
  );
});

test("github revokeToken propage une panne réseau au lieu de l'avaler", async () => {
  globalThis.fetch = async () => {
    throw new Error("ECONNREFUSED");
  };
  await assert.rejects(() => oauthProviders.github.revokeToken!(jetonTest), /ECONNREFUSED/);
});

test("github revokeToken accepte le 204 de succès", async () => {
  globalThis.fetch = async () => new Response(null, { status: 204 });
  await oauthProviders.github.revokeToken!(jetonTest);
});

test("slack revokeToken échoue sur { ok: false } malgré un HTTP 200", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ ok: false, error: "invalid_auth" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  await assert.rejects(
    () => oauthProviders.slack.revokeToken!(jetonTest),
    /Slack OAuth revoke failed: invalid_auth/,
  );
});

test("slack revokeToken échoue sur { ok: true, revoked: false }", async () => {
  // Contrat auth.revoke : `ok` dit que l'appel est valide, `revoked` dit si le
  // jeton a réellement été révoqué. Ne lire que `ok` laisserait passer un échec.
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ ok: true, revoked: false }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  await assert.rejects(
    () => oauthProviders.slack.revokeToken!(jetonTest),
    /Slack OAuth revoke failed: revoked=false/,
  );
});

test("slack revokeToken accepte { ok: true, revoked: true }", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ ok: true, revoked: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  await oauthProviders.slack.revokeToken!(jetonTest);
});

test("slack revokeToken accepte une réponse sans champ revoked", async () => {
  // Un fournisseur qui n'émet pas ce champ ne doit pas être traité comme un échec.
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  await oauthProviders.slack.revokeToken!(jetonTest);
});
