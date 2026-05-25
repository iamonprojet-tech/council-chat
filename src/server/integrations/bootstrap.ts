// PR-OMEGA PR-3 v0.88.0 — Bootstrap : enregistre les tools des integrations
// dans tools_registry (PR-1) pour discovery uniforme via /api/tools.

import { listIntegrations } from "./catalog.ts";
import { upsertEntry } from "../mcp/gateway/tools_registry.ts";

let bootstrapped = false;

export function bootstrapIntegrationsTools(): { count: number } {
  if (bootstrapped) return { count: 0 };
  bootstrapped = true;
  let count = 0;
  for (const spec of listIntegrations()) {
    if (spec.status === "planned") continue; // pas exposé tant que pas wired
    for (const t of spec.tools) {
      const fullId = t.name.includes(".") ? t.name : `${spec.id}.${t.name}`;
      upsertEntry({
        tool_id: fullId,
        server_id: spec.id,
        description: t.description,
        required_scopes: [],
        category: spec.category,
        capabilities: spec.capabilities as ("monetary" | "irreversible" | "external_write" | "external_read" | "credential_required" | "rate_limited")[],
        tags: ["integration", spec.id, spec.vendor.toLowerCase()],
        source: "builtin",
        package_name: null,
        install_status: spec.status === "live" ? "ready" : "pending",
        risk_level: spec.risk_level,
        requires_confirm: t.requires_confirm,
      });
      count++;
    }
  }
  return { count };
}

export function _resetBootstrapForTest(): void {
  bootstrapped = false;
}
