import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  alertLabel, brokerApprovable, brokerDecidable, brokerStateLabel, brokerDecisionBody, brokerEditable, brokerError, brokerFacts, brokerItems, brokerRetryable, parseBrokerEffect,
  type BrokerEffect,
} from "./broker_effects.ts";

const APERCU = {
  quoi: "Commenter la PR #412 du dépôt vallaud/facturation-api", depot: "vallaud/facturation-api", visibilite: "private", public: false,
  notifies: ["auteur de la PR", "abonnés de la PR", 3], combien: "1 commentaire, 230 caractères",
  reversible: "Oui, supprimable ; les notifications déjà envoyées restent", cout: "0 €", texte: "Le cache n’expire jamais.",
  alertes: [{ level: "alerte", code: "mention", detail: "@mbertin" }, { level: "alerte", code: "depot_public" }, { detail: "sans code" }, "x"],
};
const EFFECT = {
  ok: true, csrf: "c".repeat(64),
  effect: {
    id: "e1", kind: "github_pr_comment", status: "proposee", status_reason: null, simulation: false, created_at: "2026-10-14T09:00:00Z",
    expires_at: "2026-10-14T21:00:00Z", render_version: 1, envelope_hash: "abcd1234", compte: "nadia", empreinte: "ABCD-1234", apercu: APERCU,
  },
};

describe("broker_effects (adaptateur du courtier)", () => {
  it("liste : seules les propositions vivantes, titre recalculé ou neutre", () => {
    const items = brokerItems({ ok: true, effects: [
      { id: "e1", status: "proposee", created_at: "2026-10-14T09:00:00Z", quoi: "Commenter la PR #412", simulation: false },
      { id: "e2", status: "proposee", created_at: "2026-10-14T08:00:00Z", quoi: null, simulation: true },
      { id: "e3", status: "approuvee", created_at: "2026-10-14T08:00:00Z", quoi: "déjà approuvée" },
      { id: "e5", status: "a_trancher", created_at: "2026-10-14T07:00:00Z", quoi: "Relancer la CI" },
      { id: "e4", status: "proposee" }, null,
    ] });
    assert.deepEqual(items, [
      { key: "broker:e1", kind: "broker", ref: "e1", title: "Commenter la PR #412", summary: "Action externe, proposée", at: "2026-10-14T09:00:00Z", target: null },
      { key: "broker:e2", kind: "broker", ref: "e2", title: "Action externe", summary: "Action externe, simulation", at: "2026-10-14T08:00:00Z", target: null },
      { key: "broker:e5", kind: "broker", ref: "e5", title: "Relancer la CI", summary: "Action externe, à trancher", at: "2026-10-14T07:00:00Z", target: null },
    ]);
    assert.deepEqual(brokerItems({ ok: false, error: "introuvable" }), []);
    assert.deepEqual(brokerItems(null), []);
  });

  it("détail : réponse validée, faits présents seulement, corps de décision B2", () => {
    assert.equal(parseBrokerEffect({ ok: true, effect: EFFECT.effect }), null, "sans jeton CSRF");
    assert.equal(parseBrokerEffect({ ...EFFECT, effect: { ...EFFECT.effect, render_version: "1" } }), null);
    assert.equal(parseBrokerEffect({ ok: false }), null);
    const e = parseBrokerEffect(EFFECT) as BrokerEffect;
    assert.deepEqual(e.notifies, ["auteur de la PR", "abonnés de la PR"]);
    assert.deepEqual(e.alertes, [{ code: "mention", detail: "@mbertin" }, { code: "depot_public", detail: null }]);
    assert.deepEqual(brokerFacts(e), [
      { label: "Ce qui va se passer", value: APERCU.quoi },
      { label: "Destinataire", value: "vallaud/facturation-api", detail: "Visibilité : private. Notifie : auteur de la PR, abonnés de la PR" },
      { label: "Concerné", value: "1 commentaire, 230 caractères" },
      { label: "Réversible", value: "Oui, supprimable", detail: "Les notifications déjà envoyées restent", tone: "rev" },
      { label: "Coût", value: "0 €" },
      { label: "Compte", value: "Agira en tant que @nadia" },
      { label: "Empreinte", value: "ABCD-1234" },
    ]);
    assert.deepEqual(brokerDecisionBody(e, "denied"), { decision: "denied", shown_envelope_hash: "abcd1234", render_version: 1, csrf: "c".repeat(64) });
    assert.equal(brokerDecidable(e), true);
    assert.equal(e.simulation, false);
    assert.equal(brokerApprovable(e), true);
    const sim = parseBrokerEffect({ ...EFFECT, effect: { ...EFFECT.effect, simulation: true } }) as BrokerEffect;
    assert.equal(brokerApprovable(sim), false, "une simulation se refuse, ne s'approuve pas");
    assert.equal(brokerDecidable(sim), true);
    assert.equal(brokerEditable(e), true);
  });

  it("relance de CI : aucun texte, rien à modifier ; périmée, plus rien à décider", () => {
    const rerun = parseBrokerEffect({ ...EFFECT, effect: { ...EFFECT.effect, status: "perimee", compte: null, empreinte: null, expires_at: null,
      apercu: { quoi: "Relancer", depot: "d", combien: "2 jobs", reversible: "Non : ne se défait pas", cout: "inconnu" } } }) as BrokerEffect;
    assert.equal(rerun.texte, null);
    assert.deepEqual(rerun.alertes, []);
    assert.equal(brokerDecidable(rerun), false);
    assert.equal(brokerRetryable(rerun), false);
    assert.equal(brokerRetryable({ ...rerun, status: "a_trancher" }), true);
    assert.equal(brokerEditable(rerun), false);
    assert.equal(brokerEditable({ ...rerun, status: "proposee" }), false);
    assert.deepEqual(brokerFacts(rerun)[1], { label: "Destinataire", value: "d" });
    assert.equal(brokerStateLabel(rerun), "Périmé : la cible a changé depuis la proposition");
    assert.equal(brokerStateLabel({ ...rerun, status_reason: "workflow_non_qualifie" }), "Périmé : le workflow n’est plus qualifié");
    assert.equal(brokerStateLabel({ ...rerun, status: "expiree" }), "Expiré : le délai de décision est passé");
    assert.equal(brokerStateLabel({ ...rerun, status: "refusee" }), "Cette proposition ne se décide plus");
    assert.deepEqual(brokerFacts(parseBrokerEffect({ ...EFFECT, effect: { ...EFFECT.effect, apercu: "x" } }) as BrokerEffect).map((f) => f.label), ["Compte", "Empreinte"]);
  });

  it("refus du serveur en clair", () => {
    assert.equal(brokerError({ ok: false, error: "conflit" }, 409), "La proposition a changé, relisez-la.");
    assert.equal(brokerError({ ok: false, error: "halt" }, 409), "Refusé : halt");
    assert.equal(brokerError(null, 502), "Refusé (HTTP 502)");
  });

  it("relance de CI : tout le périmètre affiché, dépôt public signalé, alertes lisibles", () => {
    const ci = parseBrokerEffect({ ...EFFECT, effect: { ...EFFECT.effect, apercu: {
      quoi: "Relancer", depot: "vallaud/api", public: true, visibilite: "public", branche: "feat/x", pr: 418,
      workflow: "ci.yml (version 1a2b, qualifiée)", evenement: "pull_request", jobs_relances: ["tests", 3, "lint"], jobs_dependants: "aucun",
      combien: "2 jobs", reversible: "Non : ne se défait pas", cout: "inconnu", alertes: [{ code: "relance_deja_tentee" }],
    } } }) as BrokerEffect;
    assert.deepEqual(brokerFacts(ci)[1], { label: "Destinataire", value: "vallaud/api", tone: "irrev",
      detail: "PUBLIC : lisible par tous. Branche : feat/x. PR #418. Workflow : ci.yml (version 1a2b, qualifiée). Événement : pull_request. Jobs relancés : tests, lint. Jobs dépendants : aucun" });
    assert.equal(alertLabel(ci.alertes[0]), "Relance déjà tentée");
    assert.equal(alertLabel({ code: "inconnu", detail: null }), "inconnu");
    assert.equal(alertLabel({ code: "mention", detail: "@x" }), "@x");
    assert.deepEqual(parseBrokerEffect({ ...EFFECT, effect: { ...EFFECT.effect, apercu: { pr: "12" } } })!.scope, ["PR #12"]);
  });
});
