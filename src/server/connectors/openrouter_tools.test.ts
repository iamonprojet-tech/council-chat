// P1 v1 — Tests du function-calling natif chatCompletionWithTools (fetch stubé).

import { strict as assert } from "node:assert";
import { afterEach, describe, it } from "node:test";

const { chatCompletionWithTools } = await import("./openrouter_base.ts");

const realFetch = globalThis.fetch;

function stubFetch(payload: unknown, status = 200): void {
  globalThis.fetch = (async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
    headers: { get: () => null },
  })) as unknown as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

const BASE = {
  baseUrl: "https://example.test/v1",
  apiKey: "test-key",
  model: "test/model",
  messages: [{ role: "user", content: "salut" }],
  tools: [
    { type: "function" as const, function: { name: "f", description: "", parameters: {} } },
  ],
  perfMode: false,
};

describe("chatCompletionWithTools", () => {
  it("parse les tool_calls structurés", async () => {
    stubFetch({
      choices: [
        {
          message: {
            content: "",
            tool_calls: [
              { id: "x1", type: "function", function: { name: "tavily__search", arguments: '{"args":{"q":1}}' } },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    });
    const r = await chatCompletionWithTools(BASE);
    assert.equal(r.tool_calls.length, 1);
    assert.equal(r.tool_calls[0]!.id, "x1");
    assert.equal(r.tool_calls[0]!.name, "tavily__search");
    assert.equal(r.tool_calls[0]!.arguments, '{"args":{"q":1}}');
    assert.equal(r.finish_reason, "tool_calls");
  });

  it("parse une réponse finale en texte (pas de tool_calls)", async () => {
    stubFetch({ choices: [{ message: { content: "bonjour" }, finish_reason: "stop" }] });
    const r = await chatCompletionWithTools(BASE);
    assert.equal(r.content, "bonjour");
    assert.deepEqual(r.tool_calls, []);
    assert.equal(r.finish_reason, "stop");
  });

  it("capture le reasoning si présent", async () => {
    stubFetch({
      choices: [{ message: { content: "x", reasoning: "je réfléchis" }, finish_reason: "stop" }],
    });
    const r = await chatCompletionWithTools(BASE);
    assert.equal(r.thinking, "je réfléchis");
  });

  it("ignore les tool_calls malformés (sans function.name)", async () => {
    stubFetch({
      choices: [
        {
          message: { content: "", tool_calls: [{ id: "x", type: "function", function: {} }] },
          finish_reason: "tool_calls",
        },
      ],
    });
    const r = await chatCompletionWithTools(BASE);
    assert.deepEqual(r.tool_calls, []);
  });

  it("lève sur une erreur HTTP fatale (4xx non retriable)", async () => {
    stubFetch({ error: "bad request" }, 400);
    await assert.rejects(() => chatCompletionWithTools(BASE), /400/);
  });
});
