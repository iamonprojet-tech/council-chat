// Lectures de l'accueil : GET same-origin bornés par un délai, filtres dans l'URL.
import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { api } from "./api.ts";
import type { DashboardClient } from "./dashboard.ts";

// Contrôle à la compilation : `loadDashboard(api)` doit typer.
const apiFitsDashboard: typeof api extends DashboardClient ? true : false = true;

test("agenticRuns, activeEngineRuns, workflows : URL, délai, réponse rendue telle quelle", async () => {
  const realFetch = globalThis.fetch;
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ ok: true, runs: [] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  try {
    const { api, DASHBOARD_TIMEOUT_MS } = await import("./api.ts");
    assert.deepEqual(await api.agenticRuns({ status: "needs_confirm", limit: 50 }), { ok: true, runs: [], httpStatus: 200 });
    await api.agenticRuns();
    await api.activeEngineRuns();
    await api.activeEngineRuns(20);
    await api.workflows();
    await api.workflows(10);
    await api.workflow("w/1");
    await api.agenticRun("a1");
    await api.engineRun("m1");
    assert.equal(DASHBOARD_TIMEOUT_MS, 8_000);
    assert.equal(apiFitsDashboard, true);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(calls.map((c) => c.url), [
    "/api/agentic/runs?status=needs_confirm&limit=50",
    "/api/agentic/runs",
    "/api/engine/runs?scope=active&limit=50",
    "/api/engine/runs?scope=active&limit=20",
    "/api/workflows?limit=50",
    "/api/workflows?limit=10",
    "/api/workflows/w%2F1",
    "/api/agentic/runs/a1",
    "/api/engine/runs/m1",
  ]);
  for (const c of calls) {
    assert.equal(c.init?.method, undefined);
    assert.equal(c.init?.credentials, "same-origin");
    assert.ok(c.init?.signal, "un délai exige un AbortSignal");
  }
});

test("cancelWorkflow : POST sans corps, clé d'idempotence, délai", async () => {
  const realFetch = globalThis.fetch;
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  try {
    const { api } = await import("./api.ts");
    assert.deepEqual(await api.cancelWorkflow("w1"), { ok: true, httpStatus: 200 });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "/api/workflows/w1/cancel");
  assert.equal(calls[0]!.init?.method, "POST");
  assert.equal(calls[0]!.init?.body, undefined);
  assert.ok((calls[0]!.init?.headers as Record<string, string>)["idempotency-key"]);
  assert.ok(calls[0]!.init?.signal);
});
