// Spec 019 PR 1 — chargement de docs/catalog/tools.json et fusion EN LECTURE des
// trois catalogues existants (connecteurs, intégrations, MCP). Rien n'est réécrit :
// une entrée absente de tools.json reste visible, CGU « à instruire », non qualifiée.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { log } from "../logger.ts";
import { MARKETPLACE } from "../connectors_marketplace/catalog.ts";
import { listIntegrations } from "../integrations/catalog.ts";
import { listSnapshotEntries } from "../mcp/marketplace/snapshot.ts";
import { validerEntree, type CguStatut, type EntreeCatalogue } from "./schema.ts";

export const CATALOG_PATH = fileURLToPath(new URL("../../../docs/catalog/tools.json", import.meta.url));

export type SourceCatalogue = "tools.json" | "connectors_marketplace" | "integrations" | "mcp_marketplace";

export interface VueOutil {
  id: string; nom: string; sources: SourceCatalogue[];
  cgu: CguStatut; qualifie: boolean; entree: EntreeCatalogue | null;
}

/** Lit et valide le catalogue ; entrée invalide ou en double ignorée et journalisée. */
export function chargerCatalogue(path: string = CATALOG_PATH): EntreeCatalogue[] {
  let brut: { outils?: unknown } | null = null;
  try {
    brut = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // fichier absent ou JSON invalide : même traitement qu'une liste absente
  }
  if (!Array.isArray(brut?.outils)) {
    log("error", { msg: "tools_catalog.illisible", path });
    return [];
  }
  const out: EntreeCatalogue[] = [];
  for (const raw of brut.outils) {
    const r = validerEntree(raw);
    const erreur = !r.ok ? r.erreur : out.some((e) => e.id === r.entree.id) ? "id en double" : null;
    if (r.ok && erreur === null) out.push(r.entree);
    else log("event", { msg: "tools_catalog.entree_ignoree", id: (raw as { id?: unknown } | null)?.id, erreur });
  }
  return out;
}

/** Vue fusionnée : tools.json d'abord, puis les anciens catalogues rattachés par id ou alias. */
export function catalogueFusionne(entrees: EntreeCatalogue[] = chargerCatalogue()): VueOutil[] {
  const vues = new Map<string, VueOutil>();
  const alias = new Map<string, string>();
  for (const e of entrees) {
    vues.set(e.id, { id: e.id, nom: e.nom, sources: ["tools.json"], cgu: e.cgu.statut, qualifie: e.qualification !== null, entree: e });
    for (const a of e.alias) alias.set(a, e.id);
  }
  const anciens: [SourceCatalogue, { id: string; nom: string }[]][] = [
    ["connectors_marketplace", MARKETPLACE.map((m) => ({ id: m.id, nom: m.name }))],
    ["integrations", listIntegrations().map((i) => ({ id: i.id, nom: i.display_name }))],
    ["mcp_marketplace", listSnapshotEntries().map((s) => ({ id: s.id, nom: s.name }))],
  ];
  for (const [source, liste] of anciens) {
    for (const { id: brut, nom } of liste) {
      const id = alias.get(brut) ?? brut;
      const vue = vues.get(id);
      if (!vue) vues.set(id, { id, nom, sources: [source], cgu: "a_instruire", qualifie: false, entree: null });
      else if (!vue.sources.includes(source)) vue.sources.push(source);
    }
  }
  return [...vues.values()].filter((v) => v.cgu !== "refuse");
}
