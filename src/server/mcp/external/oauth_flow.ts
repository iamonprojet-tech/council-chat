// Connexion « en un clic » à un service d'outils qui annonce une page
// d'autorisation (norme d'autorisation MCP) : découverte des métadonnées,
// enregistrement dynamique du client, PKCE S256, retour sur la boucle locale.
//
// Le jeton va dans le trousseau, JAMAIS en base, dans les journaux ni dans une
// réponse d'API. Toute adresse découverte passe par la garde d'adresse
// (guarded_fetch). Chemin parallèle à oauth_link.ts (fournisseurs codés en dur).

import { randomBytes } from "node:crypto";
import { insertAuditEvent } from "../../db.ts";
import { deleteSecret, getSecret, setSecret } from "../../keychain.ts";
import { createPkcePair } from "../../oauth/store.ts";
import { assertGuardedUrl, guardedFetch, parseJsonObject, type GuardDeps } from "./guarded_fetch.ts";

export const MCP_OAUTH_CALLBACK_PATH = "/api/oauth/callback/mcp"; // préfixe déjà public : le `state` fait foi
const PENDING_TTL_MS = 10 * 60_000;
const PENDING_MAX = 20;
const EXPIRY_MARGIN_MS = 60_000;

export type AuthMode = "public" | "oauth" | "key" | "unreachable" | "refused";
export interface ProbeResult {
  mode: AuthMode;
  /** Présent seulement si mode === "oauth". */
  meta?: AuthMeta;
  error?: string;
}
interface AuthMeta {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
  iss_required: boolean;
  scope: string | null;
}

/** URI canonique de la ressource : origine + chemin, sans barre finale ni requête. */
export function canonicalResource(endpoint: string): string {
  const u = new URL(endpoint);
  return u.origin + (u.pathname === "/" ? "" : u.pathname.replace(/\/$/, ""));
}

const str = (v: unknown, max = 2048): string | null => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);
const keyAccount = (serverId: string): string => `mcp-oauth:${serverId}`;

/** Document JSON gardé (GET). Null si absent / invalide. */
async function getDoc(url: string, deps: GuardDeps): Promise<Record<string, unknown> | null> {
  try {
    const r = await guardedFetch(url, { headers: { accept: "application/json" } }, deps);
    return r.status === 200 ? parseJsonObject(r.text) : null;
  } catch {
    return null;
  }
}

/** Adresses de métadonnées du serveur d'autorisation, dans l'ordre de la norme. */
function authServerMetadataUrls(issuer: string): string[] {
  const u = new URL(issuer);
  const path = u.pathname.replace(/\/$/, "");
  return path
    ? [
        `${u.origin}/.well-known/oauth-authorization-server${path}`,
        `${u.origin}/.well-known/openid-configuration${path}`,
        `${u.origin}${path}/.well-known/openid-configuration`,
      ]
    : [`${u.origin}/.well-known/oauth-authorization-server`, `${u.origin}/.well-known/openid-configuration`];
}

/** Sonde l'adresse d'un service : ouvert, connexion par page, clé, ou injoignable. */
export async function probeAuth(endpoint: string, deps: GuardDeps = {}): Promise<ProbeResult> {
  let res;
  try {
    res = await guardedFetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      maxBytes: 1024 * 1024,
    }, deps);
  } catch (err) {
    return { mode: "unreachable", error: (err as Error).message };
  }
  if (res.status !== 401 && res.status !== 403) {
    // 404/5xx : rien d'utilisable ; le reste (200, 400 « session requise »…) se tente en direct.
    return res.status === 404 || res.status >= 500 ? { mode: "unreachable" } : { mode: "public" };
  }
  const header = res.headers.get("www-authenticate") ?? "";
  const hintedMeta = /resource_metadata="([^"]{1,2048})"/i.exec(header)?.[1];
  const hintedScope = /scope="([^"]{1,512})"/i.exec(header)?.[1] ?? null;
  const u = new URL(endpoint);
  const candidates = hintedMeta
    ? [hintedMeta]
    : [`${u.origin}/.well-known/oauth-protected-resource${u.pathname === "/" ? "" : u.pathname}`, `${u.origin}/.well-known/oauth-protected-resource`];
  let resource: Record<string, unknown> | null = null;
  for (const c of candidates) {
    resource = await getDoc(c, deps);
    if (resource) break;
  }
  // La norme impose que le document décrive bien CETTE adresse : sinon un service tiers pourrait
  // emprunter la page de connexion d'un autre et recevoir un jeton valide chez celui-ci.
  if (resource) {
    let same = false;
    try { same = typeof resource.resource === "string" && canonicalResource(resource.resource) === canonicalResource(endpoint); } catch { /* adresse invalide */ }
    if (!same) return { mode: "refused", error: "identité du service non vérifiée" };
  }
  const issuer = Array.isArray(resource?.authorization_servers) ? str(resource.authorization_servers[0], 512) : null;
  if (!resource || !issuer) return { mode: "key" }; // pas de page de connexion annoncée : clé à coller
  try {
    await assertGuardedUrl(issuer, deps);
  } catch {
    return { mode: "refused", error: "adresse de connexion non sûre" };
  }
  let as: Record<string, unknown> | null = null;
  for (const m of authServerMetadataUrls(issuer)) {
    as = await getDoc(m, deps);
    if (as) break;
  }
  if (!as || as.issuer !== issuer) return { mode: "refused", error: "identité du service de connexion non vérifiée" };
  const methods = as.code_challenge_methods_supported;
  if (!Array.isArray(methods) || !methods.includes("S256")) {
    return { mode: "refused", error: "connexion sans protection PKCE refusée" };
  }
  const authorization_endpoint = str(as.authorization_endpoint);
  const token_endpoint = str(as.token_endpoint);
  const registration_endpoint = str(as.registration_endpoint);
  if (!authorization_endpoint || !token_endpoint) return { mode: "refused", error: "métadonnées de connexion incomplètes" };
  try {
    await Promise.all([authorization_endpoint, token_endpoint, ...(registration_endpoint ? [registration_endpoint] : [])]
      .map((a) => assertGuardedUrl(a, deps)));
  } catch {
    return { mode: "refused", error: "adresse de connexion non sûre" };
  }
  if (!registration_endpoint) return { mode: "refused", error: "ce service demande une inscription que Boby ne sait pas encore faire" };
  const supported = Array.isArray(resource.scopes_supported) ? (resource.scopes_supported as unknown[]).filter((s): s is string => typeof s === "string") : [];
  const asScopes = Array.isArray(as.scopes_supported) ? (as.scopes_supported as unknown[]) : [];
  const scope = [hintedScope ?? supported.join(" "), asScopes.includes("offline_access") ? "offline_access" : ""]
    .filter(Boolean).join(" ").slice(0, 512) || null;
  return {
    mode: "oauth",
    meta: { issuer, authorization_endpoint, token_endpoint, registration_endpoint, iss_required: as.authorization_response_iss_parameter_supported === true, scope },
  };
}

interface Pending {
  serverId: string;
  verifier: string;
  clientId: string;
  redirectUri: string;
  resource: string;
  meta: AuthMeta;
  expires: number;
}
const pending = new Map<string, Pending>(); // en mémoire seulement : un redémarrage annule les connexions en cours

export function _resetOAuthFlowForTest(): void {
  pending.clear();
  refreshing.clear();
}

/** Boucle locale stricte : http://127.0.0.1:<port>/api/oauth/callback/mcp, rien d'autre. */
export function assertLoopbackRedirect(redirectUri: string): void {
  const u = new URL(redirectUri);
  if (u.protocol !== "http:" || u.hostname !== "127.0.0.1" || !u.port || u.pathname !== MCP_OAUTH_CALLBACK_PATH || u.search || u.hash) {
    throw new Error("adresse de retour non locale");
  }
}

/** Enregistre le client, prépare PKCE + state, renvoie l'adresse de la page de connexion. */
export async function startConnect(
  serverId: string,
  endpoint: string,
  redirectUri: string,
  deps: GuardDeps = {},
): Promise<{ authorize_url: string }> {
  assertLoopbackRedirect(redirectUri);
  const probe = await probeAuth(endpoint, deps);
  if (probe.mode !== "oauth" || !probe.meta) throw new Error(probe.error ?? "ce service ne propose pas de connexion par page");
  const meta = probe.meta;
  const reg = await guardedFetch(meta.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: "Boby",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      application_type: "native",
    }),
  }, deps);
  const clientId = str(parseJsonObject(reg.text)?.client_id, 512);
  if (reg.status >= 300 || !clientId) throw new Error("le service a refusé l'inscription de Boby");
  const now = Date.now();
  for (const [k, p] of pending) if (p.expires < now) pending.delete(k);
  if (pending.size >= PENDING_MAX) throw new Error("trop de connexions en cours, réessayez dans un instant");
  const { code_verifier, code_challenge } = createPkcePair();
  const state = randomBytes(32).toString("base64url");
  const resource = canonicalResource(endpoint);
  pending.set(state, { serverId, verifier: code_verifier, clientId, redirectUri, resource, meta, expires: now + PENDING_TTL_MS });
  const url = new URL(meta.authorization_endpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("code_challenge", code_challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  url.searchParams.set("resource", resource);
  if (meta.scope) url.searchParams.set("scope", meta.scope);
  return { authorize_url: url.toString() };
}

interface StoredTokens {
  access: string;
  refresh: string | null;
  expires_at: number;
  client_id: string;
  token_endpoint: string;
  resource: string;
}

async function tokenRequest(
  tokenEndpoint: string,
  form: Record<string, string>,
  deps: GuardDeps,
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const r = await guardedFetch(tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(form).toString(),
  }, deps);
  return { status: r.status, body: parseJsonObject(r.text) };
}

function readTokens(body: Record<string, unknown> | null, previousRefresh: string | null): { access: string; refresh: string | null; expires_at: number } | null {
  const access = str(body?.access_token, 8192);
  if (!access || String(body?.token_type ?? "").toLowerCase() !== "bearer") return null;
  const ttl = typeof body?.expires_in === "number" && body.expires_in > 0 ? Math.min(body.expires_in, 86_400 * 30) : 3600;
  return { access, refresh: str(body?.refresh_token, 8192) ?? previousRefresh, expires_at: Date.now() + ttl * 1000 };
}

/** `serverId` aussi en cas d'échec (si le state était connu) : l'appelant efface la ligne « en attente ». */
export type CallbackResult = { ok: boolean; serverId?: string };

/** Retour du navigateur : `state` à usage unique, `iss` vérifié, échange du code, jeton au trousseau. */
export async function handleCallback(
  query: Record<string, unknown>,
  host: string | undefined,
  deps: GuardDeps = {},
): Promise<CallbackResult> {
  const state = typeof query.state === "string" ? query.state : "";
  const p = pending.get(state);
  pending.delete(state); // usage unique, même en cas d'échec
  if (!p || p.expires < Date.now()) return { ok: false, serverId: p?.serverId };
  const failed = { ok: false, serverId: p.serverId };
  if (host !== new URL(p.redirectUri).host) return failed;
  const iss = query.iss;
  if (iss !== undefined ? iss !== p.meta.issuer : p.meta.iss_required) return failed;
  const code = typeof query.code === "string" ? query.code : "";
  if (query.error !== undefined || !code || code.length > 2048) return failed;
  try {
    const { status, body } = await tokenRequest(p.meta.token_endpoint, {
      grant_type: "authorization_code",
      code,
      redirect_uri: p.redirectUri,
      client_id: p.clientId,
      code_verifier: p.verifier,
      resource: p.resource,
    }, deps);
    const t = status === 200 ? readTokens(body, null) : null;
    if (!t) return failed;
    const stored: StoredTokens = { ...t, client_id: p.clientId, token_endpoint: p.meta.token_endpoint, resource: p.resource };
    setSecret(keyAccount(p.serverId), JSON.stringify(stored));
    insertAuditEvent("mcp.oauth.connected", "system", { server_id: p.serverId });
    return { ok: true, serverId: p.serverId };
  } catch {
    return failed;
  }
}

const refreshing = new Map<string, Promise<string | null>>();

/**
 * Jeton à envoyer à ce service, renouvelé s'il expire. Null si aucun, ou si le
 * jeton a été émis pour une autre adresse que celle du service.
 */
export async function getOAuthBearer(serverId: string, endpoint: string, deps: GuardDeps = {}): Promise<string | null> {
  const raw = getSecret(keyAccount(serverId));
  if (!raw) return null;
  let s: StoredTokens;
  try {
    s = JSON.parse(raw) as StoredTokens;
    if (typeof s.access !== "string" || s.resource !== canonicalResource(endpoint)) return null;
  } catch {
    return null;
  }
  if (s.expires_at - EXPIRY_MARGIN_MS > Date.now()) return s.access;
  if (!s.refresh) return null;
  const inFlight = refreshing.get(serverId);
  if (inFlight) return inFlight;
  const job = (async () => {
    try {
      const { status, body } = await tokenRequest(s.token_endpoint, {
        grant_type: "refresh_token",
        refresh_token: s.refresh!,
        client_id: s.client_id,
        resource: s.resource,
      }, deps);
      if (status === 400 || status === 401) deleteSecret(keyAccount(serverId)); // refus définitif : il faudra se reconnecter
      const t = status === 200 ? readTokens(body, s.refresh) : null;
      if (!t) return null;
      setSecret(keyAccount(serverId), JSON.stringify({ ...s, ...t }));
      return t.access;
    } catch {
      return null;
    } finally {
      refreshing.delete(serverId);
    }
  })();
  refreshing.set(serverId, job);
  return job;
}

export function forgetOAuthSecret(serverId: string): void {
  deleteSecret(keyAccount(serverId));
}
