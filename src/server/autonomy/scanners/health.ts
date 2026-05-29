// PR-ROCKET v0.95.0 — Scanner santé connectors.
//
// Identifie les connectors qui ont >= N statuts "down" consécutifs depuis
// au moins X min. Crée un Signal severity=med avec un workflow proposé
// "telegram.send_message" décrivant la dégradation.

import { listConnectors, isEnabled } from "../../connectors/registry.ts";
import { latestConnectorHealth, recentConnectorHealth } from "../../db.ts";
import type { Signal } from "../types.ts";

const MIN_CONSECUTIVE_DOWN = 3;
const MIN_DOWN_DURATION_MIN = 5;

export function scanHealth(): Signal[] {
  const out: Signal[] = [];
  const latest = latestConnectorHealth();
  for (const c of listConnectors()) {
    if (!isEnabled(c) || c.hideFromCouncil) continue;
    const last = latest.get(c.id);
    if (!last || last.status === "ok") continue;

    // Nombre de "down" consécutifs depuis le bas.
    const recent = recentConnectorHealth(c.id, MIN_CONSECUTIVE_DOWN + 2);
    const downConsecutive = recent.findIndex((r) => r.status === "ok");
    const count = downConsecutive === -1 ? recent.length : downConsecutive;
    if (count < MIN_CONSECUTIVE_DOWN) continue;

    // Vérifie durée approximative (compare 1er down et maintenant).
    const oldestDownIso = recent[count - 1]?.checked_at;
    const ageMin = oldestDownIso
      ? (Date.now() - new Date(oldestDownIso).getTime()) / 60_000
      : 0;
    if (ageMin < MIN_DOWN_DURATION_MIN) continue;

    out.push({
      kind: "connector_down",
      severity: count >= 5 ? "high" : "medium",
      summary: `Connector ${c.displayName} (${c.id}) DOWN depuis ${Math.round(ageMin)} min (${count} cycles consécutifs)`,
      dedupKey: `connector_down:${c.id}`,
      // Action proposée EXÉCUTABLE : vérifier si le provider a un incident en
      // cours (recherche web). tavily.search = low-risk, no-confirm, live.
      suggested_workflow: {
        goal: `Vérifier si ${c.displayName} a un incident provider en cours`,
        summary: `Recherche statut/incident : ${c.displayName}`,
        steps: [
          {
            step: 1,
            tool_id: "tavily.search",
            args: {
              query: `${c.displayName} API status incident outage`,
              max_results: 5,
            },
            depends_on: [],
          },
        ],
      },
    });
  }
  return out;
}
