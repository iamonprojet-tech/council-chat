// Fiche serveur d'une demande à approuver (GET /api/day/fiche/:key) : six
// lignes, « inconnu » quand le serveur n'a rien pu établir. Pour les types
// couverts, aucune approbation sans elle.

import { reversibleFact, type Fact } from "./a_valider.ts";

export interface Fiche {
  type: string;
  id: string;
  confirm_id: string | null;
  quoi: string | null;
  cible: string | null;
  cout: string | null;
  reversible: string | null;
  prepare_par: string | null;
  apercu: string | null;
}

const FIELDS = ["quoi", "cible", "cout", "reversible", "prepare_par", "apercu"] as const;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Réponse de la route validée ; `null` si un champ manque ou si elle décrit une autre demande. */
export function parseFiche(j: unknown, key: string): Fiche | null {
  const f = isObj(j) && j.ok === true ? j.fiche : null;
  if (!isObj(f) || typeof f.type !== "string" || typeof f.id !== "string" || `${f.type}:${f.id}` !== key) return null;
  if (!(f.confirm_id === null || typeof f.confirm_id === "string")) return null;
  const out: Fiche = { type: f.type, id: f.id, confirm_id: f.confirm_id, quoi: null, cible: null, cout: null, reversible: null, prepare_par: null, apercu: null };
  for (const k of FIELDS) {
    const c = f[k];
    if (!isObj(c) || !(c.valeur === null || typeof c.valeur === "string")) return null;
    out[k] = c.valeur;
  }
  return out;
}

/** Fiche de la confirmation affichée, pas d'une précédente. */
export function ficheReady(fiche: Fiche | null, confirmId: string | null): boolean {
  return fiche !== null && fiche.confirm_id === confirmId;
}

export const UNKNOWN = "inconnu";

export function ficheFacts(f: Fiche): Fact[] {
  const row = (label: string, v: string | null): Fact => ({ label, value: v ?? UNKNOWN });
  return [
    row("Ce qui va se passer", f.quoi),
    row("Cible", f.cible),
    row("Coût", f.cout),
    f.reversible ? reversibleFact(f.reversible) : row("Réversible", null),
    row("Préparé par", f.prepare_par),
    { ...row("Aperçu", f.apercu), block: f.apercu !== null },
  ];
}
