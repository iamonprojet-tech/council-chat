import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { cguLabel, errorText, installSummary, outilLine, resultMessage, skillStatusLabel, uninstallSummary, widgetLabel, type Pack } from "./packs.ts";

const PACK: Pack = {
  id: "ingenieur", nom: "Ingénieur", metier: "Développement logiciel", version: "1.0.0", installe: false,
  outils: [
    { id: "github", nom: "GitHub", cgu: "a_instruire", qualifie: false, remplacant_natif: null },
    { id: "git", nom: "git (dépôt local)", cgu: "autorise", qualifie: true, remplacant_natif: null },
  ],
  skills: [{ name: "tdd", status: "draft" }, { name: "pr", status: "active" }],
  bots_proposes: [{ id: "veille_pr", nom: "Veille PR", description: "Signale les PR.", etat: "desactive" }],
  tableau_de_bord: ["ci_en_echec"],
};

describe("packs", () => {
  it("cguLabel et outilLine : statut CGU et test en français simple", () => {
    assert.equal(cguLabel("a_instruire"), "conditions d'utilisation pas encore vérifiées");
    assert.equal(cguLabel("autorise"), "conditions d'utilisation vérifiées : usage permis");
    assert.equal(cguLabel("refuse"), "conditions d'utilisation : usage interdit");
    assert.equal(outilLine(PACK.outils[0]), "conditions d'utilisation pas encore vérifiées · pas encore testé par boby");
    assert.equal(outilLine(PACK.outils[1]), "conditions d'utilisation vérifiées : usage permis · testé par boby");
    assert.equal(outilLine({ ...PACK.outils[0], remplacant_natif: "agenda" }),
      "conditions d'utilisation pas encore vérifiées · pas encore testé par boby · équivalent intégré à boby : agenda");
  });

  it("skillStatusLabel et widgetLabel : connus en clair, inconnus tels quels", () => {
    assert.equal(skillStatusLabel("draft"), "brouillon, pas utilisée");
    assert.equal(skillStatusLabel("active"), "active");
    assert.equal(skillStatusLabel("archived"), "archivée");
    assert.equal(skillStatusLabel("absente"), "pas encore installée");
    assert.equal(skillStatusLabel("autre"), "autre");
    assert.equal(widgetLabel("ci_en_echec"), "PR dont la CI échoue");
    assert.equal(widgetLabel("x"), "x");
  });

  it("installSummary : skills activées, aucun outil connecté, bot désactivé", () => {
    const s = installSummary(PACK);
    assert.equal(s[0], "Installe et active, si ce n'est déjà fait, 2 skills : tdd, pr. Une skill que vous avez modifiée n'est pas écrasée.");
    assert.equal(s[1], "Outils recommandés : GitHub, git (dépôt local). Aucun n'est connecté par l'installation.");
    assert.equal(s[2], "Bot proposé : Veille PR, qui reste désactivé.");
    assert.equal(s.length, 3);
    assert.equal(installSummary({ ...PACK, skills: [PACK.skills[0]], outils: [], bots_proposes: [] })[0],
      "Installe et active, si ce n'est déjà fait, 1 skill : tdd. Une skill que vous avez modifiée n'est pas écrasée.");
  });

  it("uninstallSummary : archive, jamais de suppression", () => {
    const s = uninstallSummary().join(" ");
    assert.match(s, /archivées, jamais supprimées/);
    assert.match(s, /restaurer dans Mémoire/);
    assert.match(s, /modifiées depuis restent telles quelles/);
  });

  it("resultMessage : compte, pluriel et skills conservées avec leur raison", () => {
    assert.equal(resultMessage({ ok: true, activees: ["tdd", "pr"], conservees: [] }), "Pack installé : 2 skills activées.");
    assert.equal(resultMessage({ ok: true, activees: [], conservees: [{ name: "pr", raison: "modifiée localement" }] }),
      "Pack installé : 0 skill activée. Laissée telle quelle : pr (modifiée localement).");
    assert.equal(resultMessage({ ok: true, retirees: ["tdd"], conservees: [{ name: "a", raison: "r1" }, { name: "b", raison: "r2" }] }),
      "Pack désinstallé : 1 skill archivée. Laissées telles quelles : a (r1), b (r2).");
  });

  it("errorText : erreur d'installation, erreur de route, code HTTP", () => {
    assert.equal(errorText({ erreur: "skill x refusée" }), "skill x refusée");
    assert.equal(errorText({ error: "packs désactivés" }), "packs désactivés");
    assert.equal(errorText({ httpStatus: 502 }), "réponse inattendue du serveur (HTTP 502)");
  });
});
