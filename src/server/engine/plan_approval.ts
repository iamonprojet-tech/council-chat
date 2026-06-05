// PR#3 (cerveau) — Approbation humaine du plan moteur (Phase 1 → pause → resume).
//
// Donne des dents au filet de gouvernance : quand engine.plan_approval.enabled
// est ON, le moteur PAUSE après avoir produit un plan (status
// 'awaiting_plan_approval') et attend l'approbation humaine avant d'exécuter sur
// le workspace réel (chemin executor host-spawn, audit egress NO-GO 2026-06-05).
//
// RÉUTILISE la state-machine human_confirm (HMAC + decideConfirm TOCTOU-safe) —
// aucune nouvelle table : le plan est stocké signé dans tools_pending_confirm,
// donc non-tamperable entre la proposition et l'approbation.

import {
  createPendingConfirm,
  getPendingConfirm,
  decideConfirm,
  verifyArgsSignature,
} from "../mcp/gateway/human_confirm.ts";
import { insertAuditEvent } from "../db.ts";
import { updateEngineRun, type EngineRunRow } from "./store.ts";

/** tool_id logique de la confirmation de plan (pas un vrai outil). */
export const PLAN_CONFIRM_TOOL_ID = "engine.plan";

/**
 * Crée une demande d'approbation HMAC pour `planText` et met le run en pause
 * (status='awaiting_plan_approval', confirm_id renseigné). Retourne l'id confirm.
 */
export function createPlanConfirm(
  run: EngineRunRow,
  planText: string,
  goal: string,
  user_id: string,
): string {
  const confirm = createPendingConfirm({
    user_id,
    tool_id: PLAN_CONFIRM_TOOL_ID,
    args: { run_id: run.id, plan: planText, goal },
    risk_level: "medium",
    reason: `Approbation du plan moteur — ${goal.slice(0, 120)}`,
  });
  updateEngineRun(run.id, {
    status: "awaiting_plan_approval",
    phase: "plan",
    confirm_id: confirm.id,
  });
  insertAuditEvent("engine.plan.awaiting", "engine", {
    run_id: run.id,
    confirm_id: confirm.id,
  });
  return confirm.id;
}

export interface PlanDecisionResult {
  ok: boolean;
  error?: string;
  /** Présent si approuvé : le plan signé récupéré, à réinjecter pour l'exécution. */
  approvedPlan?: string;
}

/**
 * Applique la décision (approved/denied) sur le plan d'un run en attente.
 * - Valide que le run est bien en pause d'approbation.
 * - Consomme le pending_confirm via decideConfirm (atomique, anti-double-clic).
 * - Approuvé → extrait le plan signé (à passer à runEngine en resume).
 * - Refusé → marque le run en erreur.
 */
export function decidePlan(
  run: EngineRunRow,
  user_id: string,
  decision: "approved" | "denied",
): PlanDecisionResult {
  if (run.status !== "awaiting_plan_approval" || !run.confirm_id) {
    return { ok: false, error: "run non en attente d'approbation de plan" };
  }
  // Récupère le plan signé AVANT la décision (la ligne reste lisible après).
  const pending = getPendingConfirm(run.confirm_id);
  if (!pending) {
    return { ok: false, error: "confirmation introuvable ou expirée" };
  }
  // Confirm non-pending (expiré/déjà décidé, revue Codex MEDIUM-2) : transitionne
  // le run hors de l'attente pour ne pas le laisser coincé.
  if (pending.status !== "pending") {
    updateEngineRun(run.id, {
      status: "error",
      error: `plan ${pending.status} (approbation impossible)`,
      finished_at: new Date().toISOString(),
    });
    return { ok: false, error: `confirmation ${pending.status}` };
  }
  // BINDING (revue Codex HIGH-3) : le pending DOIT être un plan moteur ET lié à CE
  // run — sinon un confirm_id retargeté pourrait faire exécuter un autre plan signé.
  if (pending.tool_id !== PLAN_CONFIRM_TOOL_ID) {
    return { ok: false, error: "la confirmation n'est pas un plan moteur" };
  }
  // ANTI-TAMPERING (revue Claude CRITICAL-1) : vérifie la signature HMAC du plan
  // stocké AVANT de l'utiliser. Empêche qu'un plan réécrit en DB entre la pause
  // et l'approbation soit exécuté. Même contrôle que la gateway MCP (routes_v2).
  let rawArgs: Record<string, unknown> = {};
  try {
    rawArgs = JSON.parse(pending.args_json) as Record<string, unknown>;
  } catch {
    return { ok: false, error: "args du plan illisibles" };
  }
  if (!verifyArgsSignature(rawArgs, pending.args_signature)) {
    insertAuditEvent("engine.plan.tampered", "engine", {
      run_id: run.id,
      confirm_id: run.confirm_id,
    });
    return { ok: false, error: "signature HMAC invalide sur le plan (tampering détecté)" };
  }
  // Le plan signé doit appartenir à CE run (cf. binding HIGH-3).
  if (rawArgs.run_id !== run.id) {
    return { ok: false, error: "la confirmation ne correspond pas à ce run" };
  }

  const dec = decideConfirm(run.confirm_id, user_id, decision);
  if (!dec.ok) return { ok: false, error: dec.error };

  if (decision === "denied") {
    updateEngineRun(run.id, {
      status: "error",
      error: "plan rejeté par l'utilisateur",
      finished_at: new Date().toISOString(),
    });
    insertAuditEvent("engine.plan.denied", "engine", {
      run_id: run.id,
      confirm_id: run.confirm_id,
    });
    return { ok: true };
  }

  const approvedPlan = typeof rawArgs.plan === "string" ? rawArgs.plan : "";
  insertAuditEvent("engine.plan.approved", "engine", {
    run_id: run.id,
    confirm_id: run.confirm_id,
  });
  return { ok: true, approvedPlan };
}
