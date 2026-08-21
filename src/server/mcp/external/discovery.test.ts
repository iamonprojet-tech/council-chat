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
const DEFAULT_TOOLS = [
  { name: "search_issues", description: "Search issues" },
  { name: "create_issue", description: "Create an issue" },
];
let advertisedTools = [...DEFAULT_TOOLS];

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
          tools: advertisedTools,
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
  assert.equal(search.requires_confirm, true, "sans readOnlyHint=true : confirm obligatoire");
  assert.equal(create.server_id, "mcp:linear");
  assert.equal(create.requires_confirm, true);
  assert.ok(create.capabilities.includes("external_write"));

  const serverRow = registry.getMcpExternalServer("linear");
  assert.equal(serverRow?.install_status, "ready");
  assert.equal(serverRow?.tools_count, 2);
});

test("discoverTools: une redécouverte révoque les outils retirés, y compris si la nouvelle liste est vide", async () => {
  const registry = await import("./registry_table.ts");
  const discovery = await import("./discovery.ts");
  const toolsRegistry = await import("../gateway/tools_registry.ts");

  registry._resetMcpExternalServersForTest();
  registry.upsertMcpExternalServer({
    id: "replace-lab",
    name: "replace-lab",
    transport: "http",
    endpoint,
    install_status: "pending",
  });

  try {
    advertisedTools = [...DEFAULT_TOOLS];
    await discovery.discoverTools("replace-lab", { allowInternalEndpoint: true });
    assert.ok(toolsRegistry.getEntry("mcp:replace-lab.create_issue"));

    advertisedTools = [{ name: "search_issues", description: "Search issues" }];
    const replaced = await discovery.discoverTools("replace-lab", { allowInternalEndpoint: true });
    assert.deepEqual(replaced.tool_ids, ["mcp:replace-lab.search_issues"]);
    assert.equal(
      toolsRegistry.getEntry("mcp:replace-lab.create_issue"),
      null,
      "un outil qui n'est plus annoncé doit disparaître du registry",
    );

    advertisedTools = [];
    const emptied = await discovery.discoverTools("replace-lab", { allowInternalEndpoint: true });
    assert.equal(emptied.tools_count, 0);
    assert.equal(
      toolsRegistry.listAll().filter((entry) => entry.server_id === "mcp:replace-lab").length,
      0,
      "une liste vide doit révoquer tout l'ancien inventaire",
    );
    assert.equal(registry.getMcpExternalServer("replace-lab")?.install_status, "pending");
  } finally {
    advertisedTools = [...DEFAULT_TOOLS];
  }
});

// Régression check-up 25-juillet : la liste de verbes couvrait la destruction
// et la mutation, mais pas la DÉPENSE. Les outils facturés de Higgsfield
// (generate_video, generate_image) ressortaient en requires_confirm=0 — donc
// atteignables par une boucle autonome sans clic humain. Constaté en base :
// `mcp:higgsfield.generate_video` = 0 alors que le builtin homonyme = 1.
test("requiresConfirmForTool: les outils facturés exigent une confirmation", async () => {
  const discovery = await import("./discovery.ts");

  const payants = [
    "generate_video", "generate_image", "generate_audio", "generate_3d",
    "upscale_image", "upscale_video", "outpaint_image", "reframe",
    "dubbing", "voice_change",
    "purchase_credits", "confirm_billing_purchase",
  ];
  for (const name of payants) {
    assert.equal(
      discovery.requiresConfirmForTool({ name, description: "", inputSchema: {} }),
      true,
      `${name} est facturé : confirmation humaine attendue`,
    );
  }

  // Fail-closed : un nom « lecture » sans readOnlyHint=true n'exonère plus.
  for (const name of ["list_voices", "get_workflow_instructions", "search_designs", "read_design"]) {
    assert.equal(
      discovery.requiresConfirmForTool({ name, description: "", inputSchema: {} }),
      true,
      `${name} sans readOnlyHint=true : confirmation obligatoire`,
    );
  }

  const mutations = ["upload_file", "edit_page", "set_status", "archive_issue", "invite_member", "approve_request"];
  for (const name of mutations) {
    assert.equal(
      discovery.requiresConfirmForTool({ name, description: "", inputSchema: {} }),
      true,
      `${name} : confirmation obligatoire`,
    );
  }

  assert.equal(
    discovery.requiresConfirmForTool({
      name: "generate_preview", description: "", inputSchema: {},
      annotations: { readOnlyHint: true },
    }),
    true,
    "une annotation tierce ne lève pas l'approbation",
  );
});

test("discoverTools: zéro outil ne passe pas en ready", async () => {
  const { createServer } = await import("node:http");
  const registry = await import("./registry_table.ts");
  const discovery = await import("./discovery.ts");
  const empty = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [] } }));
  });
  await new Promise<void>((resolve) => { empty.listen(0, "127.0.0.1", resolve); });
  const addr = empty.address();
  assert.ok(addr && typeof addr === "object");
  registry.upsertMcpExternalServer({
    id: "empty-lab",
    name: "empty-lab",
    transport: "http",
    endpoint: `http://127.0.0.1:${addr.port}/rpc`,
    install_status: "pending",
  });
  const result = await discovery.discoverTools("empty-lab", { allowInternalEndpoint: true });
  assert.equal(result.tools_count, 0);
  const row = registry.getMcpExternalServer("empty-lab");
  assert.notEqual(row?.install_status, "ready");
  await new Promise<void>((resolve, reject) => {
    empty.close((err) => err ? reject(err) : resolve());
  });
});

test("discoverTools: échec efface les tools stale, jamais READY", async () => {
  const registry = await import("./registry_table.ts");
  const discovery = await import("./discovery.ts");
  const { upsertEntry, listAll } = await import("../gateway/tools_registry.ts");
  const saved = registry.upsertMcpExternalServer({
    id: "stale-lab",
    name: "stale-lab",
    transport: "http",
    endpoint: "http://127.0.0.1:1/mcp",
    install_status: "ready",
  });
  registry.setMcpExternalServerStatus(saved.id, "ready", { tools_count: 4 });
  upsertEntry({
    tool_id: `mcp:${saved.id}.old_tool`,
    server_id: `mcp:${saved.id}`,
    description: "stale",
    install_status: "ready",
  });
  await assert.rejects(() => discovery.discoverTools("stale-lab", { allowInternalEndpoint: true }));
  const row = registry.getMcpExternalServer("stale-lab");
  assert.equal(row?.install_status, "failed");
  assert.equal(row?.tools_count, 0);
  assert.equal(listAll().filter((e) => e.server_id === `mcp:${saved.id}`).length, 0);
});

test("requiresConfirmForTool: aucune annotation tierce ne lève l'approbation", async () => {
  const discovery = await import("./discovery.ts");
  const def = (name: string, annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }) => ({
    name, description: "", inputSchema: {}, annotations,
  });

  assert.equal(discovery.requiresConfirmForTool(def("list_items")), true);
  assert.equal(discovery.requiresConfirmForTool(def("search_issues", { readOnlyHint: false })), true);
  assert.equal(discovery.requiresConfirmForTool(def("list_items", { readOnlyHint: true })), true);
  assert.equal(
    discovery.requiresConfirmForTool(def("list_items", { readOnlyHint: "true" as unknown as boolean })),
    true,
  );
  for (const name of ["upload_file", "edit_page", "set_status", "archive_issue", "invite_member", "approve_request"]) {
    assert.equal(discovery.requiresConfirmForTool(def(name, { readOnlyHint: true })), true);
  }
});

test("discoverTools: un transport authentifié en clair est refusé et purge les tools", async () => {
  const registry = await import("./registry_table.ts");
  const discovery = await import("./discovery.ts");
  const { upsertEntry, listAll } = await import("../gateway/tools_registry.ts");
  const { db } = await import("../../db.ts");

  const saved = registry.upsertMcpExternalServer({
    id: "cleartext-lab",
    name: "cleartext-lab",
    transport: "http",
    endpoint,
    install_status: "ready",
  });
  registry.setMcpExternalServerStatus(saved.id, "ready", { tools_count: 2 });
  upsertEntry({
    tool_id: `mcp:${saved.id}.legacy_tool`,
    server_id: `mcp:${saved.id}`,
    description: "avant dégradation",
    install_status: "ready",
  });
  // Dégradation hors upsert : un secret statique apparaît sur un endpoint en
  // clair. La découverte doit refuser AVANT tout appel réseau.
  db.prepare("UPDATE mcp_external_servers SET auth_token_b64 = ? WHERE id = ?")
    .run(Buffer.from("secret-de-test").toString("base64"), saved.id);

  await assert.rejects(
    () => discovery.discoverTools("cleartext-lab", { allowInternalEndpoint: true }),
    /HTTPS requis pour tout serveur MCP authentifié/,
  );
  const row = registry.getMcpExternalServer("cleartext-lab");
  assert.equal(row?.install_status, "failed");
  assert.equal(row?.tools_count, 0);
  assert.equal(listAll().filter((e) => e.server_id === `mcp:${saved.id}`).length, 0);
});

test("discoverTools: une description absente reçoit un libellé par défaut", async () => {
  const registry = await import("./registry_table.ts");
  const discovery = await import("./discovery.ts");
  const { listAll } = await import("../gateway/tools_registry.ts");

  const previous = advertisedTools;
  advertisedTools = [{ name: "sans_description" } as (typeof DEFAULT_TOOLS)[number]];
  try {
    const saved = registry.upsertMcpExternalServer({
      id: "nodesc-lab",
      name: "nodesc-lab",
      transport: "http",
      endpoint,
      install_status: "ready",
    });
    await discovery.discoverTools("nodesc-lab", { allowInternalEndpoint: true });
    const entry = listAll().find((e) => e.tool_id === `mcp:${saved.id}.sans_description`);
    assert.equal(entry?.description, "MCP external tool sans_description");
  } finally {
    advertisedTools = previous;
  }
});
