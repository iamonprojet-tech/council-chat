import type { WorkOrder } from "../workorder.ts";

export type CageExecutor = WorkOrder["executor"];

/**
 * Le probe historique exécutait `docker run` hors lease lifecycle. Tant que ce
 * probe et tous ses appels ne passent pas par le journal causal commun, la cage
 * WorkOrder reste fermée par construction.
 *
 * LOT FUTUR — l'implémentation Docker rootless de la cage (probe daemon,
 * runner en cage, gardes d'intégrité `.git` et budget worktree) est
 * RETIRÉE de cette release : elle était dormante derrière ce drapeau, sans
 * aucun appelant produit atteignable. Le recâblage de la cage sur la frontière
 * lifecycle (lease + journal causal) est reporté à un lot ultérieur et devra
 * réintroduire l'implémentation avec ses tests, sous PR humaine.
 *
 * Ce qui reste ici est l'API minimale du contrat fail-closed : tout préflight
 * d'isolation sandbox est refusé avec le code `lifecycle_unwired`, sans qu'il
 * existe le moindre chemin de code vers Docker.
 */
export const EXECUTOR_CAGE_LIFECYCLE_WIRED = false;

const CAGE_UNWIRED_REASON = "cage WorkOrder désactivée : frontière Docker lifecycle non migrée";

export interface ExecutorCageProbe {
  ok: false;
  code: "lifecycle_unwired";
  reason: string;
  executor: CageExecutor;
}

/**
 * Refus inconditionnel. Aucune branche, aucun paramètre d'injection, aucune
 * dépendance Docker : la cage ne peut pas s'ouvrir parce qu'elle n'existe plus
 * dans cette release.
 */
export function probeExecutorCage(executor: CageExecutor): ExecutorCageProbe {
  return { ok: false, code: "lifecycle_unwired", reason: CAGE_UNWIRED_REASON, executor };
}

export function preflightExecutorCage(
  executor: CageExecutor,
): { ok: false; probes: ExecutorCageProbe[]; error: string } {
  const probe = probeExecutorCage(executor);
  return { ok: false, probes: [probe], error: `${probe.executor} : ${probe.reason}` };
}
