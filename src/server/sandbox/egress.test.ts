// Tests du containment egress per-subprocess (refonte 7-juin) — logique PURE + sondes
// INJECTÉES (0 systemctl/sudo réel, 0 spawn). Verrouille : flag défaut OFF, builders de
// spawn/stop/scope contenus, évaluation infra (slice+wrapper+self-test), FAIL-CLOSED.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isEgressEnabled,
  evaluateEgressInfra,
  probeEgressInfra,
  assertEgressInfraUp,
  EgressContainmentError,
  agentScopeName,
  buildContainedSpawn,
  buildStopCommand,
  AGENT_EGRESS_WRAPPER,
  AGENT_EGRESS_SLICE,
} from "./egress.ts";

// ── isEgressEnabled : défaut OFF ────────────────────────────────────────────
test("isEgressEnabled : défaut OFF quand ni setting ni env", () => {
  delete process.env.SANDBOX_EGRESS_ENABLED;
  assert.equal(isEgressEnabled(), false);
});

test("isEgressEnabled : env true/1 → ON (fallback hors-app)", () => {
  for (const v of ["true", "1"]) {
    process.env.SANDBOX_EGRESS_ENABLED = v;
    try { assert.equal(isEgressEnabled(), true); } finally { delete process.env.SANDBOX_EGRESS_ENABLED; }
  }
});

// ── builders PURS : scope / spawn contenu / stop ────────────────────────────
test("agentScopeName : format strict matché par la regex du wrapper", () => {
  const s = agentScopeName("abc-123_DEF");
  assert.equal(s, "boby-agent-abc-123_DEF.scope");
  assert.match(s, /^boby-agent-[A-Za-z0-9_-]{1,40}\.scope$/);
});

test("agentScopeName : sanitize les caractères interdits (anti-injection unit)", () => {
  const s = agentScopeName("../evil; rm -rf /\n");
  assert.match(s, /^boby-agent-[A-Za-z0-9_-]{1,40}\.scope$/); // pas de ./;/espace/newline
  assert.ok(!/[^A-Za-z0-9_.-]/.test(s));
});

test("agentScopeName : token vide → fallback 'run'", () => {
  assert.equal(agentScopeName(""), "boby-agent-run.scope");
});

test("buildContainedSpawn : sudo -n wrapper --unit <scope> -- claude <args>", () => {
  const { cmd, argv } = buildContainedSpawn("claude", ["-p", "--foo"], "boby-agent-x.scope");
  assert.equal(cmd, "sudo");
  assert.deepEqual(argv, ["-n", AGENT_EGRESS_WRAPPER, "--unit", "boby-agent-x.scope", "--", "claude", "-p", "--foo"]);
});

test("buildStopCommand : sudo -n wrapper --stop <scope>", () => {
  const { cmd, argv } = buildStopCommand("boby-agent-x.scope");
  assert.equal(cmd, "sudo");
  assert.deepEqual(argv, ["-n", AGENT_EGRESS_WRAPPER, "--stop", "boby-agent-x.scope"]);
});

// ── evaluateEgressInfra : PURE (wrapper sécurisé + slice + allowlist + self-test) ─
const FULL = { wrapperSecure: true, sliceDenyConfigured: true, anthropicAllowed: true, selfTestOk: true };

test("evaluateEgressInfra : wrapper non sécurisé → down", () => {
  const v = evaluateEgressInfra({ ...FULL, wrapperSecure: false });
  assert.equal(v.up, false);
  assert.match(v.reason, /wrapper egress absent ou non sécurisé/);
});

test("evaluateEgressInfra : slice deny non configuré → down", () => {
  const v = evaluateEgressInfra({ ...FULL, sliceDenyConfigured: false });
  assert.equal(v.up, false);
  assert.match(v.reason, new RegExp(AGENT_EGRESS_SLICE));
});

test("evaluateEgressInfra : allowlist Anthropic absente → down (claude cassé)", () => {
  const v = evaluateEgressInfra({ ...FULL, anthropicAllowed: false });
  assert.equal(v.up, false);
  assert.match(v.reason, /Anthropic/);
});

test("evaluateEgressInfra : self-test KO → down (eBPF/sudo)", () => {
  const v = evaluateEgressInfra({ ...FULL, selfTestOk: false });
  assert.equal(v.up, false);
  assert.match(v.reason, /self-test/);
});

test("evaluateEgressInfra : tout vert → up", () => {
  assert.equal(evaluateEgressInfra(FULL).up, true);
});

// ── probeEgressInfra : sondes injectées (parse systemctl slice + self-test) ──
const sliceOK = "IPAddressDeny=any\nIPAddressAllow=localhost 160.79.104.0/21 2607:6bc0::/32\n";

test("probeEgressInfra : wrapper sécurisé + slice deny+Anthropic + self-test → up", () => {
  const probe = probeEgressInfra({
    wrapperSecure: () => true,
    systemctlShow: () => sliceOK,
    selfTest: () => true,
  });
  assert.deepEqual(probe, { wrapperSecure: true, sliceDenyConfigured: true, anthropicAllowed: true, selfTestOk: true });
});

test("probeEgressInfra : slice 0.0.0.0/0 SEUL (IPv6 ouvert) → non configuré", () => {
  const probe = probeEgressInfra({
    wrapperSecure: () => true,
    systemctlShow: () => "IPAddressDeny=0.0.0.0/0\nIPAddressAllow=160.79.104.0/21 2607:6bc0::/32\n",
    selfTest: () => true,
  });
  assert.equal(probe.sliceDenyConfigured, false);
});

test("probeEgressInfra : deny=any MAIS IPAddressAllow contient ::/0 → non configuré (allow gagne)", () => {
  const probe = probeEgressInfra({
    wrapperSecure: () => true,
    systemctlShow: () => "IPAddressDeny=any\nIPAddressAllow=::/0 160.79.104.0/21\n",
    selfTest: () => true,
  });
  assert.equal(probe.sliceDenyConfigured, false);
});

test("probeEgressInfra : Anthropic CIDR manquant → anthropicAllowed false", () => {
  const probe = probeEgressInfra({
    wrapperSecure: () => true,
    systemctlShow: () => "IPAddressDeny=any\nIPAddressAllow=localhost\n", // pas d'Anthropic
    selfTest: () => true,
  });
  assert.equal(probe.anthropicAllowed, false);
});

test("probeEgressInfra : self-test NON lancé si infra de base KO (pas de sudo inutile)", () => {
  let called = false;
  const probe = probeEgressInfra({
    wrapperSecure: () => false, // wrapper KO
    systemctlShow: () => sliceOK,
    selfTest: () => { called = true; return true; },
  });
  assert.equal(probe.selfTestOk, false);
  assert.equal(called, false, "self-test (sudo) ne doit pas tourner si l'infra de base manque");
});

// ── assertEgressInfraUp : FAIL-CLOSED ───────────────────────────────────────
test("assertEgressInfraUp : infra absente → throw EgressContainmentError", () => {
  assert.throws(
    () => assertEgressInfraUp("claude", { wrapperSecure: () => false, systemctlShow: () => "", selfTest: () => false }),
    (e) => e instanceof EgressContainmentError,
  );
});

test("assertEgressInfraUp : infra complète → ne throw pas", () => {
  assert.doesNotThrow(() =>
    assertEgressInfraUp("claude", {
      wrapperSecure: () => true,
      systemctlShow: () => sliceOK,
      selfTest: () => true,
    }),
  );
});
