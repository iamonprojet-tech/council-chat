// Spec 025 PR 6b : T-GATE-1 (gate OFF : rien ne se charge ni ne démarre) et démarrage unique gate ON. Aucun jeton ni appel réel.
import { strict as assert } from "node:assert";
import { chmodSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "boby-broker-boot-")));
Object.assign(process.env, { BOBY_KEYCHAIN_FILE: join(tmp, "vault.json"), BOBY_DB_PATH: join(tmp, "t.sqlite"), BOBY_BROKER_GH_PATH: join(tmp, "gh") });
writeFileSync(join(tmp, "gh"), "#!/bin/sh\nexit 1\n");
chmodSync(join(tmp, "gh"), 0o755);
const { db, setSetting } = await import("../db.ts");
const { bootBroker } = await import("./boot.ts");
const tables = () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'broker%'").all().length;

it("T-GATE-1 : gate OFF → aucune table ni worker ; gate ON → instance, binaire gh figé, worker démarré une seule fois", async () => {
  assert.deepEqual([await bootBroker(() => {}), tables()], [false, 0]);
  setSetting("broker.enabled", "1");
  const errors: unknown[] = [];
  assert.equal(await bootBroker((_msg, err) => errors.push(err)), true);
  assert.equal(await bootBroker(() => {}), true);
  const { getInstanceId } = await import("./epochs.ts");
  await new Promise((r) => setTimeout(r, 50)); // premier passage (reprise) sans erreur
  assert.deepEqual([getInstanceId() !== null, tables(), errors], [true, 4, []]);
});
