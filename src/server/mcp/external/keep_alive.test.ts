// Revérification de fond des serveurs d'outils ajoutés : avant l'échéance, sans rien retirer en cas d'échec.
import "../../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { db, setSetting } from "../../db.ts";
import { upsertEntry } from "../gateway/tools_registry.ts";
import { isToolSelectableForAgents, MCP_LAST_SEEN_MAX_AGE_MS } from "./callable.ts";
import { discoverTools } from "./discovery.ts";
import { RECHECK_AFTER_MS, recheckExternalServers } from "./keep_alive.ts";
import { _resetMcpExternalServersForTest, getMcpExternalServer, setMcpExternalServerStatus, upsertMcpExternalServer } from "./registry_table.ts";

function readyServer(name: string, ageMs: number): { id: string; toolId: string } {
  const saved = upsertMcpExternalServer({ name, transport: "http", endpoint: `https://mcp.example.test/${name}`, install_status: "ready" });
  const toolId = `mcp:${saved.id}.ping`;
  upsertEntry({ tool_id: toolId, server_id: `mcp:${saved.id}`, description: "ping", install_status: "ready", required_scopes: [] });
  setMcpExternalServerStatus(saved.id, "ready", { tools_count: 1, touchLastSeen: true });
  db.prepare("UPDATE mcp_external_servers SET last_seen=? WHERE id=?").run(new Date(Date.now() - ageMs).toISOString(), saved.id);
  return { id: saved.id, toolId };
}

beforeEach(() => {
  _resetMcpExternalServersForTest();
  setSetting("mcp.external.routes.enabled", "true");
});

test("seuls les serveurs prêts dont la vérification date sont revérifiés", async () => {
  const recent = readyServer("recent", 60_000);
  const ancien = readyServer("ancien", RECHECK_AFTER_MS + 60_000);
  const expire = readyServer("expire", MCP_LAST_SEEN_MAX_AGE_MS + 60_000);
  const probed: string[] = [];
  const result = await recheckExternalServers(Date.now(), async (id) => { probed.push(id); });
  assert.deepEqual(probed.sort(), [ancien.id, expire.id].sort());
  assert.deepEqual(result.failed, []);
  assert.equal(probed.includes(recent.id), false);
});

test("un échec de revérification ne retire ni les outils ni l'état prêt", async () => {
  const s = readyServer("panne", RECHECK_AFTER_MS + 60_000);
  const result = await recheckExternalServers(Date.now(), async () => { throw new Error("réseau coupé"); });
  assert.deepEqual(result, { checked: [], failed: [s.id] });
  assert.equal(getMcpExternalServer(s.id)?.install_status, "ready");
  assert.equal(isToolSelectableForAgents({ tool_id: s.toolId, server_id: `mcp:${s.id}`, install_status: "ready" } as never), true, "toujours proposé jusqu'à son échéance normale");
});

test("discoverTools en mode revérification : un serveur injoignable garde ses outils", async () => {
  const s = readyServer("injoignable", RECHECK_AFTER_MS + 60_000);
  // Adresse refusée par le garde-fou réseau (privée) : l'appel échoue sans sortir de la machine.
  db.prepare("UPDATE mcp_external_servers SET endpoint=? WHERE id=?").run("https://127.0.0.1:9/mcp", s.id);
  await assert.rejects(discoverTools(s.id, { keepOnFailure: true }));
  assert.equal(getMcpExternalServer(s.id)?.install_status, "ready");
  assert.ok(db.prepare("SELECT 1 FROM tools_registry WHERE tool_id=?").get(s.toolId), "outil conservé");
  // Sans l'option (clic sur « Tester »), l'échec est bien affiché : état « failed », outils retirés.
  await assert.rejects(discoverTools(s.id));
  assert.equal(getMcpExternalServer(s.id)?.install_status, "failed");
});

test("coupe-circuit des serveurs externes : aucune revérification", async () => {
  readyServer("coupe", RECHECK_AFTER_MS + 60_000);
  setSetting("mcp.external.routes.enabled", "false");
  const probed: string[] = [];
  assert.deepEqual(await recheckExternalServers(Date.now(), async (id) => { probed.push(id); }), { checked: [], failed: [] });
  assert.deepEqual(probed, []);
});
