// Frontière unique « visible ET appelable ».
//
// Depuis la centralisation, un outil n'est visible que s'il est réellement
// installé : c'est cette frontière — et elle seule — qui garantit aux appelants
// en aval que l'entrée est appelable. Les quatre statuts du registre sont donc
// éprouvés ici, ainsi que le refus des identités non propriétaires.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { isVisibleForIdentity, policyVerdict } from "./policy.ts";
import type { InstallStatus, ToolRegistryEntry } from "./tools_registry.ts";
import { upsertEntry } from "./tools_registry.ts";
import "../../test_helpers/force_test_db.ts";

function entryWith(install_status: InstallStatus): ToolRegistryEntry {
  return {
    tool_id: "boby.local.visibility_probe",
    server_id: "boby:local",
    description: "sonde de visibilité",
    required_scopes: [],
    category: "dev",
    capabilities: [],
    tags: [],
    source: "builtin",
    package_name: null,
    package_version: null,
    install_status,
    risk_level: "low",
    requires_confirm: false,
    last_seen: new Date(0).toISOString(),
    created_at: new Date(0).toISOString(),
  };
}

const BIBI = { user_id: "bibi", agent_id: "human" } as const;

test("seul le statut ready rend un outil visible pour son propriétaire", () => {
  assert.equal(isVisibleForIdentity(BIBI, entryWith("ready")), true);
  for (const status of ["pending", "failed", "disabled"] as const) {
    assert.equal(isVisibleForIdentity(BIBI, entryWith(status)), false, status);
  }
});

test("une identité étrangère ne voit rien, même un outil ready", () => {
  const foreign = { user_id: "someone-else", agent_id: "human" } as const;
  for (const status of ["ready", "pending", "failed", "disabled"] as const) {
    assert.equal(isVisibleForIdentity(foreign, entryWith(status)), false, status);
  }
});

test("policyVerdict refuse tout statut non installé avant toute autre garde", () => {
  const toolId = "boby.local.visibility_verdict";
  for (const status of ["pending", "failed", "disabled"] as const) {
    upsertEntry({
      tool_id: toolId,
      server_id: "boby:local",
      description: "sonde",
      install_status: status,
      required_scopes: [],
    });
    const verdict = policyVerdict(BIBI, toolId);
    assert.equal(verdict.allow, false, status);
    assert.equal(verdict.reason, "not visible for identity", status);
    assert.equal(verdict.requires_confirm, false, status);
  }
  upsertEntry({
    tool_id: toolId,
    server_id: "boby:local",
    description: "sonde",
    install_status: "ready",
    required_scopes: [],
  });
  assert.equal(policyVerdict(BIBI, toolId).allow, true);
});
