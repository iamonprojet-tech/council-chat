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
