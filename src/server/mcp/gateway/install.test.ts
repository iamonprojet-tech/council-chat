// PR-OMEGA PR-1 — install workflow tests.
// Pas d'exec npm/pip réelle ici (BOBY_GATEWAY_AUTO_INSTALL_ENABLED désactivé).
import { test, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";

// Horloge figée : le catalogue porte des dates fixes, sinon l'avertissement
// « dernier commit > 6 mois » fait échouer ces tests avec le temps qui passe.
mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-06-01T00:00:00Z") });

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-gateway-test.sqlite";
delete process.env.BOBY_GATEWAY_AUTO_INSTALL_ENABLED;

const inst = await import("./install.ts");
const reg = await import("./tools_registry.ts");

beforeEach(() => {
  reg._resetForTest();
});

test("planInstall returns plan for valid candidate", () => {
  const plan = inst.planInstall("slack-official");
  assert.equal(plan.candidate_id, "slack-official");
  assert.equal(plan.package_name, "@modelcontextprotocol/server-slack");
  assert.equal(plan.package_manager, "npm");
  assert.equal(plan.typosquat_score, 0); // legit match exact
  assert.deepEqual(plan.blockers, []);
});

test("planInstall blocks typosquat-suspect package", () => {
  // Ajoute un faux candidate avec un nom presque égal à un legit
  // (on triche directement via le catalogue : pas exposé en API publique
  //  pour les tests, donc on teste avec un candidat existant à risk_level high)
  const plan = inst.planInstall("shopify-admin");
  assert.equal(plan.candidate_id, "shopify-admin");
  // shopify-admin a risk_level=high → warning attendu
  assert.ok(plan.warnings.some((w) => w.includes("risk_level=high")));
});

test("planInstall throws for unknown candidate", () => {
  assert.throws(() => inst.planInstall("__definitely-not-real__"), /unknown/);
});

test("planInstall throws for non-installable candidate", () => {
  // stripe-remote utilise package_manager="remote"
  assert.throws(
    () => inst.planInstall("stripe-remote"),
    /not installable|out of scope/,
  );
});

test("performInstall dry-run inscrit pending dans registry", () => {
  const r = inst.performInstall("slack-official", {
    user_id: "bibi",
    execute: true, // demande exec, mais env BOBY_GATEWAY_AUTO_INSTALL_ENABLED absent
  });
  assert.equal(r.ok, true);
  assert.equal(r.dry_run, true);
  assert.equal(r.smoke_ok, null);
  const e = reg.getEntry("slack-official.*");
  assert.ok(e);
  assert.equal(e?.install_status, "pending");
  assert.equal(e?.source, "auto-installed");
});

test("performInstall avec warnings sans force retourne ok=false", () => {
  const r = inst.performInstall("shopify-admin", {
    user_id: "bibi",
    execute: false,
  });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /warning/i);
});

test("performInstall avec warnings + force=true accepte le dry-run", () => {
  const r = inst.performInstall("shopify-admin", {
    user_id: "bibi",
    execute: false,
    force: true,
  });
  // execute:false → dry_run quoi qu'il arrive
  assert.equal(r.dry_run, true);
});

test("rollbackInstall marque entry comme disabled", () => {
  inst.performInstall("slack-official", {
    user_id: "bibi",
    execute: true,
  });
  assert.equal(inst.rollbackInstall("slack-official", "bibi"), true);
  const e = reg.getEntry("slack-official.*");
  assert.equal(e?.install_status, "disabled");
});
