// Spec 019 PR 2 — manifeste déclaratif d'un pack métier (src/server/packs/<id>/pack.json).
// Aucun code dans un pack : des ids du catalogue d'outils, des skills de la bibliothèque
// livrée (spec 009), des bots proposés (toujours désactivés) et des widgets d'un jeu fixe.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { log } from "../logger.ts";
import { listBundledSkills } from "../skills/bundled.ts";
import { catalogueFusionne } from "../tools_catalog/load.ts";

export const PACKS_ROOT = fileURLToPath(new URL("./", import.meta.url));
/** Jeu fixe de widgets codés par boby ; `ci_en_echec` lit les signaux du scanner `prs`. */
export const WIDGETS = ["ci_en_echec"] as const;
const CHAMPS = new Set(["id", "nom", "metier", "version", "outils_recommandes", "skills", "bots_proposes", "tableau_de_bord"]);
const ID_RE = /^[a-z][a-z0-9_]{1,40}$/;

export interface Manifeste {
  id: string; nom: string; metier: string; version: string;
  outils_recommandes: string[];
  skills: string[];
  bots_proposes: { id: string; nom: string; description: string }[];
  tableau_de_bord: (typeof WIDGETS)[number][];
}

function texte(v: unknown, champ: string, re?: RegExp): string {
  if (typeof v !== "string" || v.trim() === "" || v.length > 300 || (re && !re.test(v))) throw new Error(`${champ} : valeur invalide`);
  return v;
}

function liste(v: unknown, champ: string, permis: ReadonlySet<string>): string[] {
  if (!Array.isArray(v) || v.some((x) => !permis.has(x)) || new Set(v).size !== v.length) {
    throw new Error(`${champ} : liste d'ids connus, sans doublon, attendue`);
  }
  return v;
}

function valider(raw: unknown): Manifeste {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("manifeste : objet attendu");
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!CHAMPS.has(k)) throw new Error(`champ inconnu : ${k}`);
  if (!Array.isArray(o.bots_proposes)) throw new Error("bots_proposes : liste attendue");
  return {
    id: texte(o.id, "id", ID_RE),
    nom: texte(o.nom, "nom"),
    metier: texte(o.metier, "metier"),
    version: texte(o.version, "version", /^\d+\.\d+\.\d+$/),
    outils_recommandes: liste(o.outils_recommandes, "outils_recommandes", new Set(catalogueFusionne().map((v) => v.id))),
    skills: liste(o.skills, "skills", new Set(listBundledSkills().map((b) => b.name))),
    bots_proposes: o.bots_proposes.map((b: Record<string, unknown> | null, i) => ({
      id: texte(b?.id, `bots_proposes[${i}].id`, ID_RE),
      nom: texte(b?.nom, `bots_proposes[${i}].nom`),
      description: texte(b?.description, `bots_proposes[${i}].description`),
    })),
    tableau_de_bord: liste(o.tableau_de_bord, "tableau_de_bord", new Set(WIDGETS)) as Manifeste["tableau_de_bord"],
  };
}

export function validerManifeste(raw: unknown): { ok: true; manifeste: Manifeste } | { ok: false; erreur: string } {
  try {
    return { ok: true, manifeste: valider(raw) };
  } catch (e) {
    return { ok: false, erreur: (e as Error).message };
  }
}

/** Packs livrés avec boby ; un manifeste illisible ou invalide est ignoré et journalisé. */
export function chargerPacks(root: string = PACKS_ROOT): Manifeste[] {
  const out: Manifeste[] = [];
  for (const d of readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    const file = join(root, d.name, "pack.json");
    if (!existsSync(file)) continue;
    let r: ReturnType<typeof validerManifeste>;
    try {
      r = validerManifeste(JSON.parse(readFileSync(file, "utf8")));
    } catch (e) {
      r = { ok: false, erreur: (e as Error).message };
    }
    if (r.ok && r.manifeste.id === d.name) out.push(r.manifeste);
    else log("event", { msg: "packs.manifeste_ignore", dossier: d.name, erreur: r.ok ? "id ≠ dossier" : r.erreur });
  }
  return out;
}
