// PR-PROJECTS v0.96 — Tests Higgsfield adapter.

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-higgsfield-test.sqlite";

import { HiggsfieldAdapter } from "./higgsfield.ts";

const ORIG_KEY = process.env.HIGGSFIELD_API_KEY;
const ORIG_FETCH = global.fetch;

beforeEach(() => {
  delete process.env.HIGGSFIELD_API_KEY;
});

afterEach(() => {
  if (ORIG_KEY) process.env.HIGGSFIELD_API_KEY = ORIG_KEY;
  else delete process.env.HIGGSFIELD_API_KEY;
  global.fetch = ORIG_FETCH;
});

test("connect: refuse sans API key", async () => {
  const a = new HiggsfieldAdapter();
  const r = await a.connect();
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /HIGGSFIELD_API_KEY/);
});

test("connect: ok avec API key", async () => {
  process.env.HIGGSFIELD_API_KEY = "test-key-xyz";
  const a = new HiggsfieldAdapter();
  const r = await a.connect();
  assert.equal(r.ok, true);
  assert.equal(a.isConnected(), true);
});

test("listTools: expose higgsfield.generate_video", () => {
  const a = new HiggsfieldAdapter();
  const tools = a.listTools();
  assert.equal(tools.length, 1);
  assert.equal(tools[0]!.name, "higgsfield.generate_video");
});

test("call: refuse tool inconnu", async () => {
  process.env.HIGGSFIELD_API_KEY = "k";
  const a = new HiggsfieldAdapter();
  await a.connect();
  const r = await a.call("higgsfield.unknown", {});
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /unknown tool/);
});

test("call: refuse prompt vide", async () => {
  process.env.HIGGSFIELD_API_KEY = "k";
  const a = new HiggsfieldAdapter();
  await a.connect();
  const r = await a.call("higgsfield.generate_video", { prompt: "" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /prompt/);
});

test("call: refuse prompt > 2000 chars", async () => {
  process.env.HIGGSFIELD_API_KEY = "k";
  const a = new HiggsfieldAdapter();
  await a.connect();
  const r = await a.call("higgsfield.generate_video", { prompt: "x".repeat(2001) });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /> 2000/);
});

test("call: succès — fetch mocké renvoie 200", async () => {
  process.env.HIGGSFIELD_API_KEY = "k";
  let capturedBody: unknown = null;
  global.fetch = async (_url, init) => {
    capturedBody = init?.body ? JSON.parse(init.body as string) : null;
    return new Response(JSON.stringify({ id: "gen_123", status: "queued" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const a = new HiggsfieldAdapter();
  await a.connect();
  const r = await a.call("higgsfield.generate_video", {
    prompt: "Un chat qui danse",
    duration_s: 10,
    aspect_ratio: "9:16",
  });
  assert.equal(r.ok, true);
  assert.deepEqual((r.data as { id: string }).id, "gen_123");
  assert.equal((capturedBody as { prompt: string }).prompt, "Un chat qui danse");
  assert.equal((capturedBody as { duration_s: number }).duration_s, 10);
});

test("call: HTTP 401 → fail propre", async () => {
  process.env.HIGGSFIELD_API_KEY = "bad-key";
  global.fetch = async () =>
    new Response("Unauthorized", { status: 401 });
  const a = new HiggsfieldAdapter();
  await a.connect();
  const r = await a.call("higgsfield.generate_video", { prompt: "test" });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /HTTP 401/);
});
