// Contrat admin MCP externe : uniquement /api/mcp/external/servers.
// GET /api/mcp/servers reste le runtime built-in (mcpServers).

import assert from "node:assert/strict";
import { test } from "node:test";

interface Captured {
  method: string;
  url: string;
}

async function captureRequests(
  run: (api: typeof import("./api.ts").api) => Promise<unknown>,
): Promise<Captured[]> {
  const calls: Captured[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ method: (init?.method ?? "GET").toUpperCase(), url: String(url) });
    return new Response(JSON.stringify({ ok: true, servers: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof globalThis.fetch;
  try {
    const { api } = await import("./api.ts");
    await run(api);
  } finally {
    globalThis.fetch = realFetch;
  }
  return calls;
}

test("admin liste les serveurs externes via l'alias, pas GET /api/mcp/servers", async () => {
  const calls = await captureRequests((api) => api.listMcpServers());
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].url, "/api/mcp/external/servers");
});

test("runtime built-in continue d'appeler GET /api/mcp/servers", async () => {
  const calls = await captureRequests((api) => api.mcpServers());
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/mcp/servers");
});

test("mutations admin passent par /api/mcp/external/servers", async () => {
  const calls = await captureRequests(async (api) => {
    await api.addMcpServer({ name: "lab", transport: "http", endpoint: "https://example.invalid/mcp" });
    await api.testMcpServer("lab-id");
    await api.refreshMcpTools("lab-id");
    await api.deleteMcpServer("lab-id");
  });
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url}`),
    [
      "POST /api/mcp/external/servers",
      "POST /api/mcp/external/servers/lab-id/test",
      "POST /api/mcp/external/servers/lab-id/refresh-tools",
      "DELETE /api/mcp/external/servers/lab-id",
    ],
  );
  assert.equal(calls.some((c) => c.url === "/api/mcp/servers" || c.url.startsWith("/api/mcp/servers/")), false);
});
