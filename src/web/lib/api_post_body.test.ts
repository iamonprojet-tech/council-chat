// Audit UI 2026-08-10, P0 #5 — cause du « Test échoué » en 400.
//
// `jpost` posait systématiquement `content-type: application/json`, y compris
// quand il n'y avait AUCUN corps. Fastify rejette alors la requête en 400
// (FST_ERR_CTP_EMPTY_JSON_BODY) avant d'atteindre le handler. Tous les POST
// sans payload étaient touchés : /api/mcp/servers/:id/test, /refresh,
// /api/connectors/:id/health, /api/auth/logout, resume projet…

import { strict as assert } from "node:assert";
import { test } from "node:test";

interface Captured {
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
}

async function captureRequests(run: (api: typeof import("./api.ts").api) => Promise<unknown>): Promise<Captured[]> {
  const calls: Captured[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body as string | undefined,
    });
    return new Response(JSON.stringify({ ok: true }), {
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

test("un POST sans corps n'annonce PAS content-type: application/json", async () => {
  const calls = await captureRequests((api) => api.testMcpServer("higgsfield"));

  assert.equal(calls.length, 1);
  assert.equal(calls[0].body, undefined, "aucun corps envoyé");
  const ct = calls[0].headers["content-type"];
  assert.equal(
    ct,
    undefined,
    "annoncer un corps JSON absent fait répondre 400 à Fastify",
  );
});

test("un POST avec corps garde content-type: application/json", async () => {
  const calls = await captureRequests((api) => api.login("jeton-de-test"));

  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers["content-type"], "application/json");
  assert.equal(calls[0].body, JSON.stringify({ token: "jeton-de-test" }));
});

test("les autres POST sans payload sont couverts par la même correction", async () => {
  const calls = await captureRequests(async (api) => {
    await api.logout();
    await api.refreshMcpTools("gitlab");
    await api.connectorHealth("claude");
  });

  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(call.headers["content-type"], undefined, `content-type posé sur ${call.url}`);
  }
});
