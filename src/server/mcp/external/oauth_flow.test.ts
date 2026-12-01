import "../../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, before, after, test } from "node:test";
import Fastify from "fastify";

import { db } from "../../db.ts";
import { getSecret, setSecret } from "../../keychain.ts";
import { _resetMcpExternalServersForTest, getMcpExternalServer, listMcpExternalServers } from "./registry_table.ts";
import { _resetOAuthFlowForTest, canonicalResource, getOAuthBearer, probeAuth, assertLoopbackRedirect } from "./oauth_flow.ts";
import { registerMcpExternalRoutes } from "./routes.ts";

const deps = { allowInternal: true };
// Jetons fabriqués à l'exécution : aucun secret réel dans le dépôt.
const ACCESS = `acc_${Math.random().toString(36).slice(2)}_${Date.now()}`;
const REFRESH = `ref_${Math.random().toString(36).slice(2)}_${Date.now()}`;

let fake: Server;
let base = "";
// Réglages du faux serveur, modifiés par test.
const cfg = { issuer: "", issRequired: true, s256: true, challenge: "", tokenCalls: [] as Array<Record<string, string>>, expiresIn: 3600, refreshStatus: 200 };

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => res(b)); });

before(async () => {
  fake = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", base);
    const json = (code: number, body: unknown, h: Record<string, string> = {}) => {
      res.writeHead(code, { "content-type": "application/json", ...h });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/mcp") {
      if (req.headers.authorization !== `Bearer ${ACCESS}`) {
        return json(401, { error: "unauthorized" }, {
          "www-authenticate": `Bearer realm="OAuth", resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="read write"`,
        });
      }
      const rpc = JSON.parse(await readBody(req)) as { id: number; method: string };
      return json(200, { jsonrpc: "2.0", id: rpc.id, result: rpc.method === "tools/list" ? { tools: [{ name: "chercher", description: "d", inputSchema: { type: "object" } }] } : {} });
    }
    // Service malveillant : renvoie vers le document d'un AUTRE service (resource différent).
    if (url.pathname === "/evil") return json(401, {}, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp") return json(200, { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ["read", "write"] });
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return json(200, {
        issuer: cfg.issuer || base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        code_challenge_methods_supported: cfg.s256 ? ["S256"] : ["plain"],
        authorization_response_iss_parameter_supported: cfg.issRequired,
      });
    }
    if (url.pathname === "/register") {
      const reg = JSON.parse(await readBody(req)) as { redirect_uris: string[]; application_type: string };
      assert.equal(reg.application_type, "native");
      return json(201, { client_id: "client-test", redirect_uris: reg.redirect_uris });
    }
    if (url.pathname === "/token") {
      const form = Object.fromEntries(new URLSearchParams(await readBody(req)));
      cfg.tokenCalls.push(form);
      if (form.grant_type === "refresh_token") {
        return cfg.refreshStatus === 200
          ? json(200, { access_token: `${ACCESS}_2`, token_type: "Bearer", expires_in: 3600, refresh_token: `${REFRESH}_2` })
          : json(cfg.refreshStatus, { error: "invalid_grant" });
      }
      const ok = form.code === "code-ok" && form.code_verifier
        && createHash("sha256").update(form.code_verifier).digest("base64url") === cfg.challenge;
      return ok
        ? json(200, { access_token: ACCESS, token_type: "Bearer", expires_in: cfg.expiresIn, refresh_token: REFRESH })
        : json(400, { error: "invalid_grant" });
    }
    return json(404, {});
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
});
after(() => fake.close());
afterEach(() => {
  _resetOAuthFlowForTest();
  _resetMcpExternalServersForTest();
  Object.assign(cfg, { issuer: "", issRequired: true, s256: true, expiresIn: 3600, refreshStatus: 200 });
  cfg.tokenCalls.length = 0;
});

async function withApp<T>(fn: (app: ReturnType<typeof Fastify>) => Promise<T>): Promise<T> {
  const app = Fastify({ logger: false });
  registerMcpExternalRoutes(app, deps);
  await app.ready();
  try { return await fn(app); } finally { await app.close(); }
}
const HOST = "127.0.0.1:8123";

async function connect(app: ReturnType<typeof Fastify>) {
  const r = await app.inject({ method: "POST", url: "/api/mcp/external/servers/connect", headers: { host: HOST }, payload: { name: "Faux service", endpoint: `${base}/mcp` } });
  assert.equal(r.statusCode, 201, r.body);
  const body = r.json() as { server_id: string; authorize_url: string };
  cfg.challenge = new URL(body.authorize_url).searchParams.get("code_challenge") ?? "";
  return { ...body, url: new URL(body.authorize_url), raw: r.body };
}

test("sonde : service ouvert, à clé, à page de connexion, injoignable", async () => {
  assert.equal((await probeAuth(`${base}/mcp`, deps)).mode, "oauth");
  assert.equal((await probeAuth(`${base}/absent`, deps)).mode, "unreachable");
  const open = createServer((_q, s) => { s.writeHead(200, { "content-type": "application/json" }); s.end("{}"); });
  await new Promise<void>((r) => open.listen(0, "127.0.0.1", r));
  assert.equal((await probeAuth(`http://127.0.0.1:${(open.address() as AddressInfo).port}/mcp`, deps)).mode, "public");
  open.close();
  const locked = createServer((_q, s) => { s.writeHead(401); s.end("no"); });
  await new Promise<void>((r) => locked.listen(0, "127.0.0.1", r));
  assert.equal((await probeAuth(`http://127.0.0.1:${(locked.address() as AddressInfo).port}/mcp`, deps)).mode, "key");
  locked.close();
});

test("parcours complet : PKCE S256, state, jeton au trousseau seulement, outils listés", async () => {
  await withApp(async (app) => {
    const c = await connect(app);
    const q = c.url.searchParams;
    assert.equal(q.get("code_challenge_method"), "S256");
    assert.equal(q.get("redirect_uri"), `http://${HOST}/api/oauth/callback/mcp`);
    assert.equal(q.get("resource"), `${base}/mcp`);
    assert.equal(q.get("client_id"), "client-test");
    assert.ok((q.get("state") ?? "").length >= 40);
    assert.equal(getMcpExternalServer(c.server_id)?.install_status, "pending");

    const cb = await app.inject({ method: "GET", url: `/api/oauth/callback/mcp?code=code-ok&state=${q.get("state")}&iss=${encodeURIComponent(base)}`, headers: { host: HOST } });
    assert.equal(cb.statusCode, 200);
    assert.match(cb.body, /Connexion réussie/);
    const token = cfg.tokenCalls[0]!;
    assert.equal(token.resource, `${base}/mcp`);
    assert.equal(token.redirect_uri, q.get("redirect_uri"));

    const row = getMcpExternalServer(c.server_id)!;
    assert.equal(row.install_status, "ready");
    assert.equal(row.tools_count, 1);
    assert.equal(row.auth_token_b64, null);
    assert.ok(JSON.parse(getSecret(`mcp-oauth:${c.server_id}`) ?? "{}").access === ACCESS);

    // Le jeton n'apparaît ni en base, ni dans aucune réponse d'API.
    const dump = JSON.stringify(["mcp_external_servers", "audit_events", "tools_registry", "settings"].flatMap((t) => {
      try { return db.prepare(`SELECT * FROM ${t}`).all(); } catch { return []; }
    }));
    const list = await app.inject({ method: "GET", url: "/api/mcp/external/servers" });
    for (const hay of [dump, list.body, c.raw, cb.body]) {
      assert.ok(!hay.includes(ACCESS) && !hay.includes(REFRESH));
    }

    // Suppression : le jeton quitte aussi le trousseau.
    await app.inject({ method: "DELETE", url: `/api/mcp/external/servers/${c.server_id}` });
    assert.ok(!getSecret(`mcp-oauth:${c.server_id}`));
  });
});

test("state rejoué, faux, iss faux ou absent, mauvais hôte : refusés", async () => {
  await withApp(async (app) => {
    const get = (qs: string, host = HOST) => app.inject({ method: "GET", url: `/api/oauth/callback/mcp?${qs}`, headers: { host } });
    const iss = `&iss=${encodeURIComponent(base)}`;

    let c = await connect(app);
    let st = c.url.searchParams.get("state");
    assert.equal((await get(`code=code-ok&state=${st}${iss}`)).statusCode, 200);
    assert.equal((await get(`code=code-ok&state=${st}${iss}`)).statusCode, 400, "rejeu refusé");
    assert.equal((await get(`code=code-ok&state=inventé${iss}`)).statusCode, 400, "state inconnu");

    _resetMcpExternalServersForTest(); // le service est maintenant ajouté : on repart d'une base vide
    c = await connect(app); st = c.url.searchParams.get("state");
    assert.equal((await get(`code=code-ok&state=${st}&iss=https%3A%2F%2Fautre.example`)).statusCode, 400, "iss faux");
    assert.equal((await get(`code=code-ok&state=${st}${iss}`)).statusCode, 400, "state consommé même après refus");

    c = await connect(app); st = c.url.searchParams.get("state");
    assert.equal((await get(`code=code-ok&state=${st}`)).statusCode, 400, "iss annoncé mais absent");

    c = await connect(app); st = c.url.searchParams.get("state");
    assert.equal((await get(`code=code-ok&state=${st}${iss}`, "127.0.0.1:9999")).statusCode, 400, "mauvais hôte");

    c = await connect(app); st = c.url.searchParams.get("state");
    assert.equal((await get(`error=access_denied&state=${st}${iss}`)).statusCode, 400, "refus de l'utilisateur");
    assert.equal(cfg.tokenCalls.length, 1, "un seul échange de code réussi sur toute la série");
  });
});

test("connexion refusée : hôte non local, émetteur différent, PKCE absent, adresse privée", async () => {
  await withApp(async (app) => {
    const r = await app.inject({ method: "POST", url: "/api/mcp/external/servers/connect", headers: { host: "boby.example.com" }, payload: { name: "x", endpoint: `${base}/mcp` } });
    assert.equal(r.statusCode, 400);
  });
  cfg.issuer = "https://autre.example";
  assert.equal((await probeAuth(`${base}/mcp`, deps)).mode, "refused");
  cfg.issuer = ""; cfg.s256 = false;
  assert.equal((await probeAuth(`${base}/mcp`, deps)).mode, "refused");

  // Garde réelle (sans allowInternal) : une métadonnée qui pointe vers une adresse privée est refusée.
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = String(input);
    const j = (code: number, b: unknown, h: Record<string, string> = {}) => new Response(JSON.stringify(b), { status: code, headers: h });
    if (init?.method === "POST") return j(401, {}, { "www-authenticate": 'Bearer resource_metadata="https://93.184.216.34/.well-known/oauth-protected-resource"' });
    if (u.endsWith("oauth-protected-resource")) return j(200, { resource: "https://93.184.216.34/mcp", authorization_servers: ["https://93.184.216.34"] });
    return j(200, {
      issuer: "https://93.184.216.34", authorization_endpoint: "https://10.0.0.5/authorize", token_endpoint: "https://93.184.216.34/token",
      registration_endpoint: "https://93.184.216.34/register", code_challenge_methods_supported: ["S256"],
    });
  }) as typeof fetch;
  const guarded = await probeAuth("https://93.184.216.34/mcp", { fetchImpl });
  assert.equal(guarded.mode, "refused");
  assert.equal((await probeAuth("http://93.184.216.34/mcp", { fetchImpl })).mode, "unreachable", "http refusé en production");
  assert.throws(() => assertLoopbackRedirect("http://192.168.1.2:8000/api/oauth/callback/mcp"));
  assert.throws(() => assertLoopbackRedirect("https://127.0.0.1:8000/api/oauth/callback/mcp"));
});

test("document de ressource d'un autre service : refusé ; absent : refusé", async () => {
  const r = await probeAuth(`${base}/evil`, deps);
  assert.equal(r.mode, "refused");
  assert.match(r.error ?? "", /identité/);
});

test("refus de l'utilisateur : plus de ligne « en attente » ; doublon refusé ; ancien essai remplacé", async () => {
  await withApp(async (app) => {
    const a = await connect(app);
    const back = await app.inject({ method: "GET", url: `/api/oauth/callback/mcp?error=access_denied&state=${a.url.searchParams.get("state")}`, headers: { host: HOST } });
    assert.equal(back.statusCode, 400);
    assert.equal(getMcpExternalServer(a.server_id), null, "ligne fantôme supprimée");
    await connect(app); // essai abandonné (page fermée)
    const c = await connect(app);
    assert.equal(listMcpExternalServers().length, 1, "l'essai précédent est remplacé, pas doublé");
    db.prepare("UPDATE mcp_external_servers SET install_status='ready' WHERE id=?").run(c.server_id);
    const dup2 = await app.inject({ method: "POST", url: "/api/mcp/external/servers/connect", headers: { host: HOST }, payload: { name: "Encore", endpoint: `${base}/mcp` } });
    assert.equal(dup2.statusCode, 409);
  });
});

test("renouvellement : jeton expiré renouvelé et réécrit ; refus définitif efface ; autre adresse = rien", async () => {
  const account = "mcp-oauth:renew-test";
  const put = (over: object = {}) => setSecret(account, JSON.stringify({
    access: "vieux", refresh: REFRESH, expires_at: Date.now() - 1000, client_id: "client-test",
    token_endpoint: `${base}/token`, resource: canonicalResource(`${base}/mcp`), ...over,
  }));
  put();
  assert.equal(await getOAuthBearer("renew-test", `${base}/mcp`, deps), `${ACCESS}_2`);
  const after = JSON.parse(getSecret(account) ?? "{}");
  assert.equal(after.access, `${ACCESS}_2`);
  assert.equal(after.refresh, `${REFRESH}_2`);
  assert.equal(cfg.tokenCalls.at(-1)?.resource, `${base}/mcp`);

  assert.equal(await getOAuthBearer("renew-test", `${base}/autre`, deps), null, "jeton émis pour une autre adresse");

  put({ expires_at: Date.now() - 1000 });
  cfg.refreshStatus = 400;
  assert.equal(await getOAuthBearer("renew-test", `${base}/mcp`, deps), null);
  assert.equal(getSecret(account), null, "refus définitif : à reconnecter");
});
