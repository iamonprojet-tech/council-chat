import { test } from "node:test";
import assert from "node:assert/strict";
import { BobyLocalAdapter } from "../../../../../src/server/mcp/gateway/adapters/boby_local.ts";

test("boby_local listTools declares local LLM scope", () => {
  const adapter = new BobyLocalAdapter();
  const tools = adapter.listTools();
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "boby_local.chat");
  assert.deepEqual(tools[0].requiredScopes, ["llm:local"]);
});

test("boby_local call before connect returns not connected", async () => {
  const adapter = new BobyLocalAdapter();
  const result = await adapter.call("boby_local.chat", { prompt: "ping" });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /not connected/);
});

test("boby_local rejects missing prompt/messages", async () => {
  const adapter = new BobyLocalAdapter();
  assert.deepEqual(await adapter.connect({ baseUrl: "http://example.test:8000" }), { ok: true });
  const result = await adapter.call("boby_local.chat", {});
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /prompt/);
});

test("boby_local sends OpenAI-compatible chat completion payload", async () => {
  const prevFetch = globalThis.fetch;
  const calls: { url: string; body: unknown }[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response(
      JSON.stringify({ choices: [{ message: { role: "assistant", content: "pong" } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    const adapter = new BobyLocalAdapter();
    assert.deepEqual(await adapter.connect({ baseUrl: "http://example.test:8000/" }), { ok: true });
    const result = await adapter.call("boby_local.chat", {
      prompt: "ping",
      temperature: 0.1,
      max_tokens: 64,
    });
    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://example.test:8000/v1/chat/completions");
    assert.deepEqual(calls[0].body, {
      model: "boby-code",
      messages: [{ role: "user", content: "ping" }],
      temperature: 0.1,
      max_tokens: 64,
      stream: false,
    });
  } finally {
    globalThis.fetch = prevFetch;
  }
});

