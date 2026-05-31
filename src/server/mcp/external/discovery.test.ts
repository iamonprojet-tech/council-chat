import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const TMP = mkdtempSync(join(tmpdir(), "boby-mcp-external-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

let server: Server;
let endpoint = "";

before(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const rpc = JSON.parse(body) as { id: number; method: string };
      assert.equal(rpc.method, "tools/list");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        jsonrpc: "2.0",
        id: rpc.id,
        result: {
          tools: [
            { name: "search_issues", description: "Search issues" },
            { name: "create_issue", description: "Create an issue" },
          ],
        },
      }));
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
  rmSync(TMP, { recursive: true, force: true });
});

test("discoverTools: upsert tools_registry avec server_id mcp:<short>", async () => {
  const registry = await import("./registry_table.ts");
  const discovery = await import("./discovery.ts");
  const toolsRegistry = await import("../gateway/tools_registry.ts");

  registry._resetMcpExternalServersForTest();
  registry.upsertMcpExternalServer({
    id: "linear",
    name: "Linear",
    transport: "http",
    endpoint,
    install_status: "pending",
  });

  const result = await discovery.discoverTools("linear", { allowInternalEndpoint: true });
  assert.equal(result.server_id, "mcp:linear");
  assert.equal(result.tools_count, 2);

  const search = toolsRegistry.getEntry("mcp:linear.search_issues");
  const create = toolsRegistry.getEntry("mcp:linear.create_issue");
  assert.ok(search);
  assert.ok(create);
  assert.equal(search.server_id, "mcp:linear");
  assert.equal(search.requires_confirm, false);
  assert.equal(create.server_id, "mcp:linear");
  assert.equal(create.requires_confirm, true);
  assert.ok(create.capabilities.includes("external_write"));

  const serverRow = registry.getMcpExternalServer("linear");
  assert.equal(serverRow?.install_status, "ready");
  assert.equal(serverRow?.tools_count, 2);
});
