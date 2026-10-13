// Attribution d'un hit à une ligne JavaScript : voies du modèle c8 jamais
// atteintes ailleurs — ligne de continuation sans statement propre, et
// arbitrage par sous-région négative dans un court-circuit.
//
// Ces tests n'appellent que `canonicalJavaScriptRegions` (dénominateur réel,
// issu de l'AST) et `hitForJavaScriptLine` (attribution). Aucun seuil, base,
// exclusion ou classifieur n'est touché.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  canonicalJavaScriptRegions,
  hitForJavaScriptLine,
} from "../../scripts/diff-coverage-core.mjs";

type Span = { start: { line: number; column: number }; end: { line: number; column: number } };
type Region = { kind: string; group: string; span: Span; hits: number };

test("une ligne de continuation est prouvée par le statement le plus spécifique qui la couvre", () => {
  const source = [
    "export const banner = `première",  // 1 : ouverture du template
    "seconde ligne du template`;",      // 2 : continuation, aucun statement ne démarre ici
    "",
  ].join("\n");
  const filename = "src/banner.mjs";
  const regions = canonicalJavaScriptRegions(source, filename);
  // La ligne 2 est bien au dénominateur : son contenu change la valeur produite.
  assert.ok(regions.runtimeModel.lines.has(2));
  assert.ok(regions.runtimeModel.continuationLines.has(2));

  const spanning: Region = {
    kind: "statement",
    group: "statement:0",
    span: { start: { line: 1, column: 0 }, end: { line: 2, column: 27 } },
    hits: 3,
  };
  // Aucun statement ne commence ligne 2 : sans la règle de continuation, la
  // ligne serait perdue. Avec elle, le statement englobant fait foi.
  assert.equal(hitForJavaScriptLine(2, regions, [{ kind: "c8", regions: [spanning] }]), 3);
  assert.equal(
    hitForJavaScriptLine(2, regions, [{ kind: "c8", regions: [{ ...spanning, hits: 0 }] }]),
    0,
  );

  const wider: Region = {
    kind: "statement",
    group: "statement:1",
    span: { start: { line: 1, column: 0 }, end: { line: 3, column: 0 } },
    hits: 9,
  };
  // Deux statements couvrent la ligne : seul le plus spécifique décide.
  assert.equal(
    hitForJavaScriptLine(2, regions, [{ kind: "c8", regions: [wider, { ...spanning, hits: 1 }] }]),
    1,
  );
});

test("une sous-région négative du noeud interdit le crédit d'un court-circuit c8", () => {
  const source = [
    "const a = 0;",              // 1
    "const b = 2;",              // 2
    "export const pick = a || b;", // 3 : le RHS `b` est conditionnel
    "",
  ].join("\n");
  const filename = "src/pick.mjs";
  const regions = canonicalJavaScriptRegions(source, filename);
  const canonicalBranches = (regions as unknown as Region[])
    .filter((region) => region.kind === "branch" && region.span.start.line === 3);
  assert.equal(canonicalBranches.length, 2, "`a || b` produit deux alternatives canoniques");
  const [left, right] = canonicalBranches;

  const statement: Region = {
    kind: "statement",
    group: "statement:0",
    span: { start: { line: 3, column: 0 }, end: { line: 3, column: 27 } },
    hits: 5,
  };
  // Une sous-région du noeud `a || b` qui reste à zéro (ici l'alternative
  // gauche) prouve que V8 a vu une alternative non prise : la ligne du RHS ne
  // peut pas être créditée par la seule présence du noeud.
  const negative: Region = { kind: "branch", group: "branch:0", span: left.span, hits: 0 };
  // Preuve positive au niveau du noeud ENTIER `a || b` : sans la garde de
  // sous-région négative, elle suffirait à créditer la ligne. C'est elle qui
  // rend le refus ci-dessous falsifiable.
  const positiveNode: Region = {
    kind: "branch",
    group: "branch:node",
    span: {
      start: { line: 3, column: left.span.start.column },
      end: { line: 3, column: right.span.end.column },
    },
    hits: 7,
  };
  assert.equal(
    hitForJavaScriptLine(3, regions, [{ kind: "c8", regions: [statement, positiveNode, negative] }]),
    0,
  );
  // La même sous-région positive redevient une preuve recevable.
  assert.equal(
    hitForJavaScriptLine(3, regions, [
      { kind: "c8", regions: [statement, { ...negative, hits: 2 }] },
    ]),
    1,
  );
});
