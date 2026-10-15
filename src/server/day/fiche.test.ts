// Fiche d'une demande : chaque champ vient d'une source établie, sinon `null` (« inconnu »).

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { agenticFiche, DIRECT_EXECUTION, enginePlanFiche, EXTERNAL_READ, reversibleFromCapabilities } from "./fiche.ts";

const run = { id: "r1", model: "claude-opus", confirm_id: "c1", pending_tool_id: "filesystem.write_file" };
const pending = (tool_id: string, args: unknown, estimated_cost: string | null = null) => ({
  tool_id, args_json: JSON.stringify(args), estimated_cost,
});

describe("reversibleFromCapabilities", () => {
  it("non seulement sur capacité irréversible ou monétaire déclarée", () => {
    assert.equal(reversibleFromCapabilities(["external_write", "irreversible"]), "Non ; outil déclaré irréversible");
    assert.equal(reversibleFromCapabilities(["monetary"]), "Non ; outil déclaré avec dépense d’argent");
  });
  it("non pour un appel à un service extérieur, lecture comprise : ce qui part ne se reprend pas", () => {
    assert.match(EXTERNAL_READ, /^Non ; /);
    for (const caps of [["external_read"], ["external_read", "credential_required"], ["external_write", "external_read"]]) {
      assert.equal(reversibleFromCapabilities(caps), EXTERNAL_READ, caps.join(","));
    }
  });
  it("inconnu sinon : outil sans capacités, écriture sans plus, outil hors registre", () => {
    assert.equal(reversibleFromCapabilities([]), null);
    assert.equal(reversibleFromCapabilities(["external_write"]), null);
    assert.equal(reversibleFromCapabilities(["rate_limited"]), null);
    // Scope d'autorisation, posé aussi sur des outils locaux : pas une preuve d'envoi extérieur.
    assert.equal(reversibleFromCapabilities(["credential_required"]), null);
    assert.equal(reversibleFromCapabilities(null), null);
  });
});

describe("agenticFiche", () => {
  it("six champs depuis la confirmation signée, le registre et le run", () => {
    const f = agenticFiche({ run, pending: pending("filesystem.write_file", { path: "/tmp/a.txt", content: "x" }, "0,01 $"), capabilities: ["irreversible"] });
    assert.deepEqual(f, {
      type: "agentic_run", id: "r1", confirm_id: "c1",
      quoi: { valeur: "Appeler l’outil filesystem.write_file, puis reprendre le run" },
      cible: { valeur: "/tmp/a.txt" },
      cout: { valeur: "0,01 $" },
      reversible: { valeur: "Non ; outil déclaré irréversible" },
      prepare_par: { valeur: "claude-opus" },
      apercu: { valeur: JSON.stringify({ path: "/tmp/a.txt", content: "x" }, null, 2) },
    });
  });

  it("sans confirmation lisible : outil du run, tout le reste inconnu sauf l'IA", () => {
    const f = agenticFiche({ run, pending: null, capabilities: null });
    assert.equal(f.quoi.valeur, "Appeler l’outil filesystem.write_file, puis reprendre le run");
    for (const k of ["cible", "cout", "reversible", "apercu"] as const) assert.equal(f[k].valeur, null, k);
    assert.equal(f.prepare_par.valeur, "claude-opus");
  });

  it("aucun outil, aucun modèle : rien n'est inventé", () => {
    const f = agenticFiche({ run: { ...run, model: "", pending_tool_id: null }, pending: null, capabilities: null });
    assert.equal(f.quoi.valeur, null);
    assert.equal(f.prepare_par.valeur, null);
  });

  it("cible : seulement pour un schéma connu, jamais devinée d'un nom d'outil", () => {
    const cible = (tool: string, args: unknown) => agenticFiche({ run, pending: pending(tool, args), capabilities: null }).cible.valeur;
    assert.equal(cible("gmail.send", { to: "a@b.fr" }), null);
    for (const t of ["toString", "constructor", "__proto__", "hasOwnProperty"]) assert.equal(cible(t, { path: "/x" }), null, t);
    assert.equal(cible("filesystem.write_file", { path: "" }), null);
    assert.equal(cible("npm.test", { cwd: "/w" }), "Dossier /w");
    assert.equal(cible("gh.issue", { cwd: "/w", title: "t" }), "Dépôt Git du dossier /w");
    assert.equal(cible("gh.release_create", { cwd: "/w", tag: "v1" }), "Dépôt Git du dossier /w");
    assert.equal(cible("gh.create_pr", { cwd: "/w", title: "t", body: "b" }), "Branche main du dépôt Git du dossier /w");
    assert.equal(cible("gh.create_pr", { cwd: "/w", base: "develop" }), "Branche develop du dépôt Git du dossier /w");
    assert.equal(cible("gh.create_pr", { cwd: "/w", base: 3 }), null);
    assert.equal(cible("gh.merge_pr", { cwd: "/w", pr_number: 12 }), "PR n° 12 du dépôt Git du dossier /w");
    assert.equal(cible("gh.merge_pr", { cwd: "/w", pr_number: "12" }), null);
  });

  it("arguments illisibles : ni cible ni aperçu", () => {
    for (const json of ["pas du json", "[1]", "null"]) {
      const f = agenticFiche({ run, pending: { tool_id: "filesystem.write_file", args_json: json, estimated_cost: null }, capabilities: null });
      assert.equal(f.cible.valeur, null);
      assert.equal(f.apercu.valeur, null);
    }
  });
});

describe("enginePlanFiche", () => {
  const mission = { id: "m1", project_id: "p1", access_mode: "READ_ONLY", confirm_id: "k1" };

  it("plan du conseil sur un projet existant", () => {
    const f = enginePlanFiche({ run: mission, project_name: "facturation-api", plan: "1. Lire", estimated_cost: null });
    assert.deepEqual(f, {
      type: "engine_plan", id: "m1", confirm_id: "k1",
      quoi: { valeur: "Exécuter le plan de la mission, en lecture seule" },
      cible: { valeur: "Projet facturation-api" },
      cout: { valeur: null },
      reversible: { valeur: null },
      prepare_par: { valeur: "Le conseil" },
      apercu: { valeur: "1. Lire" },
    });
  });

  it("exécution directe, nouveau projet, écriture", () => {
    const f = enginePlanFiche({ run: { ...mission, project_id: null, access_mode: "WRITE" }, project_name: null, plan: "", estimated_cost: "1 $" });
    assert.equal(f.quoi.valeur, "Exécuter le plan de la mission, avec écriture autorisée");
    assert.equal(f.cible.valeur, "Un nouveau projet, créé automatiquement");
    assert.equal(f.cout.valeur, "1 $");
    assert.equal(f.prepare_par.valeur, null);
    assert.equal(f.apercu.valeur, DIRECT_EXECUTION);
  });

  it("plan illisible, projet disparu, accès inconnu : inconnu", () => {
    const f = enginePlanFiche({ run: { ...mission, access_mode: "?" }, project_name: null, plan: null, estimated_cost: null });
    assert.equal(f.quoi.valeur, "Exécuter le plan de la mission");
    assert.equal(f.cible.valeur, null);
    assert.equal(f.prepare_par.valeur, null);
    assert.equal(f.apercu.valeur, null);
  });
});
