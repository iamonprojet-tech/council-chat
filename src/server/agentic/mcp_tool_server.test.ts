import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  handleRequest,
  loadToolSpecs,
  CAPTURE_SENTINEL,
  type BobyToolSpec,
  type JsonRpcRequest,
} from "./mcp_tool_server.ts";

const SPECS: BobyToolSpec[] = [
  {
    name: "tavily__search",
    description: "Recherche web [server=tavily, risk=low]",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "gh__create_pr",
    description: "Crée une PR [server=gh, risk=high, requires_confirm]",
    parameters: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
  },
];

function req(method: string, id: number | null = 1, params?: Record<string, unknown>): JsonRpcRequest {
  return { jsonrpc: "2.0", id, method, params };
}

test("initialize annonce la capability tools + serverInfo", () => {
  const res = handleRequest(req("initialize"), SPECS);
  assert.ok(res);
  const result = res!.result as Record<string, any>;
  assert.equal(result.serverInfo.name, "boby");
  assert.ok(result.capabilities.tools);
  assert.equal(typeof result.protocolVersion, "string");
});

test("tools/list renvoie les specs en inputSchema (clé MCP, pas parameters)", () => {
  const res = handleRequest(req("tools/list"), SPECS);
  assert.ok(res);
  const tools = (res!.result as Record<string, any>).tools as any[];
  assert.equal(tools.length, 2);
  assert.equal(tools[0].name, "tavily__search");
  // MCP utilise `inputSchema`, PAS `parameters` (format OpenAI).
  assert.deepEqual(tools[0].inputSchema.required, ["query"]);
  assert.equal(tools[0].parameters, undefined);
});

test("tools/call est INERTE : renvoie le sentinel, n'exécute rien", () => {
  const res = handleRequest(
    req("tools/call", 2, { name: "gh__create_pr", arguments: { title: "x" } }),
    SPECS,
  );
  assert.ok(res);
  const result = res!.result as Record<string, any>;
  assert.equal(result.isError, false);
  assert.equal(result.content[0].text, CAPTURE_SENTINEL);
});

test("notifications/initialized ne produit aucune réponse", () => {
  // Notification = pas d'id.
  const res = handleRequest({ jsonrpc: "2.0", method: "notifications/initialized" }, SPECS);
  assert.equal(res, null);
});

test("ping répond {}", () => {
  const res = handleRequest(req("ping", 3), SPECS);
  assert.deepEqual(res!.result, {});
});

test("méthode inconnue avec id → erreur -32601 ; sans id → ignorée", () => {
  const withId = handleRequest(req("resources/list", 4), SPECS);
  assert.equal(withId!.error!.code, -32601);
  const notif = handleRequest({ jsonrpc: "2.0", method: "resources/list" }, SPECS);
  assert.equal(notif, null);
});

test("loadToolSpecs lit un fichier JSON valide et filtre les entrées invalides", () => {
  const dir = mkdtempSync(join(tmpdir(), "boby-mcp-specs-"));
  const path = join(dir, "specs.json");
  writeFileSync(
    path,
    JSON.stringify([
      { name: "tavily__search", description: "d", parameters: { type: "object" } },
      { name: "", description: "vide → rejeté" }, // name vide → filtré
      { description: "pas de name → filtré" },
      "string parasite", // non-objet → filtré
    ]),
  );
  const specs = loadToolSpecs(path);
  assert.equal(specs.length, 1);
  assert.equal(specs[0].name, "tavily__search");
});

test("loadToolSpecs tolère fichier absent / JSON cassé → []", () => {
  assert.deepEqual(loadToolSpecs("/tmp/boby-does-not-exist-xyz.json"), []);
  const dir = mkdtempSync(join(tmpdir(), "boby-mcp-bad-"));
  const path = join(dir, "bad.json");
  writeFileSync(path, "{ not json");
  assert.deepEqual(loadToolSpecs(path), []);
});

test("loadToolSpecs comble parameters manquant par un schéma objet vide", () => {
  const dir = mkdtempSync(join(tmpdir(), "boby-mcp-noparam-"));
  const path = join(dir, "specs.json");
  writeFileSync(path, JSON.stringify([{ name: "x", description: "d" }]));
  const specs = loadToolSpecs(path);
  assert.equal(specs.length, 1);
  assert.deepEqual(specs[0].parameters, { type: "object", properties: {} });
});
