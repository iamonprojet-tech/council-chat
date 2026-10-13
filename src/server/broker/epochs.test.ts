// Spec 025 §2, §3.1-3.2, §3.6 : tables, transitions et époques hors base.
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

const tmp = mkdtempSync(join(tmpdir(), "boby-broker-vault-")); // base et coffre propres : le runner partage BOBY_DB_PATH par dossier
Object.assign(process.env, { BOBY_KEYCHAIN_FILE: join(tmp, "vault.json"), BOBY_DB_PATH: join(tmp, "t.sqlite") });
const { db } = await import("../db.ts");
const { setSecret } = await import("../keychain.ts");
const ep = await import("./epochs.ts");
const { canTransitionEffect, canTransitionExecution } = await import("./types.ts");

it("coffre : instance tirée une fois, compteurs monotones, valeur illisible refusée", () => {
  assert.equal(ep.getInstanceId(), null);
  const id = ep.ensureInstanceId();
  assert.equal(ep.ensureInstanceId(), id);
  setSecret("broker.instance_id", "abimé");
  assert.throws(() => ep.ensureInstanceId());
  assert.deepEqual([ep.nextBrokerSeq(), ep.nextBrokerSeq(), ep.readBrokerSeq()], [1, 2, 2]);
  assert.deepEqual([ep.bumpRestoreEpoch(), ep.readRestoreEpoch()], [1, 1]);
  setSecret("broker.seq", "-3");
  assert.throws(() => ep.nextBrokerSeq());
  writeFileSync(process.env.BOBY_KEYCHAIN_FILE!, "{"); // coffre tronqué : refus, jamais une remise à zéro
  for (const f of [ep.readBrokerSeq, ep.nextBrokerSeq, ep.bumpRestoreEpoch, ep.ensureInstanceId]) assert.throws(f);
  assert.equal(readFileSync(process.env.BOBY_KEYCHAIN_FILE!, "utf8"), "{");
});

it("base : rembobinage sur tout écart (écart de 1 compris), époque de révocation, rotation de clé", () => {
  assert.equal(ep.isRewound(0, ep.maxExecutionSeq()), false);
  assert.deepEqual([ep.isRewound(5, 5), ep.isRewound(6, 5), ep.isRewound(4, 5)], [false, true, true]);
  assert.deepEqual([ep.readRevocationEpoch(), ep.readKeyVersion(), ep.bumpRevocationEpoch()], [0, 1, 1]);
  assert.deepEqual([ep.rotateKeyVersion(), ep.readRevocationEpoch()], [2, 2]);
});

it("tables : une proposition vivante par clé, une autorisation active par effet, une exécution par autorisation", () => {
  const eff = db.prepare(`INSERT INTO broker_effects (id, kind, kind_version, payload_json, target_json, account_json,
    origin_json, simulation, render_version, envelope_hash, dedup_key, status, created_at, expires_at)
    VALUES (?, 't', 1, '{}', '{}', '{}', '{}', 0, 1, 'h', 'k1', ?, 'a', 'b')`);
  eff.run("eff_a", "proposee");
  assert.throws(() => eff.run("eff_b", "a_trancher"), /UNIQUE/);
  eff.run("eff_c", "refusee");
  const auth = db.prepare(`INSERT INTO broker_authorizations (id, effect_id, envelope_hash, type, not_before, not_after,
    approver_json, instance_id, key_version, restore_epoch, revocation_epoch, signature, status, created_at)
    VALUES (?, 'eff_a', 'h', 'individuelle', 'a', 'b', '{}', 'i', 1, 0, 0, 's', ?, 'a')`);
  auth.run("auth_1", "active");
  assert.throws(() => auth.run("auth_2", "active"), /UNIQUE/);
  const exe = db.prepare(`INSERT INTO broker_executions (id, authorization_id, effect_id, seq, state, worker_id,
    lease_gen, lease_until, reserved_at) VALUES (?, 'auth_1', 'eff_a', ?, 'reservee', 'w', 1, 'x', 'a')`);
  exe.run("exe_1", 1);
  assert.throws(() => exe.run("exe_2", 2), /UNIQUE/);
  assert.equal(ep.maxExecutionSeq(), 1);
});

it("transitions : « Refaire » passe par un accord, aucune reprise ne recrée d'appel", () => {
  assert.deepEqual([canTransitionEffect("a_trancher", "approuvee"), canTransitionEffect("executee", "approuvee"),
    canTransitionEffect("incertaine", "en_execution"), canTransitionExecution("reservee", "appel_parti"),
    canTransitionExecution("appel_parti", "echec_sans_effet")], [true, false, false, true, false]);
  for (const from of ["appel_parti", "reponse_recue", "incertaine", "confirmee"] as const) {
    assert.equal(canTransitionExecution(from, "appel_parti") || canTransitionExecution(from, "reservee"), false);
  }
});
