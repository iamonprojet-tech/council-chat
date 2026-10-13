// Spec 019 PR 1 — schéma strict d'une entrée de docs/catalog/tools.json : champ inconnu refusé, enums
// fermés, « lecture d'abord » (banque et caisse sans écriture), CGU « à instruire » par défaut.

import type { ToolCapability } from "../mcp/gateway/tools_registry.ts";

export const CATEGORIES = ["mail", "agenda", "documents", "compta", "facturation", "banque", "caisse",
  "ecommerce", "reseaux", "messagerie", "telephone", "design", "dev"] as const;
const FAMILLES = ["mcp_officiel", "adaptateur", "natif"] as const;
// `locale` : authentification du poste (CLI gh, dépôt git), rien n'est saisi dans boby.
const AUTHS = ["oauth", "cle", "agregateur", "locale"] as const;
const CGU_STATUTS = ["a_instruire", "autorise", "refuse"] as const;
const CAPACITES: ToolCapability[] = ["monetary", "irreversible", "external_write", "external_read",
  "credential_required", "rate_limited"];
export const WRITE_CAPS: ToolCapability[] = ["external_write", "monetary", "irreversible"];
const LECTURE_SEULE: readonly string[] = ["banque", "caisse"];
const CHAMPS = new Set(["id", "nom", "categorie", "famille", "auth", "niveaux", "outils", "egress", "cgu",
  "lecture_seule_forcee", "qualification", "mainteneur", "remplacant_natif", "alias"]);

export type Categorie = (typeof CATEGORIES)[number];
export type CguStatut = (typeof CGU_STATUTS)[number];

export interface EntreeCatalogue {
  id: string; nom: string; categorie: Categorie;
  famille: (typeof FAMILLES)[number]; auth: (typeof AUTHS)[number];
  niveaux: { lecture: string[]; ecriture: string[] };
  outils: { id: string; capacites: ToolCapability[] }[]; egress: string[];
  cgu: { statut: CguStatut; source: string | null; date: string | null };
  lecture_seule_forcee: boolean; qualification: { version_api: string; date: string; test_sante: string } | null;
  mainteneur: string; remplacant_natif: string | null; alias: string[];
}

const ID_RE = /^[a-z][a-z0-9_]{1,40}$/;
const OUTIL_RE = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_.]*$/;
const EGRESS_RE = /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}:\d{1,5}$/;

function texte(v: unknown, champ: string, re?: RegExp): string {
  if (typeof v !== "string" || v.trim() === "" || v.length > 200 || (re && !re.test(v))) throw new Error(`${champ} : valeur invalide`);
  return v;
}

function choix<T extends string>(v: unknown, champ: string, valeurs: readonly T[]): T {
  if (!valeurs.includes(v as T)) throw new Error(`${champ} : valeur hors liste`);
  return v as T;
}

function liste(v: unknown, champ: string, re?: RegExp): string[] {
  if (!Array.isArray(v)) throw new Error(`${champ} : liste attendue`);
  return v.map((x, i) => texte(x, `${champ}[${i}]`, re));
}

function date(v: unknown, champ: string): string {
  const d = typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || !d.toISOString().startsWith(v as string)) throw new Error(`${champ} : date AAAA-MM-JJ attendue`);
  return v as string;
}

function objet(v: unknown, champ: string): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`${champ} : objet attendu`);
  return v as Record<string, unknown>;
}

function cgu(v: unknown): EntreeCatalogue["cgu"] {
  if (v === undefined) return { statut: "a_instruire", source: null, date: null };
  const o = objet(v, "cgu");
  const statut = choix(o.statut, "cgu.statut", CGU_STATUTS);
  const source = o.source === undefined ? null : texte(o.source, "cgu.source");
  const le = o.date === undefined ? null : date(o.date, "cgu.date");
  if (statut === "autorise" && (!source?.startsWith("https://") || le === null)) throw new Error("cgu : « autorise » sans page https datée");
  return { statut, source, date: le };
}

function qualification(v: unknown): EntreeCatalogue["qualification"] {
  const q = objet(v, "qualification");
  return { version_api: texte(q.version_api, "qualification.version_api"), date: date(q.date, "qualification.date"),
    test_sante: texte(q.test_sante, "qualification.test_sante", OUTIL_RE) };
}

function valider(raw: unknown): EntreeCatalogue {
  const o = objet(raw, "entrée");
  for (const k of Object.keys(o)) if (!CHAMPS.has(k)) throw new Error(`champ inconnu : ${k}`);
  const niveaux = objet(o.niveaux, "niveaux");
  const vus = new Set<string>();
  if (!Array.isArray(o.outils)) throw new Error("outils : liste attendue");
  if (![undefined, true, false].includes(o.lecture_seule_forcee as boolean)) throw new Error("lecture_seule_forcee : booléen attendu");
  const outils = o.outils.map((x, i) => {
    const t = objet(x, `outils[${i}]`);
    const id = texte(t.id, `outils[${i}].id`, OUTIL_RE);
    if (vus.has(id)) throw new Error(`outils : ${id} en double`);
    vus.add(id);
    const capacites = liste(t.capacites, `outils[${i}].capacites`).map((c) => choix(c, `outils[${i}].capacites`, CAPACITES));
    if (capacites.some((c) => WRITE_CAPS.includes(c)) && !capacites.includes("external_write")) throw new Error(`outils : ${id} sans external_write`);
    return { id, capacites };
  });
  const entree: EntreeCatalogue = {
    id: texte(o.id, "id", ID_RE),
    nom: texte(o.nom, "nom"),
    categorie: choix(o.categorie, "categorie", CATEGORIES),
    famille: choix(o.famille, "famille", FAMILLES),
    auth: choix(o.auth, "auth", AUTHS),
    niveaux: { lecture: liste(niveaux.lecture, "niveaux.lecture"), ecriture: liste(niveaux.ecriture, "niveaux.ecriture") },
    outils,
    egress: liste(o.egress, "egress", EGRESS_RE),
    cgu: cgu(o.cgu),
    lecture_seule_forcee: o.lecture_seule_forcee === true,
    qualification: o.qualification === undefined ? null : qualification(o.qualification),
    mainteneur: texte(o.mainteneur, "mainteneur"),
    remplacant_natif: o.remplacant_natif === undefined ? null : texte(o.remplacant_natif, "remplacant_natif"),
    alias: o.alias === undefined ? [] : liste(o.alias, "alias", ID_RE),
  };
  const sante = entree.qualification && entree.outils.find((t) => t.id === entree.qualification?.test_sante);
  if (entree.qualification && (!sante || sante.capacites.some((c) => WRITE_CAPS.includes(c)))) throw new Error("qualification.test_sante : outil de lecture attendu");
  if (LECTURE_SEULE.includes(entree.categorie) && !entree.lecture_seule_forcee) throw new Error(`${entree.categorie} : lecture_seule_forcee obligatoire`);
  if (entree.lecture_seule_forcee) {
    if (entree.niveaux.ecriture.length > 0) throw new Error("lecture seule forcée : aucun scope d'écriture");
    const ecrit = entree.outils.find((t) => t.capacites.some((c) => WRITE_CAPS.includes(c)));
    if (ecrit) throw new Error(`lecture seule forcée : outil d'écriture interdit (${ecrit.id})`);
  }
  return entree;
}

export function validerEntree(raw: unknown): { ok: true; entree: EntreeCatalogue } | { ok: false; erreur: string } {
  try {
    return { ok: true, entree: valider(raw) };
  } catch (e) {
    return { ok: false, erreur: (e as Error).message };
  }
}
