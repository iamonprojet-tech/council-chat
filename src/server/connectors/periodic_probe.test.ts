// La sonde périodique remplace « Disponible, inférence non testée » par un vrai résultat :
// une IA qui répond devient « répond », une IA déconnectée devient « non connectée » avec l'action.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..", "..");

test("sonde périodique : une IA répond, l'autre est signalée non connectée", () => {
  const dir = mkdtempSync(join(tmpdir(), "boby-probe-"));
  const script = `
    const reg = await import(${JSON.stringify(join(REPO, "src/server/connectors/registry.ts"))});
    const { probeConnectorsOnce } = await import(${JSON.stringify(join(REPO, "src/server/connectors/periodic_probe.ts"))});
    for (const c of reg.listConnectors()) if (!["claude", "grok_api", "gemini", "opencode"].includes(c.id)) reg.setKilled(c.id, true);
    for (const id of ["claude", "grok_api", "gemini", "opencode"]) reg.setKilled(id, false);
    const gem = reg.getConnector("gemini");
    gem.healthCheck = async () => ({ ok: true, available: true, authenticated: null, detail: "agy présent" });
    gem.sendMessage = async () => ({ connectorId: "gemini", internal: {} });
    gem.fetchReply = async function* () { throw new Error("agy : not logged in (Authentication required)"); };
    const oc = reg.getConnector("opencode");
    oc.healthCheck = async () => ({ ok: true, available: true, authenticated: null, detail: "opencode présent" });
    oc.sendMessage = async () => ({ connectorId: "opencode", internal: {} });
    oc.fetchReply = async function* () { yield { delta: "BOBY_HEALTH_OK" }; };
    const claude = reg.getConnector("claude");
    claude.healthCheck = async () => ({ ok: true, available: true, authenticated: true, detail: "ok" });
    claude.sendMessage = async () => ({ connectorId: "claude", internal: {} });
    claude.fetchReply = async function* () { yield { delta: "BOBY_HEALTH_OK" }; };
    const grok = reg.getConnector("grok_api");
    grok.healthCheck = async () => ({ ok: true, available: true, authenticated: null, detail: "CLI présent" });
    grok.sendMessage = async () => ({ connectorId: "grok_api", internal: {} });
    grok.fetchReply = async function* () { throw new Error("grok a échoué : Not signed in"); };
    const { addLiveEmit } = await import(${JSON.stringify(join(REPO, "src/server/live.ts"))});
    const live = [];
    addLiveEmit((e) => live.push(e.type));
    await probeConnectorsOnce();
    const out = { __live: live };
    for (const id of ["claude", "grok_api", "gemini", "opencode"]) out[id] = (await reg.connectorInfo(reg.getConnector(id), false)).health;
    console.log(JSON.stringify(out));
    process.exit(0);`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: REPO, encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: join(dir, "home"), NODE_NO_WARNINGS: "1", NODE_ENV: "test",
      BOBY_DB_PATH: join(dir, "t.sqlite"), BOBY_DATA_ROOT: dir, BOBY_AUDIT_JSONL_PATH: join(dir, "a.jsonl"), BOBY_KEYCHAIN_FILE: join(dir, "k.json"),
    },
  });
  assert.equal(r.status, 0, r.stderr);
  const h = JSON.parse(r.stdout.trim().split("\n").pop() as string);
  // L'écran est prévenu : sinon il gardait l'état du lancement.
  assert.ok((h.__live as string[]).includes("connectors.changed"));
  assert.equal(h.claude.ok, true);
  assert.equal(h.claude.inference_tested, true);
  assert.equal(h.grok_api.failed, true);
  assert.equal(h.grok_api.needsLogin, true);
  assert.match(h.grok_api.reason, /grok login/);
  assert.equal(h.gemini.needsLogin, true);
  assert.match(h.gemini.reason, /lancez `agy`/);
  assert.equal(h.opencode.ok, true);
  assert.equal(h.opencode.inference_tested, true);
});
