// Coût par tâche : montant USD et nature, lus dans ce que boby a persisté.
// `cost_usd` null = non mesuré (jamais 0 par défaut). Nature `estimated` dès
// qu'une partie l'est ; `real` seulement si tout est réel.

import { db } from "../db.ts";

export type CostKind = "real" | "estimated";
export interface TaskCost { cost_usd: number | null; cost_kind: CostKind | null }

/** Somme de lignes (cost_usd, cost_kind) déjà filtrées sur les coûts mesurés. */
function total(from: string, ...params: string[]): TaskCost {
  const row = db
    .prepare(`SELECT SUM(cost_usd) AS usd, COUNT(*) AS n, MAX(cost_kind <> 'real') AS est FROM (${from})`)
    .get(...params) as { usd: number | null; n: number; est: number | null };
  if (row.n === 0) return { cost_usd: null, cost_kind: null };
  return { cost_usd: row.usd, cost_kind: row.est ? "estimated" : "real" };
}

const MEASURED_RUNS = "SELECT cost_usd, cost_kind FROM agentic_runs WHERE cost_usd IS NOT NULL AND cost_kind IS NOT NULL";

/** Mission : ses runs agentiques (exécution et auto-fix), conversation `engine:<id>`. Plan et revue ne sont pas mesurés. */
export function missionCost(missionId: string): TaskCost {
  return total(`${MEASURED_RUNS} AND conversation_id = ?`, `engine:${missionId}`);
}

/** Projet : coûts mesurés des missions de l'utilisateur (S.3) et des workflows du projet. */
export function projectCost(projectId: string, userId: string): TaskCost {
  return total(
    `${MEASURED_RUNS} AND conversation_id IN (SELECT 'engine:' || id FROM engine_runs WHERE project_id = ? AND user_id = ?)
     UNION ALL
     SELECT w.cost_usd, w.cost_kind FROM workflows w JOIN project_workflows pw ON pw.workflow_id = w.id
     WHERE pw.project_id = ? AND w.cost_kind IS NOT NULL`,
    projectId,
    userId,
    projectId,
  );
}
