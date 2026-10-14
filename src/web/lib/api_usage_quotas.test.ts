// Client REST des jauges : GET /api/usage/quotas, borné par un délai, sans corps.
import { strict as assert } from "node:assert";
import { test } from "node:test";

test("usageQuotas : GET same-origin borné, réponse du serveur rendue telle quelle", async () => {
  const realFetch = globalThis.fetch;
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const payload = { ok: true, providers: [], today: { spent_usd: 0, limit_usd: 5, limit_spent_usd: 0 }, month: { spent_usd: 0 }, timezone: "Europe/Paris", limit_timezone: "UTC" };
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  try {
    const { api, USAGE_QUOTAS_TIMEOUT_MS } = await import("./api.ts");
    const res = await api.usageQuotas();
    assert.deepEqual(res, { ...payload, httpStatus: 200 });
    assert.equal(USAGE_QUOTAS_TIMEOUT_MS, 12_000);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "/api/usage/quotas");
  assert.equal(calls[0]?.init?.method, undefined);
  assert.equal(calls[0]?.init?.credentials, "same-origin");
  assert.ok(calls[0]?.init?.signal, "un délai exige un AbortSignal");
});
