// Interface v2, écran « À valider » : adaptateur client du courtier
// (spec 025, routes `/api/broker/effects*`, gate `broker.enabled`). Pur :
// transforme les réponses en éléments de la liste et en faits du détail,
// et construit les corps de décision. Gate éteinte, la route répond 404 et
// l'écran n'affiche rien du courtier.

import type { Fact, InboxItem } from "./a_valider.ts";
import { reversibleFact } from "./a_valider.ts";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

export interface BrokerAlert {
  code: string;
  detail: string | null;
}

export interface BrokerEffect {
  id: string;
  status: string;
  status_reason: string | null;
  /** Simulation : refusable, jamais approuvable (le serveur refuse `simulation`). */
  simulation: boolean;
  created_at: string;
  expires_at: string | null;
  render_version: number;
  envelope_hash: string;
  compte: string | null;
  empreinte: string | null;
  quoi: string | null;
  depot: string | null;
  visibilite: string | null;
  /** Dépôt public : lisible par tous (alerte rouge, spec 025 §7.1). */
  public: boolean;
  notifies: string[];
  /** Relance de CI : branche, PR liée, workflow qualifié (version), événement, jobs relancés et dépendants. */
  scope: string[];
  combien: string | null;
  reversible: string | null;
  cout: string | null;
  texte: string | null;
  alertes: BrokerAlert[];
  csrf: string;
}

/** Attendent une main humaine : une proposition, ou un effet « à trancher » (Refaire, spec 025 §3.2). */
const WAITING: ReadonlySet<unknown> = new Set(["proposee", "a_trancher"]);

export function brokerItems(j: unknown): InboxItem[] {
  const list = isObj(j) && j.ok === true && Array.isArray(j.effects) ? j.effects : [];
  return list
    .filter((e: unknown): e is Record<string, unknown> => isObj(e) && str(e.id) !== null && WAITING.has(e.status) && str(e.created_at) !== null)
    .map((e) => ({
      key: `broker:${e.id as string}`, kind: "broker" as const, ref: e.id as string, title: str(e.quoi) ?? "Action externe",
      summary: e.status === "a_trancher" ? "Action externe, à trancher" : e.simulation === true ? "Action externe, simulation" : "Action externe, proposée",
      at: e.created_at as string, target: null,
    }));
}

export function parseBrokerEffect(j: unknown): BrokerEffect | null {
  const e = isObj(j) && j.ok === true ? j.effect : null;
  const csrf = isObj(j) ? str(j.csrf) : null;
  if (!isObj(e) || !str(e.id) || !str(e.status) || !str(e.created_at) || !str(e.envelope_hash) || typeof e.render_version !== "number" || !csrf) return null;
  const a = isObj(e.apercu) ? e.apercu : {};
  const alerts = Array.isArray(a.alertes) ? a.alertes : [];
  return {
    id: e.id as string, status: e.status as string, status_reason: str(e.status_reason), simulation: e.simulation === true, created_at: e.created_at as string, expires_at: str(e.expires_at),
    render_version: e.render_version, envelope_hash: e.envelope_hash as string, compte: str(e.compte), empreinte: str(e.empreinte),
    quoi: str(a.quoi), depot: str(a.depot), visibilite: str(a.visibilite), public: a.public === true, scope: ciScope(a),
    notifies: Array.isArray(a.notifies) ? a.notifies.filter((n): n is string => typeof n === "string") : [],
    combien: str(a.combien), reversible: str(a.reversible), cout: str(a.cout), texte: typeof a.texte === "string" ? a.texte : null,
    alertes: alerts.filter(isObj).filter((x) => str(x.code) !== null).map((x) => ({ code: x.code as string, detail: str(x.detail) })),
    csrf,
  };
}

/** Périmètre d'une relance de CI, tel que l'aperçu le donne ; vide pour un autre type. */
function ciScope(a: Record<string, unknown>): string[] {
  const jobs = Array.isArray(a.jobs_relances) ? a.jobs_relances.filter((j): j is string => typeof j === "string") : [];
  const pr = typeof a.pr === "number" || str(a.pr) ? `PR #${String(a.pr)}` : "";
  return [
    str(a.branche) ? `Branche : ${a.branche as string}` : "", pr, str(a.workflow) ? `Workflow : ${a.workflow as string}` : "",
    str(a.evenement) ? `Événement : ${a.evenement as string}` : "", jobs.length ? `Jobs relancés : ${jobs.join(", ")}` : "",
    str(a.jobs_dependants) ? `Jobs dépendants : ${a.jobs_dependants as string}` : "",
  ].filter(Boolean);
}

/** Faits du courtier : une ligne par information présente, aucune autre (spec 025 §7.1). */
export function brokerFacts(e: BrokerEffect): Fact[] {
  const facts: Fact[] = [];
  if (e.quoi) facts.push({ label: "Ce qui va se passer", value: e.quoi });
  if (e.depot) {
    const visibility = e.public ? "PUBLIC : lisible par tous" : e.visibilite ? `Visibilité : ${e.visibilite}` : "";
    const detail = [visibility, ...e.scope, e.notifies.length ? `Notifie : ${e.notifies.join(", ")}` : ""].filter(Boolean).join(". ");
    const where: Fact = detail ? { label: "Destinataire", value: e.depot, detail } : { label: "Destinataire", value: e.depot };
    if (e.public) where.tone = "irrev";
    facts.push(where);
  }
  if (e.combien) facts.push({ label: "Concerné", value: e.combien });
  if (e.reversible) facts.push(reversibleFact(e.reversible));
  if (e.cout) facts.push({ label: "Coût", value: e.cout });
  if (e.compte) facts.push({ label: "Compte", value: `Agira en tant que @${e.compte}` });
  if (e.empreinte) facts.push({ label: "Empreinte", value: e.empreinte });
  return facts;
}

/** Seule une proposition se décide ; périmée, expirée ou déjà tranchée, l'écran ne propose plus rien. */
export function brokerDecidable(e: BrokerEffect): boolean {
  return e.status === "proposee";
}

/** Approuver : une proposition réelle ; une simulation ne part jamais. */
export function brokerApprovable(e: BrokerEffect): boolean {
  return brokerDecidable(e) && !e.simulation;
}

/** « Refaire » : nouvel accord sur un effet à trancher ; le serveur le bloque tant que l'ancienne tentative peut partir. */
export function brokerRetryable(e: BrokerEffect): boolean {
  return e.status === "a_trancher";
}

/** B2 : la décision porte l'empreinte complète et la version de rendu affichées. */
export function brokerDecisionBody(e: BrokerEffect, decision: "approved" | "denied"): Record<string, unknown> {
  return { decision, shown_envelope_hash: e.envelope_hash, render_version: e.render_version, csrf: e.csrf };
}

/** « Modifier » : seul le texte d'un commentaire se modifie. */
export function brokerEditable(e: BrokerEffect): boolean {
  return brokerDecidable(e) && e.texte !== null;
}

/** État d'une proposition qui ne se décide plus, avec son motif (spec 025 §7.2). */
export function brokerStateLabel(e: BrokerEffect): string {
  if (e.status === "perimee") return e.status_reason === "workflow_non_qualifie" ? "Périmé : le workflow n’est plus qualifié" : "Périmé : la cible a changé depuis la proposition";
  if (e.status === "expiree") return "Expiré : le délai de décision est passé";
  return "Cette proposition ne se décide plus";
}

const ALERTE: Record<string, string> = { relance_deja_tentee: "Relance déjà tentée", depot_public: "PUBLIC : lisible par tous" };

/** Libellé d'une alerte : son détail, sinon un libellé connu, sinon son code. */
export function alertLabel(a: BrokerAlert): string {
  return a.detail ?? ALERTE[a.code] ?? a.code;
}

const REFUS: Record<string, string> = {
  conflit: "La proposition a changé, relisez-la.",
  introuvable: "Cette proposition n’existe plus.",
  texte_refuse: "Ce texte est refusé par les règles du courtier.",
  csrf: "Session expirée, rechargez la page.",
  origine: "Origine refusée.",
  session: "Session non reconnue, reconnectez-vous.",
};

export function brokerError(j: unknown, status: number): string {
  const code = isObj(j) ? str(j.error) : null;
  if (code && REFUS[code]) return REFUS[code];
  return code ? `Refusé : ${code}` : `Refusé (HTTP ${status})`;
}
