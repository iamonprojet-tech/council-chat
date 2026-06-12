import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

// --- stdio : handshake MCP `initialize` obligatoire ---
// Faux serveur MCP stdio qui APPLIQUE la séquence d'initialisation (comme
// FastMCP) : toute requête reçue avant `initialize` + `notifications/initialized`
// est rejetée en -32602. Si le client saute le handshake, list_tools échoue →
// ce test garde le correctif contre une régression.
const FAKE_STDIO_MCP = `
let initialized = false;
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  for (;;) {
    const nl = buf.indexOf("\\n");
    if (nl < 0) break;
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let rpc;
    try { rpc = JSON.parse(line); } catch { continue; }
    if (rpc.method === "notifications/initialized") { initialized = true; continue; }
    if (rpc.id === undefined || rpc.id === null) continue;
    if (rpc.method === "initialize") {
      send({ jsonrpc: "2.0", id: rpc.id, result: {
        protocolVersion: (rpc.params && rpc.params.protocolVersion) || "2025-06-18",
        capabilities: {}, serverInfo: { name: "fake-stdio", version: "0.0.1" },
      }});
      continue;
    }
    if (!initialized) {
      send({ jsonrpc: "2.0", id: rpc.id, error: { code: -32602, message: "Received request before initialization was complete" } });
      continue;
    }
    if (rpc.method === "tools/list") {
      send({ jsonrpc: "2.0", id: rpc.id, result: { tools: [
        { name: "search_items", description: "Search", inputSchema: { type: "object" } },
      ]}});
    } else if (rpc.method === "tools/call") {
      send({ jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: "stdio-ok" }] } });
    } else {
      send({ jsonrpc: "2.0", id: rpc.id, result: {} });
    }
  }
});
function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
`;

test("MCPExternalClient stdio: initialize handshake then tools/list + tools/call", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-stdio-"));
  const scriptPath = join(dir, "fake_mcp_stdio.mjs");
  writeFileSync(scriptPath, FAKE_STDIO_MCP);
  const client = new MCPExternalClient({
    transport: "stdio",
    endpoint: `${process.execPath} ${scriptPath}`,
    timeoutMs: 10_000,
  });
  try {
    const conn = await client.connect();
    assert.equal(conn.ok, true, `connect failed: ${conn.error}`);

    // Le handshake a eu lieu → tools/list est accepté (sinon -32602).
    const tools = await client.list_tools();
    assert.equal(tools.length, 1);
    assert.equal(tools[0]!.name, "search_items");

    const result = await client.call_tool("search_items", { q: "boby" });
    assert.deepEqual(result, { content: [{ type: "text", text: "stdio-ok" }] });
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Régression (revue adversariale) : un serveur stdio qui répond à `initialize`
// puis MEURT immédiatement fait que la notification `notifications/initialized`
// écrit sur un pipe mort (EPIPE). Sans listener 'error' sur child.stdin, Node
// crasherait tout le process hôte. Ce test exerce ce chemin et exige que le
// process SURVIVE (rejet propre, jamais de crash).
const FAKE_STDIO_MCP_DIE_AFTER_INIT = `
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  for (;;) {
    const nl = buf.indexOf("\\n");
    if (nl < 0) break;
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let rpc;
    try { rpc = JSON.parse(line); } catch { continue; }
    if (rpc.method === "initialize") {
      const payload = JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: {
        protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "die", version: "0" },
      }}) + "\\n";
      // Flush PUIS meurt : le client reçoit bien la réponse initialize, et la
      // notification qui suit tombe sur un pipe fermé (EPIPE déterministe).
      process.stdout.write(payload, () => process.exit(0));
    }
  }
});
`;

test("MCPExternalClient stdio: server dying right after initialize does not crash the host", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-stdio-die-"));
  const scriptPath = join(dir, "fake_mcp_die.mjs");
  writeFileSync(scriptPath, FAKE_STDIO_MCP_DIE_AFTER_INIT);
  const client = new MCPExternalClient({
    transport: "stdio",
    endpoint: `${process.execPath} ${scriptPath}`,
    timeoutMs: 3_000,
  });
  let reached = false;
  try {
    const conn = await client.connect();
    // connect peut réussir (initialize a répondu) ou échouer — les deux sont OK.
    if (conn.ok) {
      // Le process est mort → list_tools doit rejeter proprement, sans crash.
      await assert.rejects(() => client.list_tools());
    }
    reached = true;
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
  // Si l'EPIPE avait crashé le host, on n'arriverait jamais ici.
  assert.equal(reached, true);
});
