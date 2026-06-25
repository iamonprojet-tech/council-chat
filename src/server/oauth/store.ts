import { createHash, randomBytes, randomUUID } from "node:crypto";
import { db, insertAuditEvent } from "../db.ts";
import { decryptValue, encryptValue, type EncryptedField } from "../mcp/gateway/credentials.ts";
import { oauthProviders } from "./providers.ts";
import type { OAuthProviderId, OAuthState, OAuthTokenSet } from "./types.ts";

const STATE_TTL_MS = 10 * 60 * 1000;
const REFRESH_SKEW_MS = 60 * 1000;

db.exec(`
  CREATE TABLE IF NOT EXISTS oauth_tokens (
    id               TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL,
    provider         TEXT NOT NULL,
    ciphertext_b64   TEXT NOT NULL,
    iv_b64           TEXT NOT NULL,
    auth_tag_b64     TEXT NOT NULL,
    scopes           TEXT NOT NULL DEFAULT '[]',
    token_type       TEXT,
    expires_at       TEXT,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    revoked_at       TEXT,
    UNIQUE(user_id, provider)
  );
  CREATE INDEX IF NOT EXISTS idx_oauth_tokens_user_provider
    ON oauth_tokens(user_id, provider);

  CREATE TABLE IF NOT EXISTS oauth_states (
    state           TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL,
    provider        TEXT NOT NULL,
    redirect_uri    TEXT NOT NULL,
    scopes_json     TEXT NOT NULL DEFAULT '[]',
    code_verifier   TEXT NOT NULL,
    code_challenge  TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    expires_at      TEXT NOT NULL,
    consumed_at     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_oauth_states_expires
    ON oauth_states(expires_at);
`);

function nowIso(): string {
  return new Date().toISOString();
}

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function createPkcePair(): { code_verifier: string; code_challenge: string } {
  const code_verifier = base64url(randomBytes(32));
  const code_challenge = base64url(createHash("sha256").update(code_verifier).digest());
  return { code_verifier, code_challenge };
}

function safeParseScopes(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function normalizeProvider(provider: string): OAuthProviderId | null {
  // Source autoritative = la map des providers (évite la dérive quand on en
  // ajoute un, ex. higgsfield). consumeOAuthState consomme le state AVANT ce
  // check : un provider manquant ici casse silencieusement tout le callback.
  return provider in oauthProviders ? (provider as OAuthProviderId) : null;
}

function tokenExpiresAt(tokens: OAuthTokenSet): string | null {
  if (tokens.expires_at) return tokens.expires_at;
  if (typeof tokens.expires_in === "number" && Number.isFinite(tokens.expires_in) && tokens.expires_in > 0) {
    return new Date(Date.now() + tokens.expires_in * 1000).toISOString();
  }
  return null;
}

function encodeTokenSet(tokens: OAuthTokenSet): EncryptedField {
  return encryptValue(JSON.stringify(tokens));
}

function decodeTokenSet(row: EncryptedField): OAuthTokenSet | null {
  try {
    const decoded = JSON.parse(decryptValue(row)) as unknown;
    if (!decoded || typeof decoded !== "object") return null;
    const token = decoded as Partial<OAuthTokenSet>;
    if (typeof token.access_token !== "string" || token.access_token.length === 0) return null;
    return {
      access_token: token.access_token,
      token_type: typeof token.token_type === "string" ? token.token_type : undefined,
      refresh_token: typeof token.refresh_token === "string" ? token.refresh_token : undefined,
      expires_in: typeof token.expires_in === "number" ? token.expires_in : undefined,
      expires_at: typeof token.expires_at === "string" || token.expires_at === null ? token.expires_at : undefined,
      scopes: Array.isArray(token.scopes)
        ? token.scopes.filter((x): x is string => typeof x === "string")
        : [],
      raw: token.raw && typeof token.raw === "object" ? token.raw as Record<string, unknown> : undefined,
    };
  } catch {
    return null;
  }
}

export function createOAuthState(input: {
  user_id: string;
  provider: OAuthProviderId;
  redirect_uri: string;
  scopes: string[];
}): OAuthState {
  const { code_verifier, code_challenge } = createPkcePair();
  const created_at = nowIso();
  const expires_at = new Date(Date.now() + STATE_TTL_MS).toISOString();
  const state = base64url(randomBytes(32));
  db.prepare(
    `INSERT INTO oauth_states
       (state, user_id, provider, redirect_uri, scopes_json, code_verifier, code_challenge, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    state,
    input.user_id,
    input.provider,
    input.redirect_uri,
    JSON.stringify(input.scopes),
    code_verifier,
    code_challenge,
    created_at,
    expires_at,
  );
  return {
    state,
    user_id: input.user_id,
    provider: input.provider,
    redirect_uri: input.redirect_uri,
    scopes: input.scopes,
    code_verifier,
    code_challenge,
    created_at,
    expires_at,
  };
}

export function consumeOAuthState(state: string, provider: OAuthProviderId): OAuthState | null {
  const row = db
    .prepare(
      `SELECT state, user_id, provider, redirect_uri, scopes_json, code_verifier, code_challenge, created_at, expires_at
       FROM oauth_states
       WHERE state = ? AND provider = ? AND consumed_at IS NULL`,
    )
    .get(state, provider) as
      | {
          state: string;
          user_id: string;
          provider: string;
          redirect_uri: string;
          scopes_json: string;
          code_verifier: string;
          code_challenge: string;
          created_at: string;
          expires_at: string;
        }
      | undefined;
  // NaN-safe (fix audit) : Date.parse(invalide) = NaN, et `NaN <= now` est false →
  // un expires_at corrompu contournait l'expiration. On exige une date finie
  // (cohérent avec isStillValid plus bas qui utilise Number.isFinite). Fail-closed.
  const expiresMs = row ? Date.parse(row.expires_at) : NaN;
  if (!row || !Number.isFinite(expiresMs) || expiresMs <= Date.now()) return null;
  const consumed = db
    .prepare("UPDATE oauth_states SET consumed_at = ? WHERE state = ? AND consumed_at IS NULL")
    .run(nowIso(), state);
  if ((consumed.changes ?? 0) !== 1) return null;
  const normalized = normalizeProvider(row.provider);
  if (!normalized) return null;
  return {
    state: row.state,
    user_id: row.user_id,
    provider: normalized,
    redirect_uri: row.redirect_uri,
    scopes: safeParseScopes(row.scopes_json),
    code_verifier: row.code_verifier,
    code_challenge: row.code_challenge,
    created_at: row.created_at,
    expires_at: row.expires_at,
  };
}

export function storeTokens(
  user_id: string,
  provider: OAuthProviderId,
  tokens: OAuthTokenSet,
): OAuthTokenSet {
  const expires_at = tokenExpiresAt(tokens);
  const normalized: OAuthTokenSet = {
    ...tokens,
    expires_at,
    scopes: tokens.scopes ?? [],
  };
  const enc = encodeTokenSet(normalized);
  const now = nowIso();
  const existing = db
    .prepare("SELECT id, created_at FROM oauth_tokens WHERE user_id = ? AND provider = ?")
    .get(user_id, provider) as { id: string; created_at: string } | undefined;

  if (existing) {
    db.prepare(
      `UPDATE oauth_tokens
       SET ciphertext_b64 = ?, iv_b64 = ?, auth_tag_b64 = ?, scopes = ?, token_type = ?,
           expires_at = ?, updated_at = ?, revoked_at = NULL
       WHERE id = ?`,
    ).run(
      enc.ciphertext_b64,
      enc.iv_b64,
      enc.auth_tag_b64,
      JSON.stringify(normalized.scopes),
      normalized.token_type ?? null,
      expires_at,
      now,
      existing.id,
    );
  } else {
    db.prepare(
      `INSERT INTO oauth_tokens
        (id, user_id, provider, ciphertext_b64, iv_b64, auth_tag_b64, scopes, token_type, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      randomUUID(),
      user_id,
      provider,
      enc.ciphertext_b64,
      enc.iv_b64,
      enc.auth_tag_b64,
      JSON.stringify(normalized.scopes),
      normalized.token_type ?? null,
      expires_at,
      now,
      now,
    );
  }

  insertAuditEvent("oauth.token.store", "oauth", {
    user_id,
    provider,
    scopes: normalized.scopes,
    expires_at,
  });
  return normalized;
}

export function getStoredTokenSet(user_id: string, provider: OAuthProviderId): OAuthTokenSet | null {
  const row = db
    .prepare(
      `SELECT ciphertext_b64, iv_b64, auth_tag_b64
       FROM oauth_tokens
       WHERE user_id = ? AND provider = ? AND revoked_at IS NULL`,
    )
    .get(user_id, provider) as EncryptedField | undefined;
  return row ? decodeTokenSet(row) : null;
}

// TODO 2026-05-25: brancher getValidToken("bibi", "github") dans
// src/server/mcp/gateway/adapters/composio_github.ts quand le verrou mcp/* est levé.
function isStillValid(expires_at: string | null | undefined): boolean {
  if (!expires_at) return true;
  const ts = Date.parse(expires_at);
  return Number.isFinite(ts) && ts > Date.now() + REFRESH_SKEW_MS;
}

export async function getValidToken(
  user_id: string,
  provider: OAuthProviderId,
): Promise<OAuthTokenSet | null> {
  const tokens = getStoredTokenSet(user_id, provider);
  if (!tokens) return null;
  if (isStillValid(tokens.expires_at)) return tokens;
  if (!tokens.refresh_token) {
    insertAuditEvent("oauth.token.expired", "oauth", { user_id, provider, refreshable: false });
    return null;
  }

  try {
    const refreshed = await oauthProviders[provider].refreshToken(tokens.refresh_token);
    const merged = storeTokens(user_id, provider, {
      ...tokens,
      ...refreshed,
      refresh_token: refreshed.refresh_token ?? tokens.refresh_token,
      scopes: refreshed.scopes.length > 0 ? refreshed.scopes : tokens.scopes,
    });
    insertAuditEvent("oauth.token.refresh", "oauth", {
      user_id,
      provider,
      scopes: merged.scopes,
      expires_at: merged.expires_at ?? null,
    });
    return merged;
  } catch (err) {
    insertAuditEvent("oauth.token.refresh_failed", "oauth", {
      user_id,
      provider,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export function revokeToken(user_id: string, provider: OAuthProviderId): boolean {
  const r = db
    .prepare(
      "UPDATE oauth_tokens SET revoked_at = ?, updated_at = ? WHERE user_id = ? AND provider = ? AND revoked_at IS NULL",
    )
    .run(nowIso(), nowIso(), user_id, provider);
  const changed = (r.changes ?? 0) > 0;
  insertAuditEvent("oauth.token.revoke", "oauth", { user_id, provider, changed });
  return changed;
}

export function getOAuthStatus(user_id: string, provider: OAuthProviderId): {
  connected: boolean;
  scopes: string[];
  expires_at: string | null;
} {
  const row = db
    .prepare(
      `SELECT scopes, expires_at
       FROM oauth_tokens
       WHERE user_id = ? AND provider = ? AND revoked_at IS NULL`,
    )
    .get(user_id, provider) as { scopes: string; expires_at: string | null } | undefined;
  if (!row) return { connected: false, scopes: [], expires_at: null };
  return {
    connected: isStillValid(row.expires_at),
    scopes: safeParseScopes(row.scopes),
    expires_at: row.expires_at,
  };
}
