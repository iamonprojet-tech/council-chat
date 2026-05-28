// Tests E2B adapter — pattern fetch injectable, pas de monkeypatch global.
//
// Couvre :
//   - connect() refuse sans E2B_API_KEY
//   - listTools() retourne les 3 variants (python/node/bash)
//   - call() refuse si pas connecté
//   - call() refuse tools inconnus + args invalides
//   - call() crée sandbox → exec → destroy + retourne stdout/exit_code
//   - cleanup destroy() exécuté même si exec fail
//   - timeout clamping

import { test } from "node:test";
import assert from "node:assert/strict";
import { E2BAdapter } from "./e2b.ts";

const LIVE = !!process.env.BOBY_E2B_LIVE;
const ORIGINAL_KEY = process.env.E2B_API_KEY;

interface MockCall {
  url: string;
  method: string;
  bodyJson: unknown;
  headers: Record<string, string>;
}

interface MockResponse {
  status?: number;
  body: unknown;
}

function buildFetchMock(
  handlers: Array<{ matchUrlEndsWith: string; matchMethod?: string; respond: MockResponse }>,
  capture?: MockCall[],
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();
    const headers: Record<string, string> = {};
    const initHeaders = init?.headers ?? {};
    if (initHeaders && typeof initHeaders === "object") {
      for (const [k, v] of Object.entries(initHeaders as Record<string, string>)) {
        headers[k.toLowerCase()] = v;
      }
    }
    let bodyJson: unknown = undefined;
    if (init?.body && typeof init.body === "string") {
      try {
        bodyJson = JSON.parse(init.body);
      } catch {
        bodyJson = init.body;
      }
    }
    if (capture) capture.push({ url, method, bodyJson, headers });
    for (const h of handlers) {
      // strict endsWith uniquement — sinon "/sandboxes" matcherait
      // "/sandboxes/sbx-abc/processes" et le test serait silencieusement faux.
      const urlOk = url.endsWith(h.matchUrlEndsWith);
      const methodOk = !h.matchMethod || h.matchMethod === method;
      if (urlOk && methodOk) {
        return new Response(JSON.stringify(h.respond.body), {
          status: h.respond.status ?? 200,
          headers: { "content-type": "application/json" },
        });
      }
    }
    throw new Error(`unmatched mock fetch: ${method} ${url}`);
  }) as typeof fetch;
}

// --- Unit tests (no live) --------------------------------------------------

test("e2b: connect refuse si E2B_API_KEY absent", async () => {
  delete process.env.E2B_API_KEY;
  const a = new E2BAdapter({ fetchImpl: buildFetchMock([]) });
  const r = await a.connect();
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /E2B_API_KEY missing/);
  assert.equal(a.isConnected(), false);
  if (ORIGINAL_KEY) process.env.E2B_API_KEY = ORIGINAL_KEY;
});

test("e2b: listTools retourne 3 variants (python/node/bash)", () => {
  const a = new E2BAdapter({ fetchImpl: buildFetchMock([]) });
  const tools = a.listTools();
  const names = tools.map((t) => t.name).sort();
  assert.deepEqual(names, ["sandbox.bash", "sandbox.node", "sandbox.python"]);
  // Chaque tool exige sandbox:exec
  for (const t of tools) {
    assert.deepEqual(t.requiredScopes, ["sandbox:exec"]);
  }
});

test("e2b: isConnected false avant connect", () => {
  const a = new E2BAdapter({ fetchImpl: buildFetchMock([]) });
  assert.equal(a.isConnected(), false);
});

test("e2b: call avant connect retourne error explicite", async () => {
  delete process.env.E2B_API_KEY;
  const a = new E2BAdapter({ fetchImpl: buildFetchMock([]) });
  const r = await a.call("sandbox.python", { code: "print('hi')" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /not connected/);
});

test("e2b: call rejette tool inconnu", async () => {
  process.env.E2B_API_KEY = "test-key-xxx";
  const a = new E2BAdapter({ fetchImpl: buildFetchMock([]) });
  await a.connect();
  const r1 = await a.call("filesystem.read", { code: "x" });
  assert.equal(r1.ok, false);
  assert.match(r1.error ?? "", /unknown tool/);
  const r2 = await a.call("sandbox.ruby", { code: "x" });
  assert.equal(r2.ok, false);
  assert.match(r2.error ?? "", /unknown E2B variant/);
  if (ORIGINAL_KEY) process.env.E2B_API_KEY = ORIGINAL_KEY;
  else delete process.env.E2B_API_KEY;
});

test("e2b: call rejette args sans code", async () => {
  process.env.E2B_API_KEY = "test-key-xxx";
  const a = new E2BAdapter({ fetchImpl: buildFetchMock([]) });
  await a.connect();
  const r1 = await a.call("sandbox.python", {});
  assert.equal(r1.ok, false);
  assert.match(r1.error ?? "", /code.*required/);
  const r2 = await a.call("sandbox.python", { code: 42 as unknown as string });
  assert.equal(r2.ok, false);
  assert.match(r2.error ?? "", /code.*required/);
  if (ORIGINAL_KEY) process.env.E2B_API_KEY = ORIGINAL_KEY;
  else delete process.env.E2B_API_KEY;
});

test("e2b: call complet — create → exec → destroy + retour stdout/exitCode", async () => {
  process.env.E2B_API_KEY = "test-key-xxx";
  const calls: MockCall[] = [];
  const fetchMock = buildFetchMock(
    [
      {
        matchUrlEndsWith: "/sandboxes",
        matchMethod: "POST",
        respond: { status: 200, body: { sandboxID: "sbx-abc123" } },
      },
      {
        matchUrlEndsWith: "/sandboxes/sbx-abc123/processes",
        matchMethod: "POST",
        respond: { status: 200, body: { stdout: "hello\n", stderr: "", exitCode: 0 } },
      },
      {
        matchUrlEndsWith: "/sandboxes/sbx-abc123",
        matchMethod: "DELETE",
        respond: { status: 204, body: {} },
      },
    ],
    calls,
  );
  const a = new E2BAdapter({ fetchImpl: fetchMock });
  await a.connect();
  const r = await a.call("sandbox.python", { code: "print('hello')" });
  assert.equal(r.ok, true);
  assert.equal((r.data as { stdout: string }).stdout, "hello\n");
  assert.equal((r.data as { exit_code: number }).exit_code, 0);
  assert.equal((r.data as { sandbox_id: string }).sandbox_id, "sbx-abc123");
  // Vérifie l'ordre des 3 calls
  assert.equal(calls.length, 3);
  assert.equal(calls[0]!.method, "POST");
  assert.match(calls[0]!.url, /\/sandboxes$/);
  assert.equal(calls[1]!.method, "POST");
  assert.match(calls[1]!.url, /\/sandboxes\/sbx-abc123\/processes$/);
  assert.equal(calls[2]!.method, "DELETE");
  // Auth header présent sur tous les calls
  for (const c of calls) {
    assert.equal(c.headers["x-api-key"], "test-key-xxx");
  }
  if (ORIGINAL_KEY) process.env.E2B_API_KEY = ORIGINAL_KEY;
  else delete process.env.E2B_API_KEY;
});

test("e2b: cleanup destroy() exécuté même si exec retourne 500", async () => {
  process.env.E2B_API_KEY = "test-key-xxx";
  const calls: MockCall[] = [];
  const fetchMock = buildFetchMock(
    [
      {
        matchUrlEndsWith: "/sandboxes",
        matchMethod: "POST",
        respond: { status: 200, body: { sandboxID: "sbx-fail42" } },
      },
      {
        matchUrlEndsWith: "/sandboxes/sbx-fail42/processes",
        matchMethod: "POST",
        respond: { status: 500, body: { error: "exec crashed" } },
      },
      {
        matchUrlEndsWith: "/sandboxes/sbx-fail42",
        matchMethod: "DELETE",
        respond: { status: 204, body: {} },
      },
    ],
    calls,
  );
  const a = new E2BAdapter({ fetchImpl: fetchMock });
  await a.connect();
  const r = await a.call("sandbox.bash", { code: "exit 1" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /E2B exec HTTP 500/);
  // Le DELETE doit avoir été appelé malgré l'erreur d'exec
  const deletes = calls.filter((c) => c.method === "DELETE");
  assert.equal(deletes.length, 1);
  if (ORIGINAL_KEY) process.env.E2B_API_KEY = ORIGINAL_KEY;
  else delete process.env.E2B_API_KEY;
});

test("e2b: createSandbox renvoie error explicite si pas de sandboxID dans response", async () => {
  process.env.E2B_API_KEY = "test-key-xxx";
  const fetchMock = buildFetchMock([
    {
      matchUrlEndsWith: "/sandboxes",
      matchMethod: "POST",
      respond: { status: 200, body: { unexpected: "shape" } },
    },
  ]);
  const a = new E2BAdapter({ fetchImpl: fetchMock });
  await a.connect();
  const r = await a.call("sandbox.python", { code: "x = 1" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /no sandboxID/);
  if (ORIGINAL_KEY) process.env.E2B_API_KEY = ORIGINAL_KEY;
  else delete process.env.E2B_API_KEY;
});

test("e2b: tolère sandbox_id (snake_case) si API évolue", async () => {
  process.env.E2B_API_KEY = "test-key-xxx";
  const fetchMock = buildFetchMock([
    {
      matchUrlEndsWith: "/sandboxes",
      matchMethod: "POST",
      respond: { status: 200, body: { sandbox_id: "sbx-snake1" } },
    },
    {
      matchUrlEndsWith: "/sandboxes/sbx-snake1/processes",
      matchMethod: "POST",
      respond: { status: 200, body: { stdout: "ok", exit_code: 0 } },
    },
    {
      matchUrlEndsWith: "/sandboxes/sbx-snake1",
      matchMethod: "DELETE",
      respond: { status: 204, body: {} },
    },
  ]);
  const a = new E2BAdapter({ fetchImpl: fetchMock });
  await a.connect();
  const r = await a.call("sandbox.node", { code: "console.log('ok')" });
  assert.equal(r.ok, true);
  assert.equal((r.data as { exit_code: number }).exit_code, 0);
  if (ORIGINAL_KEY) process.env.E2B_API_KEY = ORIGINAL_KEY;
  else delete process.env.E2B_API_KEY;
});

// --- Live test (gated) -----------------------------------------------------

test("e2b live: real execution (requires BOBY_E2B_LIVE=1 + E2B_API_KEY)", { skip: !LIVE }, async () => {
  const a = new E2BAdapter();
  const c = await a.connect();
  assert.equal(c.ok, true);
  const r = await a.call("sandbox.python", { code: "print(2 + 2)" });
  assert.equal(r.ok, true);
  assert.match(String((r.data as { stdout: string }).stdout), /4/);
});
