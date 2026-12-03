// Lecture tolérante des réponses structurées des IA : bloc ```json, ou texte autour de l'objet.
import type { MissionCriterion } from "./types.ts";

export interface ParsedPlan { goal: string; title: string; choices: string[]; criteria: string[]; question: string | null; defaut: string | null }
export interface ParsedVerdict { criteria: Array<{ id: string; status: "tenu" | "non_tenu" | "non_verifiable"; note?: string }>; problems: string[] }

/** Premier objet { … } équilibré du texte (les accolades dans les chaînes sont comptées : on tente chaque départ). */
// Réponse bornée (50 Ko, 100 départs) : des accolades jamais fermées ne rendent pas la lecture quadratique.
function firstObject(all: string): unknown {
  const text = all.slice(0, 50_000);
  let essais = 0;
  for (let start = text.indexOf("{"); start >= 0 && essais++ < 100; start = text.indexOf("{", start + 1)) {
    let depth = 0; let inStr = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inStr) { if (ch === "\\") i++; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) { try { return JSON.parse(text.slice(start, i + 1)); } catch { break; } }
    }
  }
  return null;
}

export function extractJson(all: string): Record<string, unknown> | null {
  // Bloc ```json … ``` lu par recherche de bornes, sur une réponse bornée : aucun retour arrière possible.
  const text = all.slice(0, 50_000);
  const ouv = text.indexOf("```");
  const ferm = ouv < 0 ? -1 : text.indexOf("```", ouv + 3);
  const bloc = ferm < 0 ? undefined : text.slice(ouv + 3, ferm).replace(/^json/i, "");
  const v = (bloc !== undefined ? firstObject(bloc) : null) ?? firstObject(text);
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

const str = (v: unknown, max = 300): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const strings = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.map((x) => str(x)).filter(Boolean).slice(0, max) : []);

export function parsePlan(text: string): ParsedPlan | null {
  const o = extractJson(text);
  const goal = str(o?.goal, 400);
  const criteria = strings(o?.criteria, 8);
  if (!o || !goal || criteria.length === 0) return null;
  return { goal, title: str(o.title, 80), choices: strings(o.choices, 8), criteria, question: str(o.question) || null, defaut: str(o.defaut) || null };
}

// \b ne connaît que l'ASCII : on borne par « pas une lettre » pour les mots accentués (élégant, soigné).
const VAGUE = /(?<!\p{L})(?:beau|belle|beaux|joli|jolie|jolis|moderne|professionnel|professionnelle|agréable|intuitif|intuitive|élégant|élégante|esthétique|attrayant|attrayante|soigné|soignée|harmonieux|harmonieuse|convivial|conviviale)(?!\p{L})/iu;
export const isVague = (critere: string): boolean => VAGUE.test(critere);

/** Pourquoi cette liste de critères n'est pas vérifiable (phrase pour l'IA), ou null si elle convient. */
export function weakCriteria(criteria: string[]): string | null {
  if (criteria.length < 4) return `il en faut entre 4 et 8, tu en as donné ${criteria.length}`;
  const flou = criteria.find(isVague);
  return flou ? `« ${flou} » est une affaire de goût : écris un point qu'on peut constater (un élément présent, un lien qui mène quelque part, un texte affiché)` : null;
}

/** Verdict de relecture : un statut par critère (par numéro « c1 » ou « 1 ») et une liste de problèmes. */
export function parseVerdict(text: string): ParsedVerdict | null {
  const o = extractJson(text);
  if (!o || !Array.isArray(o.criteria)) return null;
  const criteria: ParsedVerdict["criteria"] = [];
  for (const c of o.criteria) {
    const r = (c ?? {}) as Record<string, unknown>;
    const id = String(r.id ?? "").trim().toLowerCase();
    const status = r.status === "tenu" || r.status === "non_tenu" || r.status === "non_verifiable" ? r.status : null;
    if (id && status) criteria.push({ id: /^\d+$/.test(id) ? `c${id}` : id, status, note: str(r.note, 200) || undefined });
  }
  return criteria.length > 0 ? { criteria, problems: strings(o.problems, 10) } : null;
}

/** Applique un verdict aux critères du plan : ce qui n'est pas jugé (ou « non_verifiable », statut interne) reste « non_teste ». */
export function applyVerdict(plan: MissionCriterion[], v: ParsedVerdict | null, why: string): MissionCriterion[] {
  return plan.map((c) => {
    const j = v?.criteria.find((x) => x.id === c.id);
    if (!j || j.status === "non_verifiable") return { ...c, status: "non_teste" as const, note: j?.note || why };
    return { ...c, status: j.status, note: j.note };
  });
}
