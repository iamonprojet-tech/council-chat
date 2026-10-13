// T-ENV-3 et T-ENV-4 (spec 025 §2.3).
import { strict as assert } from "node:assert";
import { it } from "node:test";
import { deriveBrokerKey, hkdfSha256, signAuthorization, verifyAuthorization, type AuthorizationClaims } from "./signing.ts";

const MASTER = Buffer.alloc(32, 7);
const claims = (): AuthorizationClaims => ({
  authorization_id: "auth_1", effect_id: "eff_1", envelope_hash: "c".repeat(64), type: "individuelle",
  not_before: "2026-10-13T10:00:00.000Z", not_after: "2026-10-13T10:15:00.000Z",
  approver: { user_id: "u1", channel: "web" }, instance_id: "0123456789abcdef".repeat(2),
  key_version: 1, restore_epoch: 0, revocation_epoch: 0,
});

it("T-ENV-4 : HKDF conforme aux vecteurs de la RFC 5869 (cas 1 et 3), une clé par version", () => {
  const ikm = Buffer.alloc(22, 0x0b);
  const hex = (s: string): Buffer => Buffer.from(s, "hex");
  assert.equal(hkdfSha256(ikm, hex("000102030405060708090a0b0c"), hex("f0f1f2f3f4f5f6f7f8f9"), 42).toString("hex"),
    "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865");
  assert.equal(hkdfSha256(ikm, Buffer.alloc(0), Buffer.alloc(0), 42).toString("hex"),
    "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8");
  assert.notDeepEqual(deriveBrokerKey(MASTER, 1), deriveBrokerKey(MASTER, 2));
  assert.throws(() => deriveBrokerKey(Buffer.alloc(0), 1));
  assert.throws(() => deriveBrokerKey(MASTER, 0));
});

it("T-ENV-3 : signature invalide si instance, version, époque ou champ diffère", () => {
  const sig = signAuthorization(claims(), MASTER);
  assert.equal(verifyAuthorization(claims(), sig, MASTER), true);
  const changes: Array<Partial<AuthorizationClaims>> = [
    { instance_id: "f".repeat(32) }, { key_version: 2 }, { restore_epoch: 1 }, { revocation_epoch: 1 },
    { envelope_hash: "d".repeat(64) }, { not_after: "2026-10-13T11:15:00.000Z" }, { type: "programmee" },
    { approver: { user_id: "u2", channel: "web" } },
  ];
  for (const change of changes) assert.equal(verifyAuthorization({ ...claims(), ...change }, sig, MASTER), false);
  assert.equal(verifyAuthorization(claims(), sig, Buffer.alloc(32, 8)), false);
});

it("T-ENV-4 : refus sans exception pour une signature mal formée ou une instance absente", () => {
  const sig = signAuthorization(claims(), MASTER);
  for (const bad of ["", sig.slice(0, 62), sig.toUpperCase(), `${sig}00`]) {
    assert.equal(verifyAuthorization(claims(), bad, MASTER), false);
  }
  assert.equal(verifyAuthorization({ ...claims(), instance_id: "" }, sig, MASTER), false);
  assert.throws(() => signAuthorization({ ...claims(), type: "autre" as never }, MASTER));
});
