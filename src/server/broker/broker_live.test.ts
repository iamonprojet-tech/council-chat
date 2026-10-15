// Temps réel : une action du courtier qui entre dans « À valider » ou en sort est signalée.
import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

const tmp = mkdtempSync(join(tmpdir(), "boby-broker-live-"));
Object.assign(process.env, { BOBY_KEYCHAIN_FILE: join(tmp, "vault.json"), BOBY_DB_PATH: join(tmp, "t.sqlite") });
const { db } = await import("../db.ts");
const live = await import("../live.ts");
const b = await import("./broker.ts");

let clock = Date.parse("2026-10-13T10:00:00.000Z");
b._setBrokerDepsForTest({ now: () => new Date(clock), masterKey: () => Buffer.alloc(32, 7),
  account: () => ({ provider: "github", github_user_id: 42, login: "sami", credential_id: "cred_1", credential_version: 1 }) });
const ctx = { kind: "bot" as const, user_id: "u1", bot_id: "b1", run_id: "r1", simulation: false, guard_level: "healthy" as const };
const approver = { user_id: "u1", session_id_hash: "s1", channel: "web" as const };
const hash = (id: string): string => (db.prepare("SELECT envelope_hash AS v FROM broker_effects WHERE id = ?").get(id) as { v: string }).v;
let changed = 0;
live.addLiveEmit((e) => { if (e.type === "to_validate.changed") changed += 1; });

it("proposition, doublon, refus, expiration : seules les entrées et sorties d'« À valider » sont signalées", async () => {
  const { effect_id } = await b.proposeEffect(ctx, { kind: "test.noop", payload: { note: "a" } });
  assert.equal(changed, 1, "nouvelle proposition");
  await b.proposeEffect(ctx, { kind: "test.noop", payload: { note: "a" } });
  assert.equal(changed, 1, "doublon d'une proposition vivante : rien de nouveau");
  b.decideEffect({ effect_id, approver, decision: "reject", shown_envelope_hash: hash(effect_id), render_version: 1 });
  assert.equal(changed, 2, "refusée : sort d’« À valider »");
  await b.proposeEffect(ctx, { kind: "test.noop", payload: { note: "b" } });
  clock += 25 * 3_600_000;
  changed = 0;
  await b.proposeEffect(ctx, { kind: "test.noop", payload: { note: "c" } });
  assert.equal(changed, 2, "l'ancienne expire, la nouvelle entre");
  assert.equal(b.setStatus("inconnu", "proposee", "refusee"), 0);
  assert.equal(changed, 2, "aucune ligne changée : rien n'est signalé");
});
