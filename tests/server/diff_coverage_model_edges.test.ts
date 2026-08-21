// Bords du modèle de source runtime jamais atteints par
// `diff_coverage_model.test.ts` : fragments JSX, paramètre `this` typé,
// `import type ... = require`, clause `implements` sans superclasse,
// ré-exports avec et sans spécificateurs, chaînes optionnelles composées et
// séparateurs de ligne exotiques.
//
// Aucun paramètre de mesure (seuil, base, exclusions, classifieur, dénominateur)
// n'est touché : ces tests n'appellent que des fonctions pures du coeur.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  canonicalJavaScriptRegions,
  DiffCoverageError,
  hitForJavaScriptLine,
  linesForRegions,
} from "../../scripts/diff-coverage-core.mjs";

function executableLines(source: string, filename: string): number[] {
  const regions = canonicalJavaScriptRegions(source, filename);
  const all = Array.from({ length: source.split("\n").length }, (_v, index) => index + 1);
  return linesForRegions(all, regions, source, filename);
}

test("le fragment fermant JSX est structurel, son contenu reste au dénominateur", () => {
  const source = [
    "export const El = () => (",      // 1 : runtime
    "  <>",                           // 2 : ouverture de fragment
    "    <span>texte</span>",         // 3 : runtime (élément + texte)
    "  </>",                          // 4 : fermeture de fragment = structurel
    ");",                             // 5 : pur délimiteur
    "",
  ].join("\n");
  const lines = executableLines(source, "src/web/El.tsx");
  assert.ok(lines.includes(3), "le contenu du fragment doit rester une obligation");
  assert.ok(!lines.includes(4), "`</>` seul n'est pas une ligne exécutable");
  assert.ok(!lines.includes(5), "`);` seul n'est qu'un délimiteur");
});

test("le paramètre `this` typé est effacé, les autres bindings restent", () => {
  const source = [
    "export function attach(",             // 1
    "  this: HTMLElement,",                // 2 : paramètre `this` = pure annotation
    "  handler: () => void,",              // 3 : binding runtime
    "): void {",                           // 4
    "  handler();",                        // 5
    "}",                                   // 6
    "",
  ].join("\n");
  const lines = executableLines(source, "src/web/attach.ts");
  assert.ok(!lines.includes(2), "`this: T` n'existe pas à l'exécution");
  assert.ok(lines.includes(3), "le binding d'un paramètre reste une obligation");
  assert.ok(lines.includes(5), "l'appel doit rester une obligation");
});

test("`import type X = require(...)` est effacé, sa variante valeur non", () => {
  const typeOnly = [
    "import type Legacy = require('./legacy');",   // 1 : effacé à la compilation
    "export const marker = 1;",                    // 2
    "",
  ].join("\n");
  assert.deepEqual(executableLines(typeOnly, "src/legacy.ts"), [2]);

  const runtime = [
    "import Legacy = require('./legacy');",        // 1 : require réel
    "export const marker = Legacy;",               // 2
    "",
  ].join("\n");
  assert.deepEqual(executableLines(runtime, "src/legacy_value.ts"), [1, 2]);
});

test("`implements` est structurel, y compris sur une classe anonyme sans superclasse", () => {
  const source = [
    "interface Shape { area(): number }",  // 1 : type pur
    "export const Circle = class",         // 2 : expression de classe runtime
    "  implements Shape",                  // 3 : clause de type seule
    "{",                                   // 4
    "  area(): number { return 1; }",      // 5 : runtime
    "};",                                  // 6
    "",
  ].join("\n");
  const lines = executableLines(source, "src/shape.ts");
  assert.ok(lines.includes(2), "l'expression de classe est runtime");
  assert.ok(!lines.includes(3), "`implements Shape` seul n'est pas exécutable");
  assert.ok(lines.includes(5), "la méthode reste une obligation");

  // Même chose pour une classe nommée sans superclasse : la borne de recherche
  // du mot-clé est la fin de l'identifiant, pas le début du noeud.
  const named = [
    "interface Shape { area(): number }",  // 1
    "export class Square",                 // 2
    "  implements Shape",                  // 3
    "{",                                   // 4
    "  area(): number { return 4; }",      // 5
    "}",                                   // 6
    "",
  ].join("\n");
  const namedLines = executableLines(named, "src/square.ts");
  assert.ok(namedLines.includes(2));
  assert.ok(!namedLines.includes(3), "`implements Shape` reste structurel sur classe nommée");
  assert.ok(namedLines.includes(5));
});

test("les ré-exports avec et sans spécificateur sont tous deux au dénominateur", () => {
  const source = [
    "export * from './all';",                 // 1 : aucun spécificateur
    "export { named } from './named';",       // 2 : spécificateur de valeur
    "export type { Shape } from './shape';",  // 3 : ré-export de type = effacé
    "",
  ].join("\n");
  assert.deepEqual(executableLines(source, "src/reexport.ts"), [1, 2]);
});

test("une chaîne optionnelle composée reste conditionnelle jusqu'au bout", () => {
  const optional = [
    "const box = { inner: { value: 1 } };",   // 1
    "export const read = box?.inner.value;",  // 2 : `.value` est conditionnel
    "",
  ].join("\n");
  const plain = [
    "const box = { inner: { value: 1 } };",   // 1
    "export const read = box.inner.value;",   // 2 : accès inconditionnel
    "",
  ].join("\n");
  const optionalRegions = canonicalJavaScriptRegions(optional, "src/chain_opt.mjs");
  const plainRegions = canonicalJavaScriptRegions(plain, "src/chain_plain.mjs");
  assert.deepEqual(linesForRegions([2], optionalRegions, optional, "src/chain_opt.mjs"), [2]);

  const statementOnly = (columns: number) => [{
    kind: "statement",
    group: "statement:0",
    span: { start: { line: 2, column: 0 }, end: { line: 2, column: columns } },
    hits: 4,
  }];
  // Un rapport c8 qui ne prouve QUE le statement suffit pour l'accès direct...
  assert.equal(
    hitForJavaScriptLine(2, plainRegions, [{ kind: "c8", regions: statementOnly(36) }]),
    4,
  );
  // ...mais pas pour la chaîne optionnelle : rien ne prouve que `box` n'était
  // pas nul, donc `.value` reste non prouvé.
  assert.equal(
    hitForJavaScriptLine(2, optionalRegions, [{ kind: "c8", regions: statementOnly(37) }]),
    0,
  );
});

test("un séparateur de ligne exotique n'attribue aucun segment hors du découpage \\n", () => {
  // U+2028 est un terminateur de ligne pour l'analyseur mais pas pour
  // `split(/\r?\n/)` : les lignes que Babel numérote au-delà du découpage
  // n'ont aucun segment de texte et sortent donc du dénominateur.
  const source = "const a = 1;\u2028const b = 2;\u2028export { a, b };\n";
  assert.deepEqual(executableLines(source, "src/exotic.mjs"), [1]);
});

test("linesForRegions refuse une source non analysable sans passer par l'instrumentation", () => {
  assert.throws(
    () => linesForRegions([1], [], "const = ;\n", "src/broken.mjs"),
    (error: DiffCoverageError) => error.code === "INSTRUMENTATION_ERROR" &&
      /analyse syntaxique impossible src\/broken\.mjs/.test(error.message),
  );
});
