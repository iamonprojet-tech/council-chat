import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { budgetLine, emptyMessage, formatAge, isOpenable, openTarget, stateLabel, statusLabel, targetLabel } from "./my_day.ts";

const NOW = new Date("2026-10-13T10:00:00.000Z");

describe("my_day", () => {
  it("formatAge : à l'instant, minutes, heures, jours, date invalide", () => {
    assert.equal(formatAge("2026-10-13T09:59:40.000Z", NOW), "à l'instant");
    assert.equal(formatAge("2026-10-13T09:55:00.000Z", NOW), "il y a 5 min");
    assert.equal(formatAge("2026-10-13T07:00:00.000Z", NOW), "il y a 3 h");
    assert.equal(formatAge("2026-10-11T10:00:00.000Z", NOW), "il y a 2 j");
    assert.equal(formatAge("2026-10-13T10:00:30.000Z", NOW), "à l'instant");
    assert.equal(formatAge("pas une date", NOW), "");
  });

  it("stateLabel (S.7) : libellés recommandés", () => {
    assert.equal(stateLabel("ready"), "Prête à approuver");
    assert.equal(stateLabel("to_renew"), "À renouveler");
  });

  it("statusLabel : statuts connus en clair, inconnu rendu tel quel", () => {
    assert.equal(statusLabel("needs_confirm"), "attend votre accord");
    assert.equal(statusLabel("pending"), "en attente");
    assert.equal(statusLabel("error"), "échec");
    assert.equal(statusLabel("REVIEW_FAILED"), "revue échouée");
    assert.equal(statusLabel("PATCH_READY"), "PATCH_READY");
  });

  it("targetLabel et isOpenable : un écran web s'ouvre, Telegram non", () => {
    assert.equal(targetLabel({ nav: "chats", conversation_id: "c1" }), "Ouvrir la discussion");
    assert.equal(targetLabel({ nav: "engine-runs", conversation_id: "c1" }), "Ouvrir la mission");
    assert.equal(targetLabel({ nav: "proposals" }), "Ouvrir les propositions");
    assert.equal(targetLabel({ nav: "agentic-runs" }), "Ouvrir les runs agentiques");
    assert.equal(targetLabel({ nav: "routines" }), "Ouvrir les routines");
    assert.equal(targetLabel({ nav: "telegram" }), "Suivi sur Telegram");
    assert.equal(isOpenable({ nav: "routines" }), true);
    assert.equal(isOpenable({ nav: "telegram" }), false);
    assert.equal(targetLabel({ nav: "inbox" }), "Se décide dans À valider");
    assert.equal(isOpenable({ nav: "inbox" }), false, "interface actuelle : pas d'écran À valider");
    assert.equal(isOpenable({ nav: "inbox" }, true), true);
  });

  it("budgetLine : montants en euros-format français, dollars", () => {
    assert.equal(budgetLine({ spent_usd: 0.25, limit_usd: 7 }), "0,25 $ dépensés sur 7,00 $ aujourd'hui");
    assert.equal(budgetLine({ spent_usd: 0.25, limit_usd: 0 }), "0,25 $ dépensés aujourd'hui, sans plafond");
    assert.equal(budgetLine({ spent_usd: 0.1 + 0.2, limit_usd: 5 }), "0,30 $ dépensés sur 5,00 $ aujourd'hui");
  });

  it("emptyMessage : un message utile par bloc", () => {
    assert.match(emptyMessage("to_validate"), /Rien à valider/);
    assert.match(emptyMessage("today"), /Aucun travail/);
    assert.match(emptyMessage("todo"), /Rien à reprendre/);
  });

  it("openTarget : un projet prêt s'ouvre sur sa page, le reste sur sa cible", () => {
    const item = { id: "mission:m1", title: "Projet prêt", status: "ready", at: "", target: { nav: "chats" as const, conversation_id: "c" } };
    assert.deepEqual(openTarget(item, true), { nav: "chats", conversation_id: "c", mission_id: "m1" });
    assert.deepEqual(openTarget({ ...item, id: "question:q" }, true), item.target);
    // Sans interface v3, pas de page projet : la discussion reste la cible, et le libellé le dit.
    assert.deepEqual(openTarget(item, false), item.target);
    assert.equal(targetLabel(openTarget(item, true)), "Ouvrir le projet");
    assert.equal(targetLabel(openTarget(item, false)), "Ouvrir la discussion");
  });

  it("statusLabel : un projet prêt se lit « prêt à valider », jamais « ready »", () => {
    assert.equal(statusLabel("ready"), "prêt à valider");
  });
});
