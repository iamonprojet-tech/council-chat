// La vérification périodique est gratuite (préflight) : jamais d'inférence, jamais pendant l'arrêt d'urgence ;
// une IA déconnectée est quand même signalée à l'écran.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dirname, "..", "..", "..");

function lance(halted: boolean): { calls: Record<string, { pre: number; envoi: number }>; live: string[]; claude: Record<string, unknown>; grok_api: Record<string, unknown> } {
  const dir = mkdtempSync(join(tmpdir(), "boby-probe-"));
  const script = `
    const reg = await import(${JSON.stringify(join(REPO, "src/server/connectors/registry.ts"))});
    const { probeConnectorsOnce } = await import(${JSON.stringify(join(REPO, "src/server/connectors/periodic_probe.ts"))});
    const { setAutonomyHalt } = await import(${JSON.stringify(join(REPO, "src/server/autonomy/halt.ts"))});
    for (const c of reg.listConnectors()) if (!["claude", "grok_api"].includes(c.id)) reg.setKilled(c.id, true);
    for (const id of ["claude", "grok_api"]) reg.setKilled(id, false);
    const calls = {};
    const arme = (id, pre) => {
      const c = reg.getConnector(id);
      calls[id] = { pre: 0, envoi: 0 };
      c.healthCheck = async () => { calls[id].pre++; return pre; };
      c.sendMessage = async () => { calls[id].envoi++; return { connectorId: id, internal: {} }; };
      c.fetchReply = async function* () { yield { delta: "BOBY_HEALTH_OK" }; };
    };
    arme("claude", { ok: true, available: true, authenticated: true, detail: "ok" });
    arme("grok_api", { ok: false, available: true, authenticated: false, needsLogin: true, detail: "grok : non connecté" });
    if (${halted}) setAutonomyHalt(true);
    const { addLiveEmit } = await import(${JSON.stringify(join(REPO, "src/server/live.ts"))});
    const live = [];
    addLiveEmit((e) => live.push(e.type));
    await probeConnectorsOnce();
    const out = { calls, live };
    for (const id of ["claude", "grok_api"]) out[id] = (await reg.connectorInfo(reg.getConnector(id), false)).health;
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
  return JSON.parse(r.stdout.trim().split("\n").pop() as string);
}

test("vérification périodique : préflight gratuit, aucune demande d'inférence, IA déconnectée signalée", () => {
  const h = lance(false);
  assert.deepEqual(h.calls, { claude: { pre: 1, envoi: 0 }, grok_api: { pre: 1, envoi: 0 } });
  assert.ok(h.live.includes("connectors.changed"));
  assert.equal(h.grok_api.failed, true);
  assert.equal(h.grok_api.needsLogin, true);
});

test("vérification périodique : rien du tout pendant l'arrêt d'urgence", () => {
  const h = lance(true);
  assert.deepEqual(h.calls, { claude: { pre: 0, envoi: 0 }, grok_api: { pre: 0, envoi: 0 } });
  assert.equal(h.live.includes("connectors.changed"), false);
});
