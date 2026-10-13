import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import Fastify from "fastify";

const tmp = mkdtempSync(join(tmpdir(), "memory-v2-route-"));
process.env.BOBY_DB_PATH = join(tmp, "test.sqlite");
process.env.BOBY_MEMORY_V2_ROOT = tmp;
process.env.BOBY_MEMORY_V2_CRON = "0";
process.env.BOBY_MEMORY_V2_BOOT_INDEX = "0";

const database = await import("../db.ts");
const indexer = await import("../memory_v2/indexer.ts");
const { registerMemoryV2Routes } = await import("./memory_v2.ts");

const app = Fastify({ logger: false });
registerMemoryV2Routes(app, { isAuthed: () => true });

before(async () => {
  await app.ready();
});

after(async () => {
  await app.close();
  database.db.close();
  rmSync(tmp, { recursive: true, force: true });
});

test("HTTP memory v2 — recherche nonce 6/6, filtre source et réindexation idempotente", async () => {
  const conversation = database.createConversation("route memory", "direct");
  const nonce = "ROUTEMEMORY6OF6";
  for (let i = 0; i < 6; i++) {
    database.insertMessage({
      conversation_id: conversation.id,
      role: i % 2 === 0 ? "user" : "assistant",
      author_id: i % 2 === 0 ? "user" : `agent-${i}`,
      author_name: i % 2 === 0 ? "Bibi" : `Agent ${i}`,
      content: i < 4
        ? `${nonce} message ${i + 1} ${"long ".repeat(50)}`
        : `${nonce} message ${i + 1}`,
      status: "done",
    });
  }

  await indexer.runFullIndex();
  const first = await app.inject({
    method: "GET",
    url: `/api/memory/v2/search?q=${nonce}&k=10&source=conversation`,
  });
  assert.equal(first.statusCode, 200);
  const firstResults = first.json().results as Array<{ source: string; source_path: string }>;
  assert.equal(firstResults.length, 6);
  assert.ok(firstResults.every((item) => item.source === "conversation"));

  // The compatibility endpoint must preserve the same source isolation and results.
  const alias = await app.inject({ method: "GET", url: `/api/memory/search?q=${nonce}&k=10&source=conversation` });
  assert.equal(alias.statusCode, 200);
  const aliasResults = alias.json().results as Array<{ source: string; source_path: string; content: string }>;
  assert.deepEqual(aliasResults.map(item => item.source_path).sort(), firstResults.map(item => item.source_path).sort());
  assert.ok(aliasResults.every(item => item.source === "conversation" && item.content.includes(nonce)));
  const aliasWrongSource = await app.inject({ method: "GET", url: `/api/memory/search?q=${nonce}&k=10&source=code` });
  assert.equal(aliasWrongSource.statusCode, 200);
  assert.deepEqual(aliasWrongSource.json().results, []);
  const denied = Fastify({ logger: false });
  registerMemoryV2Routes(denied, { isAuthed: () => false });
  try {
    assert.equal((await denied.inject({ method: "GET", url: `/api/memory/search?q=${nonce}` })).statusCode, 401);
  } finally { await denied.close(); }

  const wrongSource = await app.inject({
    method: "GET",
    url: `/api/memory/v2/search?q=${nonce}&k=10&source=code`,
  });
  assert.equal(wrongSource.statusCode, 200);
  assert.equal((wrongSource.json().results as unknown[]).length, 0);

  await indexer.runFullIndex();
  const second = await app.inject({
    method: "GET",
    url: `/api/memory/v2/search?q=${nonce}&k=10&source=conversation`,
  });
  const secondResults = second.json().results as Array<{ source_path: string }>;
  assert.equal(secondResults.length, 6);
  assert.equal(new Set(secondResults.map((item) => item.source_path)).size, 6);
});
