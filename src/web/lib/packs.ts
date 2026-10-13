// Spec 019 — écran « Packs » : logique pure (libellés, résumés d'effet).
// Contrat de GET /api/packs et des actions : src/server/packs/routes.ts.

export type Cgu = "a_instruire" | "autorise" | "refuse";
export interface PackOutil { id: string; nom: string; cgu: Cgu; qualifie: boolean; remplacant_natif: string | null }

export interface Pack {
  id: string; nom: string; metier: string; version: string; installe: boolean;
  outils: PackOutil[];
  skills: { name: string; status: string }[];
  bots_proposes: { id: string; nom: string; description: string; etat: "desactive" }[];
  tableau_de_bord: string[];
}
export interface PacksList { ok: true; enabled: boolean; skills_injectees?: boolean; packs: Pack[] }

type Conservee = { name: string; raison: string };
export type PackResult =
  | { ok: true; activees: string[]; conservees: Conservee[] }
  | { ok: true; retirees: string[]; conservees: Conservee[] };

/** Refus du serveur (`error`), échec d'installation (`erreur`) ou réponse illisible. */
export type PackErr = { ok?: false; error?: string; erreur?: string; httpStatus?: number };

export const SKILLS_OFF_NOTE = "Les skills sont installées mais pas encore utilisées par les IA : activez-les dans Mémoire.";

const CGU: Record<Cgu, string> = {
  a_instruire: "conditions d'utilisation pas encore vérifiées",
  autorise: "conditions d'utilisation vérifiées : usage permis",
  refuse: "conditions d'utilisation : usage interdit",
};

export function cguLabel(cgu: Cgu): string {
  return CGU[cgu];
}

export function outilLine(o: PackOutil): string {
  const parts = [cguLabel(o.cgu), o.qualifie ? "testé par boby" : "pas encore testé par boby"];
  if (o.remplacant_natif) parts.push(`équivalent intégré à boby : ${o.remplacant_natif}`);
  return parts.join(" · ");
}

const SKILL: Record<string, string> = {
  draft: "brouillon, pas utilisée",
  active: "active",
  stale: "inutilisée depuis longtemps",
  archived: "archivée",
  invalid: "invalide",
  absente: "pas encore installée",
};

export function skillStatusLabel(status: string): string {
  return SKILL[status] ?? status;
}

const WIDGET: Record<string, string> = { ci_en_echec: "PR dont la CI échoue" };

export function widgetLabel(id: string): string {
  return WIDGET[id] ?? id;
}

const n = (count: number, word: string, suffix = ""): string => `${count} ${word}${count > 1 ? "s" : ""}${suffix && ` ${suffix}${count > 1 ? "s" : ""}`}`;

export function installSummary(p: Pack): string[] {
  const out = [`Installe et active, si ce n'est déjà fait, ${n(p.skills.length, "skill")} : ${p.skills.map((s) => s.name).join(", ")}. Une skill que vous avez modifiée n'est pas écrasée.`];
  if (p.outils.length) out.push(`Outils recommandés : ${p.outils.map((o) => o.nom).join(", ")}. Aucun n'est connecté par l'installation.`);
  for (const b of p.bots_proposes) out.push(`Bot proposé : ${b.nom}, qui reste désactivé.`);
  return out;
}

export function uninstallSummary(): string[] {
  return [
    "Les skills activées par ce pack et inchangées depuis sont archivées, jamais supprimées : vous pourrez les restaurer dans Mémoire.",
    "Les skills déjà actives avant le pack ou modifiées depuis restent telles quelles.",
  ];
}

export function resultMessage(r: PackResult): string {
  const head = "activees" in r
    ? `Pack installé : ${n(r.activees.length, "skill", "activée")}.`
    : `Pack désinstallé : ${n(r.retirees.length, "skill", "archivée")}.`;
  if (r.conservees.length === 0) return head;
  const many = r.conservees.length > 1;
  return `${head} ${many ? "Laissées telles quelles" : "Laissée telle quelle"} : ${r.conservees.map((c) => `${c.name} (${c.raison})`).join(", ")}.`;
}

export function errorText(r: PackErr): string {
  return r.erreur ?? r.error ?? `réponse inattendue du serveur (HTTP ${r.httpStatus})`;
}
