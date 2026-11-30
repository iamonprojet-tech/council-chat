import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const uiFiles = [
  "../components/Composer.tsx",
  "../components/ConnectorsAdmin.tsx",
  "../components/cockpit/ProjectMemoryPanel.tsx",
  "../App.tsx",
];

test("les actions sensibles utilisent le dialogue Boby, jamais confirm/prompt natif", () => {
  for (const rel of uiFiles) {
    const source = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.doesNotMatch(source, /\b(?:window\.)?(?:confirm|prompt)\s*\(/, rel);
  }
});

test("le dialogue Boby est modal, nommé et fermable au clavier", () => {
  const source = readFileSync(new URL("../components/AppDialog.tsx", import.meta.url), "utf8");
  assert.match(source, /role="dialog"/);
  assert.match(source, /aria-modal="true"/);
  assert.match(source, /aria-labelledby=/);
  assert.match(source, /event\.key === "Escape"/);
});

test("le plafond Discussion annonce des prises de parole totales", () => {
  const source = readFileSync(new URL("../components/Composer.tsx", import.meta.url), "utf8");
  assert.match(source, /Prises de parole max\s*:/u);
  assert.doesNotMatch(source, /Tours auto\s*:/u);
});

test("mode Projet éteint : les deux chemins d'envoi proposent de l'allumer avant d'envoyer", () => {
  const source = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
  assert.match(source, /if \(!\(await projectModeReady\(\)\)\) return false;/); // discussion ouverte
  assert.match(source, /if \(!\(await projectModeReady\(\)\)\) return null;/); // nouvelle demande, avant de créer la discussion
  assert.match(source, /mode !== "projet" \|\| !settings \|\| settings\.engineEnabled\) return true;/);
});

test("supprimer une routine passe par une demande d'accord, jamais par un clic direct", () => {
  const source = readFileSync(new URL("../components/RoutinesPanel.tsx", import.meta.url), "utf8");
  assert.equal(source.match(/api\.routines\.remove\(/g)?.length, 1);
  assert.match(source, /confirm\(\{[^]*?destructive: true[^]*?api\.routines\.remove\(/);
});
