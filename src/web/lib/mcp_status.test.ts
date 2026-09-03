// Audit UI 2026-08-10, P2 #15 — le connecteur GitLab affichait « failed », en
// anglais et en ambre, depuis toujours. Deux défauts : le type client déclarait
// une union de statuts (`pending | installed | error`) que le serveur n'émet
// jamais, donc le badge retombait sur la valeur brute ; et « Échec » laissait
// croire à une panne passagère alors que ce serveur n'a jamais été configuré.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { isNeverConfigured, mcpStatusBadge } from "./mcp_status.ts";

test("un serveur en échec sans aucun outil est « Non configuré »", () => {
  // L'état exact de la ligne gitlab en production.
  const gitlab = { install_status: "failed" as const, tools_count: 0 };

  assert.equal(isNeverConfigured(gitlab), true);
  const badge = mcpStatusBadge(gitlab);
  assert.equal(badge.label, "Non configuré");
  assert.match(badge.hint ?? "", /endpoint/i, "doit dire quoi faire");
});

test("un serveur qui a déjà servi puis tombe reste « Échec »", () => {
  const badge = mcpStatusBadge({ install_status: "failed", tools_count: 12 });

  assert.equal(badge.label, "Échec");
  assert.equal(isNeverConfigured({ install_status: "failed", tools_count: 12 }), false);
});

test("les statuts réellement émis par le serveur sont tous traduits", () => {
  // La régression d'origine : un statut non couvert s'affichait tel quel.
  const cas = [
    { install_status: "ready" as const, tools_count: 35, runtime_ready: true, attendu: "Prêt" },
    { install_status: "pending" as const, tools_count: 0, attendu: "En attente" },
    { install_status: "disabled" as const, tools_count: 3, attendu: "Désactivé" },
  ];
  for (const c of cas) {
    const badge = mcpStatusBadge(c);
    assert.equal(badge.label, c.attendu);
    assert.notEqual(badge.label, c.install_status, "aucun statut brut ne doit fuir dans l'UI");
  }
});

test("ready à 0 outil n'est jamais un badge vert", () => {
  const badge = mcpStatusBadge({ install_status: "ready", tools_count: 0, runtime_ready: true });
  assert.equal(badge.label, "En attente");
  assert.notEqual(badge.label, "Prêt");
  assert.doesNotMatch(badge.className, /text-green/);
});

test("ready sans champ de preuve runtime n'est jamais un badge vert", () => {
  const badge = mcpStatusBadge({ install_status: "ready", tools_count: 12 });
  assert.equal(badge.label, "En attente");
  assert.match(badge.hint ?? "", /sonde runtime/i);
  assert.doesNotMatch(badge.className, /text-green/);
});

test("ready avec inventaire mais sans preuve runtime n'est jamais un badge vert", () => {
  const badge = mcpStatusBadge({
    install_status: "ready",
    tools_count: 12,
    runtime_ready: false,
  });
  assert.equal(badge.label, "En attente");
  assert.match(badge.hint ?? "", /sonde runtime/i);
  assert.doesNotMatch(badge.className, /text-green/);
});

test("chaque badge porte une couleur et une infobulle", () => {
  for (const status of ["ready", "pending", "failed", "disabled"] as const) {
    const badge = mcpStatusBadge({ install_status: status, tools_count: 5, runtime_ready: status === "ready" });
    assert.ok(badge.className.length > 0, `className vide pour ${status}`);
    assert.ok(badge.title.length > 0, `title vide pour ${status}`);
  }
});
