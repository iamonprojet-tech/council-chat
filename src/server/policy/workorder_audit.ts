// Policy Engine en mode CONSULTATIF sur l'approbation d'un work order.
//
// Gate `workorder.policy.enabled` (défaut OFF → aucun changement). Gate ON :
// à chaque approbation, le WO est évalué (niveau L1) et le verdict est écrit
// dans l'audit (`workorder.policy`). La décision humaine n'est JAMAIS modifiée :
// les motifs « sujet sensible » (prod, token, supprimer…) produisent trop de
// faux positifs pour bloquer sans mesure préalable sur l'historique.

import { getSetting, getWorkOrder, insertAuditEvent } from "../db.ts";
import { log } from "../logger.ts";
import { validateWorkOrder, type WorkOrder } from "../workorder.ts";
import { evaluateWorkOrder } from "./engine.ts";
import type { PolicyEvaluation } from "./types.ts";

export function isWorkOrderPolicyEnabled(): boolean {
  return getSetting("workorder.policy.enabled") === "true";
}

/**
 * Évalue et audite le WO `id` si la gate est ON. Ne lève jamais : renvoie
 * null si la gate est OFF, si le WO est introuvable ou n'est pas un work order
 * complet (ex. WO de projet au payload vide), ou en cas d'erreur.
 */
export function auditWorkOrderPolicy(id: string): PolicyEvaluation | null {
  if (!isWorkOrderPolicyEnabled()) return null;
  try {
    const row = getWorkOrder(id);
    if (!row) return null;
    const payload: unknown = JSON.parse(row.payload);
    if (!validateWorkOrder(payload).ok) return null;
    const evaluation = evaluateWorkOrder(payload as WorkOrder, { level: "L1" });
    const verdict = evaluation.verdict;
    insertAuditEvent("workorder.policy", "system", {
      workOrderId: id,
      level: evaluation.level,
      decision: verdict.decision,
      blockingRules: verdict.decision === "refuse" ? verdict.blockingRules : [],
      hits: evaluation.hits.map((h) => ({ ruleId: h.ruleId, severity: h.severity })),
    });
    return evaluation;
  } catch (err) {
    log("error", { msg: "workorder.policy evaluation failed", workOrderId: id, error: String(err) });
    return null;
  }
}
