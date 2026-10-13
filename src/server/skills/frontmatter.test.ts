// Spec 009 — parseur de frontmatter SKILL.md (sous-ensemble YAML strict).
import assert from "node:assert/strict";
import { test } from "node:test";

import { parseSkillFile } from "./frontmatter.ts";

const VALID = [
  "---",
  "name: deploy-vps",
  "description: \"Déployer boby sur le VPS, étape par étape\"",
  "alwaysApply: true",
  "userInvocable: false",
  "license: MIT",
  "compatibility: [claude, codex]",
  "metadata:",
  "  owner: bibi",
  "  version: 2",
  "  reviewed: true",
  "---",
  "",
  "# Déploiement",
  "",
  "1. ssh ; 2. pull ; 3. restart.",
  "",
].join("\n");

test("parse les scalaires, les booléens, les listes en ligne et un niveau sous metadata", () => {
  const r = parseSkillFile(VALID);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.frontmatter.name, "deploy-vps");
  assert.equal(r.frontmatter.description, "Déployer boby sur le VPS, étape par étape");
  assert.equal(r.frontmatter.alwaysApply, true);
  assert.equal(r.frontmatter.userInvocable, false);
  assert.equal(r.frontmatter.license, "MIT");
  assert.deepEqual(r.frontmatter.compatibility, ["claude", "codex"]);
  assert.deepEqual(r.frontmatter.metadata, { owner: "bibi", version: 2, reviewed: true });
  assert.deepEqual(r.frontmatter.extra, {});
  assert.equal(r.body, "# Déploiement\n\n1. ssh ; 2. pull ; 3. restart.");
});

test("tolère CRLF, les lignes vides et les commentaires pleine ligne", () => {
  const r = parseSkillFile("---\r\n# commentaire\r\nname: a1\r\n\r\ndescription: 'x'\r\n---\r\ncorps\r\n");
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.frontmatter.name, "a1");
  assert.equal(r.frontmatter.description, "x");
  assert.equal(r.body, "corps");
});

test("conserve une clé inconnue dans extra sans l'interpréter", () => {
  const r = parseSkillFile("---\nname: a\ndescription: b\nshell: rm -rf /\n---\ncorps\n");
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(r.frontmatter.extra, { shell: "rm -rf /" });
  assert.equal("shell" in r.frontmatter, false);
});

test("rejette un frontmatter absent", () => {
  const r = parseSkillFile("# Pas de frontmatter\ncorps");
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.match(r.reason, /frontmatter absent/);
});

test("rejette un frontmatter non fermé", () => {
  const r = parseSkillFile("---\nname: a\ndescription: b\ncorps sans fermeture");
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.match(r.reason, /non fermé/);
});

test("rejette une imbrication de plus d'un niveau", () => {
  const r = parseSkillFile("---\nname: a\ndescription: b\nmetadata:\n  nested:\n    deep: 1\n---\ncorps\n");
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.match(r.reason, /imbrication/);
});

test("rejette une imbrication sous une clé autre que metadata", () => {
  const r = parseSkillFile("---\nname: a\ndescription:\n  fr: b\n---\ncorps\n");
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.match(r.reason, /description|imbrication|valeur vide/);
});

test("rejette un corps vide", () => {
  const r = parseSkillFile("---\nname: a\ndescription: b\n---\n   \n");
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.match(r.reason, /corps vide/);
});

test("rejette les blocs multi-lignes, les listes en bloc, les objets en ligne et les doublons", () => {
  for (const [fm, motif] of [
    ["description: >\n  texte", /multi-ligne/],
    ["description: |\n  texte", /multi-ligne/],
    ["compatibility:\n  - claude", /imbrication|liste/],
    ["- item", /liste/],
    ["metadata: { a: 1 }", /objet/],
    ["name: a\nname: b", /dupliquée/],
    ["clé invalide sans deux-points", /ligne invalide/],
    ["Bad Key: x", /clé invalide/],
    ["compatibility: [a, [b]]", /liste/],
  ] as const) {
    const r = parseSkillFile(`---\n${fm}\n---\ncorps\n`);
    assert.equal(r.ok, false, fm);
    if (r.ok) return;
    assert.match(r.reason, motif, fm);
  }
});

test("une chaîne quotée non refermée ou une valeur vide est refusée", () => {
  const open = parseSkillFile("---\nname: a\ndescription: \"ouverte\n---\ncorps\n");
  assert.equal(open.ok, false);
  const empty = parseSkillFile("---\nname: a\ndescription:\n---\ncorps\n");
  assert.equal(empty.ok, false);
  if (empty.ok) return;
  assert.match(empty.reason, /valeur vide/);
});

test("les scalaires numériques, null et les chaînes avec échappements sont décodés", () => {
  const r = parseSkillFile("---\nname: a\ndescription: \"dit \\\"ok\\\"\"\nmetadata:\n  n: -3.5\n  z: null\n  s: 'l''a'\n---\ncorps\n");
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.frontmatter.description, "dit \"ok\"");
  assert.deepEqual(r.frontmatter.metadata, { n: -3.5, z: null, s: "l'a" });
});
