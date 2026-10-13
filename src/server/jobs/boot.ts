// Réconciliation des jobs au démarrage.
//
// Le dépôt a déjà ce patron partout (`reconcileEngineRunsAtBoot`,
// `reconcileStaleAttempts`, `reconcileProjectsAtBoot`…) mais rien n'existait
// côté `jobs/`. Trois rattrapages y sont nécessaires, tous issus de la
// validation contradictoire du 2026-08-20 :
//
//  1. **Compteurs orphelins.** Un job repris puis re-gaté héritait du compteur
//     de son cycle précédent et repartait en quarantaine trop tôt.
//  2. **Approvals d'un job gelé.** La mise en quarantaine expire les approvals
//     ouvertes du job, mais un crash entre l'écriture durable `FROZEN` et cette
//     expiration laissait un clavier inline vivant côté Telegram. Le boot
//     rattrape : c'est ce qui rend la séquence sûre malgré l'absence
//     d'atomicité entre les deux écritures.
//  3. **Politique de bascule.** Les quarantaines ATTENDUES de la release sont
//     acquittées, de façon idempotente. Si la politique est absente, illisible
//     ou périmée, **aucun** acquittement n'est posé : le candidat démarre
//     dégradé et la gate refuse la bascule. C'est le sens fail-closed correct.
//  4. **Décisions d'approval enregistrées mais pas appliquées.** Le registre
//     `approval_applications` rendait l'écart visible, mais rien ne le
//     refermait : une ligne `intended`/`failed` n'avançait qu'au prochain clic
//     humain, et une ligne `applying` laissée par un process mort n'était plus
//     réclamable du tout. Le rattrapage rejoue ici le chemin d'application, et
//     ne laisse en sortie que `applied` ou `failed` avec un motif écrit.

import { invalidateDegradationCache, isDegraded } from "../health/degradation.ts";
import { expireOpenApprovalsForRef } from "../telegram/approvals.ts";
import {
  applyQuarantinePolicy,
  loadQuarantinePolicy,
  type PolicyApplication,
} from "../deploy/quarantine_policy.ts";
import {
  listActiveQuarantines,
  reconcileAdvanceStateAtBoot,
} from "./quarantine.ts";
import {
  reconcileApprovalApplicationsAtBoot,
  type ApprovalReconcileReport,
} from "./approval_reconcile.ts";

export interface JobsBootReport {
  /** Compteurs d'avancement supprimés parce que le job a changé de phase. */
  advanceStatesPruned: number;
  /** Approvals encore ouvertes sur un job gelé, expirées au rattrapage. */
  approvalsExpired: string[];
  /** Nombre de quarantaines actives constatées. */
  quarantined: number;
  /** Décisions d'approval rattrapées : appliquées, déjà appliquées, ou refusées. */
  approvals: ApprovalReconcileReport;
  /** Application de la politique de bascule, ou null si elle n'a pas pu l'être. */
  policy: PolicyApplication | null;
  /** Message d'erreur si la politique n'a pas pu être appliquée. */
  policyError: string;
  /** État de santé dérivé APRÈS réconciliation. */
  degraded: boolean;
}

export interface JobsBootOptions {
  /** Chemin du fichier de politique de bascule. */
  policyPath: string;
  nowIso: string;
  nowMs: number;
}

export function reconcileJobsAtBoot(options: JobsBootOptions): JobsBootReport {
  const advanceStatesPruned = reconcileAdvanceStateAtBoot();
  const quarantines = listActiveQuarantines();
  const approvalsExpired: string[] = [];
  for (const quarantine of quarantines) {
    approvalsExpired.push(...expireOpenApprovalsForRef(quarantine.jobId, quarantine.reason));
  }

  // Après l'expiration des approvals des jobs gelés — une approval expirée
  // n'est plus décidable, donc son intention éventuelle sera refusée avec un
  // motif, ce qui est exactement le verdict voulu — et AVANT `pipeline.start()`,
  // qui ne doit pas avancer un job dont la décision humaine n'est pas posée.
  const approvals = reconcileApprovalApplicationsAtBoot();

  let policy: PolicyApplication | null = null;
  let policyError = "";
  try {
    policy = applyQuarantinePolicy(loadQuarantinePolicy(options.policyPath), options.nowIso);
  } catch (error) {
    // Pas de throw : un candidat qui refuse de démarrer parce qu'un fichier de
    // release manque serait pire. L'absence d'acquittement suffit à bloquer la
    // bascule, ce qui est l'effet recherché.
    policyError = error instanceof Error ? error.message : String(error);
  }

  invalidateDegradationCache();
  return {
    advanceStatesPruned,
    approvalsExpired,
    quarantined: quarantines.length,
    approvals,
    policy,
    policyError,
    degraded: isDegraded(options.nowMs),
  };
}
