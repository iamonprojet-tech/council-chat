// Tests du containment egress — logique PURE + sondes INJECTÉES (0 systemctl réel,
// 0 spawn). Verrouille : flag défaut OFF, évaluation infra, FAIL-CLOSED quand le
// containment n'est pas vérifié. Le flag reste de l'observabilité (l'enforcement
// réel = le drop-in systemd, non testé ici).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isEgressEnabled,
  evaluateEgressInfra,
  probeEgressInfra,
  assertEgressInfraUp,
  EgressContainmentError,
  EGRESS_DROPIN_PATH,
} from "./egress.ts";

// ── isEgressEnabled : défaut OFF (env-fallback, settings temp = null) ────────
test("isEgressEnabled : défaut OFF quand ni setting ni env", () => {
  delete process.env.SANDBOX_EGRESS_ENABLED;
  assert.equal(isEgressEnabled(), false);
});

test("isEgressEnabled : env SANDBOX_EGRESS_ENABLED=true → ON (fallback hors-app)", () => {
  process.env.SANDBOX_EGRESS_ENABLED = "true";
  try {
    assert.equal(isEgressEnabled(), true);
  } finally {
    delete process.env.SANDBOX_EGRESS_ENABLED;
  }
});

test("isEgressEnabled : env =1 accepté aussi (cohérence flags repo)", () => {
  process.env.SANDBOX_EGRESS_ENABLED = "1";
  try {
    assert.equal(isEgressEnabled(), true);
  } finally {
    delete process.env.SANDBOX_EGRESS_ENABLED;
  }
});

// ── evaluateEgressInfra : pure ──────────────────────────────────────────────
test("evaluateEgressInfra : drop-in absent → down", () => {
  const v = evaluateEgressInfra({ dropinPresent: false, ipDenyConfigured: true });
  assert.equal(v.up, false);
  assert.match(v.reason, /drop-in absent/);
});

test("evaluateEgressInfra : IPAddressDeny non configuré → down", () => {
  const v = evaluateEgressInfra({ dropinPresent: true, ipDenyConfigured: false });
  assert.equal(v.up, false);
  assert.match(v.reason, /IPAddressDeny/);
});

test("evaluateEgressInfra : drop-in + IPAddressDeny → up", () => {
  const v = evaluateEgressInfra({ dropinPresent: true, ipDenyConfigured: true });
  assert.equal(v.up, true);
});

// ── probeEgressInfra : sondes injectées (parse systemctl) ───────────────────
test("probeEgressInfra : parse IPAddressDeny=any → configuré", () => {
  const probe = probeEgressInfra({
    fileExists: (p) => p === EGRESS_DROPIN_PATH,
    systemctlShow: () => "IPAddressDeny=any\n",
  });
  assert.deepEqual(probe, { dropinPresent: true, ipDenyConfigured: true });
});

test("probeEgressInfra : IPAddressDeny= vide → non configuré", () => {
  const probe = probeEgressInfra({
    fileExists: () => true,
    systemctlShow: () => "IPAddressDeny=\n",
  });
  assert.equal(probe.ipDenyConfigured, false);
});

test("probeEgressInfra : IPAddressDeny=127.0.0.0/8 (deny restreint) → NON containment (finding Codex)", () => {
  const probe = probeEgressInfra({
    fileExists: () => true,
    systemctlShow: () => "IPAddressDeny=127.0.0.0/8\n",
  });
  assert.equal(probe.ipDenyConfigured, false); // faux vert refusé : pas un deny-all
});

test("probeEgressInfra : IPAddressDeny=0.0.0.0/0 ::/0 (forme expansée de any) → containment", () => {
  const probe = probeEgressInfra({
    fileExists: () => true,
    systemctlShow: () => "IPAddressDeny=0.0.0.0/0 ::/0\n",
  });
  assert.equal(probe.ipDenyConfigured, true);
});

test("probeEgressInfra : IPAddressDeny=0.0.0.0/0 SEUL (IPv6 ouvert) → NON containment (Codex audit max)", () => {
  const probe = probeEgressInfra({
    fileExists: () => true,
    systemctlShow: () => "IPAddressDeny=0.0.0.0/0\n",
  });
  assert.equal(probe.ipDenyConfigured, false); // 0.0.0.0/0 sans ::/0 = fuite IPv6
});

test("probeEgressInfra : deny=any MAIS IPAddressAllow=::/0 → NON containment (Allow gagne)", () => {
  const probe = probeEgressInfra({
    fileExists: () => true,
    systemctlShow: () => "IPAddressDeny=any\nIPAddressAllow=::/0\n",
  });
  assert.equal(probe.ipDenyConfigured, false); // allow-all v6 ré-ouvre la sortie
});

test("probeEgressInfra : deny=any MAIS IPAddressAllow=0.0.0.0/0 → NON containment", () => {
  const probe = probeEgressInfra({
    fileExists: () => true,
    systemctlShow: () => "IPAddressDeny=any\nIPAddressAllow=0.0.0.0/0\n",
  });
  assert.equal(probe.ipDenyConfigured, false);
});

test("probeEgressInfra : deny-all + IPAddressAllow restreint (10.0.0.0/8) → containment OK", () => {
  const probe = probeEgressInfra({
    fileExists: () => true,
    systemctlShow: () => "IPAddressDeny=0.0.0.0/0 ::/0\nIPAddressAllow=10.0.0.0/8\n",
  });
  assert.equal(probe.ipDenyConfigured, true); // un allow restreint ne ré-ouvre pas tout
});

test("probeEgressInfra : drop-in absent détecté", () => {
  const probe = probeEgressInfra({
    fileExists: () => false,
    systemctlShow: () => "IPAddressDeny=any\n",
  });
  assert.equal(probe.dropinPresent, false);
});

// ── assertEgressInfraUp : FAIL-CLOSED ───────────────────────────────────────
test("assertEgressInfraUp : containment absent → throw EgressContainmentError", () => {
  assert.throws(
    () => assertEgressInfraUp("claude", { fileExists: () => false, systemctlShow: () => "" }),
    (e) => e instanceof EgressContainmentError,
  );
});

test("assertEgressInfraUp : containment vérifié → ne throw pas", () => {
  assert.doesNotThrow(() =>
    assertEgressInfraUp("claude", {
      fileExists: () => true,
      systemctlShow: () => "IPAddressDeny=any\n",
    }),
  );
});
