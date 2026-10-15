// Session nuit 28-mai — Auto-approve tier pour workflows read-only.
//
// Aujourd'hui, chaque workflow proposé par une IA est `pending_approval` et
// exige un clic Bibi. Pour les chaînes 100% lecture (tavily.search × N,
// filesystem.read_text_file × N, perplexity.deep_research × N), c'est de la
// friction pure sans gain de sécurité.
//
// Critère auto-approve (conservateur, fail-safe par défaut) :
//   1. CHAQUE step a un tool_id présent dans tools_registry (sinon : pending)
//   2. CHAQUE step a risk_level === "low"
//   3. CHAQUE step a requires_confirm === false
//   4. CHAQUE step a capabilities ⊂ {external_read, rate_limited, credential_required}
//      → AUCUNE capability dans {external_write, monetary, irreversible}
//   5. AUCUN step `external_read` (canal sortant : query vers un service externe)
//      ne CONSOMME la sortie d'un step amont (depends_on vide) — sinon une donnée
//      amont sensible pourrait fuir dans le paramètre sortant (audit 2026-06-15 F6).
//
// Si UN SEUL step viole une condition, le workflow reste pending_approval
// (chaîne mixte = friction acceptable, on garde le clic Bibi).
//
// L'audit log `workflow.auto_approved` trace la décision : tool_ids + raison
// invoquée. Bibi peut auditer après coup via /api/workflows/:id/audit.

import { getEntry, type ToolRegistryEntry } from "../mcp/gateway/tools_registry.ts";
import type { WorkflowStepSpec } from "./types.ts";

/** Capabilities qui interdisent l'auto-approve (any → blocks). */
const BLOCKING_CAPABILITIES = new Set([
  "external_write",
  "monetary",
  "irreversible",
]);

export interface AutoApproveDecision {
  ok: boolean;
  reason: string;
  /** Tools qui ont causé le refus, si ok=false. */
  blockers?: Array<{ tool_id: string; reason: string }>;
}

/**
 * Décision pure : ce DAG est-il safe pour auto-approve sans clic Bibi ?
 *
 * Strict par défaut. Retourne `ok: true` UNIQUEMENT si chaque step passe
 * toutes les conditions. La moindre incertitude → ok: false (pending_approval
 * reste le comportement par défaut, qui demande approval explicite).
 */
export function canAutoApprove(dag: WorkflowStepSpec[]): AutoApproveDecision {
  if (dag.length === 0) {
    return { ok: false, reason: "empty DAG" };
  }

  const blockers: Array<{ tool_id: string; reason: string }> = [];

  for (const step of dag) {
    const entry: ToolRegistryEntry | null = getEntry(step.tool_id);
    if (!entry) {
      blockers.push({ tool_id: step.tool_id, reason: "tool absent du registry (fail-safe)" });
      continue;
    }
    if (step.requires_confirm === true) {
      blockers.push({ tool_id: step.tool_id, reason: "requires_confirm=true sur ce step" });
      continue;
    }
    if (entry.requires_confirm === true) {
      blockers.push({ tool_id: step.tool_id, reason: "registry impose requires_confirm" });
      continue;
    }
    if (entry.risk_level !== "low") {
      blockers.push({
        tool_id: step.tool_id,
        reason: `risk_level=${entry.risk_level} (auto-approve exige low)`,
      });
      continue;
    }
    const caps = entry.capabilities ?? [];
    const blocking = caps.filter((c) => BLOCKING_CAPABILITIES.has(c));
    if (blocking.length > 0) {
      blockers.push({
        tool_id: step.tool_id,
        reason: `capabilities bloquantes: ${blocking.join(", ")}`,
      });
      continue;
    }
    // Audit sécu 2026-06-15 (F6) : un outil qui APPELLE un service externe a un
    // canal SORTANT — ses args partent vers ce service. Si ce step CONSOMME la
    // sortie d'un step amont (depends_on non vide), une donnée amont
    // potentiellement sensible (ex: contenu d'un fichier lu) peut fuir dans ce
    // paramètre sortant. On REFUSE l'auto-approve d'une telle chaîne (le clic Bibi
    // reste). Marqueurs d'« appel externe » selon le chemin de registre :
    //   - `credential_required` : gateway bootstrap (tavily/perplexity/brave,
    //     gmail/github reads) — ces outils n'ont PAS `external_read` (cf.
    //     bootstrap.ts), keyer dessus seul raterait les vrais outils d'exfil ;
    //   - `external_read` : catalogue integrations (intégrations marketplace).
    // Des lectures INDÉPENDANTES (depends_on vide) restent auto-approuvables ; une
    // chaîne 100% locale (filesystem→filesystem, sans credential) aussi.
    const isOutbound = caps.includes("external_read") || caps.includes("credential_required");
    if (isOutbound && step.depends_on.length > 0) {
      blockers.push({
        tool_id: step.tool_id,
        reason: "appel externe (canal sortant) alimenté par un step amont — risque d'exfil",
      });
      continue;
    }
  }

  if (blockers.length > 0) {
    return {
      ok: false,
      reason: `${blockers.length} step(s) bloquant(s)`,
      blockers,
    };
  }

  return {
    ok: true,
    reason: `${dag.length} step(s) tous risk=low + read-only + no requires_confirm`,
  };
}
