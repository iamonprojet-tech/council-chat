import "../../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { upsertEntry } from "../gateway/tools_registry.ts";
import { dispatchToMcpExternal, _setDispatchToMcpExternalForTest } from "./dispatcher.ts";
import {
  _resetMcpExternalServersForTest,
  setMcpExternalServerStatus,
  upsertMcpExternalServer,
} from "./registry_table.ts";

test("external MCP: effect_started commence seulement à tools/call", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    calls += 1;
    const request = JSON.parse(String(init?.body)) as { id: number; method: string };
    assert.equal(request.method, "tools/call");
    return new Response(JSON.stringify({
      jsonrpc: "2.0",
      id: request.id,
      result: { content: [{ type: "text", text: "ok" }] },
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  try {
    _resetMcpExternalServersForTest();
    upsertMcpExternalServer({
      id: "effect-proof",
      name: "Effect proof",
      transport: "http",
      endpoint: "https://93.184.216.34/mcp",
      install_status: "ready",
    });
    setMcpExternalServerStatus("effect-proof", "ready", { tools_count: 1 });
    upsertEntry({
      tool_id: "mcp:effect-proof.search_items",
      server_id: "mcp:effect-proof",
      description: "effect boundary proof",
      install_status: "ready",
    });
    let effects = 0;
    const result = await dispatchToMcpExternal(
      "mcp:effect-proof.search_items",
      { query: "boby" },
      {
        server_id: "mcp:effect-proof",
        onEffectStarted: () => { effects += 1; },
      },
    );
    assert.equal(result.ok, true, result.error);
    assert.equal(effects, 1);
    assert.equal(calls, 1);

    upsertMcpExternalServer({
      id: "effect-not-ready",
      name: "Effect not ready",
      transport: "http",
      endpoint: "https://93.184.216.34/mcp",
      install_status: "pending",
    });
    upsertEntry({
      tool_id: "mcp:effect-not-ready.search_items",
      server_id: "mcp:effect-not-ready",
      description: "pre-effect refusal proof",
      install_status: "ready",
    });
    const refused = await dispatchToMcpExternal(
      "mcp:effect-not-ready.search_items",
      {},
      {
        server_id: "mcp:effect-not-ready",
        onEffectStarted: () => { effects += 1; },
      },
    );
    assert.equal(refused.ok, false);
    assert.equal(effects, 1, "un refus avant tools/call ne démarre aucun effet");
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    _resetMcpExternalServersForTest();
  }
});

test("le mock de dispatch externe est impossible hors NODE_ENV=test", () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    assert.throws(
      () => _setDispatchToMcpExternalForTest(() => ({ ok: true })),
      /test-only/,
    );
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test("un résultat MCP marqué isError est un échec, avec le texte de l'outil", async () => {
  const { externalToolOutcome } = await import("./dispatcher.ts");
  assert.deepEqual(externalToolOutcome({ content: [{ type: "text", text: "ok" }] }), { ok: true, data: { content: [{ type: "text", text: "ok" }] } });
  assert.deepEqual(externalToolOutcome({ isError: false, content: [] }), { ok: true, data: { isError: false, content: [] } });
  const failed = externalToolOutcome({ isError: true, content: [{ type: "text", text: "dépôt introuvable" }, { type: "image" }] });
  assert.equal(failed.ok, false);
  assert.match((failed as { error: string }).error, /signalé une erreur : dépôt introuvable/);
  assert.match((externalToolOutcome({ isError: true }) as { error: string }).error, /sans détail/);
  // Le détail d'un serveur distant est borné.
  assert.ok((externalToolOutcome({ isError: true, content: [{ text: "x".repeat(5000) }] }) as { error: string }).error.length < 400);
  assert.deepEqual(externalToolOutcome("texte brut"), { ok: true, data: "texte brut" });
});
