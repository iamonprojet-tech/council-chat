import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const UI = resolve(import.meta.dirname, "../components/ConnectorsMarketplace.tsx");
const ADMIN = resolve(import.meta.dirname, "../components/ConnectorsAdmin.tsx");

test("Marketplace : modale reste ouverte sur erreur, états empty/no-results visibles", () => {
  const src = readFileSync(UI, "utf8");
  assert.match(src, /adapter_error/);
  assert.match(src, /Catalogue vide/);
  assert.match(src, /Aucun résultat pour cette recherche/);
  assert.match(src, /Natif non raccordé/);
  assert.match(src, /setListError/);
  assert.match(src, /Pas de sonde fournisseur vérifiée/);
  assert.match(src, /tools_installed/);
  assert.match(src, /status === "ready"/);
  assert.match(src, /0 outil découvert/);
  assert.doesNotMatch(src, /Ce service est déjà configuré nativement/);
  assert.doesNotMatch(src, /Connecteur prêt/);
});

test("ConnectorsAdmin : honesty vient du backend, pas d'un Set React", () => {
  const src = readFileSync(ADMIN, "utf8");
  assert.doesNotMatch(src, /credentialOnlyServices/);
  assert.match(src, /t\.credential_only/);
});
