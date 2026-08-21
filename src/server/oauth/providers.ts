import type { OAuthProvider, OAuthProviderId, OAuthState, OAuthTokenSet } from "./types.ts";

type TokenJson = Record<string, unknown>;

function env(name: string): string | null {
  const v = process.env[name];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function requiredEnv(name: string): string {
  const v = env(name);
  if (!v) throw new Error(`${name} missing`);
  return v;
}

function basicAuth(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
}

function scopesFrom(value: unknown, fallback: string[] = []): string[] {
  if (Array.isArray(value)) return value.filter((x): x is string => typeof x === "string" && x.length > 0);
  if (typeof value !== "string" || value.trim() === "") return fallback;
  return value
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function expiresAtFrom(json: TokenJson): string | null {
  const expiresIn = json.expires_in;
  if (typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || expiresIn <= 0) return null;
  return new Date(Date.now() + expiresIn * 1000).toISOString();
}

function tokenFromJson(json: TokenJson, fallbackScopes: string[] = []): OAuthTokenSet {
  if (typeof json.access_token !== "string" || json.access_token.length === 0) {
    const error = typeof json.error === "string" ? json.error : "missing access_token";
    const desc = typeof json.error_description === "string" ? `: ${json.error_description}` : "";
    throw new Error(`OAuth token exchange failed: ${error}${desc}`);
  }
  return {
    access_token: json.access_token,
    token_type: typeof json.token_type === "string" ? json.token_type : undefined,
    refresh_token: typeof json.refresh_token === "string" ? json.refresh_token : undefined,
    expires_in: typeof json.expires_in === "number" ? json.expires_in : undefined,
    expires_at: expiresAtFrom(json),
    scopes: scopesFrom(json.scope ?? json.scopes, fallbackScopes),
    raw: json,
  };
}

async function readJsonResponse(res: Response): Promise<TokenJson> {
  const json = await res.json().catch(() => null);
  if (!json || typeof json !== "object") {
    throw new Error(`OAuth token endpoint returned non-JSON response (${res.status})`);
  }
  if (!res.ok) {
    const body = json as TokenJson;
    const error = typeof body.error === "string" ? body.error : `HTTP ${res.status}`;
    const desc = typeof body.error_description === "string" ? `: ${body.error_description}` : "";
    throw new Error(`OAuth token endpoint failed: ${error}${desc}`);
  }
  return json as TokenJson;
}

async function postForm(
  url: string,
  body: URLSearchParams,
  headers: Record<string, string>,
): Promise<TokenJson> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body,
  });
  return readJsonResponse(res);
}

async function postJson(
  url: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
): Promise<TokenJson> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
  return readJsonResponse(res);
}

function withCommonAuthParams(
  baseUrl: string,
  clientId: string,
  state: OAuthState,
  redirectUri: string,
): URL {
  const url = new URL(baseUrl);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state.state);
  return url;
}

const github: OAuthProvider = {
  id: "github",
  authorization_url: "https://github.com/login/oauth/authorize",
  token_url: "https://github.com/login/oauth/access_token",
  defaultScopes: ["repo", "workflow", "read:user"],
  supportsPkce: true,
  buildAuthUrl(state, redirectUri, scopes = github.defaultScopes) {
    const url = withCommonAuthParams(
      github.authorization_url,
      requiredEnv("GITHUB_OAUTH_CLIENT_ID"),
      state,
      redirectUri,
    );
    url.searchParams.set("scope", scopes.join(" "));
    url.searchParams.set("code_challenge", state.code_challenge);
    url.searchParams.set("code_challenge_method", "S256");
    return url.toString();
  },
  async exchangeCode(code, redirectUri, codeVerifier) {
    const body = new URLSearchParams({
      client_id: requiredEnv("GITHUB_OAUTH_CLIENT_ID"),
      client_secret: requiredEnv("GITHUB_OAUTH_CLIENT_SECRET"),
      code,
      redirect_uri: redirectUri,
    });
    if (codeVerifier) body.set("code_verifier", codeVerifier);
    const json = await postForm(github.token_url, body, {});
    return tokenFromJson(json, github.defaultScopes);
  },
  async refreshToken(refresh_token) {
    const body = new URLSearchParams({
      client_id: requiredEnv("GITHUB_OAUTH_CLIENT_ID"),
      client_secret: requiredEnv("GITHUB_OAUTH_CLIENT_SECRET"),
      grant_type: "refresh_token",
      refresh_token,
    });
    const json = await postForm(github.token_url, body, {});
    return tokenFromJson(json, github.defaultScopes);
  },
  async revokeToken(tokens) {
    const clientId = requiredEnv("GITHUB_OAUTH_CLIENT_ID");
    const clientSecret = requiredEnv("GITHUB_OAUTH_CLIENT_SECRET");
    // Le statut était ignoré et `.catch(() => undefined)` avalait jusqu'aux
    // erreurs réseau : revokeToken ne pouvait JAMAIS échouer, donc l'appelant
    // annonçait `provider_revoked: true` alors que le jeton restait vivant chez
    // le fournisseur (audit 2026-08-21). GitHub répond 204 quand la révocation
    // aboutit.
    const res = await fetch(
      `https://api.github.com/applications/${encodeURIComponent(clientId)}/token`,
      {
        method: "DELETE",
        headers: {
          accept: "application/vnd.github+json",
          authorization: basicAuth(clientId, clientSecret),
          "content-type": "application/json",
        },
        body: JSON.stringify({ access_token: tokens.access_token }),
      },
    );
    if (!res.ok) throw new Error(`GitHub OAuth revoke failed: HTTP ${res.status}`);
  },
};

const slack: OAuthProvider = {
  id: "slack",
  authorization_url: "https://slack.com/oauth/v2/authorize",
  token_url: "https://slack.com/api/oauth.v2.access",
  defaultScopes: ["chat:write", "channels:read"],
  supportsPkce: true,
  buildAuthUrl(state, redirectUri, scopes = slack.defaultScopes) {
    const url = withCommonAuthParams(
      slack.authorization_url,
      requiredEnv("SLACK_OAUTH_CLIENT_ID"),
      state,
      redirectUri,
    );
    url.searchParams.set("scope", scopes.join(","));
    url.searchParams.set("code_challenge", state.code_challenge);
    url.searchParams.set("code_challenge_method", "S256");
    return url.toString();
  },
  async exchangeCode(code, redirectUri, codeVerifier) {
    const clientId = requiredEnv("SLACK_OAUTH_CLIENT_ID");
    const clientSecret = requiredEnv("SLACK_OAUTH_CLIENT_SECRET");
    const body = new URLSearchParams({
      code,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    });
    if (codeVerifier) body.set("code_verifier", codeVerifier);
    const json = await postForm(slack.token_url, body, { authorization: basicAuth(clientId, clientSecret) });
    if (json.ok === false) throw new Error(`Slack OAuth failed: ${String(json.error ?? "unknown_error")}`);
    return tokenFromJson(json, slack.defaultScopes);
  },
  async refreshToken(refresh_token) {
    const clientId = requiredEnv("SLACK_OAUTH_CLIENT_ID");
    const clientSecret = requiredEnv("SLACK_OAUTH_CLIENT_SECRET");
    const json = await postForm(
      slack.token_url,
      new URLSearchParams({ grant_type: "refresh_token", refresh_token }),
      { authorization: basicAuth(clientId, clientSecret) },
    );
    if (json.ok === false) throw new Error(`Slack OAuth refresh failed: ${String(json.error ?? "unknown_error")}`);
    return tokenFromJson(json, slack.defaultScopes);
  },
  async revokeToken(tokens) {
    // Même contrat que refreshToken ci-dessus : Slack répond HTTP 200 avec
    // `{ ok: false, error }` en cas d'échec. Le statut ET le champ `ok` étaient
    // ignorés, et `.catch(() => undefined)` avalait les erreurs réseau : la
    // révocation était annoncée réussie quoi qu'il arrive (audit 2026-08-21).
    const res = await fetch("https://slack.com/api/auth.revoke", {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokens.access_token}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ test: "false" }),
    });
    const json = (await res.json().catch(() => null)) as
      | { ok?: boolean; error?: string; revoked?: boolean }
      | null;
    // `revoked: false` avec `ok: true` signifie « appel valide, jeton NON révoqué ».
    // Comparaison à `false` et non truthiness : un fournisseur qui n'émet pas ce
    // champ ne doit pas être traité comme un échec.
    if (!res.ok || !json || json.ok === false || json.revoked === false) {
      const detail = json?.error ?? (json?.revoked === false ? "revoked=false" : `HTTP ${res.status}`);
      throw new Error(`Slack OAuth revoke failed: ${detail}`);
    }
  },
};

const notion: OAuthProvider = {
  id: "notion",
  authorization_url: "https://api.notion.com/v1/oauth/authorize",
  token_url: "https://api.notion.com/v1/oauth/token",
  defaultScopes: [],
  supportsPkce: false,
  buildAuthUrl(state, redirectUri) {
    const url = withCommonAuthParams(
      notion.authorization_url,
      requiredEnv("NOTION_OAUTH_CLIENT_ID"),
      state,
      redirectUri,
    );
    url.searchParams.set("owner", "user");
    return url.toString();
  },
  async exchangeCode(code, redirectUri) {
    const clientId = requiredEnv("NOTION_OAUTH_CLIENT_ID");
    const clientSecret = requiredEnv("NOTION_OAUTH_CLIENT_SECRET");
    const json = await postJson(
      notion.token_url,
      { grant_type: "authorization_code", code, redirect_uri: redirectUri },
      { authorization: basicAuth(clientId, clientSecret) },
    );
    return tokenFromJson(json, notion.defaultScopes);
  },
  async refreshToken(refresh_token) {
    const clientId = requiredEnv("NOTION_OAUTH_CLIENT_ID");
    const clientSecret = requiredEnv("NOTION_OAUTH_CLIENT_SECRET");
    const json = await postJson(
      notion.token_url,
      { grant_type: "refresh_token", refresh_token },
      { authorization: basicAuth(clientId, clientSecret) },
    );
    return tokenFromJson(json, notion.defaultScopes);
  },
};

// Higgsfield (image/vidéo). Serveur MCP Streamable-HTTP (mcp.higgsfield.ai),
// OAuth client PUBLIC (token_endpoint_auth_method=none) → PKCE obligatoire,
// aucun client_secret. Le client_id provient d'un enregistrement dynamique
// (RFC 7591) stocké dans HIGGSFIELD_OAUTH_CLIENT_ID. scope offline_access →
// refresh_token (refresh auto via getValidToken).
const higgsfield: OAuthProvider = {
  id: "higgsfield",
  authorization_url: "https://mcp.higgsfield.ai/oauth2/authorize",
  token_url: "https://mcp.higgsfield.ai/oauth2/token",
  defaultScopes: ["openid", "email", "offline_access"],
  supportsPkce: true,
  publicClient: true,
  buildAuthUrl(state, redirectUri, scopes = higgsfield.defaultScopes) {
    const url = withCommonAuthParams(
      higgsfield.authorization_url,
      requiredEnv("HIGGSFIELD_OAUTH_CLIENT_ID"),
      state,
      redirectUri,
    );
    url.searchParams.set("scope", scopes.join(" "));
    url.searchParams.set("code_challenge", state.code_challenge);
    url.searchParams.set("code_challenge_method", "S256");
    return url.toString();
  },
  async exchangeCode(code, redirectUri, codeVerifier) {
    // Client public : pas de client_secret → le PKCE verifier est l'UNIQUE
    // preuve d'autorisation. On refuse d'échanger sans lui (pas de downgrade).
    if (!codeVerifier) {
      throw new Error("higgsfield est un client public PKCE : code_verifier requis");
    }
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: requiredEnv("HIGGSFIELD_OAUTH_CLIENT_ID"),
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    });
    const json = await postForm(higgsfield.token_url, body, {});
    return tokenFromJson(json, higgsfield.defaultScopes);
  },
  async refreshToken(refresh_token) {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: requiredEnv("HIGGSFIELD_OAUTH_CLIENT_ID"),
      refresh_token,
    });
    const json = await postForm(higgsfield.token_url, body, {});
    return tokenFromJson(json, higgsfield.defaultScopes);
  },
};

export const oauthProviders: Record<OAuthProviderId, OAuthProvider> = {
  github,
  slack,
  notion,
  higgsfield,
};

export function getOAuthProvider(provider: string): OAuthProvider | null {
  return provider === "github" || provider === "slack" || provider === "notion" || provider === "higgsfield"
    ? oauthProviders[provider]
    : null;
}
