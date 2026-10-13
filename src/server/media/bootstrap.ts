// PR-OMEGA PR-2 v0.87.0 — Bootstrap : enregistre les modèles media comme
// tools dans la gateway PR-1 (tools_registry).
//
// Chaque modèle devient un tool "media.<model_id>" de la catégorie media.
// requires_confirm=true pour les modèles haut coût (>$0.15/s ou >$0.10/img)
// pour respecter le human-in-the-loop sur dépenses notables.

import { listAllModels } from "./catalog.ts";
import { upsertEntry } from "../mcp/gateway/tools_registry.ts";

let bootstrapped = false;

export function bootstrapMediaModels(): { count: number } {
  if (bootstrapped) return { count: 0 };
  bootstrapped = true;
  let count = 0;
  for (const m of listAllModels()) {
    const expensive =
      m.cost_unit_kind === "per_second" ? m.cost_unit >= 0.15 : m.cost_unit >= 0.10;
    upsertEntry({
      tool_id: `media.${m.id}`,
      server_id: "media",
      description: `${m.display_name} (${m.vendor}) — ${m.type}, $${m.cost_unit}/${
        m.cost_unit_kind === "per_second" ? "s" : "image"
      }${m.notes ? ` — ${m.notes}` : ""}`,
      required_scopes: ["media:generate"],
      category: "media",
      capabilities: ["external_write", "credential_required", "monetary"],
      tags: ["media", m.type, m.provider, m.vendor.toLowerCase(), m.tier],
      source: "builtin",
      package_name: null,
      // Le dispatcher autoritaire ne sait pas encore exécuter server_id=media.
      // Rester PENDING évite de proposer aux agents un outil condamné à échouer.
      install_status: "pending",
      risk_level: m.cost_unit_kind === "per_second" && m.cost_unit >= 0.20 ? "high" : "medium",
      requires_confirm: expensive,
    });
    count++;
  }
  return { count };
}

export function _resetBootstrapForTest(): void {
  bootstrapped = false;
}
