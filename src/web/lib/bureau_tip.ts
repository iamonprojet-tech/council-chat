// Le bureau v3 : info-bulle d'un personnage (survol et focus clavier). Lieu, action, depuis quand,
// coût du jour, événement source ; ce qui n'est pas établi s'affiche « inconnu » (spec 023).

import { actionText, type LiveAction } from "./bureau_live.ts";
import { parisTime } from "./bureau_state.ts";
import { formatUsd } from "./shell_v2.ts";

const SOURCE: Record<LiveAction["source"], string> = { tool: "outil utilisé par l'IA", state: "état signalé par l'IA", thinking: "réponse en cours" };

/** Texte reçu du serveur (titre de tâche) : borné à 120 caractères. */
const clip = (t: string): string => (t.length > 120 ? `${t.slice(0, 119)}…` : t);

/** Lignes [libellé, valeur] ; `act` : action réelle en cours ; `spentUsd` : dépense du jour comptée par boby. */
export function tipRows(a: { place: string; line: string; status: string }, act: LiveAction | null, spentUsd: number | null | undefined): Array<[string, string]> {
  return [
    ["Lieu", a.place],
    ["Action", act ? (act.verb === "reflechit" ? "réfléchit" : actionText(act)) : clip(a.line)],
    ["Depuis", act ? parisTime(act.at) : "inconnu"],
    ["Coût du jour", typeof spentUsd === "number" ? formatUsd(spentUsd) : "inconnu"],
    ["Source", act ? SOURCE[act.source] : a.status === "unknown" ? "inconnu" : "état relu par boby"],
  ];
}

/** Dépense du jour de chaque IA (`/api/usage/quotas`, `spent_today_usd`) ; absente si boby ne la compte pas. */
export function parseSpent(res: unknown): Map<string, number> {
  const rows = res && typeof res === "object" && Array.isArray((res as { providers?: unknown }).providers) ? (res as { providers: unknown[] }).providers : [];
  return new Map(rows.flatMap((p) => {
    const o = p as { id?: unknown; spent_today_usd?: unknown } | null;
    return o && typeof o.id === "string" && typeof o.spent_today_usd === "number" && Number.isFinite(o.spent_today_usd) ? [[o.id, o.spent_today_usd] as const] : [];
  }));
}
