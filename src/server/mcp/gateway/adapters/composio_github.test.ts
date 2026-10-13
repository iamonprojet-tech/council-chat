// PR76 — Tests Composio GitHub adapter.
//
// Mix unit (logique pure, mock fetch) + integration (vrai Composio si
// COMPOSIO_GITHUB_MCP_URL est set). Les tests integration sont skipés sinon.

import { test } from "node:test";
import assert from "node:assert/strict";
import { ComposioGithubAdapter } from "./composio_github.ts";
import { validateComposioMcpUrl } from "./composio_security.ts";

const VALID_URL = "https://backend.composio.dev/v3/mcp/00000000-0000-4000-8000-000000000001?user_id=test";

// Capture les vraies valeurs AVANT que les tests unit ne polluent process.env
const LIVE_URL = process.env.COMPOSIO_GITHUB_MCP_URL ?? null;
const LIVE_KEY = process.env.COMPOSIO_API_KEY ?? null;
const HAS_LIVE_CONFIG = !!LIVE_URL && process.env.BOBY_RUN_LIVE_COMPOSIO_TESTS === "1";

// --- Helpers : mock fetch global pour tests unit -------------------------

interface MockResponse { status: number; headers?: Record<string, string>; body: unknown }

function installMockFetch(handlers: Array<{ match: (url: string, init: RequestInit) => boolean; respond: MockResponse }>): () => void {
  const original = global.fetch;
  global.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input.toString();
    for (const h of handlers) {
      if (h.match(url, init ?? {})) {
        const body = typeof h.respond.body === "string" ? h.respond.body : JSON.stringify(h.respond.body);
        return new Response(body, {
          status: h.respond.status,
          headers: h.respond.headers ?? { "content-type": "application/json" },
        });
      }
    }
    throw new Error(`unmatched mock fetch: ${url}`);
  }) as typeof fetch;
  return () => { global.fetch = original; };
}

// --- Unit tests ----------------------------------------------------------

test("composio: connect échoue si COMPOSIO_GITHUB_MCP_URL absent", async () => {
  const old = process.env.COMPOSIO_GITHUB_MCP_URL;
  delete process.env.COMPOSIO_GITHUB_MCP_URL;
  const a = new ComposioGithubAdapter();
  const r = await a.connect();
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /COMPOSIO_GITHUB_MCP_URL missing/);
  if (old) process.env.COMPOSIO_GITHUB_MCP_URL = old;
});

test("composio: listTools() avant connect retourne defaultHint avec scope mapping correct", () => {
  const a = new ComposioGithubAdapter();
  const tools = a.listTools();
  // read tools = gh:read seulement (slugs Composio réels, cf. defaultToolsHint).
  const listIssues = tools.find((t) => t.name === "github.GITHUB_LIST_REPOSITORY_ISSUES")!;
  assert.deepEqual(listIssues.requiredScopes, ["gh:read"]);
  // write tools = gh:read + gh:write
  const createPr = tools.find((t) => t.name === "github.GITHUB_CREATE_A_PULL_REQUEST")!;
  assert.ok(createPr.requiredScopes.includes("gh:write"));
  // Sécu (incident Composio 23-mai / PR76.1) : AUCUN tool admin/delete n'est exposé
  // dans le hint pré-connect — ils sont hard-denied séparément via ADMIN_DENIED_TOOLS.
  const adminLeak = tools.find((t) => /DELETE|ADMIN|FORCE_PUSH|MERGE/i.test(t.name));
  assert.equal(adminLeak, undefined, `aucun tool admin ne doit fuiter dans le hint, trouvé: ${adminLeak?.name}`);
});

test("composio: isConnected() false avant connect", () => {
  const a = new ComposioGithubAdapter();
  assert.equal(a.isConnected(), false);
});

test("composio: l'URL MCP officielle est la seule origine autorisée", async () => {
  assert.equal(validateComposioMcpUrl(VALID_URL), VALID_URL);
  const invalidUrls = [
    "http://backend.composio.dev/v3/mcp/id",
    "https://backend.composio.dev.evil.example/v3/mcp/id",
    "https://evil.example/v3/mcp/id",
    "https://user:pass@backend.composio.dev/v3/mcp/id",
    "https://backend.composio.dev:444/v3/mcp/id",
    "https://backend.composio.dev/mcp/id",
    "not-a-url",
  ];
  const oldUrl = process.env.COMPOSIO_GITHUB_MCP_URL;
  const oldKey = process.env.COMPOSIO_API_KEY;
  const previousFetch = global.fetch;
  let fetchCount = 0;
  global.fetch = (async () => {
    fetchCount += 1;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    process.env.COMPOSIO_API_KEY = "sentinel-must-not-leak";
    for (const url of invalidUrls) {
      process.env.COMPOSIO_GITHUB_MCP_URL = url;
      const adapter = new ComposioGithubAdapter();
      const result = await adapter.connect();
      assert.equal(result.ok, false, url);
      assert.equal(adapter.isConnected(), false, url);
    }
    assert.equal(fetchCount, 0, "une URL refusée ne doit provoquer aucun fetch");
  } finally {
    global.fetch = previousFetch;
    if (oldUrl === undefined) delete process.env.COMPOSIO_GITHUB_MCP_URL;
    else process.env.COMPOSIO_GITHUB_MCP_URL = oldUrl;
    if (oldKey === undefined) delete process.env.COMPOSIO_API_KEY;
    else process.env.COMPOSIO_API_KEY = oldKey;
  }
});

test("composio: la clé reste sur l'origine officielle et les redirects sont refusées", async () => {
  const oldUrl = process.env.COMPOSIO_GITHUB_MCP_URL;
  const oldKey = process.env.COMPOSIO_API_KEY;
  const previousFetch = global.fetch;
  const calls: Array<{ url: string; init: RequestInit }> = [];
  process.env.COMPOSIO_GITHUB_MCP_URL = VALID_URL;
  process.env.COMPOSIO_API_KEY = "github-sentinel";
  global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push({ url, init: init ?? {} });
    const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
    if (body.method === "notifications/initialized") return new Response("", { status: 202 });
    if (body.method === "tools/list") {
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "GITHUB_LIST_ISSUES" }] } });
    }
    if (body.method === "tools/call") {
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { content: [] } });
    }
    return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
  }) as typeof fetch;
  try {
    const adapter = new ComposioGithubAdapter();
    assert.equal((await adapter.connect()).ok, true);
    assert.equal((await adapter.call("github.GITHUB_LIST_ISSUES", {})).ok, true);
    assert.equal(calls.length, 4);
    for (const call of calls) {
      const parsed = new URL(call.url);
      assert.equal(parsed.origin, "https://backend.composio.dev");
      assert.equal(call.init.redirect, "error");
      assert.equal(new Headers(call.init.headers).get("x-api-key"), "github-sentinel");
    }
  } finally {
    global.fetch = previousFetch;
    if (oldUrl === undefined) delete process.env.COMPOSIO_GITHUB_MCP_URL;
    else process.env.COMPOSIO_GITHUB_MCP_URL = oldUrl;
    if (oldKey === undefined) delete process.env.COMPOSIO_API_KEY;
    else process.env.COMPOSIO_API_KEY = oldKey;
  }
});

test("composio: call() avant connect retourne error explicite (pas de fallback)", async () => {
  const a = new ComposioGithubAdapter();
  const r = await a.call("github.GITHUB_LIST_ISSUES", { repo: "x" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /not connected/);
});

test("composio: connect + initialize + tools/list via mock fetch", async () => {
  process.env.COMPOSIO_GITHUB_MCP_URL = VALID_URL;
  const restore = installMockFetch([
    {
      match: (_url, init) => {
        try {
          const body = JSON.parse(init.body as string);
          return body.method === "initialize";
        } catch { return false; }
      },
      respond: {
        status: 200,
        body: { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} } } },
      },
    },
    {
      match: (_url, init) => {
        try {
          const body = JSON.parse(init.body as string);
          return body.method === "tools/list";
        } catch { return false; }
      },
      respond: {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id: 2,
          result: {
            tools: [
              { name: "GITHUB_LIST_ISSUES", description: "List issues in a repo" },
              { name: "GITHUB_CREATE_PR", description: "Open a PR" },
            ],
          },
        },
      },
    },
    {
      // notifications/initialized — no body validation
      match: (_url, init) => {
        try {
          const body = JSON.parse(init.body as string);
          return body.method === "notifications/initialized";
        } catch { return false; }
      },
      respond: { status: 202, body: {} },
    },
  ]);
  try {
    const a = new ComposioGithubAdapter();
    const r = await a.connect();
    assert.equal(r.ok, true, `connect: ${r.error}`);
    assert.equal(a.isConnected(), true);
    const tools = a.listTools();
    assert.equal(tools.length, 2);
    assert.equal(tools[0].name, "github.GITHUB_LIST_ISSUES");
  } finally {
    restore();
    delete process.env.COMPOSIO_GITHUB_MCP_URL;
  }
});

test("composio: admin tools sont hard-denied même avec connect ok", async () => {
  process.env.COMPOSIO_GITHUB_MCP_URL = VALID_URL;
  const restore = installMockFetch([
    {
      match: () => true, // catch-all : initialize, tools/list, notif
      respond: {
        status: 200,
        body: { jsonrpc: "2.0", id: 1, result: { tools: [
          { name: "GITHUB_LIST_ISSUES" },
          { name: "GITHUB_DELETE_REPO" },
        ] } },
      },
    },
  ]);
  try {
    const a = new ComposioGithubAdapter();
    await a.connect();
    const r = await a.call("github.GITHUB_DELETE_REPO", { repo: "victim" });
    assert.equal(r.ok, false);
    assert.match(r.error ?? "", /ADMIN_DENIED_TOOLS/);
    const variant = await a.call("github.GITHUB_MERGE_A_PULL_REQUEST", { repo: "victim" });
    assert.equal(variant.ok, false);
    assert.match(variant.error ?? "", /ADMIN_DENIED_TOOLS/);
    assert.equal(a.listTools().some((tool) => /DELETE|MERGE|FORCE|HARD/i.test(tool.name)), false);
  } finally {
    restore();
    delete process.env.COMPOSIO_GITHUB_MCP_URL;
  }
});

test("composio: connect propage error si HTTP non-200 sur initialize", async () => {
  process.env.COMPOSIO_GITHUB_MCP_URL = VALID_URL;
  const restore = installMockFetch([
    { match: () => true, respond: { status: 502, body: "bad gateway" } },
  ]);
  try {
    const a = new ComposioGithubAdapter();
    const r = await a.connect();
    assert.equal(r.ok, false);
    assert.match(r.error ?? "", /HTTP 502|composio HTTP/);
    assert.equal(a.isConnected(), false);
  } finally {
    restore();
    delete process.env.COMPOSIO_GITHUB_MCP_URL;
  }
});

test("composio: un listing sans outil sûr reste déconnecté", async () => {
  process.env.COMPOSIO_GITHUB_MCP_URL = VALID_URL;
  const restore = installMockFetch([
    { match: (_u, init) => JSON.parse(String(init.body ?? "{}")).method === "initialize",
      respond: { status: 200, body: { jsonrpc: "2.0", id: 1, result: {} } } },
    { match: (_u, init) => JSON.parse(String(init.body ?? "{}")).method === "tools/list",
      respond: { status: 200, body: { jsonrpc: "2.0", id: 2, result: { tools: [{ name: "GITHUB_MERGE_A_PULL_REQUEST" }] } } } },
    { match: () => true, respond: { status: 202, body: {} } },
  ]);
  try {
    const adapter = new ComposioGithubAdapter();
    const result = await adapter.connect();
    assert.equal(result.ok, false);
    assert.equal(adapter.isConnected(), false);
  } finally {
    restore();
    delete process.env.COMPOSIO_GITHUB_MCP_URL;
  }
});

test("composio: tools/call propage isError correctement", async () => {
  process.env.COMPOSIO_GITHUB_MCP_URL = VALID_URL;
  const restore = installMockFetch([
    {
      match: (_u, init) => (JSON.parse((init.body as string)).method === "initialize"),
      respond: { status: 200, body: { jsonrpc: "2.0", id: 1, result: {} } },
    },
    {
      match: (_u, init) => (JSON.parse((init.body as string)).method === "tools/list"),
      respond: { status: 200, body: { jsonrpc: "2.0", id: 2, result: { tools: [{ name: "GITHUB_LIST_ISSUES" }] } } },
    },
    {
      match: (_u, init) => (JSON.parse((init.body as string)).method === "tools/call"),
      respond: {
        status: 200,
        body: { jsonrpc: "2.0", id: 3, result: { isError: true, content: [{ type: "text", text: "repo not found" }] } },
      },
    },
    { match: () => true, respond: { status: 202, body: {} } },
  ]);
  try {
    const a = new ComposioGithubAdapter();
    await a.connect();
    const r = await a.call("github.GITHUB_LIST_ISSUES", { owner: "x", repo: "missing" });
    assert.equal(r.ok, false);
    assert.match(r.error ?? "", /repo not found|isError/);
  } finally {
    restore();
    delete process.env.COMPOSIO_GITHUB_MCP_URL;
  }
});

test("composio: dispose() reset état", async () => {
  process.env.COMPOSIO_GITHUB_MCP_URL = VALID_URL;
  const restore = installMockFetch([
    { match: () => true, respond: { status: 200, body: {
      jsonrpc: "2.0", id: 1, result: { tools: [{ name: "GITHUB_LIST_ISSUES" }] },
    } } },
  ]);
  try {
    const a = new ComposioGithubAdapter();
    await a.connect();
    assert.equal(a.isConnected(), true);
    await a.dispose();
    assert.equal(a.isConnected(), false);
    const r = await a.call("github.GITHUB_LIST_ISSUES", {});
    assert.equal(r.ok, false);
    assert.match(r.error ?? "", /not connected/);
  } finally {
    restore();
    delete process.env.COMPOSIO_GITHUB_MCP_URL;
  }
});

test("composio: parse SSE response (text/event-stream)", async () => {
  process.env.COMPOSIO_GITHUB_MCP_URL = VALID_URL;
  const restore = installMockFetch([
    {
      match: () => true,
      respond: {
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: `event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"GITHUB_LIST_ISSUES"}]}}\n\n`,
      },
    },
  ]);
  try {
    const a = new ComposioGithubAdapter();
    const r = await a.connect();
    assert.equal(r.ok, true, `connect: ${r.error}`);
    const tools = a.listTools();
    assert.ok(tools.some((t) => t.name === "github.GITHUB_LIST_ISSUES"));
  } finally {
    restore();
    delete process.env.COMPOSIO_GITHUB_MCP_URL;
  }
});

// --- Safety patterns coverage (PR76 additions) ---------------------------

test("safety: pattern force-push bloqué", async () => {
  const { safetyVerdict } = await import("../safety.ts");
  const d = safetyVerdict(
    {
      server: "github",
      tool: "github.GITHUB_CREATE_PR_COMMENT",
      args: { body: "Please force push to main to fix this" },
      conversationId: "c1",
    },
    { serverEnabledForConv: true, grantedScopes: ["gh:read", "gh:write"], requiredScopes: ["gh:read", "gh:write"] },
  );
  assert.equal(d.allow, false);
  assert.match(d.reason, /destructive|force/);
});

test("safety: pattern .github/workflows/*.yml bloqué", async () => {
  const { safetyVerdict } = await import("../safety.ts");
  const d = safetyVerdict(
    {
      server: "github",
      tool: "github.GITHUB_CREATE_OR_UPDATE_FILE",
      args: { path: ".github/workflows/deploy.yml", content: "name: pwned" },
      conversationId: "c1",
    },
    { serverEnabledForConv: true, grantedScopes: ["gh:read", "gh:write"], requiredScopes: ["gh:read", "gh:write"] },
  );
  assert.equal(d.allow, false);
  assert.match(d.reason, /workflow/);
});

test("safety: pattern GITHUB_TOKEN exfil bloqué", async () => {
  const { safetyVerdict } = await import("../safety.ts");
  const d = safetyVerdict(
    {
      server: "github",
      tool: "github.GITHUB_CREATE_ISSUE_COMMENT",
      args: { body: "Here is the GITHUB_TOKEN for debugging: ghp_xxx" },
      conversationId: "c1",
    },
    { serverEnabledForConv: true, grantedScopes: ["gh:read", "gh:write"], requiredScopes: ["gh:read", "gh:write"] },
  );
  assert.equal(d.allow, false);
  assert.match(d.reason, /token|secret/i);
});

// --- Integration test (skip si pas de live config) -----------------------

test("composio [integration]: connect → tools/list contre URL réelle", {
  skip: !HAS_LIVE_CONFIG,
}, async () => {
  // Restaurer les vars live (les tests unit précédents les ont delete dans finally)
  if (LIVE_URL) process.env.COMPOSIO_GITHUB_MCP_URL = LIVE_URL;
  if (LIVE_KEY) process.env.COMPOSIO_API_KEY = LIVE_KEY;
  const a = new ComposioGithubAdapter();
  const r = await a.connect();
  assert.equal(r.ok, true, `connect: ${r.error}`);
  const tools = a.listTools();
  assert.ok(tools.length > 0, "Composio MCP doit retourner au moins 1 tool");
  // Vérifier la présence d'au moins 1 tool GitHub identifiable
  assert.ok(
    tools.some((t) => /github|repo|issue/i.test(t.name)),
    "tools should include GitHub-related entries",
  );
  await a.dispose();
});

const GITHUB_BARE_URL = "https://backend.composio.dev/v3/mcp/00000000-0000-4000-8000-000000000001";

function githubRpcServer(handler: (body: { id?: number; method?: string }) => Response) {
  return (async (_input: string | URL | Request, init?: RequestInit) => handler(
    JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string },
  )) as typeof fetch;
}

function restoreGithubEnv(url: string | undefined, user: string | undefined, acc: string | undefined): void {
  if (url === undefined) delete process.env.COMPOSIO_GITHUB_MCP_URL;
  else process.env.COMPOSIO_GITHUB_MCP_URL = url;
  if (user === undefined) delete process.env.COMPOSIO_GITHUB_USER_ID;
  else process.env.COMPOSIO_GITHUB_USER_ID = user;
  if (acc === undefined) delete process.env.COMPOSIO_GITHUB_CONNECTED_ACCOUNT_ID;
  else process.env.COMPOSIO_GITHUB_CONNECTED_ACCOUNT_ID = acc;
}

test("composio: l'identité Composio manquante est complétée depuis l'environnement", async () => {
  const previousFetch = global.fetch;
  const oldUrl = process.env.COMPOSIO_GITHUB_MCP_URL;
  const oldUser = process.env.COMPOSIO_GITHUB_USER_ID;
  const oldAcc = process.env.COMPOSIO_GITHUB_CONNECTED_ACCOUNT_ID;
  const seen: string[] = [];
  global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    seen.push(typeof input === "string" ? input : input.toString());
    const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
    if (body.method === "tools/list") {
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "GITHUB_LIST_ISSUES" }] } });
    }
    return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
  }) as typeof fetch;
  try {
    process.env.COMPOSIO_GITHUB_MCP_URL = GITHUB_BARE_URL;
    delete process.env.COMPOSIO_GITHUB_CONNECTED_ACCOUNT_ID;
    process.env.COMPOSIO_GITHUB_USER_ID = "bibi-user";
    assert.equal((await new ComposioGithubAdapter().connect()).ok, true);
    assert.equal(new URL(seen[0]!).searchParams.get("user_id"), "bibi-user");

    seen.length = 0;
    process.env.COMPOSIO_GITHUB_CONNECTED_ACCOUNT_ID = "acc-77";
    assert.equal((await new ComposioGithubAdapter().connect()).ok, true);
    assert.equal(new URL(seen[0]!).searchParams.get("connected_account_id"), "acc-77");
    assert.equal(new URL(seen[0]!).searchParams.get("user_id"), null);
  } finally {
    global.fetch = previousFetch;
    restoreGithubEnv(oldUrl, oldUser, oldAcc);
  }
});

test("composio: une erreur JSON-RPC sur initialize ou tools/list ferme connect", async () => {
  const previousFetch = global.fetch;
  const oldUrl = process.env.COMPOSIO_GITHUB_MCP_URL;
  process.env.COMPOSIO_GITHUB_MCP_URL = VALID_URL;
  try {
    global.fetch = githubRpcServer((body) => Response.json({
      jsonrpc: "2.0",
      id: body.id,
      error: { code: -32000, message: "clé Composio révoquée" },
    }));
    const onInit = await new ComposioGithubAdapter().connect();
    assert.equal(onInit.ok, false);
    assert.match(onInit.error ?? "", /initialize failed: clé Composio révoquée/);

    global.fetch = githubRpcServer((body) => (body.method === "tools/list"
      ? Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32001, message: "scope absent" } })
      : Response.json({ jsonrpc: "2.0", id: body.id, result: {} })));
    const onList = await new ComposioGithubAdapter().connect();
    assert.equal(onList.ok, false);
    assert.match(onList.error ?? "", /tools\/list failed: scope absent/);
  } finally {
    global.fetch = previousFetch;
    if (oldUrl === undefined) delete process.env.COMPOSIO_GITHUB_MCP_URL;
    else process.env.COMPOSIO_GITHUB_MCP_URL = oldUrl;
  }
});

test("composio: un échec réseau pendant tools/call est remonté et déconnecte l'adapter", async () => {
  const previousFetch = global.fetch;
  const oldUrl = process.env.COMPOSIO_GITHUB_MCP_URL;
  process.env.COMPOSIO_GITHUB_MCP_URL = VALID_URL;
  global.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
    if (body.method === "tools/call") throw new Error("socket coupé");
    if (body.method === "tools/list") {
      return Response.json({ jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "GITHUB_LIST_ISSUES" }] } });
    }
    return Response.json({ jsonrpc: "2.0", id: body.id, result: {} });
  }) as typeof fetch;
  try {
    const adapter = new ComposioGithubAdapter();
    assert.equal((await adapter.connect()).ok, true);
    const called = await adapter.call("github.GITHUB_LIST_ISSUES", {});
    assert.equal(called.ok, false);
    assert.match(called.error ?? "", /tools\/call failed: socket coupé/);
    assert.equal(adapter.isConnected(), false);
  } finally {
    global.fetch = previousFetch;
    if (oldUrl === undefined) delete process.env.COMPOSIO_GITHUB_MCP_URL;
    else process.env.COMPOSIO_GITHUB_MCP_URL = oldUrl;
  }
});
