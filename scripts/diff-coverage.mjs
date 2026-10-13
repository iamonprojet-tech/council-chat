#!/usr/bin/env node
import { isMainModule, runCli } from "./diff-coverage-core.mjs";

if (isMainModule(import.meta.url)) process.exitCode = runCli();

/* Ancienne implémentation conservée temporairement comme référence inerte.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { parse } from "@babel/parser";

const THRESHOLD = 99;
const coverageArgs = process.argv.slice(2);
if (coverageArgs.length === 0) {
  console.error("usage: npm run coverage:diff -- <coverage-final.json...>");
  process.exit(2);
}

const root = process.cwd();
const coverages = coverageArgs.map((path) => JSON.parse(readFileSync(resolve(path), "utf8")));
const diff = execFileSync("git", ["diff", "--cached", "--unified=0", "--diff-filter=AM", "--", "src"], {
  cwd: root,
  encoding: "utf8",
});

const changed = new Map();
let file = null;
for (const line of diff.split("\n")) {
  if (line.startsWith("+++ b/")) {
    file = line.slice(6);
    if (!changed.has(file)) changed.set(file, new Set());
    continue;
  }
  const match = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
  if (!match || !file) continue;
  const start = Number(match[1]);
  const count = match[2] === undefined ? 1 : Number(match[2]);
  for (let n = start; n < start + count; n += 1) changed.get(file).add(n);
}

// La couverture différentielle porte sur le code livré, jamais sur les tests
// qui s'exécutent eux-mêmes et gonfleraient artificiellement le pourcentage.
for (const rel of [...changed.keys()]) {
  if (/\.test\.[cm]?[jt]sx?$/.test(rel) || rel.includes("/test_helpers/")) changed.delete(rel);
}

const runtimeSourceCache = new Map();

function topLevelNodeEmits(node) {
  if (node.type === "TSInterfaceDeclaration" || node.type === "TSTypeAliasDeclaration") return false;
  if (node.type === "TSDeclareFunction") return false;
  if (node.type === "TSModuleDeclaration") return node.declare !== true;
  if (node.type === "TSEnumDeclaration") return node.declare !== true;
  if (node.type === "ImportDeclaration") {
    if (node.importKind === "type") return false;
    if (node.specifiers.length === 0) return true;
    return node.specifiers.some((specifier) => specifier.importKind !== "type");
  }
  if (node.type === "ExportNamedDeclaration") {
    if (node.exportKind === "type") return false;
    if (node.declaration) return topLevelNodeEmits(node.declaration);
    if (node.specifiers.length === 0) return false;
    return node.specifiers.some((specifier) => specifier.exportKind !== "type");
  }
  if (node.type === "ExportAllDeclaration") return node.exportKind !== "type";
  if (node.type === "ExportDefaultDeclaration") return topLevelNodeEmits(node.declaration);
  if (node.declare === true) return false;
  return node.type !== "EmptyStatement";
}

function isRuntimeSource(rel) {
  if (!/\.[cm]?[jt]sx?$/.test(rel) || /\.d\.[cm]?ts$/.test(rel)) return false;
  if (runtimeSourceCache.has(rel)) return runtimeSourceCache.get(rel);
  const source = readFileSync(resolve(root, rel), "utf8");
  const ast = parse(source, {
    sourceType: "unambiguous",
    plugins: ["typescript", "jsx", "decorators-legacy"],
  });
  const runtime = ast.program.directives.length > 0 || ast.program.body.some(topLevelNodeEmits);
  runtimeSourceCache.set(rel, runtime);
  return runtime;
}

const candidatesByFile = new Map();
for (const coverage of coverages) {
  for (const [absolute, item] of Object.entries(coverage)) {
    const rel = relative(root, absolute).replaceAll("\\", "/");
    if (!changed.has(rel)) continue;
    const candidates = candidatesByFile.get(rel) ?? [];
    candidates.push(item);
    candidatesByFile.set(rel, candidates);
  }
}

const hitsByFile = new Map();
for (const [rel, candidates] of candidatesByFile) {
  // Le front est instrumenté par Istanbul/Vite et le serveur par c8. Quand un
  // test Node importe fortuitement un module web, c8 produit une seconde carte
  // de lignes incompatible. Mélanger les deux invente des lignes exécutables.
  // La carte Istanbul, identifiable par son hash, est l'autorité si présente.
  const istanbul = candidates.filter((item) => typeof item.hash === "string");
  const selected = istanbul.length > 0 ? istanbul : candidates;
  if (istanbul.length > 1 && new Set(istanbul.map((item) => item.hash)).size !== 1) {
    throw new Error(`cartes Istanbul incompatibles pour ${rel}`);
  }
  // Le jeu de lignes exécutables reste défini par l'instrumentation front
  // Istanbul lorsqu'elle existe. En revanche, un test unitaire Node peut
  // légitimement couvrir l'une de ces mêmes lignes : ses hits c8 sont alors
  // fusionnés, sans ajouter les lignes supplémentaires de sa source-map.
  const authoritativeLines = new Set();
  for (const item of selected) {
    for (const span of Object.values(item.statementMap ?? {})) authoritativeLines.add(span.start.line);
  }
  const lineHits = hitsByFile.get(rel) ?? new Map();
  for (const item of candidates) {
    for (const [id, span] of Object.entries(item.statementMap ?? {})) {
      const line = span.start.line;
      if (!authoritativeLines.has(line)) continue;
      lineHits.set(line, Math.max(lineHits.get(line) ?? 0, Number(item.s?.[id] ?? 0)));
    }
  }
  hitsByFile.set(rel, lineHits);
}

const missingCoverageFiles = [...changed.keys()]
  .filter((rel) => isRuntimeSource(rel) && !hitsByFile.has(rel))
  .sort();
const runtimeChangedFiles = [...changed.keys()].filter(isRuntimeSource);

let total = 0;
let covered = 0;
const files = [];
for (const [rel, lineHits] of hitsByFile) {
  const executable = [...changed.get(rel)].filter((line) => lineHits.has(line)).sort((a, b) => a - b);
  if (executable.length === 0) continue;
  const missed = executable.filter((line) => (lineHits.get(line) ?? 0) === 0);
  const hit = executable.length - missed.length;
  total += executable.length;
  covered += hit;
  files.push({ file: rel, covered: hit, total: executable.length, pct: 100 * hit / executable.length, missed });
}

files.sort((a, b) => a.pct - b.pct || b.total - a.total || a.file.localeCompare(b.file));
const pct = total === 0 ? 100 : 100 * covered / total;
console.log(JSON.stringify({ threshold: THRESHOLD, covered, total, pct, missingCoverageFiles, files }, null, 2));
if (missingCoverageFiles.length > 0) {
  console.error(`DIFF_COVERAGE_FAIL ${missingCoverageFiles.length} fichier(s) produit modifié(s) sans carte`);
  process.exit(1);
}
if (runtimeChangedFiles.length > 0 && total === 0) {
  console.error("DIFF_COVERAGE_FAIL aucune ligne exécutable mesurée pour le code produit modifié");
  process.exit(1);
}
if (pct < THRESHOLD) {
  console.error(`DIFF_COVERAGE_FAIL ${pct.toFixed(2)}% < ${THRESHOLD}%`);
  process.exit(1);
}
console.log(`DIFF_COVERAGE_PASS ${pct.toFixed(2)}% >= ${THRESHOLD}%`);
*/
