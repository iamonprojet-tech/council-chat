import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "../connectors/types.ts";
import { BoundedContextConnector } from "./bounded_connector.ts";

class CaptureConnector implements Connector {
  readonly id = "capture";
  readonly displayName = "Capture";
  readonly tier = 1 as const;
  readonly kind = "cli";
  readonly hideFromCouncil = true;
  received: AskRequest | null = null;

  requiresManualLogin(): boolean { return false; }
  supportsGroupDebate(): boolean { return true; }
  supportsStreaming(): boolean { return true; }

  async sendMessage(request: AskRequest): Promise<ReplyHandle> {
    this.received = request;
    return { connectorId: this.id, internal: "handle" };
  }

  async *fetchReply(): AsyncIterable<ReplyChunk> {
    yield { delta: "ok" };
  }

  async healthCheck(): Promise<HealthStatus> {
    return { ok: true, detail: "ready" };
  }
}

test("BoundedContextConnector compacte puis délègue la requête", async () => {
  const inner = new CaptureConnector();
  const connector = new BoundedContextConnector(inner, {
    maxChars: 8_000,
    maxTurns: 5,
    anchorChars: 500,
  });
  const history = Array.from({ length: 20 }, (_, index) => ({
    role: index % 2 === 0 ? "user" as const : "assistant" as const,
    name: index % 2 === 0 ? "Vous" : "Claude",
    content: `tour-${index} ${"x".repeat(1_000)}`,
  }));

  await connector.sendMessage({ prompt: "Continue.", history });

  assert.ok(inner.received);
  assert.ok(inner.received!.history.length <= 5);
  assert.equal(history.length, 20);
  assert.match(inner.received!.history.at(-1)!.content, /tour-19/);
});

test("BoundedContextConnector préserve l'identité et les capacités", async () => {
  const inner = new CaptureConnector();
  const connector = new BoundedContextConnector(inner);

  assert.equal(connector.id, inner.id);
  assert.equal(connector.displayName, inner.displayName);
  assert.equal(connector.tier, inner.tier);
  assert.equal(connector.kind, inner.kind);
  assert.equal(connector.hideFromCouncil, true);
  assert.equal(connector.supportsGroupDebate(), true);
  assert.equal(connector.supportsStreaming(), true);
  assert.deepEqual(await connector.healthCheck(), { ok: true, detail: "ready" });

  const chunks: string[] = [];
  for await (const chunk of connector.fetchReply({ connectorId: "capture", internal: null })) {
    chunks.push(chunk.delta);
  }
  assert.deepEqual(chunks, ["ok"]);
});
