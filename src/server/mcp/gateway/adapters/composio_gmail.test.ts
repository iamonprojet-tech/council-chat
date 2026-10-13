// Session nuit 28-mai — Tests Composio Gmail adapter.
//
// Unit-only (pas de live test) : Composio Gmail nécessite OAuth via le panel
// Composio, pas testable en CI. Live testé manuellement après config.

import { test } from "node:test";
import assert from "node:assert/strict";
import { ComposioGmailAdapter } from "./composio_gmail.ts";
import { validateComposioMcpUrl } from "./composio_security.ts";

const VALID_URL = "https://backend.composio.dev/v3/mcp/00000000-0000-4000-8000-000000000002?user_id=test";

const ORIGINAL_URL = process.env.COMPOSIO_GMAIL_MCP_URL;
const ORIGINAL_API_KEY = process.env.COMPOSIO_API_KEY;

function restoreEnv(): void {
  if (ORIGINAL_URL) process.env.COMPOSIO_GMAIL_MCP_URL = ORIGINAL_URL;
  else delete process.env.COMPOSIO_GMAIL_MCP_URL;
  if (ORIGINAL_API_KEY) process.env.COMPOSIO_API_KEY = ORIGINAL_API_KEY;
  else delete process.env.COMPOSIO_API_KEY;
}

test("gmail: connect refuse si COMPOSIO_GMAIL_MCP_URL absent", async () => {
  delete process.env.COMPOSIO_GMAIL_MCP_URL;
  const a = new ComposioGmailAdapter();
  const r = await a.connect();
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /COMPOSIO_GMAIL_MCP_URL missing/);
  restoreEnv();
});

test("gmail: listTools() avant connect retourne defaultHint avec scope mapping correct", () => {
  const a = new ComposioGmailAdapter();
  const tools = a.listTools();
  // read tools = gmail:read seulement
  const fetchEmails = tools.find((t) => t.name === "gmail.GMAIL_FETCH_EMAILS")!;
  assert.ok(fetchEmails, "expected GMAIL_FETCH_EMAILS in default hint");
  assert.deepEqual(fetchEmails.requiredScopes, ["gmail:read"]);
  // write tools = gmail:read + gmail:write
  const sendEmail = tools.find((t) => t.name === "gmail.GMAIL_SEND_EMAIL")!;
  assert.ok(sendEmail);
  assert.ok(sendEmail.requiredScopes.includes("gmail:write"));
  assert.ok(sendEmail.requiredScopes.includes("gmail:read"));
  // Pas d'admin tools dans le hint par défaut (DELETE/TRASH listés mais hard-denied)
  for (const t of tools) {
    assert.ok(!t.name.toUpperCase().includes("DELETE"), `default hint should not list DELETE tools: ${t.name}`);
    assert.ok(!t.name.toUpperCase().includes("TRASH"), `default hint should not list TRASH tools: ${t.name}`);
  }
});

test("gmail: isConnected() false avant connect", () => {
  const a = new ComposioGmailAdapter();
  assert.equal(a.isConnected(), false);
});

test("gmail: refuse toute origine non officielle avant d'exposer la clé", async () => {
  assert.equal(validateComposioMcpUrl(VALID_URL), VALID_URL);
  const invalidUrls = [
    "http://backend.composio.dev/v3/mcp/id",
    "https://backend.composio.dev.evil.example/v3/mcp/id",
    "https://evil.example/v3/mcp/id",
    "https://user:pass@backend.composio.dev/v3/mcp/id",
    "https://backend.composio.dev:444/v3/mcp/id",
    "https://backend.composio.dev/not-mcp/id",
  ];
  const previousFetch = global.fetch;
  let fetchCount = 0;
  global.fetch = (async () => {
    fetchCount += 1;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    process.env.COMPOSIO_API_KEY = "sentinel-must-not-leak";
    for (const url of invalidUrls) {
      process.env.COMPOSIO_GMAIL_MCP_URL = url;
      const adapter = new ComposioGmailAdapter();
      const result = await adapter.connect();
      assert.equal(result.ok, false, url);
      assert.equal(adapter.isConnected(), false, url);
    }
    assert.equal(fetchCount, 0, "une URL refusée ne doit provoquer aucun fetch");
  } finally {
    global.fetch = previousFetch;
    restoreEnv();
  }
});

test("gmail: clé et appels restent sur Composio officiel sans redirection", async () => {
  const previousFetch = global.fetch;
  const calls: Array<{ url: string; init: RequestInit }> = [];
  process.env.COMPOSIO_GMAIL_MCP_URL = VALID_URL;
  process.env.COMPOSIO_API_KEY = "gmail-sentinel";
  global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push({ url, init: init ?? {} });
    const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
    if (body.method === "notifications/initialized") return new Response("", { status: 202 });
    if (body.method === "tools/list") {
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "GMAIL_FETCH_EMAILS" }] } });
    }
    if (body.method === "tools/call") {
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { content: [] } });
    }
    return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
  }) as typeof fetch;
  try {
    const adapter = new ComposioGmailAdapter();
    assert.equal((await adapter.connect()).ok, true);
    assert.equal((await adapter.call("gmail.GMAIL_FETCH_EMAILS", {})).ok, true);
    assert.equal(calls.length, 4);
    for (const call of calls) {
      assert.equal(new URL(call.url).origin, "https://backend.composio.dev");
      assert.equal(call.init.redirect, "error");
      assert.equal(new Headers(call.init.headers).get("x-api-key"), "gmail-sentinel");
    }
  } finally {
    global.fetch = previousFetch;
    restoreEnv();
  }
});

test("gmail: call() avant connect retourne error explicite (pas de fallback)", async () => {
  const a = new ComposioGmailAdapter();
  const r = await a.call("gmail.GMAIL_FETCH_EMAILS", { max_results: 5 });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /not connected/);
});

test("gmail: ADMIN_DENIED tools hard-refusés même si on tente de les appeler", async () => {
  process.env.COMPOSIO_GMAIL_MCP_URL = VALID_URL;
  // Simule un état "connected" via accès direct au champ privé. Le double cast
  // via `unknown` est nécessaire car TypeScript refuse les intersections avec
  // des champs privés (réduction à never).
  const a = new ComposioGmailAdapter();
  (a as unknown as { connected: boolean }).connected = true;
  const r = await a.call("gmail.GMAIL_DELETE_MESSAGE", { messageId: "x" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /ADMIN_DENIED_TOOLS/);
  const variant = await a.call("gmail.GMAIL_DELETE_AN_EMAIL", { messageId: "x" });
  assert.equal(variant.ok, false);
  assert.match(variant.error ?? "", /ADMIN_DENIED_TOOLS/);
  restoreEnv();
});

test("gmail: scope heuristique — DELETE/TRASH → admin, SEND/REPLY → write, default → read", () => {
  // Test indirect via le tool name dans defaultToolsHint() — vérifie les
  // patterns critiques. La fonction scopesForTool() est interne (pas exportée).
  const a = new ComposioGmailAdapter();
  const tools = a.listTools();
  // Vérification : SEND_EMAIL doit être write
  const send = tools.find((t) => t.name === "gmail.GMAIL_SEND_EMAIL")!;
  assert.deepEqual(send.requiredScopes.sort(), ["gmail:read", "gmail:write"]);
  // REPLY_TO_THREAD doit être write
  const reply = tools.find((t) => t.name === "gmail.GMAIL_REPLY_TO_THREAD")!;
  assert.deepEqual(reply.requiredScopes.sort(), ["gmail:read", "gmail:write"]);
});

test("gmail: id du server est 'gmail' (verrou anti-renommage)", () => {
  const a = new ComposioGmailAdapter();
  assert.equal(a.id, "gmail");
});

test("gmail: GMAIL_SEARCH_EMAILS exposé comme alias quand le listing live ne le contient pas", () => {
  // Composio ne publie pas GMAIL_SEARCH_EMAILS via tools/list ; on simule un
  // cache live qui ne contient QUE FETCH_EMAILS. listTools() doit ré-injecter
  // l'alias SEARCH_EMAILS (sinon le gateway répond "unknown tool").
  const a = new ComposioGmailAdapter();
  (a as unknown as { connected: boolean }).connected = true;
  (a as unknown as { toolsCache: Array<{ name: string; description: string; requiredScopes: string[] }> }).toolsCache = [
    { name: "gmail.GMAIL_FETCH_EMAILS", description: "fetch", requiredScopes: ["gmail:read"] },
  ];
  const tools = a.listTools();
  const search = tools.find((t) => t.name === "gmail.GMAIL_SEARCH_EMAILS");
  assert.ok(search, "alias GMAIL_SEARCH_EMAILS doit être présent");
  assert.deepEqual(search!.requiredScopes, ["gmail:read"]);
});

test("gmail: alias SEARCH non dupliqué si déjà présent dans le listing live", () => {
  const a = new ComposioGmailAdapter();
  (a as unknown as { connected: boolean }).connected = true;
  (a as unknown as { toolsCache: Array<{ name: string; description: string; requiredScopes: string[] }> }).toolsCache = [
    { name: "gmail.GMAIL_FETCH_EMAILS", description: "fetch", requiredScopes: ["gmail:read"] },
    { name: "gmail.GMAIL_SEARCH_EMAILS", description: "search", requiredScopes: ["gmail:read"] },
  ];
  const count = a.listTools().filter((t) => t.name === "gmail.GMAIL_SEARCH_EMAILS").length;
  assert.equal(count, 1, "pas de doublon d'alias");
});

test("gmail: alias non ajouté si la cible FETCH_EMAILS absente du listing", () => {
  const a = new ComposioGmailAdapter();
  (a as unknown as { connected: boolean }).connected = true;
  (a as unknown as { toolsCache: Array<{ name: string; description: string; requiredScopes: string[] }> }).toolsCache = [
    { name: "gmail.GMAIL_GET_PROFILE", description: "profile", requiredScopes: ["gmail:read"] },
  ];
  const search = a.listTools().find((t) => t.name === "gmail.GMAIL_SEARCH_EMAILS");
  assert.equal(search, undefined, "pas d'alias sans cible");
});

test("gmail: un listing admin-only ne rend jamais l'adapter callable", async () => {
  const previousFetch = global.fetch;
  process.env.COMPOSIO_GMAIL_MCP_URL = VALID_URL;
  global.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
    if (body.method === "notifications/initialized") return new Response("", { status: 202 });
    if (body.method === "tools/list") {
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "GMAIL_DELETE_AN_EMAIL" }] } });
    }
    return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
  }) as typeof fetch;
  try {
    const adapter = new ComposioGmailAdapter();
    const result = await adapter.connect();
    assert.equal(result.ok, false);
    assert.equal(adapter.isConnected(), false);
  } finally {
    global.fetch = previousFetch;
    restoreEnv();
  }
});

const BARE_URL = "https://backend.composio.dev/v3/mcp/00000000-0000-4000-8000-000000000002";

function rpcServer(handler: (body: { id?: number; method?: string }) => Response) {
  return (async (_input: string | URL | Request, init?: RequestInit) => handler(
    JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string },
  )) as typeof fetch;
}

test("gmail: l'identité Composio manquante est complétée depuis l'environnement", async () => {
  const previousFetch = global.fetch;
  const oldUser = process.env.COMPOSIO_GMAIL_USER_ID;
  const oldAcc = process.env.COMPOSIO_GMAIL_CONNECTED_ACCOUNT_ID;
  const seen: string[] = [];
  global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    seen.push(typeof input === "string" ? input : input.toString());
    const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
    if (body.method === "tools/list") {
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "GMAIL_FETCH_EMAILS" }] } });
    }
    return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
  }) as typeof fetch;
  try {
    process.env.COMPOSIO_GMAIL_MCP_URL = BARE_URL;
    delete process.env.COMPOSIO_GMAIL_CONNECTED_ACCOUNT_ID;
    process.env.COMPOSIO_GMAIL_USER_ID = "bibi-user";
    assert.equal((await new ComposioGmailAdapter().connect()).ok, true);
    assert.equal(new URL(seen[0]!).searchParams.get("user_id"), "bibi-user");

    // Le compte connecté prime sur le user_id quand les deux sont fournis.
    seen.length = 0;
    process.env.COMPOSIO_GMAIL_CONNECTED_ACCOUNT_ID = "acc-42";
    assert.equal((await new ComposioGmailAdapter().connect()).ok, true);
    assert.equal(new URL(seen[0]!).searchParams.get("connected_account_id"), "acc-42");
    assert.equal(new URL(seen[0]!).searchParams.get("user_id"), null);
  } finally {
    global.fetch = previousFetch;
    if (oldUser === undefined) delete process.env.COMPOSIO_GMAIL_USER_ID;
    else process.env.COMPOSIO_GMAIL_USER_ID = oldUser;
    if (oldAcc === undefined) delete process.env.COMPOSIO_GMAIL_CONNECTED_ACCOUNT_ID;
    else process.env.COMPOSIO_GMAIL_CONNECTED_ACCOUNT_ID = oldAcc;
    restoreEnv();
  }
});

test("gmail: un HTTP non-2xx de Composio ferme connect sans exposer de tools", async () => {
  const previousFetch = global.fetch;
  process.env.COMPOSIO_GMAIL_MCP_URL = VALID_URL;
  global.fetch = rpcServer(() => new Response("indisponible", { status: 502 }));
  try {
    const adapter = new ComposioGmailAdapter();
    const result = await adapter.connect();
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /connect exception: composio HTTP 502/);
    assert.equal(adapter.isConnected(), false);
  } finally {
    global.fetch = previousFetch;
    restoreEnv();
  }
});

test("gmail: une erreur JSON-RPC sur initialize ou tools/list ferme connect", async () => {
  const previousFetch = global.fetch;
  process.env.COMPOSIO_GMAIL_MCP_URL = VALID_URL;
  try {
    global.fetch = rpcServer((body) => Response.json({
      jsonrpc: "2.0",
      id: body.id,
      error: { code: -32000, message: "clé Composio révoquée" },
    }));
    const onInit = await new ComposioGmailAdapter().connect();
    assert.equal(onInit.ok, false);
    assert.match(onInit.error ?? "", /initialize failed: clé Composio révoquée/);

    global.fetch = rpcServer((body) => (body.method === "tools/list"
      ? Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32001, message: "scope absent" } })
      : Response.json({ jsonrpc: "2.0", id: body.id, result: {} })));
    const onList = await new ComposioGmailAdapter().connect();
    assert.equal(onList.ok, false);
    assert.match(onList.error ?? "", /tools\/list failed: scope absent/);
  } finally {
    global.fetch = previousFetch;
    restoreEnv();
  }
});

test("gmail: un échec réseau pendant tools/call est remonté et déconnecte l'adapter", async () => {
  const previousFetch = global.fetch;
  process.env.COMPOSIO_GMAIL_MCP_URL = VALID_URL;
  let connected = false;
  global.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
    if (body.method === "tools/call") throw new Error("socket coupé");
    if (body.method === "tools/list") {
      connected = true;
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "GMAIL_FETCH_EMAILS" }] } });
    }
    return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
  }) as typeof fetch;
  try {
    const adapter = new ComposioGmailAdapter();
    assert.equal((await adapter.connect()).ok, true);
    assert.equal(connected, true);
    const called = await adapter.call("gmail.GMAIL_FETCH_EMAILS", {});
    assert.equal(called.ok, false);
    assert.match(called.error ?? "", /tools\/call failed: socket coupé/);
    assert.equal(adapter.isConnected(), false);
  } finally {
    global.fetch = previousFetch;
    restoreEnv();
  }
});
