// Interface v3 : récapitulatif du prochain envoi et sélecteur d'IA à recherche
// (SYSTEME v3 §1.2 « Lancer une tâche », §5.13, §5.15). Logique pure : le
// libellé « Débat · Claude, Gemini, Kimi · environ 0,08 $ », les groupes du
// sélecteur filtrés par la recherche, et les équipes enregistrées.

import type { ConnectorInfo, Mode } from "./types.ts";
import { MODE_LABEL } from "./modes.ts";

/** Les IA nommées jusqu'à deux, puis leur nombre : le récapitulatif ne coupe jamais le coût. */
export function teamNames(names: string[]): string {
  if (names.length === 0) return "aucune IA";
  if (names.length <= 2) return names.join(", ");
  return `${names.length} IA`;
}

/** Forme courte (barre de réponse au téléphone) : le nombre d'IA et le coût, sans le mode. */
export function recapShort(count: number, cost: string | null): string {
  const c = cost === null ? null : cost.replace(/^moins de /u, "< ").replace(/^environ /u, "≈ ");
  return [`${count} IA`, c].filter(Boolean).join(" · ");
}

/** Récapitulatif cliquable du composer : mode, IA, coût estimé (absent s'il n'y a rien à estimer). */
export function recapLabel(mode: Mode, names: string[], cost: string | null): string {
  return [mode === "boby" ? "boby aiguille" : MODE_LABEL[mode], teamNames(names), cost].filter(Boolean).join(" · ");
}

export interface Team {
  name: string;
  ids: string[];
}

/** Équipes lues dans le stockage du navigateur ; une entrée mal formée est écartée. */
export function parseTeams(raw: string | null): Team[] {
  if (!raw) return [];
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.filter((t): t is Team =>
      typeof t === "object" && t !== null && typeof (t as Team).name === "string" && (t as Team).name.trim() !== ""
      && Array.isArray((t as Team).ids) && (t as Team).ids.length > 0 && (t as Team).ids.every((id) => typeof id === "string"));
  } catch {
    return [];
  }
}

/** Enregistre (ou remplace, même nom sans tenir compte de la casse) une équipe, en tête. */
export function saveTeam(teams: Team[], name: string, ids: string[]): Team[] {
  const n = name.trim();
  if (!n || ids.length === 0) return teams;
  return [{ name: n, ids: [...ids] }, ...teams.filter((t) => t.name.toLowerCase() !== n.toLowerCase())];
}

export interface PickerRow {
  id: string;
  name: string;
  /** État dit en clair : « prête », « en pause », « à connecter ». */
  state: string;
  on: boolean;
  selectable: boolean;
}

export interface PickerGroups {
  teams: Team[];
  available: PickerRow[];
  toConnect: PickerRow[];
}

const fold = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Groupes du sélecteur : vos équipes, les IA disponibles, celles à connecter ; filtrés par la recherche. */
export function pickerGroups(
  connectors: ConnectorInfo[], selected: string[], teams: Team[], query: string, selectable: (c: ConnectorInfo) => boolean,
): PickerGroups {
  const q = fold(query.trim());
  const hit = (s: string): boolean => !q || fold(s).includes(q);
  const rows = connectors.map((c): PickerRow => {
    const ok = selectable(c);
    return { id: c.id, name: c.displayName, state: ok ? "prête" : c.enabled ? "en pause" : "à connecter", on: selected.includes(c.id), selectable: ok };
  });
  return {
    teams: teams.filter((t) => hit(t.name)),
    available: rows.filter((r) => r.selectable && hit(r.name)),
    toConnect: rows.filter((r) => !r.selectable && hit(r.name)),
  };
}
