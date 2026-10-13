// PR-OMEGA PR-3 v0.88.0 — Bootstrap : enregistre les tools des integrations
// dans tools_registry (PR-1) pour discovery uniforme via /api/tools.
//
// 2 garde-fous combinés (union session-nuit-28mai R3 + main v0.97.2 marketplace-truth) :
//
//   1. ready ⇔ un ToolAdapter MCP réel existe pour spec.id (R3 — sinon callTool
//      retourne error systématiquement, source des 74% errors gateway prod).
//   2. ready ⇔ toutes les credentials requises sont saisies ET une sonde
//      fournisseur a réussi dans les dernières 24 h. Une clé seule reste
//      PENDING : sa présence ne prouve ni sa validité ni les permissions.
//
// install_status="ready" ne s'applique que si LES DEUX conditions sont vraies.
// Sinon "pending" → pas dans Agency section (anti-halluc respecté).

import { listIntegrations, type IntegrationSpec } from "./catalog.ts";
import { upsertEntry } from "../mcp/gateway/tools_registry.ts";
import { listKnownServers } from "../mcp/gateway/gateway.ts";
import { getCredentialValue } from "../mcp/gateway/credentials.ts";
import { getServiceHonesty } from "../mcp/gateway/service_honesty.ts";

const SINGLE_USER = "bibi";

function hasAllRequiredCreds(spec: IntegrationSpec): boolean {
  const required = spec.fields.filter((f) => f.required);
  if (required.length === 0) return true;
  return required.every((f) => {
    const v = getCredentialValue(SINGLE_USER, spec.id, f.name);
    return typeof v === "string" && v.length > 0;
  });
}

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
    // Hardening 28-mai (vraie fix Gmail invisible) — si un vrai ToolAdapter MCP
    // existe pour ce server_id, on SKIP complètement le catalog placeholder.
    // Le catalog crée des entries comme gmail.search/gmail.send avec creds
    // séparées (tools_credentials table) qui restent "pending" et POLLUENT
    // tools_registry → les LLMs voient "gmail pending" et concluent à tort
    // que Gmail n'est pas connecté, alors que mon adapter MCP a déjà inséré
    // gmail.GMAIL_FETCH_EMAILS + 10 autres en "ready".
    if (hasAdapter) {
      demoted++; // metric : on a "écarté" cette integration au profit du vrai adapter
      continue;
    }
    const credsReady = hasAllRequiredCreds(spec);
    const proofReady = getServiceHonesty(SINGLE_USER, spec.id).proof_fresh;
    const effectiveStatus: "ready" | "pending" =
      spec.status === "live" && credsReady && proofReady ? "ready" : "pending";
    if (spec.status === "live" && credsReady && proofReady) promoted++;
    if (spec.status === "live" && (!credsReady || !proofReady)) demoted++;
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
