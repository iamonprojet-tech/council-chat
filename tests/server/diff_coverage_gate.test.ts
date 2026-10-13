import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, test } from "node:test";
import { pathToFileURL } from "node:url";
import { createInstrumenter } from "istanbul-lib-instrument";

import {
  DiffCoverageError,
  canonicalSha256,
  canonicalJavaScriptRegions,
  canonicalShellLines,
  loadPythonReport,
  loadLineReport,
  parseAddedLines,
  parseCliArgs,
  parseNameStatusZ,
  prepareCoverageContext,
  runtimeKindForPath,
  sealIstanbulReportSources,
  sha256,
  validateIstanbulItem,
  verifyDiffCoverage,
  writeCoverageContext,
  hitForJavaScriptLine,
  isMainModule,
  linesForRegions,
  loadIstanbulReports,
  runCli,
} from "../../scripts/diff-coverage-core.mjs";
import {
  instrumentOriginalUiSource,
  originalSourceCoveragePlugin,
} from "../../vite.config.ts";
import {
  parseCoverageSuiteArgs,
  runCoverageSuite,
  safeCoverageEnv,
} from "../../scripts/coverage-suite.mjs";
import {
  parseCoverageGateArgs,
  runExactDiffCoverage,
  sanitizedCoverageGateEnv,
  validatedChromiumExecutable,
  writeRunProof,
} from "../../scripts/run-diff-coverage.mjs";
import {
  expandContinuationHits,
  parseShellCoverageArgs,
  parseShellTrace,
} from "../../scripts/shell-coverage-runner.mjs";

const scratch: string[] = [];

afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});

function git(root: string, args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

function fixture(options: { python?: boolean; shell?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "boby-diff-gate-test-"));
  scratch.push(root);
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/value.ts"), "export function value() { return 1; }\n");
  if (options.python) {
    mkdirSync(join(root, "classroom/scripts"), { recursive: true });
    writeFileSync(join(root, "classroom/scripts/value.py"), "def value():\n    return 1\n");
  }
  if (options.shell) {
    mkdirSync(join(root, "scripts"), { recursive: true });
    writeFileSync(join(root, "scripts/value.sh"), "#!/bin/sh\necho one\n");
  }
  git(root, ["init", "-q"]);
  git(root, ["config", "user.email", "coverage@example.invalid"]);
  git(root, ["config", "user.name", "Coverage Test"]);
  git(root, ["add", "."]);
  git(root, ["commit", "-qm", "base"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  writeFileSync(
    join(root, "src/value.ts"),
    "export function value(flag: boolean) {\n  if (flag) {\n    return 2;\n  }\n  return 1;\n}\n",
  );
  if (options.python) {
    writeFileSync(
      join(root, "classroom/scripts/value.py"),
      "def value(flag: bool):\n    if flag:\n        return 2\n    return 1\n",
    );
  }
  if (options.shell) writeFileSync(join(root, "scripts/value.sh"), "#!/bin/sh\necho two\n");
  git(root, ["add", "."]);
  return { root, base };
}

function customFixture(relativePath: string, before: string, after: string) {
  const root = mkdtempSync(join(tmpdir(), "boby-diff-custom-"));
  scratch.push(root);
  const path = join(root, relativePath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, before);
  git(root, ["init", "-q"]);
  git(root, ["config", "user.email", "coverage@example.invalid"]);
  git(root, ["config", "user.name", "Coverage Test"]);
  git(root, ["add", "."]);
  git(root, ["commit", "-qm", "base"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  writeFileSync(path, after);
  git(root, ["add", "."]);
  return { root, base, path };
}

function istanbulItem(path: string, hits = 1) {
  const source = readFileSync(path, "utf8");
  const instrumenter = createInstrumenter({
    esModules: true,
    compact: false,
    parserPlugins: ["typescript", "jsx", "decorators-legacy"],
  });
  instrumenter.instrumentSync(source, path);
  const item = instrumenter.lastFileCoverage();
  (item as typeof item & { _boby_source_sha256: string })._boby_source_sha256 = sha256(source);
  for (const id of Object.keys(item.s)) item.s[id] = hits;
  for (const id of Object.keys(item.f)) item.f[id] = hits;
  for (const id of Object.keys(item.b)) item.b[id] = item.b[id].map(() => hits);
  return item;
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

test("l’instrumentation UI conserve exactement les régions TSX avant React", async () => {
  const filename = resolve("src/web/CoverageFixture.tsx");
  const source = [
    "type Props = { enabled: boolean };",
    "export function CoverageFixture({ enabled }: Props) {",
    "  const label = enabled ? 'oui' : 'non';",
    "  return <button onClick={() => label.length}>{label}</button>;",
    "}",
    "",
  ].join("\n");
  const transformed = instrumentOriginalUiSource(source, filename);
  const observed = validateIstanbulItem(transformed.coverage, "instrumentation UI")
    .map(({ kind, group, span }) => ({ kind, group, span }));
  assert.deepEqual(observed, canonicalJavaScriptRegions(source, filename));
  assert.match(transformed.code, /globalThis/);
  assert.ok(transformed.map);

  const plugin = originalSourceCoveragePlugin();
  assert.equal(plugin.enforce, "pre");
  assert.equal(plugin.name, "boby:original-source-coverage");
  assert.equal(typeof plugin.transform, "function");
  const transform = plugin.transform as Function;
  assert.ok(await transform.call({}, source, filename, { ssr: false }));
  // Le rendu SSR du laboratoire est instrumenté comme le navigateur : sans lui,
  // sa couverture serait remappée depuis un module transformé.
  assert.ok(await transform.call({}, source, filename, { ssr: true }));
  assert.equal(await transform.call({}, source, `${filename.replace(/\.tsx$/, ".test.tsx")}`, { ssr: false }), null);
  assert.equal(await transform.call({}, source, resolve("src/server/not-ui.ts"), { ssr: false }), null);
  assert.equal(await transform.call({}, source, "\0virtual:fixture", { ssr: false }), null);
});

function fakeChromiumExecutable(): string {
  const root = mkdtempSync(join(tmpdir(), "boby-chromium-executable-"));
  scratch.push(root);
  const path = join(root, "chromium");
  writeFileSync(path, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
}

function realC8Regions(source: string, invocation: string) {
  const root = mkdtempSync(join(tmpdir(), "boby-c8-real-"));
  scratch.push(root);
  const modulePath = join(root, "fixture.mjs");
  const runnerPath = join(root, "runner.mjs");
  const reports = join(root, "coverage");
  writeFileSync(modulePath, source);
  writeFileSync(
    runnerPath,
    `import * as fixture from ${JSON.stringify(pathToFileURL(modulePath).href)};\n${invocation}\n`,
  );
  const c8 = resolve(process.cwd(), "node_modules/c8/bin/c8.js");
  const rawV8 = join(root, "v8");
  const result = spawnSync(process.execPath, [
    c8,
    "--silent",
    "--all",
    `--temp-directory=${rawV8}`,
    "--reporter=json",
    `--reports-dir=${reports}`,
    process.execPath,
    runnerPath,
  ], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      HOME: root,
      NODE_ENV: "test",
    },
  });
  assert.equal(
    result.status,
    0,
    `c8 réel a échoué: ${result.stderr || result.stdout}`,
  );
  const report = JSON.parse(readFileSync(join(reports, "coverage-final.json"), "utf8"));
  const item = Object.entries(report).find(([path]) => resolve(path) === resolve(modulePath))?.[1];
  assert.ok(item, "le rapport c8 réel doit contenir le module exercé");
  return validateIstanbulItem(item, `c8 réel:${modulePath}`);
}

function proofFor(root: string, base: string, options: { python?: boolean; shell?: boolean } = {}) {
  const context = prepareCoverageContext({ root, base, target: "INDEX" });
  const artifacts = mkdtempSync(join(tmpdir(), "boby-diff-gate-artifacts-"));
  scratch.push(artifacts);
  const contextPath = join(artifacts, "context.json");
  const jsPath = join(artifacts, "js.json");
  const proofPath = join(artifacts, "proof.json");
  writeCoverageContext(contextPath, context);
  const sourcePath = join(root, "src/value.ts");
  writeJson(jsPath, { [sourcePath]: istanbulItem(sourcePath) });
  let pythonPath: string | null = null;
  if (options.python) {
    pythonPath = join(artifacts, "python.json");
    const py = join(root, "classroom/scripts/value.py");
    const source = readFileSync(py);
    writeJson(pythonPath, {
      version: 1,
      files: {
        "classroom/scripts/value.py": {
          source_sha256: sha256(source),
          hits: { "1": 1, "2": 1, "3": 1, "4": 1 },
        },
      },
    });
  }
  let shellPath: string | null = null;
  if (options.shell) {
    shellPath = join(artifacts, "shell.json");
    const shell = join(root, "scripts/value.sh");
    writeJson(shellPath, {
      version: 1,
      files: {
        "scripts/value.sh": {
          source_sha256: sha256(readFileSync(shell)),
          hits: { "2": 1 },
        },
      },
    });
  }
  writeRunProof(proofPath, context, [
    { path: jsPath, kind: "istanbul" },
    ...(pythonPath ? [{ path: pythonPath, kind: "python" }] : []),
    ...(shellPath ? [{ path: shellPath, kind: "shell" }] : []),
  ]);
  return { context, contextPath, jsPath, pythonPath, shellPath, proofPath };
}

function emitFakeCoverageReports(root: string, args: string[], hits = 1): void {
  const reportDirArg = args.find((arg) => arg.startsWith("--reports-dir="));
  assert.ok(reportDirArg);
  const backend = join(reportDirArg.slice("--reports-dir=".length), "coverage-final.json");
  const ui = args[args.indexOf("--ui-report") + 1]!;
  const supplemental = args[args.indexOf("--supplemental-report") + 1]!;
  const python = args[args.indexOf("--python-report") + 1]!;
  const shell = args[args.indexOf("--shell-report") + 1]!;
  const sourcePath = join(root, "src/value.ts");
  const item = istanbulItem(sourcePath, hits);
  writeJson(backend, { [sourcePath]: item });
  writeJson(ui, { [sourcePath]: item });
  writeJson(supplemental, { [sourcePath]: item });
  const py = join(root, "classroom/scripts/value.py");
  const pythonFiles = readFileSync(py, { flag: "r" })
    ? {
        "classroom/scripts/value.py": {
          source_sha256: sha256(readFileSync(py)),
          hits: { "1": hits, "2": hits, "3": hits, "4": hits },
        },
      }
    : {};
  writeJson(python, { version: 1, files: pythonFiles });
  writeJson(shell, { version: 1, files: {} });
}

test("parsers Git gèrent lignes, espaces, rename et copies", () => {
  assert.deepEqual(parseAddedLines("@@ -1 +2,3 @@\n+x\n+y\n+z"), [2, 3, 4]);
  assert.deepEqual(
    parseNameStatusZ("M\0src/a b.ts\0R100\0src/old.ts\0src/new.ts\0C090\0src/a.ts\0src/c.ts\0"),
    [
      { status: "M", oldPath: null, path: "src/a b.ts" },
      { status: "R100", oldPath: "src/old.ts", path: "src/new.ts" },
      { status: "C090", oldPath: "src/a.ts", path: "src/c.ts" },
    ],
  );
});

test("runtime classifier inclut produit JS/Python/Shell et exclut tests", () => {
  assert.equal(runtimeKindForPath("src/server/app.ts"), "javascript");
  assert.equal(runtimeKindForPath("classroom/scripts/job.py"), "python");
  assert.equal(runtimeKindForPath("src/server/app.test.ts"), null);
  assert.equal(runtimeKindForPath("tests/helper.mjs"), null);
  assert.equal(runtimeKindForPath("scripts/release.sh"), "shell");
  assert.equal(runtimeKindForPath("scripts/release.SH"), "shell");
  assert.equal(runtimeKindForPath("deploy/egress/boby-agent-egress", "#!/usr/bin/bash\necho ok\n"), "shell");
  assert.equal(runtimeKindForPath("bin/tool", "#!/usr/bin/env python3\nprint('ok')\n"), "python");
  assert.equal(runtimeKindForPath("bin/tool", "#!/usr/bin/env node\nconsole.log('ok')\n"), "javascript");
  assert.equal(runtimeKindForPath("bin/tool", "#!/usr/bin/zsh\necho ok\n"), "unsupported");
  assert.equal(runtimeKindForPath("scripts/release.zsh"), "unsupported");
});

test("gate INDEX puis commit mesurent le même diff sans dénominateur vide", () => {
  const { root, base } = fixture({ python: true });
  const files = proofFor(root, base, { python: true });
  const index = verifyDiffCoverage({
    root, base, target: "INDEX", contextPath: files.contextPath, proofPath: files.proofPath,
    istanbulPaths: [files.jsPath], pythonPath: files.pythonPath, threshold: 100,
  });
  assert.equal(index.pct, 100);
  assert.ok(index.total > 0);

  git(root, ["commit", "-qm", "target"]);
  const target = git(root, ["rev-parse", "HEAD"]);
  const committedContext = prepareCoverageContext({ root, base, target });
  writeCoverageContext(files.contextPath, committedContext);
  writeRunProof(files.proofPath, committedContext, [
    { path: files.jsPath, kind: "istanbul" },
    { path: files.pythonPath!, kind: "python" },
  ]);
  const committed = verifyDiffCoverage({
    root, base, target, contextPath: files.contextPath, proofPath: files.proofPath,
    istanbulPaths: [files.jsPath], pythonPath: files.pythonPath, threshold: 100,
  });
  assert.equal(committed.diff_sha256, index.diff_sha256);
  assert.equal(committed.pct, 100);
});

test("rapports vides, compteurs coercibles et cartes partielles échouent", () => {
  const { root, base } = fixture();
  const files = proofFor(root, base);
  writeJson(files.jsPath, {});
  writeRunProof(files.proofPath, files.context, [files.jsPath]);
  assert.throws(() => verifyDiffCoverage({
    root, base, target: "INDEX", contextPath: files.contextPath, proofPath: files.proofPath,
    istanbulPaths: [files.jsPath], threshold: 99,
  }), (error: DiffCoverageError) => error.code === "EMPTY_REPORT");

  const item = istanbulItem(join(root, "src/value.ts"));
  item.s[Object.keys(item.s)[0]!] = "1" as unknown as number;
  assert.throws(() => validateIstanbulItem(item), (error: DiffCoverageError) =>
    error.code === "INVALID_COVERAGE_COUNTER");

  const ids = Object.keys(item.statementMap);
  const keep = ids[0]!;
  item.statementMap = { [keep]: item.statementMap[keep] };
  item.s = { [keep]: 1 };
  writeJson(files.jsPath, { [join(root, "src/value.ts")]: item });
  writeRunProof(files.proofPath, files.context, [files.jsPath]);
  assert.throws(() => verifyDiffCoverage({
    root, base, target: "INDEX", contextPath: files.contextPath, proofPath: files.proofPath,
    istanbulPaths: [files.jsPath], threshold: 100,
  }), (error: DiffCoverageError & { result?: { pct: number } }) =>
    error.code === "THRESHOLD_NOT_MET" && (error.result?.pct ?? 100) < 100);
});

test("les directives de suppression de couverture sont refusées fail-closed", () => {
  for (const directive of [
    "istanbul ignore next",
    "istanbul ignore file",
    "c8 ignore next",
    "v8 ignore next",
    "node:coverage ignore next",
    "node:coverage disable",
  ]) {
    const source = `/* ${directive} */\nexport const value = dangerous();\n`;
    assert.throws(
      () => canonicalJavaScriptRegions(source, "ignored.ts"),
      (error: any) => error?.code === "COVERAGE_IGNORE_FORBIDDEN",
    );
  }
  assert.doesNotThrow(() =>
    canonicalJavaScriptRegions('export const note = "istanbul ignore next";\n', "literal.ts"));
});

test("un parent exécuté ne masque jamais un statement enfant non exécuté", () => {
  const outer = { start: { line: 2, column: 2 }, end: { line: 4, column: 3 } };
  const inner = { start: { line: 3, column: 4 }, end: { line: 3, column: 13 } };
  assert.equal(hitForJavaScriptLine(3, [
    { kind: "statement", span: outer }, { kind: "statement", span: inner },
  ], [[
    { kind: "statement", span: outer, hits: 1 },
    { kind: "statement", span: inner, hits: 0 },
  ]]), 0);
  assert.equal(hitForJavaScriptLine(3, [
    { kind: "statement", span: outer }, { kind: "statement", span: inner },
  ], [[
    { kind: "statement", span: { start: { line: 3, column: 0 }, end: { line: 3, column: 20 } }, hits: 2 },
  ]]), 0, "un span plus large et incompatible ne satisfait pas le statement enfant");
  assert.equal(hitForJavaScriptLine(3, [
    { kind: "statement", span: outer }, { kind: "statement", span: inner },
  ], [[
    { kind: "statement", span: inner, hits: 1 },
  ]]), 0, "un enfant exécuté ne satisfait jamais l'obligation de son parent");
});

test("une branche logique en court-circuit ne crédite pas sa ligne non exécutée", () => {
  const statement = { start: { line: 2, column: 2 }, end: { line: 3, column: 10 } };
  const left = { start: { line: 2, column: 9 }, end: { line: 2, column: 13 } };
  const right = { start: { line: 3, column: 2 }, end: { line: 3, column: 9 } };
  const canonical = [
    { kind: "statement", group: "statement:0", span: statement },
    { kind: "branch", group: "branch:0", span: left },
    { kind: "branch", group: "branch:0", span: right },
  ];
  const candidates = [[
    { kind: "statement", group: "statement:0", span: statement, hits: 1 },
    { kind: "branch", group: "branch:0", span: left, hits: 1 },
    { kind: "branch", group: "branch:0", span: right, hits: 0 },
  ]];
  assert.equal(hitForJavaScriptLine(2, canonical, candidates), 1);
  assert.equal(hitForJavaScriptLine(3, canonical, candidates), 0);
  const c8False = [{ kind: "c8", regions: [
    { kind: "statement", group: "statement:3", span: right, hits: 1 },
    { kind: "branch", group: "branch:rhs", span: statement, hits: 0 },
    { kind: "branch", group: "branch:function", span: { start: { line: 1, column: 0 }, end: { line: 5, column: 1 } }, hits: 1 },
  ] }];
  assert.equal(hitForJavaScriptLine(3, canonical, c8False), 0, "c8 s=1 ne masque pas b=0");
  c8False[0].regions[1].hits = 1;
  assert.equal(hitForJavaScriptLine(3, canonical, c8False), 1);
});

test("optional/default/logical assignment exigent une preuve de branche précise", () => {
  const cases = [
    {
      source: "export const read = (source) => source\n  ?.\n  value;\n",
      line: 2,
      branch: { start: { line: 2, column: 2 }, end: { line: 3, column: 7 } },
    },
    {
      source: "export const choose = (value =\n  rhs()) => value;\n",
      line: 2,
      branch: { start: { line: 2, column: 2 }, end: { line: 2, column: 7 } },
    },
    {
      source: "export const assign = box => box.value &&=\n  rhs();\n",
      line: 2,
      branch: { start: { line: 2, column: 2 }, end: { line: 2, column: 7 } },
    },
  ];
  for (const [index, item] of cases.entries()) {
    const canonical = canonicalJavaScriptRegions(item.source, `short-${index}.ts`);
    const statement = { start: { line: item.line, column: 0 }, end: item.branch.end };
    const functionRegion = canonical.find((region) => region.kind === "function");
    assert.ok(functionRegion);
    const report = { kind: "c8", regions: [
      { kind: "statement", group: "statement:line", span: statement, hits: 1 },
      { kind: "branch", group: "branch:rhs", span: item.branch, hits: 0 },
      {
        kind: "function",
        group: "function:body",
        span: functionRegion.span,
        hits: 1,
      },
    ] };
    assert.equal(hitForJavaScriptLine(item.line, canonical, [report]), 0);
    report.regions[1].hits = 1;
    assert.equal(hitForJavaScriptLine(item.line, canonical, [report]), 1);
    assert.equal(
      hitForJavaScriptLine(item.line, canonical, [{ ...report, regions: [report.regions[0]] }]),
      0,
      "une absence de sous-région ne doit jamais devenir un faux PASS",
    );
  }
});

test("un vrai rapport c8 distingue les RHS logiques, optionnels et paramètres par défaut", () => {
  const source = [
    "let calls = 0;",
    "const rhs = () => { calls += 1; return calls; };",
    "export const logical = (flag) => flag",
    "  &&",
    "  rhs();",
    "export const optional = (fn) => fn?.(",
    "  rhs(),",
    "  rhs(),",
    ");",
    "export const fallback = (value =",
    "  rhs()) => value;",
  ].join("\n");
  const canonical = canonicalJavaScriptRegions(source, "fixture.mjs");
  const skipped = realC8Regions(
    source,
    "fixture.logical(false); fixture.optional(null); fixture.fallback(1);",
  );
  const executed = realC8Regions(
    source,
    "fixture.logical(true); fixture.optional(() => 1); fixture.fallback();",
  );
  // La ligne 4 ne contient que l'opérateur `&&` : elle est exécutée même
  // lorsque le RHS ligne 5 est court-circuité. Le gate reste une métrique de
  // lignes, pas une métrique de branches.
  assert.ok(hitForJavaScriptLine(4, canonical, [{ kind: "c8", regions: skipped }]) > 0);
  assert.ok(hitForJavaScriptLine(4, canonical, [{ kind: "c8", regions: executed }]) > 0);
  for (const line of [5, 7, 8]) {
    assert.equal(
      hitForJavaScriptLine(line, canonical, [{ kind: "c8", regions: skipped }]),
      0,
      `c8 ne doit pas créditer la ligne court-circuitée ${line}`,
    );
    assert.ok(
      hitForJavaScriptLine(line, canonical, [{ kind: "c8", regions: executed }]) > 0,
      `c8 doit prouver la ligne réellement exécutée ${line}`,
    );
  }
  assert.equal(
    hitForJavaScriptLine(11, canonical, [{ kind: "c8", regions: skipped }]),
    0,
  );
  assert.equal(
    hitForJavaScriptLine(11, canonical, [{ kind: "c8", regions: executed }]),
    0,
    "V8 ne distingue pas le RHS d'un paramètre par défaut: la ligne reste non prouvée",
  );
});

test("un vrai rapport c8 ne crédite jamais le corps mono-ligne d'une fonction non appelée", () => {
  const cases = [
    { source: "export const value = () => side();\n", call: "fixture.value();" },
    { source: "export function value() { side(); }\n", call: "fixture.value();" },
    { source: "export const value = function named() { side(); };\n", call: "fixture.value();" },
    { source: "export class Value { run() { side(); } }\n", call: "new fixture.Value().run();" },
    {
      source: "export class Value { #hidden() { side(); } run() { this.#hidden(); } }\n",
      call: "new fixture.Value().run();",
    },
    { source: "export class Value { field = side(); }\n", call: "new fixture.Value();" },
    { source: "export class Value { field; }\n", call: "new fixture.Value();" },
    { source: "export class Value { #field; }\n", call: "new fixture.Value();" },
  ];
  for (const [index, item] of cases.entries()) {
    const source = `const side = () => 1;\n${item.source}`;
    const canonical = canonicalJavaScriptRegions(source, `same-line-${index}.mjs`);
    const skipped = realC8Regions(source, "void fixture;");
    const executed = realC8Regions(source, item.call);
    assert.deepEqual(linesForRegions([2], canonical, source, `same-line-${index}.mjs`), [2]);
    assert.equal(
      hitForJavaScriptLine(2, canonical, [{ kind: "c8", regions: skipped }]),
      0,
      `le corps mono-ligne non appelé ${index} doit rester non couvert`,
    );
    assert.ok(
      hitForJavaScriptLine(2, canonical, [{ kind: "c8", regions: executed }]) > 0,
      `le corps mono-ligne appelé ${index} doit être prouvé`,
    );
  }
});

test("c8 ne prétend pas prouver l'entrée dans le corps d'un générateur", () => {
  const source = "export function* value() { return 2; }\n";
  const canonical = canonicalJavaScriptRegions(source, "generator.mjs");
  const createdOnly = realC8Regions(source, "fixture.value();");
  const advanced = realC8Regions(source, "fixture.value().next();");
  assert.deepEqual(linesForRegions([1], canonical, source, "generator.mjs"), [1]);
  assert.equal(
    hitForJavaScriptLine(1, canonical, [{ kind: "c8", regions: createdOnly }]),
    0,
    "la création de l'itérateur ne doit jamais être confondue avec l'entrée du corps",
  );
  assert.equal(
    hitForJavaScriptLine(1, canonical, [{ kind: "c8", regions: advanced }]),
    0,
    "V8 ne distingue pas ce cas de façon sonore: seul Istanbul pourra le prouver",
  );

  const emptySource = "export function* empty() {}\n";
  const emptyCanonical = canonicalJavaScriptRegions(emptySource, "empty-generator.mjs");
  const imported = realC8Regions(emptySource, "void fixture;");
  assert.ok(
    hitForJavaScriptLine(1, emptyCanonical, [{ kind: "c8", regions: imported }]) > 0,
    "un corps vide n'ajoute aucune obligation artificielle à la ligne du binding",
  );
});

test("une fonction garde son binding et son corps, jamais les commentaires ou lignes vides", () => {
  const makeSpan = (startLine: number, startColumn: number, endLine: number, endColumn: number) => ({
    start: { line: startLine, column: startColumn },
    end: { line: endLine, column: endColumn },
  });
  const source = "export function value() {\n  // commentaire\n  return 1;\n\n}\n";
  assert.deepEqual(linesForRegions([1, 2, 3, 4, 5], [
    { kind: "function", group: "function:0", span: makeSpan(1, 0, 5, 1) },
    { kind: "statement", group: "statement:0", span: makeSpan(3, 2, 3, 10) },
  ], source, "fixture.ts"), [1, 3]);
});

test("imports/exports de type et annotations restent hors runtime, contrairement aux bindings", () => {
  const source = [
    "import { type Input } from './types.js';",
    "export { type Input } from './types.js';",
    "export function value(",
    "  input: Input,",
    ") {",
    "  return run(input);",
    "}",
  ].join("\n");
  const regions = canonicalJavaScriptRegions(source, "types.ts");
  assert.deepEqual(linesForRegions([1, 2, 3, 4, 5, 6, 7], regions, source, "types.ts"), [3, 4, 6]);
});

test("un import-equals TS conserve chaque ligne de son nom qualifié runtime", () => {
  const source = [
    "namespace X { export const y = 1; }",
    "import z = X.",
    "  y;",
    "export { z };",
  ].join("\n");
  const canonical = canonicalJavaScriptRegions(source, "qualified.ts");
  assert.deepEqual(
    linesForRegions([1, 2, 3, 4], canonical, source, "qualified.ts"),
    [1, 2, 3, 4],
  );
});

test("headers runtime, exports locaux et directives ne disparaissent jamais du dénominateur", () => {
  const source = [
    '"use strict";',
    "export function",
    "value() {",
    '  "use strict";',
    "  return 1;",
    "}",
    "export class",
    "Box {}",
    "export {",
    "  value",
    "};",
    "export default function (",
    ") { return value(); }",
    "export interface Shape {}",
  ].join("\n");
  const regions = canonicalJavaScriptRegions(source, "headers.ts");
  assert.deepEqual(
    linesForRegions([1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14], regions, source, "headers.ts"),
    [1, 2, 3, 4, 5, 7, 8, 9, 10, 12, 13],
  );
});

test("c8 prouve une directive de fonction seulement quand la fonction est appelée", () => {
  const source = [
    "const side = () => 1;",
    "export const value = () => {",
    '  "use strict";',
    "  return side();",
    "};",
  ].join("\n");
  const canonical = canonicalJavaScriptRegions(source, "directive.mjs");
  const skipped = realC8Regions(source, "void fixture;");
  const executed = realC8Regions(source, "fixture.value();");
  assert.deepEqual(linesForRegions([3], canonical, source, "directive.mjs"), [3]);
  assert.equal(hitForJavaScriptLine(3, canonical, [{ kind: "c8", regions: skipped }]), 0);
  assert.ok(hitForJavaScriptLine(3, canonical, [{ kind: "c8", regions: executed }]) > 0);
});

test("paramètres destructurés conservent clés calculées et RHS runtime", () => {
  const source = [
    "export function extract(",
    "  {",
    "    [key()]: value = init(),",
    "  }: Input = source(),",
    ") {",
    "  return value;",
    "}",
  ].join("\n");
  const regions = canonicalJavaScriptRegions(source, "parameters.ts");
  assert.deepEqual(
    linesForRegions([1, 2, 3, 4, 5, 6, 7], regions, source, "parameters.ts"),
    [1, 3, 4, 6],
  );
});

test("template literal de type multiligne ne crée aucune ligne exécutable", () => {
  const source = [
    "type Pattern = `prefix",
    "${string}",
    "suffix`;",
    "export const value = 1;",
  ].join("\n");
  const regions = canonicalJavaScriptRegions(source, "template-type.ts");
  assert.deepEqual(linesForRegions([1, 2, 3, 4], regions, source, "template-type.ts"), [4]);
});

test("dénominateur JS inclut les sous-expressions multilignes et exclut le type-only", () => {
  const makeSpan = (startLine: number, startColumn: number, endLine: number, endColumn: number) => ({
    start: { line: startLine, column: startColumn },
    end: { line: endLine, column: endColumn },
  });
  const source = [
    "export const deferred = () => use(",
    "  expensive(),",
    "  {",
    "    value: compute(),",
    "  },",
    ");",
    "",
    "// commentaire",
    "export const typed = value as",
    "  Result;",
  ].join("\n");
  const regions = [
    { kind: "statement", group: "statement:0", span: makeSpan(1, 0, 6, 2) },
    { kind: "statement", group: "statement:1", span: makeSpan(9, 0, 10, 9) },
  ];
  assert.deepEqual(
    linesForRegions([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], regions, source, "fixture.ts"),
    [1, 2, 4, 9],
  );
  assert.throws(
    () => linesForRegions([1], regions, undefined, "fixture.ts"),
    (error: DiffCoverageError) => error.code === "INSTRUMENTATION_ERROR",
  );
});

test("une ligne ne contenant que l'opérateur logique reste mesurable", () => {
  const source = "export const choose = () => left\n  &&\n  right;\n";
  const regions = [{
    kind: "statement",
    group: "statement:0",
    span: { start: { line: 1, column: 0 }, end: { line: 3, column: 8 } },
  }];
  assert.deepEqual(linesForRegions([2], regions, source, "operator.ts"), [2]);
});

test("un identifiant runtime nommé comme un modificateur TypeScript reste mesurable", () => {
  const source = "export const deferred = () => use(\n  readonly(),\n);\n";
  const regions = [{
    kind: "statement",
    group: "statement:0",
    span: { start: { line: 1, column: 0 }, end: { line: 3, column: 2 } },
  }];
  assert.deepEqual(linesForRegions([2], regions, source, "runtime-name.ts"), [2]);
});

test("une virgule de SequenceExpression sur sa propre ligne reste mesurable", () => {
  const source = "export const deferred = () => (first()\n  ,\n  second());\n";
  const regions = [{
    kind: "statement",
    group: "statement:0",
    span: { start: { line: 1, column: 0 }, end: { line: 3, column: 11 } },
  }];
  assert.deepEqual(linesForRegions([2], regions, source, "sequence.ts"), [2]);
});

test("les ouvertures d'appel et d'accès calculé sur leur propre ligne restent mesurables", () => {
  const callSource = "export const deferred = () => use\n(\n  1\n);\n";
  const memberSource = "export const deferred = () => object\n[\n  'value'\n];\n";
  const region = [{
    kind: "statement",
    group: "statement:0",
    span: { start: { line: 1, column: 0 }, end: { line: 4, column: 2 } },
  }];
  assert.deepEqual(linesForRegions([2], region, callSource, "call.ts"), [2]);
  assert.deepEqual(linesForRegions([2], region, memberSource, "member.ts"), [2]);
});

test("import side-effect, extends et clé calculée existent sans région Istanbul", () => {
  const source = [
    "import './dep.js';",
    "export class Runtime extends makeBase() {",
    "  [key()]() {}",
    "}",
  ].join("\n");
  assert.deepEqual(
    linesForRegions([1, 2, 3, 4], [], source, "runtime.mjs"),
    [1, 2, 3],
  );
});

test("JSX et template n'ajoutent pas leurs fermetures structurelles", () => {
  const jsx = [
    "export const view = <Panel",
    "  >",
    "  contenu",
    "</Panel>;",
    "export const compact = <Panel",
    "  />;",
  ].join("\n");
  assert.deepEqual(linesForRegions([1, 2, 3, 4, 5, 6], [], jsx, "view.jsx"), [1, 3, 5]);
  const template = [
    "export const text = `",
    "  contenu",
    "`;",
  ].join("\n");
  assert.deepEqual(linesForRegions([1, 2, 3], [], template, "template.js"), [1, 2]);
});

test("JSX reste accepté dans js/mjs/cjs mais pas confondu avec une assertion TS", () => {
  for (const filename of ["view.js", "view.mjs", "view.cjs"]) {
    assert.deepEqual(linesForRegions([1], [], "export const view = <Panel />;\n", filename), [1]);
  }
  assert.deepEqual(linesForRegions([1], [], "export const value = <Result>input;\n", "value.ts"), [1]);
});

test("le gate compte une ligne argument multiligne absente ou non exécutée", () => {
  const fixtureResult = customFixture(
    "src/value.ts",
    "export const deferred = () => use(\n  1,\n);\n",
    "export const deferred = () => use(\n  expensive(),\n);\n",
  );
  const context = prepareCoverageContext({
    root: fixtureResult.root,
    base: fixtureResult.base,
    target: "INDEX",
  });
  const artifacts = mkdtempSync(join(tmpdir(), "boby-continuation-gate-"));
  scratch.push(artifacts);
  const contextPath = join(artifacts, "context.json");
  const reportPath = join(artifacts, "coverage.json");
  const proofPath = join(artifacts, "proof.json");
  writeCoverageContext(contextPath, context);
  const item = istanbulItem(fixtureResult.path, 1);
  const extraId = `continuation-${Object.keys(item.s).length}`;
  item.statementMap[extraId] = {
    start: { line: 2, column: 2 },
    end: { line: 2, column: 13 },
  };
  item.s[extraId] = 0;
  writeJson(reportPath, { [fixtureResult.path]: item });
  writeRunProof(proofPath, context, [{ path: reportPath, kind: "c8" }]);
  assert.throws(() => verifyDiffCoverage({
    root: fixtureResult.root,
    base: fixtureResult.base,
    target: "INDEX",
    contextPath,
    proofPath,
    istanbulPaths: [reportPath],
    threshold: 99,
  }), (error: DiffCoverageError & { result?: { total: number; files: Array<{ missed: number[] }> } }) =>
    error.code === "THRESHOLD_NOT_MET" &&
    error.result?.total === 1 &&
    error.result.files[0]?.missed[0] === 2);

  item.s[extraId] = 1;
  writeJson(reportPath, { [fixtureResult.path]: item });
  writeRunProof(proofPath, context, [{ path: reportPath, kind: "c8" }]);
  const passed = verifyDiffCoverage({
    root: fixtureResult.root,
    base: fixtureResult.base,
    target: "INDEX",
    contextPath,
    proofPath,
    istanbulPaths: [reportPath],
    threshold: 100,
  });
  assert.equal(passed.total, 1);
  assert.equal(passed.pct, 100);
});

test("Python exige le hit exact de la ligne bytecode, pas un hit englobant", () => {
  const { root, base } = fixture({ python: true });
  const files = proofFor(root, base, { python: true });
  const py = join(root, "classroom/scripts/value.py");
  writeJson(files.pythonPath!, {
    version: 1,
    files: {
      "classroom/scripts/value.py": {
        source_sha256: sha256(readFileSync(py)),
        hits: { "1": 1, "2": 1, "3": 0, "4": 1 },
      },
    },
  });
  writeRunProof(files.proofPath, files.context, [
    { path: files.jsPath, kind: "istanbul" },
    { path: files.pythonPath!, kind: "python" },
  ]);
  assert.throws(() => verifyDiffCoverage({
    root, base, target: "INDEX", contextPath: files.contextPath, proofPath: files.proofPath,
    istanbulPaths: [files.jsPath], pythonPath: files.pythonPath, threshold: 100,
  }), (error: DiffCoverageError & { result?: { files: Array<{ file: string; missed: number[] }> } }) =>
    error.code === "THRESHOLD_NOT_MET" &&
    error.result?.files.some((file) => file.file.endsWith("value.py") && file.missed.includes(3)) === true);
});

test("Shell exige le hit exact d'une ligne canonique indépendante du rapport", () => {
  const { root, base } = fixture({ shell: true });
  const files = proofFor(root, base, { shell: true });
  const passed = verifyDiffCoverage({
    root, base, target: "INDEX", contextPath: files.contextPath, proofPath: files.proofPath,
    istanbulPaths: [files.jsPath], shellPath: files.shellPath, threshold: 100,
  });
  assert.equal(passed.pct, 100);

  const report = JSON.parse(readFileSync(files.shellPath!, "utf8"));
  report.files["scripts/value.sh"].hits["2"] = 0;
  writeJson(files.shellPath!, report);
  writeRunProof(files.proofPath, files.context, [
    { path: files.jsPath, kind: "istanbul" },
    { path: files.shellPath!, kind: "shell" },
  ]);
  assert.throws(() => verifyDiffCoverage({
    root, base, target: "INDEX", contextPath: files.contextPath, proofPath: files.proofPath,
    istanbulPaths: [files.jsPath], shellPath: files.shellPath, threshold: 100,
  }), (error: DiffCoverageError & { result?: { files: Array<{ file: string; missed: number[] }> } }) =>
    error.code === "THRESHOLD_NOT_MET" &&
    error.result?.files.some((file) => file.file === "scripts/value.sh" && file.missed.includes(2)) === true);
});

test("contexte, preuve et runtime inconnu sont fail-closed", () => {
  const unsupported = customFixture("scripts/value.zsh", "echo one\n", "echo two\n");
  assert.throws(
    () => prepareCoverageContext({ root: unsupported.root, base: unsupported.base, target: "INDEX" }),
    (error: DiffCoverageError) => error.code === "UNSUPPORTED_RUNTIME",
  );

  const { root, base } = fixture();
  const files = proofFor(root, base);
  writeFileSync(files.jsPath, `${readFileSync(files.jsPath, "utf8")} `);
  assert.throws(() => verifyDiffCoverage({
    root, base, target: "INDEX", contextPath: files.contextPath, proofPath: files.proofPath,
    istanbulPaths: [files.jsPath], threshold: 99,
  }), (error: DiffCoverageError) => error.code === "STALE_REPORT");

  writeFileSync(join(root, "src/value.ts"), "export const changed = true;\n");
  assert.throws(
    () => prepareCoverageContext({ root, base, target: "INDEX" }),
    (error: DiffCoverageError) => error.code === "WORKTREE_NOT_CLEAN",
  );
});

test("états Git ambigus, diff vide et diff sans runtime sont refusés", () => {
  assert.throws(
    () => prepareCoverageContext({ root: "/tmp/boby-repo-absent-for-gate", base: "HEAD", target: "INDEX" }),
    (error: DiffCoverageError) => error.code === "GIT_STATE_INVALID",
  );
  assert.throws(
    () => prepareCoverageContext({ root: process.cwd(), base: "", target: "INDEX" }),
    (error: DiffCoverageError) => error.code === "MISSING_REVISION",
  );

  const staged = fixture();
  assert.throws(
    () => prepareCoverageContext({ root: staged.root, base: staged.base, target: staged.base }),
    (error: DiffCoverageError) => error.code === "INDEX_NOT_CLEAN",
  );
  git(staged.root, ["commit", "-qm", "target"]);
  assert.throws(
    () => prepareCoverageContext({ root: staged.root, base: staged.base, target: staged.base }),
    (error: DiffCoverageError) => error.code === "TARGET_NOT_HEAD",
  );
  const target = git(staged.root, ["rev-parse", "HEAD"]);
  assert.throws(
    () => prepareCoverageContext({ root: staged.root, base: target, target }),
    (error: DiffCoverageError) => error.code === "EMPTY_DIFF",
  );

  const docs = customFixture("README.md", "one\n", "two\n");
  assert.throws(
    () => prepareCoverageContext({ root: docs.root, base: docs.base, target: "INDEX" }),
    (error: DiffCoverageError) => error.code === "NO_RUNTIME_FILES",
  );
});

test("validation Istanbul refuse positions, intervalles, IDs et JSON invalides", () => {
  assert.throws(() => validateIstanbulItem(null), (error: DiffCoverageError) =>
    error.code === "INVALID_COVERAGE_MAP");
  assert.throws(() => validateIstanbulItem({}), (error: DiffCoverageError) =>
    error.code === "INVALID_COVERAGE_MAP");
  assert.throws(() => validateIstanbulItem({
    statementMap: { "0": { start: { line: 1, column: 0 }, end: { line: 1, column: 1 } } },
    s: { "1": 1 },
  }), (error: DiffCoverageError) => error.code === "INVALID_COVERAGE_MAP");
  assert.throws(() => validateIstanbulItem({
    statementMap: { "0": { start: { line: 0, column: 0 }, end: { line: 1, column: 1 } } },
    s: { "0": 1 },
  }), (error: DiffCoverageError) => error.code === "INVALID_COVERAGE_MAP");
  assert.throws(() => validateIstanbulItem({
    statementMap: { "0": { start: { line: 2, column: 0 }, end: { line: 1, column: 1 } } },
    s: { "0": 1 },
  }), (error: DiffCoverageError) => error.code === "INVALID_COVERAGE_MAP");
  assert.throws(() => validateIstanbulItem({ statementMap: {}, s: {}, branchMap: [], b: {} }),
    (error: DiffCoverageError) => error.code === "INVALID_COVERAGE_MAP");
  assert.throws(() => validateIstanbulItem({ statementMap: {}, s: {}, branchMap: { "0": {} }, b: {} }),
    (error: DiffCoverageError) => error.code === "INVALID_COVERAGE_MAP");
  assert.throws(() => validateIstanbulItem({
    statementMap: {}, s: {}, branchMap: { "0": { locations: [{}] } }, b: { "0": [] },
  }), (error: DiffCoverageError) => error.code === "INVALID_COVERAGE_MAP");
  assert.throws(() => validateIstanbulItem({
    statementMap: {}, s: {}, branchMap: { "0": { locations: [{}] } }, b: { "0": [-1] },
  }), (error: DiffCoverageError) => error.code === "INVALID_COVERAGE_COUNTER");
  assert.deepEqual(validateIstanbulItem({
    statementMap: {}, s: {}, branchMap: { "0": { locations: [{}] } }, b: { "0": [0] },
  }), []);
  assert.throws(() => validateIstanbulItem({ statementMap: {}, s: {}, fnMap: [], f: {} }),
    (error: DiffCoverageError) => error.code === "INVALID_COVERAGE_MAP");
  assert.throws(() => validateIstanbulItem({ statementMap: {}, s: {}, fnMap: { "0": {} }, f: {} }),
    (error: DiffCoverageError) => error.code === "INVALID_COVERAGE_MAP");
  assert.throws(() => validateIstanbulItem({
    statementMap: {}, s: {}, fnMap: { "0": { loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 1 } } } },
    f: { "0": -1 },
  }), (error: DiffCoverageError) => error.code === "INVALID_COVERAGE_COUNTER");

  const artifacts = mkdtempSync(join(tmpdir(), "boby-invalid-istanbul-"));
  scratch.push(artifacts);
  const invalid = join(artifacts, "invalid.json");
  const empty = join(artifacts, "empty.json");
  writeFileSync(invalid, "not json\n");
  writeJson(empty, []);
  assert.throws(() => loadIstanbulReports(artifacts, [invalid]),
    (error: DiffCoverageError) => error.code === "INVALID_REPORT");
  assert.throws(() => loadIstanbulReports(artifacts, [empty]),
    (error: DiffCoverageError) => error.code === "EMPTY_REPORT");
});

test("validation Istanbul normalise uniquement la sentinelle c8 column -1", () => {
  const regions = validateIstanbulItem({
    statementMap: {}, s: {},
    branchMap: { "0": { locations: [
      { start: { line: 3, column: -1 }, end: { line: 3, column: 4 } },
    ] } },
    b: { "0": [1] },
    fnMap: {}, f: {},
  });
  assert.equal(regions[0].span.start.column, 0);
  assert.throws(() => validateIstanbulItem({
    statementMap: { "0": { start: { line: 1, column: -2 }, end: { line: 1, column: 1 } } },
    s: { "0": 1 },
  }), (error: DiffCoverageError) => error.code === "INVALID_COVERAGE_MAP");
});

test("rapport Python refuse JSON, shape, item et compteurs invalides", () => {
  const artifacts = mkdtempSync(join(tmpdir(), "boby-invalid-python-"));
  scratch.push(artifacts);
  const path = join(artifacts, "python.json");
  writeFileSync(path, "not json\n");
  assert.throws(() => loadPythonReport(path), (error: DiffCoverageError) => error.code === "INVALID_REPORT");
  writeJson(path, { version: 2, files: {} });
  assert.throws(() => loadPythonReport(path), (error: DiffCoverageError) => error.code === "INVALID_REPORT");
  writeJson(path, { version: 1, files: { "tool.py": { hits: {} } } });
  assert.throws(() => loadPythonReport(path), (error: DiffCoverageError) => error.code === "INVALID_REPORT");
  writeJson(path, {
    version: 1, files: { "tool.py": { source_sha256: "x", hits: { "bad": -1 } } },
  });
  assert.throws(() => loadPythonReport(path),
    (error: DiffCoverageError) => error.code === "INVALID_COVERAGE_COUNTER");
});

test("dénominateur Shell est statique, structurel et fail-closed", () => {
  const source = [
    "#!/usr/bin/env bash",
    "# commentaire",
    "cleanup() {",
    "  value=1",
    "  if [ \"$value\" = 1 ]; then",
    "    printf '%s' \\",
    "      yes",
    "  else",
    "    printf no",
    "  fi",
    "}",
    "while IFS= read -r line; do",
    "  printf '%s' \"$line\"",
    "done </dev/null",
    "case \"$value\" in",
    "  1)",
    "    return 0",
    "    ;;",
    "esac",
  ].join("\n");
  assert.deepEqual(
    canonicalShellLines(source, "fixture.sh"),
    [4, 5, 6, 7, 9, 12, 13, 14, 15, 17],
  );
  assert.throws(() => canonicalShellLines("if then\n", "invalid.sh"),
    (error: DiffCoverageError) => error.code === "INSTRUMENTATION_ERROR");
  assert.throws(() => canonicalShellLines("# boby coverage ignore\necho ok\n", "ignored.sh"),
    (error: DiffCoverageError) => error.code === "COVERAGE_IGNORE_FORBIDDEN");
  for (const unsafe of [
    "eval 'echo hidden'\n",
    "source ./dynamic.sh\n",
    ". ./dynamic.sh\n",
    "set +x\n",
    "set +o xtrace\n",
    "builtin set +x\n",
    "PS4=hidden\n",
    "readonly PS4=hidden\n",
    "printf -v BASH_XTRACEFD 2\n",
    "printf '%s' BOBY_SHELL_TRACE\n",
    "name=PS4; printf '%s' \"${!name}\"\n",
    "printf forged >&3\n",
    "trap true DEBUG\n",
    "echo `hidden`\n",
  ]) {
    assert.throws(() => canonicalShellLines(unsafe, "unsafe.sh"),
      (error: DiffCoverageError) => error.code === "SHELL_TRACE_SUPPRESSION");
  }
  assert.deepEqual(
    canonicalShellLines("cat <<'EOF'\nPS4=payload `not-code`\nEOF\nprintf ok\n", "heredoc-quoted.sh"),
    [1, 4],
  );
  assert.deepEqual(
    canonicalShellLines("cat <<-EOF\n\tvalue $SAFE\n\tEOF\n", "heredoc-params.sh"),
    [1],
  );
  for (const payload of ["$(hidden)", "`hidden`"]) {
    assert.throws(() => canonicalShellLines(`cat <<EOF\n${payload}\nEOF\n`, "heredoc-unsafe.sh"),
      (error: DiffCoverageError) => error.code === "SHELL_TRACE_SUPPRESSION");
  }
  assert.throws(() => canonicalShellLines("true &&\n  false\n", "implicit-continuation.sh"),
    (error: DiffCoverageError) => error.code === "INSTRUMENTATION_ERROR");
  const shortCircuitLines = canonicalShellLines(
    "false && \\\n  printf unexecuted\n",
    "short-circuit.sh",
  );
  assert.deepEqual(shortCircuitLines, [1, 2]);
  assert.deepEqual(
    (shortCircuitLines as number[] & { nonPropagatingGroups: unknown }).nonPropagatingGroups,
    [{ start: 1, end: 2 }],
  );
  assert.deepEqual(
    canonicalShellLines("printf '%s' \\\n  'data && data | data'\n", "quoted-data.sh"),
    [1, 2],
  );
  assert.deepEqual(
    canonicalShellLines('note "version (inconnue). Rebuild requis"\n', "quoted-note.sh"),
    [1],
  );
  assert.deepEqual(
    canonicalShellLines("never_called() {\n  dangerous_unexecuted_action; : \\)\n}\n", "case-spoof.sh"),
    [2],
  );
});

test("trace Shell ne crédite que les chemins autorisés et régions exécutées", () => {
  const source = Buffer.from([
    "printf '%s' \\",
    "  yes",
    "while read -r line; do",
    "  printf '%s' \"$line\"",
    "done </dev/null",
  ].join("\n"));
  const aliases = new Map([["/coverage/value.sh", "/repo/value.sh"]]);
  const token = "a".repeat(32);
  const allowed = new Set(["/repo/value.sh"]);
  const parsed = parseShellTrace([
    `+BOBY_SHELL_TRACE:${token}:/coverage/value.sh:2:printf yes`,
    "ordinary stderr",
    `++BOBY_SHELL_TRACE:${token}:/coverage/value.sh:3:read -r line`,
    "+BOBY_SHELL_TRACE:/coverage/value.sh:4:forged-old-marker",
  ].join("\n"), aliases, token, allowed);
  assert.deepEqual([...parsed.keys()], ["/repo/value.sh"]);
  const expanded = expandContinuationHits(source, parsed.get("/repo/value.sh")!);
  assert.ok((expanded.get(1) ?? 0) > 0);
  assert.ok((expanded.get(2) ?? 0) > 0);
  assert.ok((expanded.get(3) ?? 0) > 0);
  assert.ok((expanded.get(5) ?? 0) > 0);
  assert.equal(expanded.get(4) ?? 0, 0);
  assert.throws(
    () => parseShellTrace(
      `+BOBY_SHELL_TRACE:${token}:/coverage/foreign.sh:4:forged`, aliases, token, allowed,
    ),
    /hors périmètre/,
  );
  const shortCircuitHits = expandContinuationHits(
    Buffer.from("false && \\\n  printf unexecuted\n"),
    new Map([[1, 1]]),
  );
  assert.equal(shortCircuitHits.get(1), 1);
  assert.equal(shortCircuitHits.get(2) ?? 0, 0);
  assert.deepEqual(
    [...expandContinuationHits(
      Buffer.from("cat <<'EOF'\nprintf value | sed s/a/b/ \\\n  && false\nEOF\n"),
      new Map([[1, 1]]),
      "payload.sh",
    )],
    [[1, 1]],
  );
  assert.deepEqual(parseShellCoverageArgs(["--out", "/tmp/shell.json"]), {
    out: "/tmp/shell.json",
  });
  assert.throws(() => parseShellCoverageArgs([]), /usage/);
});

test("rapport ligne refuse un kind falsifié et des fichiers supplémentaires", () => {
  const { root, base } = fixture({ python: true });
  const files = proofFor(root, base, { python: true });
  writeRunProof(files.proofPath, files.context, [
    { path: files.jsPath, kind: "istanbul" },
    { path: files.pythonPath!, kind: "istanbul" },
  ]);
  assert.throws(() => verifyDiffCoverage({
    root, base, target: "INDEX", contextPath: files.contextPath, proofPath: files.proofPath,
    istanbulPaths: [files.jsPath], pythonPath: files.pythonPath, threshold: 99,
  }), (error: DiffCoverageError) => error.code === "STALE_REPORT");

  writeRunProof(files.proofPath, files.context, [
    { path: files.jsPath, kind: "istanbul" },
    { path: files.pythonPath!, kind: "python" },
    { path: files.contextPath, kind: "python" },
  ]);
  assert.throws(() => verifyDiffCoverage({
    root, base, target: "INDEX", contextPath: files.contextPath, proofPath: files.proofPath,
    istanbulPaths: [files.jsPath], pythonPath: files.pythonPath, threshold: 99,
  }), (error: DiffCoverageError) => error.code === "STALE_PROOF");
  assert.equal(loadLineReport(files.pythonPath!, "Python").size, 1);
});

test("preuve, contexte, source Python et fichier de couverture périmés sont refusés", () => {
  const { root, base } = fixture({ python: true });
  const files = proofFor(root, base, { python: true });
  writeFileSync(files.proofPath, "not json\n");
  assert.throws(() => verifyDiffCoverage({
    root, base, target: "INDEX", contextPath: files.contextPath, proofPath: files.proofPath,
    istanbulPaths: [files.jsPath], pythonPath: files.pythonPath, threshold: 99,
  }), (error: DiffCoverageError) => error.code === "INVALID_PROOF");

  writeJson(files.proofPath, { version: 1, context_sha256: "wrong", reports: {} });
  assert.throws(() => verifyDiffCoverage({
    root, base, target: "INDEX", contextPath: files.contextPath, proofPath: files.proofPath,
    istanbulPaths: [files.jsPath], pythonPath: files.pythonPath, threshold: 99,
  }), (error: DiffCoverageError) => error.code === "STALE_PROOF");

  writeRunProof(files.proofPath, files.context, [
    { path: files.jsPath, kind: "istanbul" },
    { path: files.pythonPath!, kind: "python" },
  ]);
  const stored = JSON.parse(readFileSync(files.contextPath, "utf8"));
  stored.diffSha256 = "tampered";
  writeJson(files.contextPath, stored);
  assert.throws(() => verifyDiffCoverage({
    root, base, target: "INDEX", contextPath: files.contextPath, proofPath: files.proofPath,
    istanbulPaths: [files.jsPath], pythonPath: files.pythonPath, threshold: 99,
  }), (error: DiffCoverageError) => error.code === "STALE_CONTEXT");

  writeCoverageContext(files.contextPath, files.context);
  const python = JSON.parse(readFileSync(files.pythonPath!, "utf8"));
  python.files["classroom/scripts/value.py"].source_sha256 = "stale";
  writeJson(files.pythonPath!, python);
  writeRunProof(files.proofPath, files.context, [
    { path: files.jsPath, kind: "istanbul" },
    { path: files.pythonPath!, kind: "python" },
  ]);
  assert.throws(() => verifyDiffCoverage({
    root, base, target: "INDEX", contextPath: files.contextPath, proofPath: files.proofPath,
    istanbulPaths: [files.jsPath], pythonPath: files.pythonPath, threshold: 99,
  }), (error: DiffCoverageError) => error.code === "STALE_REPORT");

  writeJson(files.pythonPath!, { version: 1, files: {} });
  writeRunProof(files.proofPath, files.context, [
    { path: files.jsPath, kind: "istanbul" },
    { path: files.pythonPath!, kind: "python" },
  ]);
  assert.throws(() => verifyDiffCoverage({
    root, base, target: "INDEX", contextPath: files.contextPath, proofPath: files.proofPath,
    istanbulPaths: [files.jsPath], pythonPath: files.pythonPath, threshold: 99,
  }), (error: DiffCoverageError & { result?: unknown }) =>
    error.code === "MISSING_COVERAGE_FILE" && Boolean(error.result));
});

test("un report JavaScript non scellé ou produit pour un ancien source est refusé", () => {
  const { root, base } = fixture();
  const files = proofFor(root, base);
  const report = JSON.parse(readFileSync(files.jsPath, "utf8"));
  const sourcePath = join(root, "src/value.ts");
  delete report[sourcePath]._boby_source_sha256;
  writeJson(files.jsPath, report);
  writeRunProof(files.proofPath, files.context, [{ path: files.jsPath, kind: "istanbul" }]);
  assert.throws(() => verifyDiffCoverage({
    root,
    base,
    target: "INDEX",
    contextPath: files.contextPath,
    proofPath: files.proofPath,
    istanbulPaths: [files.jsPath],
    threshold: 99,
  }), (error: DiffCoverageError) => error.code === "STALE_REPORT");

  writeJson(files.jsPath, { [sourcePath]: istanbulItem(sourcePath) });
  const reportForSourceA = readFileSync(files.jsPath);
  writeFileSync(sourcePath, [
    "export function value(flag: boolean) {",
    "  if (flag) return 3;",
    "  return 2;",
    "}",
    "",
  ].join("\n"));
  git(root, ["add", "src/value.ts"]);
  const contextB = prepareCoverageContext({ root, base, target: "INDEX" });
  writeCoverageContext(files.contextPath, contextB);
  writeFileSync(files.jsPath, reportForSourceA);
  writeRunProof(files.proofPath, contextB, [{ path: files.jsPath, kind: "istanbul" }]);
  assert.throws(() => verifyDiffCoverage({
    root,
    base,
    target: "INDEX",
    contextPath: files.contextPath,
    proofPath: files.proofPath,
    istanbulPaths: [files.jsPath],
    threshold: 99,
  }), (error: DiffCoverageError) => error.code === "STALE_REPORT");
});

test("le scellement JavaScript est atomique et refuse de re-signer un hash différent", () => {
  const { root, base } = fixture();
  const context = prepareCoverageContext({ root, base, target: "INDEX" });
  const artifacts = mkdtempSync(join(tmpdir(), "boby-seal-report-"));
  scratch.push(artifacts);
  const reportPath = join(artifacts, "coverage.json");
  const sourcePath = join(root, "src/value.ts");
  const item = istanbulItem(sourcePath);
  delete (item as typeof item & { _boby_source_sha256?: string })._boby_source_sha256;
  writeJson(reportPath, { [sourcePath]: item });
  sealIstanbulReportSources(root, reportPath, context);
  const sealed = JSON.parse(readFileSync(reportPath, "utf8"));
  assert.equal(sealed[sourcePath]._boby_source_sha256, context.files[0].sourceSha256);
  sealed[sourcePath]._boby_source_sha256 = "0".repeat(64);
  writeJson(reportPath, sealed);
  assert.throws(
    () => sealIstanbulReportSources(root, reportPath, context),
    (error: DiffCoverageError) => error.code === "STALE_REPORT",
  );
});

test("dénominateur vide et sources JS/Python invalides échouent explicitement", () => {
  const empty = customFixture("src/types.ts", "export interface A { a: string }\n", "export interface A { a: number }\n");
  const context = prepareCoverageContext({ root: empty.root, base: empty.base, target: "INDEX" });
  const artifacts = mkdtempSync(join(tmpdir(), "boby-empty-denominator-"));
  scratch.push(artifacts);
  const contextPath = join(artifacts, "context.json");
  const reportPath = join(artifacts, "coverage.json");
  const proofPath = join(artifacts, "proof.json");
  writeCoverageContext(contextPath, context);
  writeJson(reportPath, { [resolve("scripts/diff-coverage.mjs")]: istanbulItem(resolve("scripts/diff-coverage.mjs")) });
  writeRunProof(proofPath, context, [reportPath]);
  assert.throws(() => verifyDiffCoverage({
    root: empty.root, base: empty.base, target: "INDEX", contextPath, proofPath,
    istanbulPaths: [reportPath], threshold: 99,
  }), (error: DiffCoverageError) => error.code === "EMPTY_DENOMINATOR");

  for (const [relativePath, before, after] of [
    ["src/broken.ts", "export const ok = 1;\n", "export function broken( {\n"],
    ["classroom/scripts/broken.py", "VALUE = 1\n", "def broken(:\n"],
  ] as const) {
    const broken = customFixture(relativePath, before, after);
    const brokenContext = prepareCoverageContext({ root: broken.root, base: broken.base, target: "INDEX" });
    writeCoverageContext(contextPath, brokenContext);
    writeRunProof(proofPath, brokenContext, [reportPath]);
    assert.throws(() => verifyDiffCoverage({
      root: broken.root, base: broken.base, target: "INDEX", contextPath, proofPath,
      istanbulPaths: [reportPath], threshold: 99,
    }), (error: DiffCoverageError) => error.code === "INSTRUMENTATION_ERROR");
  }
});

test("CLI, arguments, environnement et rapport Python sont stricts", () => {
  assert.throws(() => parseCliArgs(["--base"]), (error: DiffCoverageError) => error.code === "USAGE");
  assert.throws(() => parseCliArgs(["--unknown", "x"]),
    (error: DiffCoverageError) => error.code === "USAGE");
  assert.throws(() => parseNameStatusZ("R100\0old-only\0"), (error: DiffCoverageError) =>
    error.code === "DIFF_PARSE_ERROR");
  assert.throws(() => loadPythonReport(join(tmpdir(), "absent-python-report.json")), (error: DiffCoverageError) =>
    error.code === "INVALID_REPORT");
  const buildHost = "unix:///run/user/1000/boby-build-test/gate/docker.sock";
  const env = safeCoverageEnv({ home: "/tmp/home", uiReport: "/tmp/ui.json" }, {
    BOBY_BUILD_DOCKER_HOST: buildHost,
    E2B_API_KEY: "secret",
  });
  assert.equal("E2B_API_KEY" in env, false);
  assert.equal(env.NODE_ENV, "test");
  assert.equal(env.BOBY_BUILD_DOCKER_HOST, buildHost);
  assert.deepEqual(parseCoverageSuiteArgs([
    "--ui-report", "/tmp/ui.json", "--supplemental-report", "/tmp/supplemental.json",
    "--python-report", "/tmp/py.json",
    "--shell-report", "/tmp/sh.json", "--home", "/tmp/home",
  ]), {
    uiReport: "/tmp/ui.json", supplementalReport: "/tmp/supplemental.json",
    pythonReport: "/tmp/py.json",
    shellReport: "/tmp/sh.json", home: "/tmp/home",
  });
  assert.throws(() => parseCoverageSuiteArgs(["--ui-report"]), /usage/);
  assert.deepEqual(parseCoverageGateArgs(["--base", "HEAD", "--target", "INDEX"]), {
    threshold: 99, base: "HEAD", target: "INDEX",
  });
  assert.throws(
    () => parseCoverageGateArgs(["--base", "HEAD", "--target", "INDEX", "--threshold", "98"]),
    /exactement 99/,
  );
  assert.throws(() => verifyDiffCoverage({ threshold: 98 } as never),
    (error: DiffCoverageError) => error.code === "INVALID_THRESHOLD");
  const gateEnv = sanitizedCoverageGateEnv("/tmp/gate-home", {
    PATH: "/bin", E2B_API_KEY: "secret", NODE_V8_COVERAGE: "/secret/coverage",
    BOBY_BUILD_DOCKER_HOST: buildHost,
    BOBY_SHELL_COVERAGE_IMAGE: "sha256:" + "3".repeat(64),
  });
  assert.equal(gateEnv.PATH, "/bin");
  assert.equal("E2B_API_KEY" in gateEnv, false);
  assert.equal("NODE_V8_COVERAGE" in gateEnv, false);
  assert.equal(gateEnv.BOBY_BUILD_DOCKER_HOST, buildHost);
  assert.equal(gateEnv.BOBY_SHELL_COVERAGE_IMAGE, "sha256:" + "3".repeat(64));
  const chromiumRoot = mkdtempSync(join(tmpdir(), "boby-chromium-fixture-"));
  scratch.push(chromiumRoot);
  const chromiumFixture = join(chromiumRoot, "chromium");
  writeFileSync(chromiumFixture, "fixture\n", { mode: 0o700 });
  chmodSync(chromiumFixture, 0o700);
  assert.equal(
    validatedChromiumExecutable({ PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: chromiumFixture }),
    chromiumFixture,
  );
  assert.equal(
    sanitizedCoverageGateEnv("/tmp/gate-home", {}, chromiumFixture).PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    chromiumFixture,
  );
  assert.throws(
    () => validatedChromiumExecutable({ PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: "relative/chromium" }),
    /absolu/,
  );
  assert.equal(isMainModule("file:///tmp/not-main.mjs", undefined), false);

  const cli = spawnSync(process.execPath, [resolve("scripts/diff-coverage.mjs")], {
    cwd: process.cwd(), encoding: "utf8",
  });
  assert.equal(cli.status, 2);
  assert.match(cli.stderr, /DIFF_COVERAGE_FAIL/);

  for (const script of ["scripts/coverage-suite.mjs", "scripts/run-diff-coverage.mjs"]) {
    const failed = spawnSync(process.execPath, [resolve(script)], { cwd: process.cwd(), encoding: "utf8" });
    assert.equal(failed.status, 1);
  }

  const { root, base } = fixture();
  const proof = proofFor(root, base);
  const success = spawnSync(process.execPath, [
    resolve("scripts/diff-coverage.mjs"),
    "--base", base,
    "--target", "INDEX",
    "--context", proof.contextPath,
    "--proof", proof.proofPath,
    "--istanbul", proof.jsPath,
    "--threshold", "100",
  ], { cwd: root, encoding: "utf8" });
  assert.equal(success.status, 0, success.stderr);
  assert.match(success.stdout, /DIFF_COVERAGE_PASS 100\.00%/);
});

test("suite de couverture orchestre exactement les sept campagnes avec environnement sûr", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-suite-test-"));
  scratch.push(root);
  const calls: Array<{ command: string; args: string[]; env: NodeJS.ProcessEnv }> = [];
  runCoverageSuite({
    home: join(root, "home"), uiReport: join(root, "ui.json"),
    supplementalReport: join(root, "supplemental.json"),
    pythonReport: join(root, "python.json"), shellReport: join(root, "shell.json"),
  }, {
    cwd: root,
    stdio: "pipe",
    sourceEnv: { PATH: "/bin", E2B_API_KEY: "must-not-leak" },
    spawnSync: (command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
      calls.push({ command, args, env: options.env });
      return { status: 0 };
    },
  });
  assert.deepEqual(calls.map((call) => [call.command, ...call.args]), [
    [process.execPath, "scripts/build-web-release.mjs", "--repo", "."],
    ["npm", "test"],
    [process.execPath, "tests/live/security-index-gate-coverage.mjs"],
    ["npm", "run", "test:e2e"],
    [process.execPath, "--import", "./tests/server/istanbul-process-loader.mjs",
      "tests/server/istanbul-process-runner.mjs", "--out", join(root, "supplemental.json")],
    ["python3", "scripts/python-coverage-runner.py", "--out", join(root, "python.json")],
    [process.execPath, "scripts/shell-coverage-runner.mjs", "--out", join(root, "shell.json")],
  ]);
  assert.ok(calls.every((call) => !("E2B_API_KEY" in call.env)));
  assert.throws(() => runCoverageSuite({
    home: join(root, "home-2"), uiReport: join(root, "ui-2.json"),
    supplementalReport: join(root, "supplemental-2.json"),
    pythonReport: join(root, "python-2.json"), shellReport: join(root, "shell-2.json"),
  }, {
    cwd: root,
    stdio: "pipe",
    spawnSync: () => ({ status: 7 }),
  }), /exit=7/);
});

test("orchestrateur exact utilise un dossier frais, lie les rapports et conserve les logs", () => {
  const { root, base } = fixture({ python: true });
  const artifactParent = mkdtempSync(join(tmpdir(), "boby-gate-parent-"));
  scratch.push(artifactParent);
  const chromiumExecutable = fakeChromiumExecutable();
  let childArgs: string[] = [];
  const result = runExactDiffCoverage({ root, base, target: "INDEX", threshold: 99, out: artifactParent }, {
    chromiumExecutable,
    stdio: "pipe",
    sourceEnv: { PATH: process.env.PATH ?? "/bin", E2B_API_KEY: "must-not-leak" },
    spawnSync: (_command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
      childArgs = args;
      assert.equal("E2B_API_KEY" in options.env, false);
      const reportDirArg = args.find((arg) => arg.startsWith("--reports-dir="))!;
      const backend = join(reportDirArg.slice("--reports-dir=".length), "coverage-final.json");
      const uiIndex = args.indexOf("--ui-report");
      const supplementalIndex = args.indexOf("--supplemental-report");
      const pythonIndex = args.indexOf("--python-report");
      const shellIndex = args.indexOf("--shell-report");
      const ui = args[uiIndex + 1]!;
      const supplemental = args[supplementalIndex + 1]!;
      const python = args[pythonIndex + 1]!;
      const shell = args[shellIndex + 1]!;
      const sourcePath = join(root, "src/value.ts");
      const item = istanbulItem(sourcePath);
      writeJson(backend, { [sourcePath]: item });
      writeJson(ui, { [sourcePath]: item });
      writeJson(supplemental, { [sourcePath]: item });
      const py = join(root, "classroom/scripts/value.py");
      writeJson(python, {
        version: 1,
        files: {
          "classroom/scripts/value.py": {
            source_sha256: sha256(readFileSync(py)),
            hits: { "1": 1, "2": 1, "3": 1, "4": 1 },
          },
        },
      });
      writeJson(shell, { version: 1, files: {} });
      return { status: 0, stdout: "suite stdout\n", stderr: "suite stderr\n" };
    },
  });
  assert.equal(result.pct, 100);
  assert.ok(result.artifact_dir.startsWith(`${artifactParent}/run-`));
  assert.equal(readFileSync(join(result.artifact_dir, "stdout.log"), "utf8"), "suite stdout\n");
  assert.equal(readFileSync(join(result.artifact_dir, "stderr.log"), "utf8"), "suite stderr\n");
  assert.ok(childArgs.some((arg) => arg.includes("coverage-suite.mjs")));

  let failed: Error & { artifact_dir?: string } | undefined;
  try {
    runExactDiffCoverage({ root, base, target: "INDEX", threshold: 99 }, {
      chromiumExecutable,
      stdio: "pipe", spawnSync: () => ({ status: 9, stdout: "", stderr: "failed" }),
    });
  } catch (error) {
    failed = error as Error & { artifact_dir?: string };
  }
  assert.match(failed?.message ?? "", /exit=9/);
  assert.ok(failed?.artifact_dir);
  const failure = JSON.parse(readFileSync(join(failed.artifact_dir!, "result.json"), "utf8"));
  assert.equal(failure.ok, false);
  assert.equal(failure.artifact_dir, failed.artifact_dir);
});

test("orchestrateur persiste les échecs de préflight, mutation et vérification", () => {
  assert.throws(() => parseCoverageGateArgs(["--unexpected", "x"]), /usage/);
  const chromiumExecutable = fakeChromiumExecutable();

  let preflight: (Error & { artifact_dir?: string }) | undefined;
  try {
    runExactDiffCoverage({ root: "/tmp/boby-no-repository-for-runner", base: "HEAD", target: "INDEX" }, {
      chromiumExecutable,
      stdio: "pipe", spawnSync: () => ({ status: 0, stdout: "", stderr: "" }),
    });
  } catch (error) {
    preflight = error as Error & { artifact_dir?: string };
  }
  assert.ok(preflight?.artifact_dir);
  assert.equal(JSON.parse(readFileSync(join(preflight.artifact_dir!, "result.json"), "utf8")).code,
    "GIT_STATE_INVALID");

  const missingReports = fixture({ python: true });
  let missing: (Error & { artifact_dir?: string }) | undefined;
  try {
    runExactDiffCoverage({ root: missingReports.root, base: missingReports.base, target: "INDEX" }, {
      chromiumExecutable,
      stdio: "pipe", spawnSync: () => ({ status: 0, stdout: "", stderr: "" }),
    });
  } catch (error) {
    missing = error as Error & { artifact_dir?: string };
  }
  assert.ok(missing?.artifact_dir);
  assert.equal(JSON.parse(readFileSync(join(missing.artifact_dir!, "result.json"), "utf8")).ok, false);

  const mutated = fixture({ python: true });
  let changed: (Error & { artifact_dir?: string }) | undefined;
  try {
    runExactDiffCoverage({ root: mutated.root, base: mutated.base, target: "INDEX" }, {
      chromiumExecutable,
      stdio: "pipe",
      spawnSync: (_command: string, args: string[]) => {
        emitFakeCoverageReports(mutated.root, args);
        writeFileSync(join(mutated.root, "src/value.ts"), "export const changedAfterStart = true;\n");
        return { status: 0, stdout: "", stderr: "" };
      },
    });
  } catch (error) {
    changed = error as Error & { artifact_dir?: string };
  }
  assert.match(changed?.message ?? "", /worktree/);
  assert.ok(changed?.artifact_dir);

  const restaged = fixture({ python: true });
  let divergence: (Error & { artifact_dir?: string }) | undefined;
  try {
    runExactDiffCoverage({ root: restaged.root, base: restaged.base, target: "INDEX" }, {
      chromiumExecutable,
      stdio: "pipe",
      spawnSync: (_command: string, args: string[]) => {
        emitFakeCoverageReports(restaged.root, args);
        writeFileSync(join(restaged.root, "src/value.ts"), "export const changedAndStaged = true;\n");
        git(restaged.root, ["add", "src/value.ts"]);
        return { status: 0, stdout: "", stderr: "" };
      },
    });
  } catch (error) {
    divergence = error as Error & { artifact_dir?: string };
  }
  assert.match(divergence?.message ?? "", /modifié pendant la campagne/);
  assert.ok(divergence?.artifact_dir);

  const uncovered = fixture({ python: true });
  let threshold: (Error & { artifact_dir?: string; result?: { pct: number } }) | undefined;
  try {
    runExactDiffCoverage({ root: uncovered.root, base: uncovered.base, target: "INDEX" }, {
      chromiumExecutable,
      stdio: "pipe",
      spawnSync: (_command: string, args: string[]) => {
        emitFakeCoverageReports(uncovered.root, args, 0);
        return { status: 0, stdout: "", stderr: "" };
      },
    });
  } catch (error) {
    threshold = error as Error & { artifact_dir?: string; result?: { pct: number } };
  }
  assert.ok((threshold?.result?.pct ?? 100) < 99);
  assert.ok(threshold?.artifact_dir);
  const persisted = JSON.parse(readFileSync(join(threshold.artifact_dir!, "result.json"), "utf8"));
  assert.equal(persisted.code, "THRESHOLD_NOT_MET");
  assert.ok(persisted.result.pct < 99);
});

test("hash canonique est stable quel que soit l'ordre des clés", () => {
  assert.equal(canonicalSha256({ b: 2, a: 1 }), canonicalSha256({ a: 1, b: 2 }));
  assert.match(sha256("boby"), /^[a-f0-9]{64}$/);
});

test("orchestrateur exact : racine implicite, chromium résolu par env et sortie muette", () => {
  const { root, base } = fixture();
  const chromiumExecutable = fakeChromiumExecutable();
  const sourceEnv = {
    PATH: process.env.PATH ?? "/bin",
    PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: chromiumExecutable,
  };

  // Ni `options.root` ni `overrides.chromiumExecutable` ni `overrides.stdio` :
  // la racine vient de `overrides.cwd`, le binaire de l'environnement assaini,
  // et un enfant sans stdout/stderr écrit des journaux vides.
  const result = runExactDiffCoverage({ base, target: "INDEX", threshold: 99 }, {
    cwd: root,
    sourceEnv,
    spawnSync: (_command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
      assert.equal(options.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, chromiumExecutable);
      const reportDirArg = args.find((arg) => arg.startsWith("--reports-dir="))!;
      const backend = join(reportDirArg.slice("--reports-dir=".length), "coverage-final.json");
      const sourcePath = join(root, "src/value.ts");
      writeJson(backend, { [sourcePath]: istanbulItem(sourcePath) });
      writeJson(args[args.indexOf("--ui-report") + 1]!, { [sourcePath]: istanbulItem(sourcePath) });
      writeJson(args[args.indexOf("--supplemental-report") + 1]!, { [sourcePath]: istanbulItem(sourcePath) });
      writeJson(args[args.indexOf("--python-report") + 1]!, { version: 1, files: {} });
      writeJson(args[args.indexOf("--shell-report") + 1]!, { version: 1, files: {} });
      return { status: 0 };
    },
  });
  assert.equal(result.pct, 100);
  assert.equal(readFileSync(join(result.artifact_dir, "stdout.log"), "utf8"), "");
  assert.equal(readFileSync(join(result.artifact_dir, "stderr.log"), "utf8"), "");
});

test("orchestrateur exact : chromium non fiable et campagne tuée par signal", () => {
  const chromiumExecutable = fakeChromiumExecutable();
  const linkRoot = mkdtempSync(join(tmpdir(), "boby-chromium-link-"));
  scratch.push(linkRoot);
  const alias = join(linkRoot, "chromium");
  symlinkSync(chromiumExecutable, alias);
  assert.throws(
    () => validatedChromiumExecutable({ PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: alias }),
    /non fiable/,
  );

  const { root, base } = fixture();
  let refused: (Error & { artifact_dir?: string }) | undefined;
  try {
    runExactDiffCoverage({ root, base, target: "INDEX" }, {
      sourceEnv: { PATH: process.env.PATH ?? "/bin", PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: alias },
      stdio: "pipe",
      spawnSync: () => ({ status: 0, stdout: "", stderr: "" }),
    });
  } catch (error) {
    refused = error as Error & { artifact_dir?: string };
  }
  assert.match(refused?.message ?? "", /non fiable/);
  assert.ok(refused?.artifact_dir);
  assert.equal(
    JSON.parse(readFileSync(join(refused.artifact_dir!, "result.json"), "utf8")).ok,
    false,
  );

  let killed: (Error & { artifact_dir?: string }) | undefined;
  try {
    runExactDiffCoverage({ root, base, target: "INDEX" }, {
      chromiumExecutable,
      stdio: "pipe",
      spawnSync: () => ({ status: null, signal: "SIGKILL", stdout: "", stderr: "" }),
    });
  } catch (error) {
    killed = error as Error & { artifact_dir?: string };
  }
  assert.match(killed?.message ?? "", /exit=SIGKILL/);
});
