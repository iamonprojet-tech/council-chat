// Modèle de source runtime du coeur de couverture : le dénominateur vient de
// l'AST, jamais du rapport. Chaque cas ci-dessous fixe une construction dont la
// classification (ligne exécutable ou non) change le verdict de la gate.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  canonicalJavaScriptRegions,
  DiffCoverageError,
  linesForRegions,
} from "../../scripts/diff-coverage-core.mjs";

function executableLines(source: string, filename: string): number[] {
  const regions = canonicalJavaScriptRegions(source, filename);
  const all = Array.from({ length: source.split("\n").length }, (_v, index) => index + 1);
  return linesForRegions(all, regions, source, filename);
}

function model(source: string, filename: string) {
  return canonicalJavaScriptRegions(source, filename).runtimeModel;
}

test("les annotations de type ne sont jamais au dénominateur, les bindings si", () => {
  const source = [
    "type Alias = { a: number };",                 // 1 : type pur
    "interface Shape { b: string }",               // 2 : type pur
    "declare const ambient: number;",              // 3 : déclaration ambiante
    "import type { Foo } from './foo.ts';",        // 4 : import de type
    "export type { Alias };",                      // 5 : export de type
    "export const value: Alias = { a: 1 };",       // 6 : runtime
    "",
  ].join("\n");
  assert.deepEqual(executableLines(source, "src/types.ts"), [6]);
});

test("paramètres destructurés : le binding compte, son annotation non", () => {
  const source = [
    "export function take(",
    "  { alpha, beta: renamed, ...restProps }: Record<string, number>,",
    "  [first, , third]: number[],",
    "  ...others: string[]",
    "): number {",
    "  return alpha + renamed + first + third + others.length + Object.keys(restProps).length;",
    "}",
    "",
  ].join("\n");
  // La ligne 5 `): number {` n'est que délimiteur + annotation : hors dénominateur.
  assert.deepEqual(executableLines(source, "src/params.ts"), [1, 2, 3, 4, 6]);
});

test("propriétés de constructeur TypeScript : le modificateur est masqué, le binding non", () => {
  const source = [
    "export class Service {",
    "  constructor(",
    "    private readonly dep: string,",
    "    public other: number,",
    "  ) {}",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(executableLines(source, "src/service.ts"), [1, 2, 3, 4]);
});

test("membres abstraits et déclarés sortent du dénominateur", () => {
  const source = [
    "export abstract class Base {",
    "  abstract compute(): number;",
    "  abstract readonly label: string;",
    "  declare marker: string;",
    "  ready = true;",
    "}",
    "",
  ].join("\n");
  assert.deepEqual(executableLines(source, "src/base.ts"), [1, 5]);
});

test("`implements` est structurel, `extends` est runtime", () => {
  const source = [
    "interface Contract { run(): void }",
    "function factory() { return class { run() {} }; }",
    "export class Impl extends factory() implements Contract {",
    "  run(): void {}",
    "}",
    "",
  ].join("\n");
  const lines = executableLines(source, "src/impl.ts");
  assert.ok(lines.includes(3), "la ligne extends doit rester exécutable");
  assert.ok(lines.includes(4));
});

test("JSX : balise ouvrante et texte non blanc comptent, fermeture et indentation non", () => {
  const source = [
    "export const View = () => (",
    "  <section>",
    "    <span />",
    "    Bonjour",
    "    {}",
    "    {name}",
    "  </section>",
    ");",
    "",
  ].join("\n");
  const lines = executableLines(source, "src/View.tsx");
  assert.ok(lines.includes(2), "balise ouvrante");
  assert.ok(lines.includes(3), "balise auto-fermante");
  assert.ok(lines.includes(4), "texte JSX non blanc");
  assert.ok(!lines.includes(5), "conteneur d'expression vide");
  assert.ok(lines.includes(6), "expression JSX");
  assert.ok(!lines.includes(7), "balise fermante seule");
});

test("template littéral : chaque ligne de la valeur reste une obligation", () => {
  const source = [
    "export const text = `début",
    "",
    "   ",
    "fin`;",
    "",
  ].join("\n");
  const lines = executableLines(source, "src/text.ts");
  assert.deepEqual(lines, [1, 2, 3, 4]);
  assert.ok(model(source, "src/text.ts").continuationLines.has(2));
});

test("le corps d'un générateur est marqué : c8 seul ne peut pas le prouver", () => {
  const source = [
    "export function* items() {",
    "  yield 1;",
    "  yield 2;",
    "}",
    "",
  ].join("\n");
  const generatorLines = model(source, "src/items.ts").generatorBodyLines;
  assert.deepEqual([...generatorLines].sort((a, b) => a - b), [2, 3]);
});

test("les règles de court-circuit couvrent ??, ||, &&, ternaire, ?. et défauts", () => {
  const source = [
    "export function pick(input?: { a?: () => number }, fallback = 3) {",
    "  const a = input?.a?.();",
    "  const b = a ?? fallback;",
    "  const c = a || fallback;",
    "  const d = a && fallback;",
    "  let e = a;",
    "  e ??= fallback;",
    "  return b > 0 ? c : d + (e ?? 0);",
    "}",
    "",
  ].join("\n");
  const rules = model(source, "src/pick.ts").shortCircuitRules;
  const reasons = new Set<string>();
  for (const list of rules.values()) for (const rule of list) reasons.add(rule.reason);
  for (const expected of [
    "default-parameter",
    "logical:??",
    "logical:||",
    "logical:&&",
    "logical-assignment:??=",
    "conditional:consequent",
    "conditional:alternate",
    "optional-member",
    "optional-call",
  ]) {
    assert.ok(reasons.has(expected), `règle manquante: ${expected}`);
  }
});

test("décorateur et clé calculée de classe restent des obligations runtime", () => {
  const source = [
    "const dec = () => (_t: unknown, _k: unknown) => {};",
    "const key = String(1);",
    "export class Widget {",
    "  @dec()",
    "  run() { return 1; }",
    "  [key]() { return 2; }",
    "}",
    "",
  ].join("\n");
  // Aucune de ces lignes ne reçoit de région Istanbul : le dénominateur vient
  // de l'AST, sinon le décorateur et la clé calculée seraient des faux PASS.
  assert.deepEqual(executableLines(source, "src/widget.ts"), [1, 2, 3, 4, 5, 6]);
});

test("une directive de suppression de couverture est refusée, pas ignorée", () => {
  for (const comment of [
    "/* istanbul ignore next */",
    "// c8 ignore next",
    "// v8 ignore next",
    "// node:coverage disable",
  ]) {
    const source = `${comment}\nexport const x = 1;\n`;
    assert.throws(
      () => executableLines(source, "src/ignored.ts"),
      (error: unknown) => error instanceof DiffCoverageError &&
        (error as DiffCoverageError).code === "COVERAGE_IGNORE_FORBIDDEN",
    );
  }
});

test("une source non analysable échoue fermé", () => {
  assert.throws(
    () => executableLines("export const = ;\n", "src/broken.ts"),
    (error: unknown) => error instanceof DiffCoverageError &&
      (error as DiffCoverageError).code === "INSTRUMENTATION_ERROR",
  );
});

test("linesForRegions exige la source et le nom de fichier", () => {
  const source = "export const x = 1;\n";
  const regions = canonicalJavaScriptRegions(source, "src/x.ts");
  assert.throws(
    () => linesForRegions([1], regions, undefined as unknown as string, "src/x.ts"),
    (error: unknown) => error instanceof DiffCoverageError &&
      (error as DiffCoverageError).code === "INSTRUMENTATION_ERROR",
  );
  assert.throws(
    () => linesForRegions([1], regions, source, "" as string),
    (error: unknown) => error instanceof DiffCoverageError &&
      (error as DiffCoverageError).code === "INSTRUMENTATION_ERROR",
  );
});
