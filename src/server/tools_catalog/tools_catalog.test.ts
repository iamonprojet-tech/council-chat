// Spec 019 PR 1 — catalogue d'outils : schéma, chargement, fusion en lecture, gate.
import "../test_helpers/force_test_db.ts";
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import Fastify from "fastify";
import { validerEntree, WRITE_CAPS, type EntreeCatalogue } from "./schema.ts";
import { CATALOG_PATH, chargerCatalogue, catalogueFusionne } from "./load.ts";
import { registerToolsCatalogRoutes } from "./routes.ts";

function base(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: "outil_test", nom: "Outil test", categorie: "mail", famille: "adaptateur", auth: "oauth",
    niveaux: { lecture: ["lire"], ecriture: ["ecrire"] },
    outils: [{ id: "outil_test.list", capacites: ["external_read"] }, { id: "outil_test.send", capacites: ["external_write"] }],
    egress: ["api.exemple.fr:443"], mainteneur: "boby", ...over };
}

function erreur(raw: unknown): string {
  const r = validerEntree(raw);
  return r.ok ? assert.fail("entrée acceptée à tort") : r.erreur;
}

describe("schéma d'une entrée", () => {
  it("entrée minimale valide : CGU à instruire par défaut, champs optionnels normalisés", () => {
    const r = validerEntree(base());
    assert.ok(r.ok);
    const { cgu, lecture_seule_forcee, qualification, remplacant_natif, alias } = r.entree;
    assert.deepEqual({ cgu, lecture_seule_forcee, qualification, remplacant_natif, alias },
      { cgu: { statut: "a_instruire", source: null, date: null }, lecture_seule_forcee: false, qualification: null, remplacant_natif: null, alias: [] });
  });

  it("refuse les champs inconnus, les enums hors liste et les formats invalides", () => {
    assert.match(erreur(base({ secret: "x" })), /champ inconnu/);
    assert.match(erreur(base({ categorie: "jeux" })), /categorie/);
    assert.match(erreur(base({ famille: "scraping" })), /famille/);
    assert.match(erreur(base({ auth: "mot_de_passe" })), /auth/);
    assert.match(erreur(base({ id: "Pas Bon" })), /id/);
    assert.match(erreur(base({ egress: ["exemple.fr"] })), /egress/);
    assert.match(erreur(base({ mainteneur: "" })), /mainteneur/);
    assert.match(erreur(base({ outils: [{ id: "x.y", capacites: ["voler"] }] })), /capacites/);
    assert.match(erreur(base({ outils: [{ id: "x.y", capacites: [] }, { id: "x.y", capacites: [] }] })), /double/);
    assert.match(erreur(base({ niveaux: { lecture: "tout" } })), /niveaux/);
    assert.match(erreur(base({ qualification: { version_api: "v1" } })), /qualification/);
    assert.match(erreur(base({ lecture_seule_forcee: "oui" })), /lecture_seule_forcee/);
    const q = { version_api: "v1", date: "2026-10-13", test_sante: "outil_test.list" };
    assert.deepEqual((validerEntree(base({ qualification: q })) as { entree: { qualification: unknown } }).entree.qualification, q);
    for (const t of ["outil_test.send", "outil_test.inconnu"]) assert.match(erreur(base({ qualification: { ...q, test_sante: t } })), /test_sante/);
    assert.match(erreur("pas un objet"), /objet/);
  });

  it("toute écriture monétaire ou irréversible est aussi external_write", () => {
    assert.match(erreur(base({ outils: [{ id: "x.pay", capacites: ["monetary"] }] })), /external_write/);
    assert.ok(validerEntree(base({ outils: [{ id: "x.pay", capacites: ["monetary", "external_write"] }] })).ok);
  });

  it("lecture d'abord : banque et caisse sont en lecture seule forcée, sans outil d'écriture", () => {
    const lecture = { niveaux: { lecture: ["lire"], ecriture: [] }, outils: [{ id: "b.solde", capacites: ["external_read"] }] };
    assert.match(erreur(base({ categorie: "banque", ...lecture })), /lecture_seule_forcee/);
    assert.ok(validerEntree(base({ categorie: "caisse", lecture_seule_forcee: true, ...lecture })).ok);
    for (const cap of WRITE_CAPS) {
      const outils = [{ id: "b.ecrit", capacites: [cap, "external_write"] }];
      assert.match(erreur(base({ categorie: "banque", lecture_seule_forcee: true, niveaux: lecture.niveaux, outils })), /écriture/);
    }
    assert.match(erreur(base({ lecture_seule_forcee: true, outils: lecture.outils })), /scope d'écriture/);
  });

  it("CGU « autorise » seulement avec une page source https et une date valide", () => {
    assert.match(erreur(base({ cgu: { statut: "autorise" } })), /cgu/);
    assert.match(erreur(base({ cgu: { statut: "autorise", source: "http://x.fr/cgu", date: "2026-10-13" } })), /cgu/);
    assert.match(erreur(base({ cgu: { statut: "autorise", source: "https://x.fr/cgu", date: "2026-13-45" } })), /cgu/);
    assert.match(erreur(base({ cgu: { statut: "peut-etre" } })), /cgu/);
    assert.ok(validerEntree(base({ cgu: { statut: "autorise", source: "https://x.fr/cgu", date: "2026-10-13" } })).ok);
  });
});

describe("chargement et fusion", () => {
  it("le catalogue versionné se charge sans entrée rejetée et tout y est à instruire", () => {
    const entrees = chargerCatalogue();
    assert.equal(entrees.length, JSON.parse(readFileSync(CATALOG_PATH, "utf8")).outils.length);
    for (const e of entrees) {
      assert.equal(e.cgu.statut, "a_instruire", e.id);
      if (e.categorie === "banque" || e.categorie === "caisse") {
        assert.ok(e.outils.every((o) => !o.capacites.some((c) => WRITE_CAPS.includes(c))), e.id);
      }
    }
  });

  it("entrée invalide ignorée, doublon ignoré, fichier illisible = catalogue vide", () => {
    const path = join(mkdtempSync(join(tmpdir(), "boby-tools-cat-")), "tools.json");
    writeFileSync(path, JSON.stringify({ version: 1, outils: [base(), base({ categorie: "jeux", id: "autre" }), base()] }));
    assert.deepEqual(chargerCatalogue(path).map((e) => e.id), ["outil_test"]);
    writeFileSync(path, "{pas du json");
    assert.deepEqual(chargerCatalogue(path), []);
    writeFileSync(path, JSON.stringify({ version: 1 }));
    assert.deepEqual(chargerCatalogue(path), []);
  });

  it("fusionne en lecture les trois catalogues existants, alias compris, sans doublon", () => {
    const vue = catalogueFusionne();
    const ids = vue.map((v) => v.id);
    assert.equal(new Set(ids).size, ids.length);
    const sources = (id: string) => vue.find((v) => v.id === id)?.sources;
    assert.deepEqual(sources("gmail"), ["tools.json", "connectors_marketplace", "integrations"]);
    assert.deepEqual(sources("google_calendar"), ["tools.json", "connectors_marketplace", "mcp_marketplace"]);
    assert.ok(!ids.includes("calendar") && !ids.includes("github_official"));
    const notion = vue.find((v) => v.id === "notion");
    assert.deepEqual([notion?.entree, notion?.cgu, notion?.qualifie], [null, "a_instruire", false]);
    assert.ok(vue.filter((v) => v.entree && !v.entree.qualification).every((v) => !v.qualifie));
  });

  it("une entrée « refuse » est masquée, avec ses alias venus des anciens catalogues", () => {
    const refuse = validerEntree(base({ id: "gmail", cgu: { statut: "refuse" } })) as { entree: EntreeCatalogue };
    const vue = catalogueFusionne([refuse.entree]);
    assert.ok(!vue.some((v) => v.id === "gmail"));
    assert.ok(vue.some((v) => v.id === "notion"));
  });
});

describe("routes /api/tools/catalog", () => {
  it("gate OFF par défaut : aucune entrée exposée ; activation auditée puis lecture", async () => {
    const app = Fastify();
    registerToolsCatalogRoutes(app);
    const off = await app.inject({ method: "GET", url: "/api/tools/catalog" });
    assert.deepEqual(off.json(), { ok: true, enabled: false, outils: [] });
    assert.equal((await app.inject({ method: "POST", url: "/api/tools/catalog/enabled", payload: { enabled: "oui" } })).statusCode, 400);
    const on = await app.inject({ method: "POST", url: "/api/tools/catalog/enabled", payload: { enabled: true } });
    assert.deepEqual(on.json(), { ok: true, enabled: true });
    const body = (await app.inject({ method: "GET", url: "/api/tools/catalog" })).json() as { enabled: boolean; outils: { id: string }[] };
    assert.ok(body.enabled && body.outils.some((o) => o.id === "github"));
    await app.close();
  });
});
