import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { MCPExternalClient } from "./client.ts";

let server: Server;
let endpoint = "";
const calls: Array<{ method: string; params: unknown; authorization: string | undefined }> = [];

before(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const rpc = JSON.parse(body) as { id: number; method: string; params?: unknown };
      calls.push({
        method: rpc.method,
        params: rpc.params,
        authorization: req.headers.authorization,
      });
      const result = rpc.method === "tools/list"
        ? {
            tools: [
              {
                name: "search_items",
                description: "Search items",
                inputSchema: { type: "object" },
              },
            ],
          }
        : { content: [{ type: "text", text: "ok" }] };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  endpoint = `http://127.0.0.1:${address.port}/rpc`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => err ? reject(err) : resolve());
  });
});

test("MCPExternalClient HTTP: connect + tools/list + tools/call", async () => {
  const client = new MCPExternalClient({
    transport: "http",
    endpoint,
    authToken: "test-token",
    allowInternalEndpoint: true, // serveur de test sur 127.0.0.1
  });
  const conn = await client.connect();
  assert.equal(conn.ok, true);

  const tools = await client.list_tools();
  assert.equal(tools.length, 1);
  assert.equal(tools[0]!.name, "search_items");

  const result = await client.call_tool("search_items", { q: "boby" });
  assert.deepEqual(result, { content: [{ type: "text", text: "ok" }] });

  assert.equal(calls[0]!.method, "tools/list");
  assert.equal(calls[1]!.method, "tools/call");
  assert.deepEqual(calls[1]!.params, {
    name: "search_items",
    arguments: { q: "boby" },
  });
  assert.equal(calls[0]!.authorization, "Bearer test-token");
});

// --- Streamable-HTTP / SSE (transport Higgsfield et co.) ---

async function withSseServer(
  handler: (rpc: { id: number; method: string }) => { result?: unknown; error?: unknown },
  framer: (payload: string) => string,
  run: (endpoint: string, lastAccept: () => string) => Promise<void>,
): Promise<void> {
  let lastAccept = "";
  const sse = createServer((req, res) => {
    lastAccept = String(req.headers.accept ?? "");
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const rpc = JSON.parse(body) as { id: number; method: string };
      const out = handler(rpc);
      const payload = JSON.stringify({ jsonrpc: "2.0", id: rpc.id, ...out });
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      res.end(framer(payload));
    });
  });
  await new Promise<void>((resolve) => sse.listen(0, "127.0.0.1", resolve));
  const address = sse.address();
  assert.ok(address && typeof address === "object");
  const endpoint = `http://127.0.0.1:${address.port}/mcp`;
  try {
    await run(endpoint, () => lastAccept);
  } finally {
    await new Promise<void>((resolve) => sse.close(() => resolve()));
  }
}

test("MCPExternalClient HTTP: parses SSE responses + offers text/event-stream", async () => {
  await withSseServer(
    (rpc) => rpc.method === "tools/list"
      ? { result: { tools: [{ name: "generate_image", description: "img", inputSchema: { type: "object" } }] } }
      : { result: { content: [{ type: "text", text: "done" }] } },
    (payload) => `event: message\ndata: ${payload}\n\n`,
    async (endpoint, lastAccept) => {
      const client = new MCPExternalClient({
        transport: "http", endpoint, authToken: "tok", allowInternalEndpoint: true,
      });
      assert.equal((await client.connect()).ok, true);
      const tools = await client.list_tools();
      assert.equal(tools.length, 1);
      assert.equal(tools[0]!.name, "generate_image");
      const result = await client.call_tool("generate_image", { prompt: "x" });
      assert.deepEqual(result, { content: [{ type: "text", text: "done" }] });
      assert.match(lastAccept(), /text\/event-stream/);
    },
  );
});

test("MCPExternalClient HTTP: SSE JSON-RPC error propagates", async () => {
  await withSseServer(
    () => ({ error: { code: -32000, message: "boom" } }),
    (payload) => `data: ${payload}\n\n`,
    async (endpoint) => {
      const client = new MCPExternalClient({
        transport: "http", endpoint, authToken: "tok", allowInternalEndpoint: true,
      });
      await client.connect();
      await assert.rejects(() => client.list_tools(), /boom/);
    },
  );
});

test("MCPExternalClient HTTP: SSE multi-line data: lines are concatenated (spec)", async () => {
  await withSseServer(
    () => ({ result: { tools: [] } }),
    // JSON pretty-printé éclaté sur plusieurs lignes data: (joint par \n côté client).
    (payload) => {
      const pretty = JSON.stringify(JSON.parse(payload), null, 2);
      const block = pretty.split("\n").map((l) => `data: ${l}`).join("\n");
      return `event: message\n${block}\n\n`;
    },
    async (endpoint) => {
      const client = new MCPExternalClient({
        transport: "http", endpoint, authToken: "tok", allowInternalEndpoint: true,
      });
      await client.connect();
      const tools = await client.list_tools();
      assert.deepEqual(tools, []);
    },
  );
});

test("MCPExternalClient HTTP: large SSE catalog (~300KB) parses under 1MB default cap", async () => {
  const bigDesc = "x".repeat(300_000);
  await withSseServer(
    () => ({ result: { tools: [{ name: "huge", description: bigDesc, inputSchema: { type: "object" } }] } }),
    (payload) => `event: message\ndata: ${payload}\n\n`,
    async (endpoint) => {
      const client = new MCPExternalClient({
        transport: "http", endpoint, authToken: "tok", allowInternalEndpoint: true,
      });
      await client.connect();
      const tools = await client.list_tools();
      assert.equal(tools.length, 1);
      assert.equal(tools[0]!.name, "huge");
    },
  );
});

test("MCPExternalClient HTTP: response over maxOutputBytes is still rejected", async () => {
  await withSseServer(
    () => ({ result: { pad: "z".repeat(4000) } }),
    (payload) => `event: message\ndata: ${payload}\n\n`,
    async (endpoint) => {
      const client = new MCPExternalClient({
        transport: "http", endpoint, authToken: "tok", allowInternalEndpoint: true, maxOutputBytes: 1024,
      });
      await client.connect();
      await assert.rejects(() => client.list_tools(), /exceeded 1024 bytes/);
    },
  );
});
