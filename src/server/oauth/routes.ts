import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getSetting, insertAuditEvent } from "../db.ts";
import { getOAuthProvider } from "./providers.ts";
import {
  consumeOAuthState,
  createOAuthState,
  getOAuthStatus,
  getStoredTokenSet,
  getValidToken,
  revokeToken,
  storeTokens,
} from "./store.ts";
import type { OAuthProviderId } from "./types.ts";

const PUBLIC_URL_ERROR = "OAuth nécessite URL publique. Utilise PAT/api_key via marketplace à la place.";

// Fix cross-audit Gemini : fallback "bibi" est OK en mono-tenant boby
// (pattern partagé par toutes les routes existantes — workflows, projects,
// connectors, etc.). Pour migration multi-tenant future, set
// BOBY_OAUTH_REQUIRE_USER_HEADER=true → throw au lieu de fallback.
function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  if (process.env.BOBY_OAUTH_REQUIRE_USER_HEADER === "true") {
    throw new Error("x-boby-user header requis (mode strict)");
  }
  return "bibi";
}

function normalizeProvider(provider: string | undefined): OAuthProviderId | null {
  return provider === "github" || provider === "slack" || provider === "notion" || provider === "higgsfield"
    ? provider
    : null;
}

function redirectBase(): string {
  return process.env.BOBY_OAUTH_REDIRECT_BASE?.trim() || "http://localhost:3001";
}

function redirectUriFor(provider: OAuthProviderId): string {
  return new URL(`/api/oauth/callback/${provider}`, redirectBase()).toString();
}

function uiRedirect(provider: OAuthProviderId, status: "success" | "error", message?: string): string {
  const url = new URL("/", redirectBase());
  url.searchParams.set("oauth", status);
  url.searchParams.set("provider", provider);
  if (message) url.searchParams.set("message", message.slice(0, 160));
  return url.toString();
}

/**
 * Vrai si l'hôte n'est **jamais** joignable depuis l'Internet public, donc si un
 * fournisseur OAuth ne pourra pas rappeler `redirect_uri`.
 *
 * Ce n'est PAS un contrôle de sécurité : c'est une pré-vérification d'ergonomie,
 * qui évite d'ouvrir un flux voué à échouer au rappel. Les deux erreurs possibles
 * n'ont donc pas le même coût, et c'est ce qui tranche le cas Tailscale :
 *   - dire « public » à tort → le flux part et échoue au rappel. Ennuyeux.
 *   - dire « privé » à tort → une intégration correctement configurée est
 *     REFUSÉE en 503, sans que rien n'explique pourquoi. Bien pire.
 *
 * `*.ts.net` était classé privé. Or un nom Tailscale servi par un **Funnel** est
 * publiquement joignable — c'est exactement le second ingress de Boby,
 * `https://vps-7111fde8.tail34b53c.ts.net`, avec un vrai certificat. Un nom
 * Tailscale SANS Funnel, lui, ne l'est pas, et rien dans le nom ne les distingue.
 * Face à cette ambiguïté, on choisit l'erreur la moins coûteuse : `.ts.net` n'est
 * plus classé privé. La valeur vient de toute façon de `BOBY_OAUTH_REDIRECT_BASE`,
 * une configuration protégée (Doppler) — la déclarer est déjà une intention.
 *
 * Ce qui reste classé privé et ne bouge pas : `localhost`, les boucles locales,
 * `.local` (mDNS, jamais routable), et les plages d'IP privées — dont le CGNAT
 * 100.64/10 de Tailscale : une IP de tailnet n'est pas joignable publiquement,
 * Funnel ou non, et aucun certificat ne la couvre.
 */
function isLocalOrPrivateHost(hostname: string): boolean {
  // `URL.hostname` CONSERVE les crochets d'un littéral IPv6 (vérifié :
  // `new URL("https://[::1]").hostname === "[::1]"`). L'ancienne comparaison
  // `host === "::1"` ne matchait donc jamais, et la boucle locale IPv6 était
  // classée PUBLIQUE. On dépouille une fois, en tête, et tout ce qui suit
  // raisonne sur la même forme.
  const brut = hostname.toLowerCase();
  const host = brut.startsWith("[") && brut.endsWith("]") ? brut.slice(1, -1) : brut;
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.endsWith(".local")
  ) return true;
  const parts = host.split(".").map(Number);
  if (parts.length === 4 && parts.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) {
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
  }
  // Toute autre boucle locale IPv6 écrite en forme longue, plus les plages
  // privées : ULA (fc00::/7) et link-local (fe80::/10).
  if (host.includes(":")) {
    return /^(::1$|0*:|fc|fd|fe8|fe9|fea|feb)/i.test(host);
  }
  return false;
}

export function isPublicOAuthRedirectBase(base = redirectBase()): boolean {
  try {
    const url = new URL(base);
    if (url.protocol !== "https:") return false;
    return !isLocalOrPrivateHost(url.hostname);
  } catch {
    return false;
  }
}

function localhostOverrideEnabled(): boolean {
  return getSetting("oauth.allow_localhost") === "1";
}

function parseScopes(raw: unknown, fallback: string[]): string[] {
  if (typeof raw !== "string" || raw.trim() === "") return fallback;
  const scopes = raw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return scopes.length > 0 ? scopes : fallback;
}

function providerConfigMissing(provider: OAuthProviderId): string | null {
  const upper = provider.toUpperCase();
  const idKey = `${upper}_OAUTH_CLIENT_ID`;
  if (!process.env[idKey]) return `${idKey} missing`;
  // Client public (PKCE, ex. higgsfield) : pas de client_secret requis.
  if (!getOAuthProvider(provider)?.publicClient) {
    const secretKey = `${upper}_OAUTH_CLIENT_SECRET`;
    if (!process.env[secretKey]) return `${secretKey} missing`;
  }
  return null;
}

export function registerOAuthRoutes(app: FastifyInstance): void {
  app.get("/api/oauth/start/:provider", async (req: FastifyRequest, reply: FastifyReply) => {
    const providerId = normalizeProvider((req.params as { provider?: string }).provider);
    const provider = providerId ? getOAuthProvider(providerId) : null;
    if (!providerId || !provider) {
      return reply.code(404).send({ ok: false, error: "OAuth provider inconnu" });
    }
    if (!isPublicOAuthRedirectBase() && !localhostOverrideEnabled()) {
      return reply.code(503).send({ ok: false, error: PUBLIC_URL_ERROR });
    }
    const configError = providerConfigMissing(providerId);
    if (configError) {
      return reply.code(503).send({ ok: false, error: configError });
    }

    const scopes = parseScopes((req.query as { scopes?: string }).scopes, provider.defaultScopes);
    const redirectUri = redirectUriFor(providerId);
    const state = createOAuthState({
      user_id: userIdFromReq(req),
      provider: providerId,
      redirect_uri: redirectUri,
      scopes,
    });
    const url = provider.buildAuthUrl(state, redirectUri, scopes);
    insertAuditEvent("oauth.start", "oauth", {
      user_id: state.user_id,
      provider: providerId,
      scopes,
      redirect_host: new URL(redirectUri).hostname,
      pkce: provider.supportsPkce,
    });
    return reply.redirect(url);
  });

  app.get("/api/oauth/callback/:provider", async (req: FastifyRequest, reply: FastifyReply) => {
    const providerId = normalizeProvider((req.params as { provider?: string }).provider);
    const provider = providerId ? getOAuthProvider(providerId) : null;
    if (!providerId || !provider) {
      return reply.code(404).send({ ok: false, error: "OAuth provider inconnu" });
    }
    const q = req.query as { code?: string; state?: string; error?: string; error_description?: string };
    if (q.error) {
      insertAuditEvent("oauth.callback.error", "oauth", {
        provider: providerId,
        error: q.error,
        error_description: q.error_description ?? null,
      });
      // nosemgrep: javascript.express.security.audit.possible-user-input-redirect.unknown-value-in-redirect -- uiRedirect() construit TOUJOURS une URL locale (new URL("/", redirectBase())) ; q.error finit en query param encodé+tronqué, jamais en host de destination → pas d'open-redirect.
      return reply.redirect(uiRedirect(providerId, "error", q.error));
    }
    if (typeof q.code !== "string" || typeof q.state !== "string") {
      return reply.code(400).send({ ok: false, error: "code/state OAuth requis" });
    }
    const state = consumeOAuthState(q.state, providerId);
    if (!state) {
      insertAuditEvent("oauth.callback.state_invalid", "oauth", { provider: providerId });
      return reply.code(400).send({ ok: false, error: "state OAuth invalide ou expiré" });
    }

    try {
      const tokens = await provider.exchangeCode(q.code, state.redirect_uri, state.code_verifier);
      const stored = storeTokens(state.user_id, providerId, {
        ...tokens,
        scopes: tokens.scopes.length > 0 ? tokens.scopes : state.scopes,
      });
      insertAuditEvent("oauth.callback.success", "oauth", {
        user_id: state.user_id,
        provider: providerId,
        scopes: stored.scopes,
        expires_at: stored.expires_at ?? null,
      });
      return reply.redirect(uiRedirect(providerId, "success"));
    } catch (err) {
      insertAuditEvent("oauth.callback.exchange_failed", "oauth", {
        user_id: state.user_id,
        provider: providerId,
        error: err instanceof Error ? err.message : String(err),
      });
      return reply.redirect(uiRedirect(providerId, "error", "exchange_failed"));
    }
  });

  app.post("/api/oauth/revoke/:provider", async (req: FastifyRequest, reply: FastifyReply) => {
    const providerId = normalizeProvider((req.params as { provider?: string }).provider);
    const provider = providerId ? getOAuthProvider(providerId) : null;
    if (!providerId || !provider) {
      return reply.code(404).send({ ok: false, error: "OAuth provider inconnu" });
    }
    const userId = userIdFromReq(req);
    const tokens = getStoredTokenSet(userId, providerId);
    let provider_revoked = false;
    if (tokens && provider.revokeToken) {
      try {
        await provider.revokeToken(tokens);
        provider_revoked = true;
      } catch (err) {
        insertAuditEvent("oauth.revoke.provider_failed", "oauth", {
          user_id: userId,
          provider: providerId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    const local_revoked = revokeToken(userId, providerId);
    return reply.send({ ok: true, local_revoked, provider_revoked });
  });

  app.get("/api/oauth/status/:provider", async (req: FastifyRequest, reply: FastifyReply) => {
    const providerId = normalizeProvider((req.params as { provider?: string }).provider);
    if (!providerId) {
      return reply.code(404).send({ ok: false, error: "OAuth provider inconnu" });
    }
    const userId = userIdFromReq(req);
    const valid = await getValidToken(userId, providerId);
    if (!valid) return reply.send({ connected: false, scopes: [], expires_at: null });
    const status = getOAuthStatus(userId, providerId);
    // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write -- statut OAuth sérialisé en JSON (Content-Type application/json), pas de HTML réfléchi.
    return reply.send(status);
  });
}
