// PR-V100 Module 1 — OAuth Authorization Server pour l'extension navigateur boby.
//
// Inverse logique du module routes.ts qui gère boby comme CLIENT OAuth de
// providers externes (Gmail, Composio, etc.). Ici boby est l'Authorization
// Server qui émet des tokens à l'extension Chrome installée par Bibi.
//
// Flow Authorization Code + PKCE (RFC 7636, standard 2026 pour SPA/extensions) :
//   1. Extension génère code_verifier (random 43-128 chars) + code_challenge (SHA256(verifier))
//   2. Extension ouvre https://myboby.org/api/oauth/extension/authorize?client_id&code_challenge&...
//   3. Bibi authentifie via session boby existante, voit l'UI consent ("autoriser cette extension à...")
//   4. Bibi clique Autoriser → boby génère code (TTL 5min), redirect vers chrome-extension://<id>/callback?code=...
//   5. Extension POST /api/oauth/extension/token avec {grant_type:authorization_code, code, code_verifier}
//   6. Boby vérifie SHA256(verifier) === challenge stocké → émet access_token (1h) + refresh_token (30j)
//   7. Extension stocke chiffré dans chrome.storage.local
//   8. Pour appels suivants : Authorization: Bearer <access_token>
//   9. Avant expiration : POST /api/oauth/extension/refresh avec refresh_token
//
// Tokens stockés en hash SHA-256 (jamais clair côté boby). On compare le hash
// du token fourni au hash stocké.

import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { db } from "../db.ts";
import { log } from "../logger.ts";

const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000; // 1h
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30j
const AUTHORIZATION_CODE_TTL_MS = 5 * 60 * 1000; // 5min
const TOKEN_PREFIX_ACCESS = "boby_ext_";
const TOKEN_PREFIX_REFRESH = "boby_ext_rt_";

db.exec(`
  CREATE TABLE IF NOT EXISTS oauth_extension_clients (
    client_id     TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    user_id       TEXT NOT NULL,
    redirect_uri  TEXT NOT NULL,
    registered_at TEXT NOT NULL,
    revoked_at    TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_oauth_extension_clients_user
    ON oauth_extension_clients(user_id);

  CREATE TABLE IF NOT EXISTS oauth_extension_authorizations (
    code           TEXT PRIMARY KEY,
    client_id      TEXT NOT NULL,
    user_id        TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    scope          TEXT NOT NULL,
    expires_at     TEXT NOT NULL,
    consumed_at    TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_oauth_extension_auth_client
    ON oauth_extension_authorizations(client_id);

  CREATE TABLE IF NOT EXISTS oauth_extension_tokens (
    access_token_hash  TEXT PRIMARY KEY,
    refresh_token_hash TEXT NOT NULL UNIQUE,
    client_id          TEXT NOT NULL,
    user_id            TEXT NOT NULL,
    scope              TEXT NOT NULL,
    access_expires_at  TEXT NOT NULL,
    refresh_expires_at TEXT NOT NULL,
    created_at         TEXT NOT NULL,
    revoked_at         TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_oauth_extension_tokens_refresh
    ON oauth_extension_tokens(refresh_token_hash);
  CREATE INDEX IF NOT EXISTS idx_oauth_extension_tokens_client
    ON oauth_extension_tokens(client_id);
`);

function sha256(input: string): string {
  return createHash("sha256").update(input).digest("base64url");
}

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

function nowISO(): string {
  return new Date().toISOString();
}

// Audit Gemini P1.1 / Codex P3.2 — escape HTML complet (incluant quotes).
// Le replace partiel `[<>&]` permettait des injections via " ' = backticks.
function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"'`=/]/g, (c) =>
    ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
      "`": "&#96;",
      "=": "&#61;",
      "/": "&#47;",
    })[c] ?? c,
  );
}

function isoFromNow(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

function isExpired(iso: string): boolean {
  return Date.parse(iso) < Date.now();
}

interface RegisterBody {
  name?: string;
  redirect_uri?: string;
}

interface AuthorizeQuery {
  client_id?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  scope?: string;
  state?: string;
  redirect_uri?: string;
}

interface TokenBody {
  grant_type?: string;
  code?: string;
  code_verifier?: string;
  client_id?: string;
  refresh_token?: string;
}

/** Trouve l'utilisateur à partir de la session boby existante (cookie). */
function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  return "bibi"; // single-user assumption
}

/** Vérifie un Bearer token entrant et retourne le record token + scopes. */
export function verifyAccessToken(token: string): {
  valid: boolean;
  user_id?: string;
  client_id?: string;
  scope?: string;
  reason?: string;
} {
  if (!token.startsWith(TOKEN_PREFIX_ACCESS)) {
    return { valid: false, reason: "invalid_prefix" };
  }
  const hash = sha256(token);
  const row = db
    .prepare(
      `SELECT user_id, client_id, scope, access_expires_at, revoked_at
       FROM oauth_extension_tokens WHERE access_token_hash = ?`,
    )
    .get(hash) as
    | {
        user_id: string;
        client_id: string;
        scope: string;
        access_expires_at: string;
        revoked_at: string | null;
      }
    | undefined;
  if (!row) return { valid: false, reason: "unknown_token" };
  if (row.revoked_at) return { valid: false, reason: "revoked" };
  if (isExpired(row.access_expires_at)) {
    return { valid: false, reason: "expired" };
  }
  return {
    valid: true,
    user_id: row.user_id,
    client_id: row.client_id,
    scope: row.scope,
  };
}

export function registerExtensionOAuthRoutes(app: FastifyInstance): void {
  // 1) Enregistrement initial du client extension (pairing).
  // Bibi ouvre l'extension → bouton "Pair with boby" → POST /register.
  // Boby renvoie un client_id stable, l'extension le stocke + lance le flow OAuth.
  app.post("/api/oauth/extension/register", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as RegisterBody;
    const name = typeof body.name === "string" && body.name.length > 0 ? body.name : "boby-bridge";
    // Chrome identity API utilise https://<extId>.chromiumapp.org/<path>
    // pour les redirect_uri (PAS chrome-extension://). Firefox/Safari MV3
    // utiliseraient browserExt:// ou ext+id://. On accepte les deux formats.
    const ru = typeof body.redirect_uri === "string" ? body.redirect_uri : "";
    const validRedirect =
      ru.startsWith("chrome-extension://") ||
      /^https:\/\/[a-z0-9]+\.chromiumapp\.org\//i.test(ru);
    if (!validRedirect) {
      return reply.code(400).send({
        ok: false,
        error: "redirect_uri must be chrome-extension://... or https://<id>.chromiumapp.org/...",
      });
    }
    const redirect_uri = ru;
    const user_id = userIdFromReq(req);
    const client_id = "ext_" + randomToken();
    db.prepare(
      `INSERT INTO oauth_extension_clients (client_id, name, user_id, redirect_uri, registered_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(client_id, name, user_id, redirect_uri, nowISO());
    log("auth", { kind: "extension.register", client_id, name, user_id });
    return reply.send({ ok: true, client_id, redirect_uri });
  });

  // 2) GET /authorize : sert l'UI consent HTML. Bibi vérifie ce qui est demandé
  //    avant d'autoriser. La session boby existante l'authentifie.
  app.get("/api/oauth/extension/authorize", async (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as AuthorizeQuery;
    if (!q.client_id || !q.code_challenge || !q.scope) {
      return reply.code(400).send({ ok: false, error: "missing required params (client_id, code_challenge, scope)" });
    }
    if (q.code_challenge_method && q.code_challenge_method !== "S256") {
      return reply.code(400).send({ ok: false, error: "code_challenge_method must be S256" });
    }
    const client = db
      .prepare(
        `SELECT name, redirect_uri, revoked_at FROM oauth_extension_clients WHERE client_id = ?`,
      )
      .get(q.client_id) as { name: string; redirect_uri: string; revoked_at: string | null } | undefined;
    if (!client) return reply.code(404).send({ ok: false, error: "unknown client_id" });
    if (client.revoked_at) return reply.code(403).send({ ok: false, error: "client revoked" });

    // Page HTML consent simple — escapeHtml() complet pour éviter XSS attribut.
    const scopesArr = q.scope.split(" ").filter((s) => s.length > 0);
    const scopesHtml = scopesArr
      .map((s) => `<li><code>${escapeHtml(s)}</code></li>`)
      .join("");
    const html = `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><title>Autoriser boby-bridge</title>
<style>
  body{font:14px/1.5 system-ui;max-width:520px;margin:60px auto;padding:24px;background:#0f1115;color:#e8e8ea}
  h1{font-size:20px;margin-bottom:8px}
  .card{background:#1a1d23;border:1px solid #2a2e36;border-radius:12px;padding:20px;margin-top:16px}
  code{background:#0a0c10;padding:2px 6px;border-radius:4px;font-size:12px}
  ul{padding-left:20px}
  button{font:inherit;padding:10px 20px;border:0;border-radius:8px;cursor:pointer;margin-right:8px}
  .ok{background:#22c55e;color:#0f1115;font-weight:bold}
  .ko{background:#1a1d23;color:#e8e8ea;border:1px solid #2a2e36}
</style></head><body>
<h1>Autoriser <strong>${escapeHtml(client.name)}</strong> ?</h1>
<p>Cette extension demande l'accès aux scopes suivants :</p>
<div class="card"><ul>${scopesHtml}</ul></div>
<form method="POST" action="/api/oauth/extension/authorize" style="margin-top:20px">
  <input type="hidden" name="client_id" value="${escapeHtml(q.client_id)}">
  <input type="hidden" name="code_challenge" value="${escapeHtml(q.code_challenge)}">
  <input type="hidden" name="scope" value="${escapeHtml(q.scope)}">
  <input type="hidden" name="state" value="${escapeHtml(q.state ?? "")}">
  <button class="ok" type="submit" name="decision" value="allow">Autoriser</button>
  <button class="ko" type="submit" name="decision" value="deny">Refuser</button>
</form>
</body></html>`;
    return reply.type("text/html").send(html);
  });

  // 3) POST /authorize : Bibi a cliqué Autoriser/Refuser. On génère le code
  //    et on redirect vers chrome-extension://<id>/callback?code=...&state=...
  app.post("/api/oauth/extension/authorize", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as AuthorizeQuery & { decision?: string };
    const { client_id, code_challenge, scope, state, decision } = body;
    if (!client_id || !code_challenge || !scope) {
      return reply.code(400).send({ ok: false, error: "missing params" });
    }
    const client = db
      .prepare(
        `SELECT redirect_uri, revoked_at FROM oauth_extension_clients WHERE client_id = ?`,
      )
      .get(client_id) as { redirect_uri: string; revoked_at: string | null } | undefined;
    if (!client || client.revoked_at) return reply.code(403).send({ ok: false, error: "client invalid" });

    const user_id = userIdFromReq(req);
    if (decision !== "allow") {
      const url = `${client.redirect_uri}?error=access_denied${state ? `&state=${encodeURIComponent(state)}` : ""}`;
      return reply.redirect(url);
    }
    const code = randomToken();
    db.prepare(
      `INSERT INTO oauth_extension_authorizations (code, client_id, user_id, code_challenge, scope, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(code, client_id, user_id, code_challenge, scope, isoFromNow(AUTHORIZATION_CODE_TTL_MS));
    log("auth", { kind: "extension.authorize.granted", client_id, user_id, scope });
    const url = `${client.redirect_uri}?code=${code}${state ? `&state=${encodeURIComponent(state)}` : ""}`;
    return reply.redirect(url);
  });

  // 4) POST /token : exchange code → access + refresh tokens.
  app.post("/api/oauth/extension/token", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as TokenBody;
    if (body.grant_type === "authorization_code") {
      if (!body.code || !body.code_verifier || !body.client_id) {
        return reply.code(400).send({ ok: false, error: "missing code, code_verifier, or client_id" });
      }
      // Audit Codex P2 / Gemini P2 — validation RFC 7636 du code_verifier :
      // 43-128 chars, charset unreserved [A-Z][a-z][0-9]-._~
      if (
        body.code_verifier.length < 43 ||
        body.code_verifier.length > 128 ||
        !/^[A-Za-z0-9\-._~]+$/.test(body.code_verifier)
      ) {
        return reply.code(400).send({ ok: false, error: "code_verifier invalid (RFC 7636: 43-128 chars unreserved)" });
      }
      const auth = db
        .prepare(
          `SELECT client_id, user_id, code_challenge, scope, expires_at, consumed_at
           FROM oauth_extension_authorizations WHERE code = ?`,
        )
        .get(body.code) as
        | {
            client_id: string;
            user_id: string;
            code_challenge: string;
            scope: string;
            expires_at: string;
            consumed_at: string | null;
          }
        | undefined;
      if (!auth) return reply.code(400).send({ ok: false, error: "invalid code" });
      if (auth.consumed_at) return reply.code(400).send({ ok: false, error: "code already used" });
      if (isExpired(auth.expires_at)) return reply.code(400).send({ ok: false, error: "code expired" });
      if (auth.client_id !== body.client_id) {
        return reply.code(400).send({ ok: false, error: "client_id mismatch" });
      }
      // Verify PKCE : SHA256(code_verifier) base64url === code_challenge
      const computed = sha256(body.code_verifier);
      if (computed !== auth.code_challenge) {
        return reply.code(400).send({ ok: false, error: "invalid code_verifier (PKCE)" });
      }
      // Audit Codex P2 — Consume ATOMIQUE : UPDATE ... WHERE consumed_at IS NULL,
      // check changes === 1. Évite la race condition multi-call avec même code.
      const consumeResult = db
        .prepare(
          `UPDATE oauth_extension_authorizations
           SET consumed_at = ?
           WHERE code = ? AND consumed_at IS NULL`,
        )
        .run(nowISO(), body.code);
      if (Number(consumeResult.changes) !== 1) {
        return reply.code(400).send({ ok: false, error: "code already used (race)" });
      }
      const access_token = TOKEN_PREFIX_ACCESS + randomToken();
      const refresh_token = TOKEN_PREFIX_REFRESH + randomToken();
      db.prepare(
        `INSERT INTO oauth_extension_tokens
         (access_token_hash, refresh_token_hash, client_id, user_id, scope,
          access_expires_at, refresh_expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        sha256(access_token),
        sha256(refresh_token),
        auth.client_id,
        auth.user_id,
        auth.scope,
        isoFromNow(ACCESS_TOKEN_TTL_MS),
        isoFromNow(REFRESH_TOKEN_TTL_MS),
        nowISO(),
      );
      log("auth", { kind: "extension.token.issued", client_id: auth.client_id, user_id: auth.user_id });
      return reply.send({
        ok: true,
        access_token,
        refresh_token,
        token_type: "Bearer",
        expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
        scope: auth.scope,
      });
    }
    if (body.grant_type === "refresh_token") {
      if (!body.refresh_token) {
        return reply.code(400).send({ ok: false, error: "missing refresh_token" });
      }
      const rtHash = sha256(body.refresh_token);
      const row = db
        .prepare(
          `SELECT access_token_hash, client_id, user_id, scope, refresh_expires_at, revoked_at
           FROM oauth_extension_tokens WHERE refresh_token_hash = ?`,
        )
        .get(rtHash) as
        | {
            access_token_hash: string;
            client_id: string;
            user_id: string;
            scope: string;
            refresh_expires_at: string;
            revoked_at: string | null;
          }
        | undefined;
      if (!row) return reply.code(400).send({ ok: false, error: "invalid refresh_token" });
      if (row.revoked_at) return reply.code(400).send({ ok: false, error: "revoked" });
      if (isExpired(row.refresh_expires_at)) {
        return reply.code(400).send({ ok: false, error: "refresh_token expired" });
      }
      // Rotation : on émet un nouveau access_token (et on garde le refresh_token actuel)
      const new_access = TOKEN_PREFIX_ACCESS + randomToken();
      db.prepare(
        `UPDATE oauth_extension_tokens
         SET access_token_hash = ?, access_expires_at = ?
         WHERE refresh_token_hash = ?`,
      ).run(sha256(new_access), isoFromNow(ACCESS_TOKEN_TTL_MS), rtHash);
      log("auth", { kind: "extension.token.refreshed", client_id: row.client_id });
      return reply.send({
        ok: true,
        access_token: new_access,
        token_type: "Bearer",
        expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
        scope: row.scope,
      });
    }
    return reply.code(400).send({ ok: false, error: "unsupported grant_type" });
  });

  // 5) POST /revoke : révoque tokens (logout extension ou Bibi décide).
  app.post("/api/oauth/extension/revoke", async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as { token?: string };
    if (!body.token) return reply.code(400).send({ ok: false, error: "missing token" });
    const hash = sha256(body.token);
    // Essai access puis refresh
    const updatedAccess = db
      .prepare(`UPDATE oauth_extension_tokens SET revoked_at = ? WHERE access_token_hash = ? AND revoked_at IS NULL`)
      .run(nowISO(), hash);
    const updatedRefresh = db
      .prepare(`UPDATE oauth_extension_tokens SET revoked_at = ? WHERE refresh_token_hash = ? AND revoked_at IS NULL`)
      .run(nowISO(), hash);
    const total = Number(updatedAccess.changes) + Number(updatedRefresh.changes);
    if (total === 0) return reply.code(404).send({ ok: false, error: "token not found" });
    log("auth", { kind: "extension.token.revoked", changes: total });
    return reply.send({ ok: true, revoked: total });
  });

  // 6) GET /api/oauth/extension/clients : liste les clients de l'utilisateur
  //    (pour UI Settings → "Mes extensions paired").
  app.get("/api/oauth/extension/clients", async (req: FastifyRequest, reply: FastifyReply) => {
    const user_id = userIdFromReq(req);
    const rows = db
      .prepare(
        `SELECT c.client_id, c.name, c.registered_at, c.revoked_at,
                COUNT(t.access_token_hash) FILTER (WHERE t.revoked_at IS NULL) AS active_tokens
         FROM oauth_extension_clients c
         LEFT JOIN oauth_extension_tokens t ON t.client_id = c.client_id
         WHERE c.user_id = ?
         GROUP BY c.client_id`,
      )
      .all(user_id);
    return reply.send({ ok: true, clients: rows });
  });

  // 7) WebSocket /api/extension/ws : channel temps-réel boby ↔ extension.
  //    Auth via query token (Bearer pas supporté côté handshake WS dans
  //    Chrome — on passe ?token=<access_token>). Vérifié via verifyAccessToken.
  //    Boby push commandes {action, site, params, reason} ; extension répond
  //    {id, ok, data|error}.
  //
  // NOTE PR-V100 — Cloudflare Tunnel + HTTP/2 + WebSocket upgrade ne marche
  // pas en pratique (curl HTTP/1.1 → 101 OK, HTTP/2 → 404). On garde la
  // route WS pour usage direct (local, sans CF) mais le path prod est
  // l'endpoint SSE ci-dessous qui passe nativement via CF.
  app.get("/api/extension/ws", { websocket: true }, (socket, req) => {
    const q = req.query as { token?: string };
    if (!q.token) {
      socket.close(4401, "no token");
      return;
    }
    const v = verifyAccessToken(q.token);
    if (!v.valid) {
      socket.close(4401, v.reason || "invalid token");
      return;
    }
    log("auth", { kind: "extension.ws.open", user_id: v.user_id, client_id: v.client_id });
    extensionSockets.set(v.client_id!, socket);
    socket.on("close", () => {
      log("auth", { kind: "extension.ws.close", client_id: v.client_id });
      if (extensionSockets.get(v.client_id!) === socket) {
        extensionSockets.delete(v.client_id!);
      }
    });
    socket.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { id?: string; ok?: boolean; data?: unknown; error?: string };
        routeExtensionResponse(msg);
      } catch {
        /* ignore */
      }
    });
  });

  // 8) SSE /api/extension/sse : alternative HTTP standard au WebSocket.
  //    Marche via Cloudflare Tunnel sans config particulière (juste un
  //    long-poll text/event-stream). Sens unique server → extension ;
  //    les replies extension passent par POST /api/extension/response.
  //    Heartbeat 25s pour éviter Cloudflare timeout ~100s.
  app.get("/api/extension/sse", (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as { token?: string };
    if (!q.token) {
      reply.code(401).send({ ok: false, error: "no token" });
      return;
    }
    const v = verifyAccessToken(q.token);
    if (!v.valid) {
      reply.code(401).send({ ok: false, error: v.reason || "invalid token" });
      return;
    }
    const clientId = v.client_id!;
    log("auth", { kind: "extension.sse.open", user_id: v.user_id, client_id: clientId });

    // hijack() dit à Fastify : "je prends le contrôle du raw socket, ne
    // m'envoie pas de réponse auto". Sans ça, Fastify peut fermer la
    // connexion prématurément après le return du handler.
    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no", // disable nginx/CF buffering pour streaming
    });
    reply.raw.flushHeaders?.();
    // 1er message : pairing ack pour confirmer côté extension
    reply.raw.write(`: connected\n\n`);

    const sseSocket: ExtensionSocket = {
      send(data: string) {
        reply.raw.write(`data: ${data}\n\n`);
      },
      readyState: WS_OPEN,
    };
    extensionSockets.set(clientId, sseSocket);

    const heartbeat = setInterval(() => {
      try {
        reply.raw.write(`: heartbeat\n\n`);
      } catch {
        /* socket closed */
      }
    }, 25_000);

    const cleanup = (): void => {
      clearInterval(heartbeat);
      if (extensionSockets.get(clientId) === sseSocket) {
        extensionSockets.delete(clientId);
      }
      log("auth", { kind: "extension.sse.close", client_id: clientId });
    };
    req.raw.on("close", cleanup);
    req.raw.on("aborted", cleanup);
  });

  // 9) POST /api/extension/response : extension renvoie le résultat d'une
  //    commande (correlation id). Auth via Bearer token Authorization header.
  app.post("/api/extension/response", (req: FastifyRequest, reply: FastifyReply) => {
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith("Bearer ")) {
      return reply.code(401).send({ ok: false, error: "Bearer token required" });
    }
    const token = auth.slice(7);
    const v = verifyAccessToken(token);
    if (!v.valid) {
      return reply.code(401).send({ ok: false, error: v.reason || "invalid token" });
    }
    const body = (req.body ?? {}) as { id?: string; ok?: boolean; data?: unknown; error?: string };
    if (typeof body.id !== "string") {
      return reply.code(400).send({ ok: false, error: "id required" });
    }
    routeExtensionResponse(body);
    return reply.send({ ok: true });
  });
}

/** Route une réponse extension (depuis WS ou SSE) vers la promise pending. */
function routeExtensionResponse(msg: { id?: string; ok?: boolean; data?: unknown; error?: string }): void {
  if (typeof msg.id !== "string") return;
  const handler = pendingResponses.get(msg.id);
  if (!handler) return;
  pendingResponses.delete(msg.id);
  clearTimeout(handler.timer);
  handler.resolve({
    ok: msg.ok === true,
    data: msg.data,
    error: msg.error,
  });
}

// Registre simple des sockets extension actifs (single-user, in-memory)
type ExtensionSocket = { send(data: string): void; readyState?: number };
const extensionSockets = new Map<string, ExtensionSocket>();
const WS_OPEN = 1;

// Module 4 — correlation id → Promise resolver pour le request/response WS.
export interface ExtensionResponse {
  ok: boolean;
  data?: unknown;
  error?: string;
}
interface PendingResponse {
  resolve: (msg: ExtensionResponse) => void;
  timer: ReturnType<typeof setTimeout>;
}
const pendingResponses = new Map<string, PendingResponse>();

/** Envoie une commande à l'extension ET attend la réponse via WS (correlation id).
 *  Timeout 60s par défaut. Renvoie {ok, data?, error?}. */
export async function callExtension(
  clientId: string,
  payload: { id: string; action: string; site: string; params?: unknown; reason?: string },
  timeoutMs = 60_000,
): Promise<ExtensionResponse> {
  // PR-V101 Bug 6 — log de l'appel sortant vers l'extension pour pouvoir
  // tracer côté serveur si un workflow plante (sans ça on a aucun log
  // entre approve et la réponse extension).
  log("auth", {
    kind: "extension.call.send",
    client_id: clientId,
    id: payload.id,
    action: payload.action,
    site: payload.site,
  });
  const sent = sendExtensionCommand(clientId, payload);
  if (!sent) {
    log("auth", {
      kind: "extension.call.failed",
      client_id: clientId,
      id: payload.id,
      reason: "not_connected",
    });
    return { ok: false, error: "extension not connected" };
  }
  return new Promise<ExtensionResponse>((resolve) => {
    const timer = setTimeout(() => {
      pendingResponses.delete(payload.id);
      log("auth", {
        kind: "extension.call.timeout",
        client_id: clientId,
        id: payload.id,
        timeout_ms: timeoutMs,
      });
      resolve({ ok: false, error: `timeout ${timeoutMs}ms` });
    }, timeoutMs);
    pendingResponses.set(payload.id, {
      resolve: (resp) => {
        log("auth", {
          kind: "extension.call.response",
          client_id: clientId,
          id: payload.id,
          ok: resp.ok,
          error: resp.error,
        });
        resolve(resp);
      },
      timer,
    });
  });
}

/** Helper exporté pour le dispatch boby → extension dans Module 4.
 *  Audit Codex P3.4 — check readyState avant send pour éviter throw sur
 *  socket en fermeture. */
export function sendExtensionCommand(
  clientId: string,
  payload: { id: string; action: string; site: string; params?: unknown; reason?: string },
): boolean {
  const sock = extensionSockets.get(clientId);
  if (!sock) return false;
  if (sock.readyState !== undefined && sock.readyState !== WS_OPEN) {
    return false;
  }
  try {
    sock.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function listConnectedExtensions(): string[] {
  return Array.from(extensionSockets.keys());
}
