import "../../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import Fastify from "fastify";

import { _resetRegistryCacheForTest, parseRegistryEntries, searchRegistry } from "./registry_search.ts";
import { registerMcpMarketplaceRoutes } from "./routes.ts";

beforeEach(() => _resetRegistryCacheForTest());

const entry = (server: object) => ({ server, _meta: {} });
const GOOD = { name: "io.exemple/docs", title: "Docs", description: "Cherche dans les docs", websiteUrl: "https://exemple.io", remotes: [{ type: "streamable-http", url: "https://exemple.io/mcp" }] };

test("garde les services https joignables, écarte local, gabarits, http et formes douteuses", () => {
  const hits = parseRegistryEntries({
    servers: [
      entry(GOOD),
      entry({ name: "local/seulement", packages: [{ registryType: "npm" }] }),
      entry({ name: "a/stdio", remotes: [{ type: "stdio", url: "https://x.io/mcp" }] }),
      entry({ name: "a/gabarit", remotes: [{ type: "streamable-http", url: "https://{tenant}.x.io/mcp" }] }),
      entry({ name: "a/clair", remotes: [{ type: "streamable-http", url: "http://x.io/mcp" }] }),
      entry({ name: "a/identifiants", remotes: [{ type: "streamable-http", url: "https://u:p@x.io/mcp" }] }),
      entry({ name: "a/cle", remotes: [{ type: "streamable-http", url: "https://k.io/mcp", headers: [{ name: "Authorization", isSecret: true }] }] }),
      null, 42, { server: null }, entry({ remotes: "non" }), entry({ name: 5, remotes: [] }),
    ],
  });
  assert.deepEqual(hits.map((h) => h.name), ["io.exemple/docs", "a/cle"]);
  assert.equal(hits[0]!.needs_key, false);
  assert.equal(hits[1]!.needs_key, true);
  assert.equal(parseRegistryEntries("n'importe quoi").length, 0);
  assert.equal(parseRegistryEntries({ servers: "x" }).length, 0);
});

test("texte hostile : bornes de longueur, contrôles retirés, aucune exécution (donnée seulement)", () => {
  const [h] = parseRegistryEntries({ servers: [entry({
    ...GOOD, name: "n".repeat(500), title: "<script>alert(1)</script>\u0000\u001b[31m", description: "d".repeat(5000),
    websiteUrl: "javascript:alert(1)",
  })] });
  assert.equal(h!.name.length, 80);
  assert.equal(h!.description.length, 300);
  assert.ok(!/[\u0000-\u001f]/.test(h!.title));
  assert.equal(h!.title, "<script>alert(1)</script> [31m", "texte gardé tel quel : l'écran l'échappe");
  assert.equal(h!.website_url, null);
});

test("recherche : version=latest envoyée, cache, annuaire injoignable ou illisible", async () => {
  const calls: string[] = [];
  const ok = (async (u: string | URL | Request) => {
    calls.push(String(u));
    return new Response(JSON.stringify({ servers: [entry(GOOD)], metadata: { nextCursor: "suite:1", count: 1 } }), { status: 200 });
  }) as typeof fetch;
  const d = { fetchImpl: ok };
  const r = await searchRegistry("docs", undefined, d);
  assert.ok(r.ok && r.hits.length === 1 && r.next_cursor === "suite:1");
  const q = new URL(calls[0]!).searchParams;
  assert.equal(q.get("version"), "latest");
  assert.equal(q.get("search"), "docs");
  assert.equal(new URL(calls[0]!).origin, "https://registry.modelcontextprotocol.io");
  await searchRegistry("docs", undefined, d);
  assert.equal(calls.length, 1, "deuxième appel servi par le cache");

  for (const bad of [
    async () => { throw new Error("réseau coupé"); },
    async () => new Response("oups", { status: 503 }),
    async () => new Response("pas du json", { status: 200 }),
    async () => new Response(JSON.stringify([1, 2]), { status: 200 }),
    async () => new Response("x".repeat(2 * 1024 * 1024), { status: 200 }),
    async () => new Response(null, { status: 302, headers: { location: "https://evil.example" } }),
  ]) {
    _resetRegistryCacheForTest();
    assert.deepEqual(await searchRegistry("panne", undefined, { fetchImpl: bad as unknown as typeof fetch }), { ok: false, offline: true });
  }
  // Un annuaire placé sur une adresse privée n'est jamais contacté (garde d'adresse).
  _resetRegistryCacheForTest();
  assert.deepEqual(await searchRegistry("x", undefined, { base: "https://10.0.0.5", fetchImpl: ok }), { ok: false, offline: true });
});

test("route : recherche bornée, annuaire hors ligne = message exploitable, reste de l'API intact", async () => {
  const app = Fastify({ logger: false });
  registerMcpMarketplaceRoutes(app, { fetchImpl: (async () => { throw new Error("hors ligne"); }) as typeof fetch });
  await app.ready();
  assert.equal((await app.inject({ url: "/api/mcp/marketplace/registry?q=a" })).statusCode, 400);
  assert.equal((await app.inject({ url: `/api/mcp/marketplace/registry?q=${"a".repeat(81)}` })).statusCode, 400);
  const r = await app.inject({ url: "/api/mcp/marketplace/registry?q=docs" });
  assert.deepEqual(r.json(), { ok: false, offline: true });
  assert.equal((await app.inject({ url: "/api/mcp/marketplace" })).statusCode, 200);
  await app.close();
});
