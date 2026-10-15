// PR3 — Council review pre-commit pour un patch.
//
// Wrapper léger autour de `runCouncilOnDiff` (claude + codex en parallèle)
// qui prend un patch en entrée et retourne le verdict PASS/WARN/BLOCK.
//
// Le résultat est INFORMATIF : Bibi reste seule juge. L'endpoint /apply
// ne lit pas le verdict — c'est l'UI qui doit afficher le badge et
// proposer un blocage visuel si BLOCK. Le contrat "aucun commit
// automatique" est respecté par la double action humaine :
//   1. POST /api/patches/:id/approve  (status pending → approved)
//   2. POST /api/patches/:id/apply    (commit explicite par Bibi)
//
// Si une review est déjà en cours sur ce patch.id → CouncilAlreadyInFlightError.

import {
  type CouncilAgent,
  CouncilAlreadyInFlightError,
  type CouncilSession,
  runCouncilOnDiff,
} from "../jobs/council-runner.ts";
import {
  type PatchProposal,
  insertAuditEvent,
} from "../db.ts";
import { aggregateVerdict } from "./aggregate_verdict.ts";

export interface ReviewInput {
  patch: PatchProposal;
  projectId: string;
  agents?: CouncilAgent[];
  actor?: string;
  /** Arrêt de la mission : tue les CLI de revue en cours. */
  signal?: AbortSignal;
}

export interface ReviewSummary {
  verdict: "PASS" | "WARN" | "BLOCK" | "ERROR";
  session: CouncilSession;
}

/**
 * Lance le council review sur un patch et retourne le verdict global.
 * Verdict global = MAX(severity) parmi les agents :
 *   BLOCK > WARN > PASS > ERROR (ERROR signifie agents indispos, pas
 *   un vote négatif).
 *
 * Si tous les agents ont ERROR : verdict global ERROR (Bibi voit l'erreur,
 * décide manuellement).
 */
export async function reviewPatchWithCouncil(input: ReviewInput): Promise<ReviewSummary> {
  // Le council utilise patch.id comme job_id → permet la trace par patch
  // dans `council_sessions`. Si une review est déjà en cours, throw.
  let session: CouncilSession;
  try {
    session = await runCouncilOnDiff(
      input.patch.id,
      input.patch.diff_text,
      input.agents ?? ["claude", "codex"],
      input.signal,
    );
  } catch (err) {
    if (err instanceof CouncilAlreadyInFlightError) {
      // Bibi a relancé alors qu'une review était en cours → on remonte
      // l'erreur telle quelle, l'endpoint répondra 409.
      throw err;
    }
    throw err;
  }

  // Verdict agrégé
  const verdict = aggregateVerdict(session.votes.map((v) => v.verdict));

  // Revue coupée par l'arrêt de la mission : les votes ERROR ne sont pas une revue terminée.
  if (input.signal?.aborted) {
    insertAuditEvent("patch.review.interrupted", input.actor ?? "user", {
      patchId: input.patch.id,
      projectId: input.projectId,
      sessionId: session.id,
    });
    return { verdict, session };
  }
  insertAuditEvent("patch.review.completed", input.actor ?? "user", {
    patchId: input.patch.id,
    projectId: input.projectId,
    sessionId: session.id,
    verdict,
    votes: session.votes.map((v) => ({ agent: v.agent, verdict: v.verdict })),
  });

  return { verdict, session };
}

/** Pour les tests. Réexporte la règle partagée (source unique aggregate_verdict.ts). */
export const _internals = { aggregateVerdict };
