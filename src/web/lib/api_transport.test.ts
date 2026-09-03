// Transport du client REST : dégradations (timeout, panne réseau) et verbes
// non couverts par api_post_body.test.ts. Le client ne doit jamais jeter sur
// une dégradation attendue — l'UI affiche un objet d'erreur typé.

import { strict as assert } from "node:assert";
import { test } from "node:test";

type FetchInit = RequestInit | undefined;

interface Captured {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: string | undefined;
  hasSignal: boolean;
}

async function withFetch(
  handler: (url: string, init: FetchInit) => Promise<Response>,
  run: (api: typeof import("./api.ts").api, calls: Captured[]) => Promise<void>,
): Promise<Captured[]> {
  const calls: Captured[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body as string | undefined,
      hasSignal: Boolean(init?.signal),
    });
    return handler(String(url), init);
  }) as typeof globalThis.fetch;
  try {
    const { api } = await import("./api.ts");
    await run(api, calls);
  } finally {
    globalThis.fetch = realFetch;
  }
  return calls;
}

function abortError(name: "TimeoutError" | "AbortError"): Error {
  const error = new Error("aborted");
  error.name = name;
  return error;
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

test("jget : un dépassement de délai devient une réponse 504 typée, pas une exception", async () => {
  for (const name of ["TimeoutError", "AbortError"] as const) {
    const calls = await withFetch(
      () => Promise.reject(abortError(name)),
      async (api) => {
        const res = await api.whoami();
        assert.equal((res as { timed_out?: boolean }).timed_out, true);
        assert.equal(res.httpStatus, 504);
        assert.equal(res.error, "délai dépassé après 8000 ms");
        // Le chemin timeout de jget ne fabrique pas de session : l'UI doit
        // traiter `authenticated` absent comme non authentifié.
        assert.equal(res.authenticated, undefined);
      },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].hasSignal, true, "un timeout exige un AbortSignal");
  }
});

test("usageCosts : une requête pendante est bornée et devient une erreur lisible", async () => {
  const calls = await withFetch(
    (_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }),
    async (api) => {
      const startedAt = Date.now();
      let guard: NodeJS.Timeout | undefined;
      const res = await Promise.race([
        api.usageCosts(20),
        new Promise<never>((_resolve, reject) => {
          guard = setTimeout(() => reject(new Error("usageCosts non borné")), 500);
        }),
      ]) as { error?: string; httpStatus?: number; timed_out?: boolean };
      if (guard) clearTimeout(guard);
      assert.equal(res.timed_out, true);
      assert.equal(res.httpStatus, 504);
      assert.equal(res.error, "délai dépassé après 20 ms");
      assert.ok(Date.now() - startedAt < 500, "le timeout Usage doit rester borné");
    },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/usage/costs");
  assert.equal(calls[0].hasSignal, true);
});

test("jget : une panne réseau sans délai armé remonte en network_error", async () => {
  await withFetch(
    () => Promise.reject(new TypeError("Failed to fetch")),
    async (api) => {
      const res = await api.whoami();
      assert.equal(res.network_error, true);
      assert.equal(res.httpStatus, 0);
      assert.equal(res.error, "Failed to fetch");
      assert.equal(res.authenticated, false);
    },
  );
});

test("jget : une panne non-Error reste lisible pour l'UI", async () => {
  await withFetch(
    () => Promise.reject("socket fermée"),
    async (api) => {
      const res = await api.whoami();
      assert.equal(res.network_error, true);
      assert.equal(res.error, "socket fermée");
    },
  );
});

test("jget sans délai : l'exception n'est pas avalée", async () => {
  await withFetch(
    () => Promise.reject(abortError("AbortError")),
    async (api) => {
      await assert.rejects(() => api.settings(), /aborted/);
    },
  );
});

test("jpost : un dépassement de délai devient { ok: false, 504 } typé", async () => {
  let pending: "TimeoutError" | "AbortError" = "TimeoutError";
  const calls = await withFetch(
    () => Promise.reject(abortError(pending)),
    async (api) => {
      const res = await api.generateWorkOrder({ conversationId: "c1" });
      assert.equal(res.ok, false);
      assert.equal(res.httpStatus, 504);
      assert.equal((res as { timed_out?: boolean }).timed_out, true);
      assert.equal(res.error, "délai dépassé après 120000 ms");

      // Un abort explicite du navigateur est traité comme le timeout.
      pending = "AbortError";
      const run = await api.runExecutor("wo-1");
      assert.equal((run as { timed_out?: boolean }).timed_out, true);
      assert.equal(run.error, "délai dépassé après 30000 ms");
    },
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "/api/workorder");
  assert.equal(calls[0].body, JSON.stringify({ conversationId: "c1" }));
  assert.equal(calls[0].headers["idempotency-key"], undefined);
  assert.equal(calls[1].url, "/api/executor/run");
  assert.match(calls[1].headers["idempotency-key"], /^[0-9a-z-]+$/);
});

test("jpost sans délai : l'exception n'est pas avalée", async () => {
  await withFetch(
    () => Promise.reject(abortError("TimeoutError")),
    async (api) => {
      await assert.rejects(() => api.decideWorkOrder("wo-1", "approved"), /aborted/);
    },
  );
});

test("testConnectors : déclenche la sonde d'inférence payante par POST", async () => {
  const calls = await withFetch(
    () => Promise.resolve(jsonResponse({ connectors: [], tier2Enabled: false })),
    async (api) => {
      const res = await api.testConnectors();
      assert.deepEqual(res.connectors, []);
      assert.equal(res.tier2Enabled, false);
    },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/connectors/test");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers["content-type"], undefined);
  assert.equal(calls[0].body, undefined);
});

test("jpatch : PATCH JSON avec corps sérialisé", async () => {
  const calls = await withFetch(
    () => Promise.resolve(jsonResponse({ ok: true })),
    async (api) => {
      const res = await api.renameConversation("c-42", "Nouveau titre");
      assert.equal(res.ok, true);
      assert.equal((res as { httpStatus?: number }).httpStatus, 200);
    },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/conversations/c-42");
  assert.equal(calls[0].method, "PATCH");
  assert.equal(calls[0].headers["content-type"], "application/json");
  assert.equal(calls[0].body, JSON.stringify({ title: "Nouveau titre" }));
});

test("jdelete : le champ est omis du corps quand il n'est pas fourni", async () => {
  const calls = await withFetch(
    () => Promise.resolve(jsonResponse({ ok: true, deleted: 2 })),
    async (api) => {
      await api.deleteToolCredentials("github", "token");
      await api.deleteToolCredentials("github");
    },
  );
  assert.equal(calls[0].method, "DELETE");
  assert.equal(calls[0].body, JSON.stringify({ service_name: "github", field_name: "token" }));
  assert.equal(calls[1].body, JSON.stringify({ service_name: "github" }));
});

test("archiveProject : omettre l'état archive par défaut à true", async () => {
  const calls = await withFetch(
    () => Promise.resolve(jsonResponse({ ok: true })),
    async (api) => {
      assert.equal((await api.archiveProject("project-default")).ok, true);
      assert.equal((await api.archiveProject("project-restore", false)).ok, true);
    },
  );
  assert.equal(calls[0].body, JSON.stringify({ archived: true }));
  assert.equal(calls[1].body, JSON.stringify({ archived: false }));
});
