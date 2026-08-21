// Preuve d'exécution d'un court-circuit : incident E4-01.
//
// Le moteur gelé acceptait, comme preuve positive d'un noeud de court-circuit,
// n'importe quelle région ENGLOBANT ce noeud. Or c8 émet une région de branche
// couvrant le fichier entier dès que le module est chargé : sur une chaîne `?.`
// multiligne, les continuations jamais exécutées étaient donc créditées par le
// simple `import`.
//
// Toutes les preuves employées ici sont produites par une EXÉCUTION réelle :
// soit la campagne c8 du dépôt (`node_modules/c8`), soit l'exécution d'un
// module réellement instrumenté par `istanbul-lib-instrument`. Aucun compteur
// n'est écrit à la main.
//
// Aucun seuil, base, cible, exclusion, dénominateur ni formule de pourcentage
// n'est touché : ces tests n'appellent que `canonicalJavaScriptRegions`
// (dénominateur issu de l'AST) et `hitForJavaScriptLine` (attribution).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, test } from "node:test";

import {
  canonicalJavaScriptRegions,
  createCanonicalJavaScriptInstrumenter,
  hitForJavaScriptLine,
  validateIstanbulItem,
} from "../../scripts/diff-coverage-core.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const C8_BIN = resolve(REPO_ROOT, "node_modules/c8/bin/c8.js");

const scratch: string[] = [];
afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(root);
  return root;
}

type Region = {
  kind: string;
  group: string;
  span: { start: { line: number; column: number }; end: { line: number; column: number } };
  hits: number;
};

/**
 * Campagne c8 RÉELLE sur un module jetable : le rapport rendu est celui que la
 * gate consomme (kind "c8"), pas une reconstitution.
 */
function c8Regions(source: string, driver: string): Region[] {
  const root = tempRoot("boby-sc-c8-");
  writeFileSync(join(root, "target.mjs"), source);
  writeFileSync(join(root, "driver.mjs"), driver);
  const run = spawnSync(process.execPath, [
    C8_BIN,
    "--all",
    "--clean=true",
    "--reporter=json",
    "--temp-directory=./v8",
    "--reports-dir=./rep",
    "--include=target.mjs",
    process.execPath,
    "driver.mjs",
  ], { cwd: root, encoding: "utf8" });
  assert.equal(run.status, 0, `campagne c8 échouée: ${run.stderr}`);
  const report = JSON.parse(readFileSync(join(root, "rep/coverage-final.json"), "utf8"));
  const item = report[join(root, "target.mjs")];
  assert.ok(item, "le rapport c8 doit décrire le module mesuré");
  return validateIstanbulItem(item, "c8:target.mjs") as Region[];
}

/**
 * Exécution RÉELLE d'un module instrumenté par istanbul : les compteurs sont
 * ceux que le module a lui-même incrémentés en tournant.
 */
async function istanbulRegions(
  source: string,
  filename: string,
  driver: (module: Record<string, unknown>) => void,
): Promise<Region[]> {
  const root = tempRoot("boby-sc-ist-");
  const instrumented = createCanonicalJavaScriptInstrumenter(filename)
    .instrumentSync(source, filename);
  const file = join(root, "module.mjs");
  writeFileSync(file, instrumented);
  const loaded = await import(pathToFileURL(file).href);
  driver(loaded as Record<string, unknown>);
  const collected = (globalThis as { __coverage__?: Record<string, unknown> }).__coverage__;
  const item = collected?.[filename];
  assert.ok(item, `aucun compteur collecté pour ${filename}`);
  delete collected![filename];
  return validateIstanbulItem(item, `istanbul:${filename}`) as Region[];
}

const CHAIN_SOURCE = [
  "export function readCfg(cfg) {", // 1
  "  return cfg?.a",                // 2 : le `?.` est évalué
  "    .b",                         // 3 : conditionnel
  "    .c;",                        // 4 : conditionnel
  "}",                              // 5
  "",
].join("\n");
const CHAIN_FILE = "src/chain.mjs";

test("E4-01 — une continuation `?.` jamais exécutée n'est plus créditée par le chargement du module", () => {
  const regions = canonicalJavaScriptRegions(CHAIN_SOURCE, CHAIN_FILE);
  // Les continuations sont bien au dénominateur : le correctif ne les en sort pas.
  assert.ok(regions.runtimeModel.lines.has(3));
  assert.ok(regions.runtimeModel.lines.has(4));

  const measured = c8Regions(
    CHAIN_SOURCE,
    "import { readCfg } from './target.mjs';\nreadCfg(null);\n",
  );

  // Prémisse de l'incident, constatée sur le rapport réel : c8 émet bien une
  // région de branche positive qui englobe TOUT le fichier, du seul fait du
  // chargement du module. C'est elle qui servait de tampon d'exécution.
  const moduleWide = measured.filter((region) =>
    region.kind === "branch" && region.hits > 0 &&
    region.span.start.line === 1 && region.span.end.line >= 5);
  assert.ok(moduleWide.length > 0, "c8 émet une région de branche couvrant le fichier entier");

  // `readCfg(null)` : `.b` et `.c` n'ont jamais été atteints.
  assert.equal(hitForJavaScriptLine(3, regions, [{ kind: "c8", regions: measured }]), 0);
  assert.equal(hitForJavaScriptLine(4, regions, [{ kind: "c8", regions: measured }]), 0);
});

test("E4-01 — une chaîne `?.` réellement parcourue est créditée par le rapport qui la distingue", () => {
  const regions = canonicalJavaScriptRegions(CHAIN_SOURCE, CHAIN_FILE);
  const taken = c8Regions(
    CHAIN_SOURCE,
    "import { readCfg } from './target.mjs';\nreadCfg({ a: { b: { c: 1 } } });\n",
  );
  // Chaîne réellement parcourue : aucune région à zéro dans le noeud, et la
  // région la plus précise contenant le `?.` (le corps de `readCfg`) est
  // positive. Le durcissement ne coûte donc pas les chemins réellement pris.
  assert.ok(hitForJavaScriptLine(3, regions, [{ kind: "c8", regions: taken }]) > 0);
  assert.ok(hitForJavaScriptLine(4, regions, [{ kind: "c8", regions: taken }]) > 0);

  const skipped = c8Regions(
    CHAIN_SOURCE,
    "import { readCfg } from './target.mjs';\nreadCfg(null);\n",
  );
  assert.equal(hitForJavaScriptLine(3, regions, [{ kind: "c8", regions: skipped }]), 0);
  assert.equal(hitForJavaScriptLine(4, regions, [{ kind: "c8", regions: skipped }]), 0);
});

test("E4-01 — istanbul n'instrumente aucune branche de chaîne `?.` : fail-closed obligatoire", async () => {
  const regions = canonicalJavaScriptRegions(CHAIN_SOURCE, CHAIN_FILE);
  const taken = await istanbulRegions(CHAIN_SOURCE, CHAIN_FILE, (module) => {
    (module.readCfg as (value: unknown) => unknown)({ a: { b: { c: 1 } } });
  });
  const skipped = await istanbulRegions(CHAIN_SOURCE, CHAIN_FILE, (module) => {
    (module.readCfg as (value: unknown) => unknown)(null);
  });
  // Preuve exécutée, pas une supposition : `istanbul-lib-instrument` n'émet
  // AUCUNE branche pour une chaîne optionnelle. Les deux exécutions rendent le
  // même rapport. Un moteur qui créditerait la ligne 3 sur le rapport chaud la
  // créditerait donc aussi sur le rapport froid : ce serait un faux crédit.
  assert.deepEqual(taken, skipped, "les deux rapports istanbul doivent être identiques");
  for (const report of [taken, skipped]) {
    assert.equal(report.filter((region) => region.kind === "branch").length, 0);
    for (const line of [3, 4]) {
      assert.equal(hitForJavaScriptLine(line, regions, [{ kind: "istanbul", regions: report }]), 0);
    }
  }
});

const CALL_SOURCE = [
  "export function invoke(handler, value) {", // 1
  "  return handler?.(",                      // 2
  "    value",                                // 3 : argument conditionnel
  "  );",                                     // 4
  "}",                                        // 5
  "",
].join("\n");
const CALL_FILE = "src/call.mjs";

test("E4-01 — un argument d'appel optionnel non pris reste à zéro, pris il est prouvé", () => {
  const regions = canonicalJavaScriptRegions(CALL_SOURCE, CALL_FILE);
  assert.ok(regions.runtimeModel.lines.has(3));

  const notTaken = c8Regions(
    CALL_SOURCE,
    "import { invoke } from './target.mjs';\ninvoke(null, 1);\n",
  );
  assert.equal(hitForJavaScriptLine(3, regions, [{ kind: "c8", regions: notTaken }]), 0);

  const taken = c8Regions(
    CALL_SOURCE,
    "import { invoke } from './target.mjs';\ninvoke((x) => x, 1);\n",
  );
  assert.ok(hitForJavaScriptLine(3, regions, [{ kind: "c8", regions: taken }]) > 0);
});

const DEFAULT_SOURCE = [
  "export function greet(",     // 1
  "  name =",                   // 2
  "    'anonyme',",             // 3 : défaut conditionnel
  ") {",                        // 4
  "  return name;",             // 5
  "}",                          // 6
  "",
].join("\n");
const DEFAULT_FILE = "src/default.mjs";

test("E4-01 — un paramètre par défaut n'est crédité que s'il a réellement été évalué", async () => {
  const regions = canonicalJavaScriptRegions(DEFAULT_SOURCE, DEFAULT_FILE);
  assert.ok(regions.runtimeModel.lines.has(3));

  const used = await istanbulRegions(DEFAULT_SOURCE, DEFAULT_FILE, (module) => {
    (module.greet as () => unknown)();
  });
  assert.ok(hitForJavaScriptLine(3, regions, [{ kind: "istanbul", regions: used }]) > 0);

  const unused = await istanbulRegions(DEFAULT_SOURCE, DEFAULT_FILE, (module) => {
    (module.greet as (name: string) => unknown)("bibi");
  });
  assert.equal(hitForJavaScriptLine(3, regions, [{ kind: "istanbul", regions: unused }]), 0);
});

const CALLBACK_SOURCE = [
  "export function apply(list, transform) {", // 1
  "  return list.map((item) =>",              // 2
  "    transform(item));",                    // 3 : corps du callback
  "}",                                        // 4
  "export function* counter() {",             // 5
  "  yield 1;",                               // 6 : corps du générateur
  "}",                                        // 7
  "",
].join("\n");
const CALLBACK_FILE = "src/callback.mjs";

test("E4-01 — corps de callback et de générateur exigent une entrée réelle dans le corps", async () => {
  const regions = canonicalJavaScriptRegions(CALLBACK_SOURCE, CALLBACK_FILE);
  assert.ok(regions.runtimeModel.lines.has(3));
  assert.ok(regions.runtimeModel.lines.has(6));
  // Le corps d'un générateur ne peut jamais être prouvé par un rapport c8 :
  // V8 crédite l'appel dès la création de l'itérateur.
  assert.ok(regions.runtimeModel.generatorBodyLines.has(6));

  const cold = await istanbulRegions(CALLBACK_SOURCE, CALLBACK_FILE, (module) => {
    // Liste vide : le callback n'est jamais appelé. Générateur créé, jamais itéré.
    (module.apply as (l: unknown[], t: unknown) => unknown)([], (x: unknown) => x);
    (module.counter as () => Iterator<number>)();
  });
  assert.equal(hitForJavaScriptLine(3, regions, [{ kind: "istanbul", regions: cold }]), 0);
  assert.equal(hitForJavaScriptLine(6, regions, [{ kind: "istanbul", regions: cold }]), 0);

  const hot = await istanbulRegions(CALLBACK_SOURCE, CALLBACK_FILE, (module) => {
    (module.apply as (l: unknown[], t: unknown) => unknown)([1], (x: number) => x + 1);
    (module.counter as () => Iterator<number>)().next();
  });
  assert.ok(hitForJavaScriptLine(3, regions, [{ kind: "istanbul", regions: hot }]) > 0);
  assert.ok(hitForJavaScriptLine(6, regions, [{ kind: "istanbul", regions: hot }]) > 0);
});

test("E4-01 — l'agrégation de plusieurs rapports ne peut pas ressusciter une ligne non exécutée", () => {
  const regions = canonicalJavaScriptRegions(CHAIN_SOURCE, CHAIN_FILE);
  const measured = c8Regions(
    CHAIN_SOURCE,
    "import { readCfg } from './target.mjs';\nreadCfg(null);\n",
  );
  // Deux rapports c8 du même run froid : le maximum inter-rapports reste zéro.
  assert.equal(
    hitForJavaScriptLine(3, regions, [
      { kind: "c8", regions: measured },
      { kind: "c8", regions: measured },
    ]),
    0,
  );
});

// Le moteur c8 conclut « RHS pris » de l'ABSENCE de région à zéro. Cette
// déduction n'est valable que si V8 émet réellement une région à zéro quand le
// RHS est sauté. Ce test l'exige classe par classe, par campagne c8 réelle :
// si une version de V8 cessait de la produire, un `cold` deviendrait positif et
// le test rougirait au lieu de laisser passer un faux crédit silencieux.
const SHORT_CIRCUIT_CLASSES = [
  { reason: "logical:&&", line: 4, source: "export const f = (flag) => flag\n  &&\n  side();\n", hot: "f(true)", cold: "f(false)" },
  { reason: "logical:||", line: 4, source: "export const f = (flag) => flag\n  ||\n  side();\n", hot: "f(false)", cold: "f(true)" },
  { reason: "logical:??", line: 4, source: "export const f = (v) => v\n  ??\n  side();\n", hot: "f(null)", cold: "f(1)" },
  { reason: "conditional:consequent", line: 4, source: "export const f = (flag) => flag\n  ?\n  side()\n  : 0;\n", hot: "f(true)", cold: "f(false)" },
  { reason: "conditional:alternate", line: 5, source: "export const f = (flag) => flag\n  ? 0\n  :\n  side();\n", hot: "f(false)", cold: "f(true)" },
  { reason: "optional-member", line: 3, source: "export const f = (o) => o?.a\n  .b\n  .c;\n", hot: "f({ a: { b: { c: 1 } } })", cold: "f(null)" },
  { reason: "optional-call", line: 3, source: "export const f = (fn) => fn?.(\n  side()\n);\n", hot: "f((x) => x)", cold: "f(null)" },
] as const;

test("E4-01 — chaque classe de court-circuit est réellement discriminée par c8", () => {
  for (const item of SHORT_CIRCUIT_CLASSES) {
    const source = `const side = () => 1;\n${item.source}`;
    const regions = canonicalJavaScriptRegions(source, "src/klass.mjs");
    const rules = regions.runtimeModel.shortCircuitRules.get(item.line) ?? [];
    assert.ok(
      rules.some((rule: { reason: string }) => rule.reason === item.reason),
      `la ligne ${item.line} doit porter une règle ${item.reason}`,
    );
    const driver = (call: string) => `import { f } from './target.mjs';\n${call};\n`;
    assert.equal(
      hitForJavaScriptLine(item.line, regions, [{ kind: "c8", regions: c8Regions(source, driver(item.cold)) }]),
      0,
      `${item.reason} : un RHS sauté ne doit jamais être crédité`,
    );
    assert.ok(
      hitForJavaScriptLine(item.line, regions, [{ kind: "c8", regions: c8Regions(source, driver(item.hot)) }]) > 0,
      `${item.reason} : un RHS réellement pris doit rester prouvable`,
    );
  }
});

test("E4-01 — une fonction jamais appelée n'est créditée par aucune région de chargement", () => {
  const source = "const side = () => 1;\nexport const f = (flag) => flag\n  &&\n  side();\n";
  const regions = canonicalJavaScriptRegions(source, "src/cold.mjs");
  // Module importé, fonction jamais appelée : la seule région positive est
  // celle que c8 pose sur le fichier entier au chargement.
  const measured = c8Regions(source, "import './target.mjs';\n");
  const moduleWide = measured.filter((region) =>
    region.kind === "branch" && region.hits > 0 && region.span.start.line === 1);
  assert.ok(moduleWide.length > 0, "c8 pose bien une région positive au chargement");
  assert.equal(hitForJavaScriptLine(4, regions, [{ kind: "c8", regions: measured }]), 0);
});
