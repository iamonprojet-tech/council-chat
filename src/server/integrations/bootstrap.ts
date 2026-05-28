// PR-OMEGA PR-3 v0.88.0 — Bootstrap : enregistre les tools des integrations
// dans tools_registry (PR-1) pour discovery uniforme via /api/tools.
//
// Session nuit 28-mai R3 — un tool ne peut être `install_status="ready"` QUE
// si un ToolAdapter réel existe dans la gateway pour son server_id. Sinon,
// callTool() retournait error systématiquement (~74% des errors gateway en
// prod). Maintenant : ready ⇔ dispatcher existe ; sinon pending → l'Agency
// section ne propose pas ces tools aux LLMs (anti-halluc respecté).

import { listIntegrations } from "./catalog.ts";
import { upsertEntry } from "../mcp/gateway/tools_registry.ts";
import { listKnownServers } from "../mcp/gateway/gateway.ts";

let bootstrapped = false;

export function bootstrapIntegrationsTools(): { count: number; promoted: number; demoted: number } {
  if (bootstrapped) return { count: 0, promoted: 0, demoted: 0 };
  bootstrapped = true;
  // Set des server_ids qui ont un ToolAdapter dispatch réel (e2b, gmail,
  // github, tavily, filesystem, playwright, boby_local, perplexity).
  const dispatchable = new Set(listKnownServers());
  let count = 0;
  let promoted = 0; // status live ET dispatchable
  let demoted = 0;  // status live MAIS pas de dispatcher → forcé pending
  for (const spec of listIntegrations()) {
    if (spec.status === "planned") continue; // pas exposé tant que pas wired
    const hasAdapter = (dispatchable as Set<string>).has(spec.id);
    const effectiveStatus: "ready" | "pending" =
      spec.status === "live" && hasAdapter ? "ready" : "pending";
    if (spec.status === "live" && hasAdapter) promoted++;
    if (spec.status === "live" && !hasAdapter) demoted++;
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
        install_status: effectiveStatus,
        risk_level: spec.risk_level,
        requires_confirm: t.requires_confirm,
      });
      count++;
    }
  }
  return { count, promoted, demoted };
}

export function _resetBootstrapForTest(): void {
  bootstrapped = false;
}
