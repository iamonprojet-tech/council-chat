// Test de la garde de version agy du connecteur Gemini (Antigravity CLI).
// La sécu du membre council (read-only via `--sandbox -p`) dépend d'agy >= 1.0.6.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { agyMeetsMinVersion } from "./gemini-cli.ts";

test("agyMeetsMinVersion : refuse < 1.0.6 (fail-closed), accepte >=", () => {
  // < 1.0.6 → refus (la garantie read-only de --sandbox -p n'existe pas encore).
  assert.equal(agyMeetsMinVersion("1.0.5"), false);
  assert.equal(agyMeetsMinVersion("1.0.0"), false);
  assert.equal(agyMeetsMinVersion("0.46.0"), false); // ancien versioning gemini-cli
  // >= 1.0.6 → OK.
  assert.equal(agyMeetsMinVersion("1.0.6"), true);
  assert.equal(agyMeetsMinVersion("1.0.11"), true);
  assert.equal(agyMeetsMinVersion("1.2.0"), true);
  assert.equal(agyMeetsMinVersion("2.0.0"), true);
  // Tolère du texte autour de la version.
  assert.equal(agyMeetsMinVersion("agy version 1.0.11\n"), true);
  // Version illisible → refus (fail-closed).
  assert.equal(agyMeetsMinVersion("unknown"), false);
  assert.equal(agyMeetsMinVersion(""), false);
});
