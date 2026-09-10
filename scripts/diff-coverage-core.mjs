import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "@babel/parser";
import { createInstrumenter } from "istanbul-lib-instrument";

export const DEFAULT_DIFF_COVERAGE_THRESHOLD = 99;

export class DiffCoverageError extends Error {
  constructor(message, code) {
    super(message);
    if (code === undefined) code = "DIFF_COVERAGE_INVALID";
    this.name = "DiffCoverageError";
    this.code = code;
  }
}

export function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

export function canonicalSha256(value) {
  return sha256(JSON.stringify(canonical(value)));
}

function git(root, args) {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    // Repli explicite : `stderr` pour une commande qui a tourné, `message`
    // quand le binaire n'a pas pu être lancé, l'erreur brute en dernier.
    let detail = error?.stderr;
    if (detail === undefined || detail === null) detail = error?.message;
    if (detail === undefined || detail === null) detail = error;
    throw new DiffCoverageError(
      `git ${args.join(" ")} a échoué: ${String(detail).trim()}`,
      "GIT_STATE_INVALID",
    );
  }
}

function ensureCleanTarget(root, targetKind, targetOid) {
  const unstaged = git(root, ["diff", "--name-only"]).trim();
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard"]).trim();
  if (unstaged || untracked) {
    throw new DiffCoverageError(
      "le worktree doit être sans unstaged ni untracked pour une preuve de couverture",
      "WORKTREE_NOT_CLEAN",
    );
  }
  if (targetKind === "commit") {
    const head = git(root, ["rev-parse", "HEAD"]).trim();
    if (head !== targetOid) {
      throw new DiffCoverageError("HEAD doit pointer exactement vers --target", "TARGET_NOT_HEAD");
    }
    const staged = git(root, ["diff", "--cached", "--name-only"]).trim();
    if (staged) {
      throw new DiffCoverageError("l'index doit être vide pour une cible commit", "INDEX_NOT_CLEAN");
    }
  }
}

function diffArgs(targetKind, baseOid, targetOid, extra) {
  return targetKind === "index"
    ? ["diff", "--no-ext-diff", "--no-textconv", "--cached", ...extra, baseOid]
    : ["diff", "--no-ext-diff", "--no-textconv", ...extra, baseOid, targetOid];
}

export function parseNameStatusZ(raw) {
  const tokens = raw.split("\0");
  if (tokens.at(-1) === "") tokens.pop();
  const files = [];
  for (let i = 0; i < tokens.length;) {
    const status = tokens[i++];
    if (!status) throw new DiffCoverageError("status Git vide", "DIFF_PARSE_ERROR");
    const kind = status[0];
    if (kind === "R" || kind === "C") {
      const oldPath = tokens[i++];
      const path = tokens[i++];
      if (!oldPath || !path) throw new DiffCoverageError("rename/copy Git tronqué", "DIFF_PARSE_ERROR");
      files.push({ status, oldPath, path });
    } else {
      const path = tokens[i++];
      if (!path) throw new DiffCoverageError("chemin Git manquant", "DIFF_PARSE_ERROR");
      files.push({ status, oldPath: null, path });
    }
  }
  return files;
}

export function parseAddedLines(patch) {
  const lines = new Set();
  for (const text of patch.split("\n")) {
    const match = text.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (!match) continue;
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    for (let line = start; line < start + count; line += 1) lines.add(line);
  }
  return [...lines].sort((a, b) => a - b);
}

function isTestOnlyPath(path) {
  return path.startsWith("tests/") ||
    /(^|\/)test_helpers\//.test(path) ||
    /\.test\.[cm]?[jt]sx?$/.test(path) ||
    /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(path);
}

export function runtimeKindForPath(path, source) {
  if (source === undefined) source = "";
  if (isTestOnlyPath(path)) return null;
  if (/\.[cm]?[jt]sx?$/.test(path) && !/\.d\.[cm]?ts$/.test(path)) return "javascript";
  if (/\.py$/.test(path)) return "python";
  if (/\.(sh|bash)$/i.test(path)) return "shell";
  if (/\.(zsh|rb|go|rs|java|kt|swift)$/i.test(path)) return "unsupported";
  const firstLine = String(source).split(/\r?\n/, 1)[0];
  if (/^#!\s*\/(?:usr\/bin\/env(?:\s+-S)?\s+|(?:usr\/)?bin\/)(?:ba)?sh(?:\s|$)/.test(firstLine)) {
    return "shell";
  }
  if (/^#!\s*\/(?:usr\/bin\/env(?:\s+-S)?\s+|(?:usr\/)?bin\/)python(?:3(?:\.\d+)?)?(?:\s|$)/.test(firstLine)) {
    return "python";
  }
  if (/^#!\s*\/(?:usr\/bin\/env(?:\s+-S)?\s+|(?:usr\/)?bin\/)(?:node|deno|bun)(?:\s|$)/.test(firstLine)) {
    return "javascript";
  }
  if (/^#!/.test(firstLine)) return "unsupported";
  return null;
}

function sourceAtTarget(root, targetKind, targetOid, path) {
  const spec = targetKind === "index" ? `:${path}` : `${targetOid}:${path}`;
  return git(root, ["show", spec]);
}

export function prepareCoverageContext({ root, base, target }) {
  if (root === undefined) root = process.cwd();
  if (!base || !target) {
    throw new DiffCoverageError("--base et --target sont obligatoires", "MISSING_REVISION");
  }
  const repoRoot = git(root, ["rev-parse", "--show-toplevel"]).trim();
  const baseOid = git(repoRoot, ["rev-parse", `${base}^{commit}`]).trim();
  const targetKind = target === "INDEX" ? "index" : "commit";
  const targetOid = targetKind === "index"
    ? git(repoRoot, ["write-tree"]).trim()
    : git(repoRoot, ["rev-parse", `${target}^{commit}`]).trim();
  ensureCleanTarget(repoRoot, targetKind, targetOid);

  const binaryDiff = git(repoRoot, diffArgs(targetKind, baseOid, targetOid, [
    "--binary",
    "--full-index",
    "--find-renames",
    "--find-copies-harder",
  ]));
  if (binaryDiff.length === 0) {
    throw new DiffCoverageError("le diff de couverture est vide", "EMPTY_DIFF");
  }
  const statusRaw = git(repoRoot, diffArgs(targetKind, baseOid, targetOid, [
    "--name-status",
    "-z",
    "--find-renames",
    "--find-copies-harder",
    "--diff-filter=AMCRT",
  ]));
  const statusFiles = parseNameStatusZ(statusRaw);
  const files = [];
  const unsupportedRuntimeFiles = [];
  for (const item of statusFiles) {
    const source = sourceAtTarget(repoRoot, targetKind, targetOid, item.path);
    const kind = runtimeKindForPath(item.path, source);
    if (!kind) continue;
    if (kind === "unsupported") {
      unsupportedRuntimeFiles.push(item.path);
      continue;
    }
    const patch = git(repoRoot, [
      ...diffArgs(targetKind, baseOid, targetOid, ["--unified=0", "--no-color", "--find-renames"]),
      "--",
      item.path,
    ]);
    const changedLines = parseAddedLines(patch);
    if (changedLines.length === 0) continue;
    files.push({
      path: item.path,
      oldPath: item.oldPath,
      status: item.status,
      kind,
      changedLines,
      sourceSha256: sha256(source),
    });
  }
  if (unsupportedRuntimeFiles.length > 0) {
    throw new DiffCoverageError(
      `runtime(s) sans adaptateur: ${unsupportedRuntimeFiles.join(", ")}`,
      "UNSUPPORTED_RUNTIME",
    );
  }
  if (files.length === 0) {
    throw new DiffCoverageError("aucun fichier runtime mesurable dans le diff", "NO_RUNTIME_FILES");
  }
  return {
    version: 2,
    repoRoot,
    baseOid,
    targetKind,
    targetOid,
    diffSha256: sha256(binaryDiff),
    files,
  };
}

export function writeCoverageContext(path, context) {
  writeFileSync(path, `${JSON.stringify(context, null, 2)}\n`, { mode: 0o600 });
}

function validatePosition(position, label) {
  if (!position || !Number.isInteger(position.line) || position.line < 1 ||
      !Number.isInteger(position.column) || position.column < 0) {
    throw new DiffCoverageError(`${label}: position invalide`, "INVALID_COVERAGE_MAP");
  }
}

function validateSpan(span, label) {
  validatePosition(span?.start, `${label}.start`);
  validatePosition(span?.end, `${label}.end`);
  if (span.end.line < span.start.line ||
      (span.end.line === span.start.line && span.end.column < span.start.column)) {
    throw new DiffCoverageError(`${label}: intervalle inversé`, "INVALID_COVERAGE_MAP");
  }
}

function normalizeIstanbulSpan(span, label) {
  if (!span || typeof span !== "object") {
    throw new DiffCoverageError(`${label}: intervalle invalide`, "INVALID_COVERAGE_MAP");
  }
  const normalizePosition = (position) => ({
    line: position?.line,
    // c8/V8 produit légitimement -1 pour certaines bornes de branches.
    // Cette seule sentinelle est normalisée ; tout autre négatif reste refusé.
    column: position?.column === -1 ? 0 : position?.column,
  });
  const normalized = { start: normalizePosition(span.start), end: normalizePosition(span.end) };
  validateSpan(normalized, label);
  return normalized;
}

export function validateIstanbulItem(item, label) {
  if (label === undefined) label = "coverage";
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    throw new DiffCoverageError(`${label}: entrée invalide`, "INVALID_COVERAGE_MAP");
  }
  const statementMap = item.statementMap;
  const counters = item.s;
  if (!statementMap || typeof statementMap !== "object" || Array.isArray(statementMap) ||
      !counters || typeof counters !== "object" || Array.isArray(counters)) {
    throw new DiffCoverageError(`${label}: statementMap/s manquant`, "INVALID_COVERAGE_MAP");
  }
  const mapIds = Object.keys(statementMap).sort();
  const counterIds = Object.keys(counters).sort();
  if (JSON.stringify(mapIds) !== JSON.stringify(counterIds)) {
    throw new DiffCoverageError(`${label}: IDs statementMap/s incompatibles`, "INVALID_COVERAGE_MAP");
  }
  for (const id of mapIds) {
    validateSpan(statementMap[id], `${label}.statementMap.${id}`);
    const count = counters[id];
    if (!Number.isInteger(count) || count < 0) {
      throw new DiffCoverageError(`${label}.s.${id}: compteur invalide`, "INVALID_COVERAGE_COUNTER");
    }
  }
  const regions = mapIds.map((id) => ({
    kind: "statement",
    group: `statement:${id}`,
    span: normalizeIstanbulSpan(statementMap[id], `${label}.statementMap.${id}`),
    hits: counters[id],
  }));
  const branchMap = item.branchMap ?? {};
  const branchCounters = item.b ?? {};
  if (typeof branchMap !== "object" || Array.isArray(branchMap) ||
      typeof branchCounters !== "object" || Array.isArray(branchCounters)) {
    throw new DiffCoverageError(`${label}: branchMap/b invalide`, "INVALID_COVERAGE_MAP");
  }
  const branchIds = Object.keys(branchMap).sort();
  if (JSON.stringify(branchIds) !== JSON.stringify(Object.keys(branchCounters).sort())) {
    throw new DiffCoverageError(`${label}: IDs branchMap/b incompatibles`, "INVALID_COVERAGE_MAP");
  }
  for (const id of branchIds) {
    const locations = branchMap[id]?.locations;
    const hits = branchCounters[id];
    if (!Array.isArray(locations) || !Array.isArray(hits) || locations.length !== hits.length) {
      throw new DiffCoverageError(`${label}.branchMap.${id}: locations/compteurs invalides`, "INVALID_COVERAGE_MAP");
    }
    for (let index = 0; index < locations.length; index += 1) {
      const count = hits[index];
      if (!Number.isInteger(count) || count < 0) {
        throw new DiffCoverageError(`${label}.b.${id}.${index}: compteur invalide`, "INVALID_COVERAGE_COUNTER");
      }
      const span = locations[index];
      const hasConcretePosition = Number.isInteger(span?.start?.line) && Number.isInteger(span?.end?.line);
      if (!hasConcretePosition) continue;
      const normalized = normalizeIstanbulSpan(span, `${label}.branchMap.${id}.locations.${index}`);
      regions.push({ kind: "branch", group: `branch:${id}`, span: normalized, hits: count });
    }
  }
  const functionMap = item.fnMap ?? {};
  const functionCounters = item.f ?? {};
  if (typeof functionMap !== "object" || Array.isArray(functionMap) ||
      typeof functionCounters !== "object" || Array.isArray(functionCounters)) {
    throw new DiffCoverageError(`${label}: fnMap/f invalide`, "INVALID_COVERAGE_MAP");
  }
  const functionIds = Object.keys(functionMap).sort();
  if (JSON.stringify(functionIds) !== JSON.stringify(Object.keys(functionCounters).sort())) {
    throw new DiffCoverageError(`${label}: IDs fnMap/f incompatibles`, "INVALID_COVERAGE_MAP");
  }
  for (const id of functionIds) {
    const span = functionMap[id]?.loc;
    const normalized = normalizeIstanbulSpan(span, `${label}.fnMap.${id}.loc`);
    const count = functionCounters[id];
    if (!Number.isInteger(count) || count < 0) {
      throw new DiffCoverageError(`${label}.f.${id}: compteur invalide`, "INVALID_COVERAGE_COUNTER");
    }
    regions.push({ kind: "function", group: `function:${id}`, span: normalized, hits: count,
      functionName: typeof functionMap[id].name === "string" ? functionMap[id].name : "" });
  }
  return regions;
}

function normalizeReportPath(root, path) {
  const absolute = isAbsolute(path) ? resolve(path) : resolve(root, path);
  const rel = relative(root, absolute).replaceAll("\\", "/");
  if (!rel || rel === ".." || rel.startsWith("../")) return null;
  return rel;
}

export function sealIstanbulReportSources(root, path, context) {
  let report;
  try {
    report = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new DiffCoverageError(`rapport Istanbul illisible ${path}: ${error.message}`, "INVALID_REPORT");
  }
  if (!report || typeof report !== "object" || Array.isArray(report) || Object.keys(report).length === 0) {
    throw new DiffCoverageError(`rapport Istanbul vide/invalide: ${path}`, "EMPTY_REPORT");
  }
  const expected = new Map(
    context.files
      .filter((file) => file.kind === "javascript")
      .map((file) => [file.path, file.sourceSha256]),
  );
  for (const [filename, item] of Object.entries(report)) {
    const rel = normalizeReportPath(root, filename);
    if (!rel || !expected.has(rel)) continue;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new DiffCoverageError(`${path}:${rel}: item invalide`, "INVALID_REPORT");
    }
    const sourceSha256 = expected.get(rel);
    if (item._boby_source_sha256 !== undefined && item._boby_source_sha256 !== sourceSha256) {
      throw new DiffCoverageError(`${path}:${rel}: source de rapport périmée`, "STALE_REPORT");
    }
    item._boby_source_sha256 = sourceSha256;
  }
  const temporary = `${path}.seal-${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(report)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

export function loadIstanbulReports(root, paths, reportKinds, expectedSources) {
  if (reportKinds === undefined) reportKinds = new Map();
  if (expectedSources === undefined) expectedSources = null;
  const byFile = new Map();
  for (const path of paths) {
    let report;
    try {
      report = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      throw new DiffCoverageError(`rapport Istanbul illisible ${path}: ${error.message}`, "INVALID_REPORT");
    }
    if (!report || typeof report !== "object" || Array.isArray(report) || Object.keys(report).length === 0) {
      throw new DiffCoverageError(`rapport Istanbul vide/invalide: ${path}`, "EMPTY_REPORT");
    }
    for (const [filename, item] of Object.entries(report)) {
      const rel = normalizeReportPath(root, filename);
      if (!rel) continue;
      if (expectedSources?.has(rel) && item?._boby_source_sha256 !== expectedSources.get(rel)) {
        throw new DiffCoverageError(`${path}:${rel}: source de rapport périmée ou non scellée`, "STALE_REPORT");
      }
      const regions = validateIstanbulItem(item, `${path}:${rel}`);
      const list = byFile.get(rel) ?? [];
      list.push({ kind: reportKinds.get(resolve(path)) ?? "istanbul", regions });
      byFile.set(rel, list);
    }
  }
  return byFile;
}

function javascriptParserPlugins(filename) {
  const plugins = ["decorators-legacy"];
  if (/\.[cm]?tsx?$/.test(filename)) plugins.push("typescript");
  // JSX est courant aussi dans .js/.mjs/.cjs. En revanche il reste interdit
  // pour .ts/.mts/.cts, où `<Type>value` est une assertion TypeScript valide.
  if (/\.(?:js|jsx|mjs|cjs|tsx)$/.test(filename)) plugins.push("jsx");
  return plugins;
}

export function createCanonicalJavaScriptInstrumenter(filename, options) {
  if (options === undefined) options = {};
  return createInstrumenter({
    esModules: true,
    compact: false,
    parserPlugins: javascriptParserPlugins(filename),
    ...options,
  });
}

export function canonicalJavaScriptRegions(source, filename) {
  const instrumenter = createCanonicalJavaScriptInstrumenter(filename);
  try {
    instrumenter.instrumentSync(source, filename);
  } catch (error) {
    throw new DiffCoverageError(`instrumentation impossible ${filename}: ${error.message}`, "INSTRUMENTATION_ERROR");
  }
  const regions = validateIstanbulItem(instrumenter.lastFileCoverage(), `canonical:${filename}`)
    .map(({ kind, group, span }) => ({ kind, group, span }));
  Object.defineProperty(regions, "runtimeModel", {
    value: runtimeSourceModel(source, filename, regions),
    enumerable: false,
  });
  return regions;
}

const PURE_DELIMITER_TOKENS = new Set([
  "{", "}", "(", ")", "[", "]", ",", ";", ":", "jsxTagEnd",
]);
const RUNTIME_TS_NODES = new Set([
  "TSEnumDeclaration",
  "TSEnumMember",
  "TSModuleDeclaration",
  "TSModuleBlock",
  "TSImportEqualsDeclaration",
  "TSQualifiedName",
  "TSExternalModuleReference",
  "TSExportAssignment",
  "TSParameterProperty",
]);
const TS_EXPRESSION_WRAPPERS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
  "TSNonNullExpression",
  "TSInstantiationExpression",
]);

const FUNCTION_LIKE_TYPE = /^(?:Function|ArrowFunction|ObjectMethod|Class(?:Private)?Method)/;

function isFunctionLikeNode(node) {
  const type = node?.type;
  return typeof type === "string" && FUNCTION_LIKE_TYPE.test(type);
}

function nodeRange(node) {
  return Number.isInteger(node?.start) && Number.isInteger(node?.end)
    ? { start: node.start, end: node.end }
    : null;
}

function collectTypeOnlyRanges(ast) {
  const ranges = [];
  const add = (node) => {
    const range = nodeRange(node);
    if (range) ranges.push(range);
  };
  const maskBinding = (node) => {
    if (!node || typeof node !== "object" || typeof node.type !== "string") return;
    if (node.type === "AssignmentPattern") {
      maskBinding(node.left);
      return; // le RHS est une expression runtime, jamais un binding
    }
    if (node.type === "RestElement") {
      maskBinding(node.argument);
      add(node.typeAnnotation);
      return;
    }
    if (node.type === "ObjectPattern") {
      for (const property of node.properties) {
        if (property?.type === "RestElement") maskBinding(property);
        else if (property?.type === "ObjectProperty") {
          // Une clé, y compris statique, participe réellement à la
          // destructuration. Seul le binding de destination est masqué.
          if (!property.shorthand) maskBinding(property.value);
        }
      }
      add(node.typeAnnotation);
      return;
    }
    if (node.type === "ArrayPattern") {
      for (const element of node.elements) maskBinding(element);
      add(node.typeAnnotation);
      return;
    }
    if (node.type === "TSParameterProperty") {
      const inner = node.parameter;
      const wrapper = nodeRange(node);
      const innerRange = nodeRange(inner);
      if (wrapper && innerRange && wrapper.start < innerRange.start) {
        ranges.push({ start: wrapper.start, end: innerRange.start });
      }
      maskBinding(inner);
      return;
    }
    // Identifier — et, par sûreté, tout binding non structuré : le binding
    // lui-même est une opération runtime (destructuration, rest, propriété de
    // constructeur). Seule son annotation de type est effacée du dénominateur.
    add(node.typeAnnotation);
  };
  const visit = (node) => {
    if (!node || typeof node !== "object" || typeof node.type !== "string") return;
    if (node.type === "JSXClosingElement") {
      add(node);
      return;
    }
    if (node.type === "JSXClosingFragment") {
      add(node);
      return;
    }
    if (isFunctionLikeNode(node)) {
      for (const param of node.params) maskBinding(param);
    }
    if (node.type === "ImportDeclaration" && node.importKind === "type") {
      add(node);
      return;
    }
    if ((node.type === "ImportSpecifier" || node.type === "ExportSpecifier") &&
        (node.importKind === "type" || node.exportKind === "type")) {
      add(node);
      return;
    }
    if (node.type === "Identifier" && node.name === "this" && node.typeAnnotation) {
      add(node);
      return;
    }
    if (node.type === "JSXExpressionContainer" && node.expression?.type === "JSXEmptyExpression") {
      add(node);
      return;
    }
    if ((node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") &&
        node.exportKind === "type") {
      add(node);
      return;
    }
    if (node.type === "TSImportEqualsDeclaration" && node.importKind === "type") {
      add(node);
      return;
    }
    if (node.declare === true ||
        (node.abstract === true && /(?:Method|Property)$/.test(node.type))) {
      add(node);
      return;
    }
    if (TS_EXPRESSION_WRAPPERS.has(node.type)) {
      const expression = node.expression;
      const wrapper = nodeRange(node);
      const inner = nodeRange(expression);
      if (wrapper && inner) {
        if (wrapper.start < inner.start) ranges.push({ start: wrapper.start, end: inner.start });
        if (inner.end < wrapper.end) ranges.push({ start: inner.end, end: wrapper.end });
      }
      visit(expression);
      return;
    }
    if (node.type.startsWith("TS") && !RUNTIME_TS_NODES.has(node.type)) {
      add(node);
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "start", "end", "extra", "leadingComments", "innerComments", "trailingComments", "tokens", "comments"].includes(key)) continue;
      if (["typeAnnotation", "typeParameters", "typeArguments", "returnType", "implements", "superTypeParameters"].includes(key)) {
        if (Array.isArray(value)) value.forEach(add);
        else add(value);
        continue;
      }
      if (Array.isArray(value)) value.forEach(visit);
      else visit(value);
    }
  };
  visit(ast.program);
  return ranges;
}

function tokenIsMasked(token, ranges) {
  if (!Number.isInteger(token?.start) || !Number.isInteger(token?.end)) return true;
  return ranges.some((range) => token.start < range.end && token.end > range.start);
}

function collectRuntimeDelimiterOffsets(ast, tokens) {
  const offsets = new Set();
  const forceBetween = (left, right, label) => {
    const leftEnd = left?.end;
    const rightStart = right?.start;
    if (!Number.isInteger(leftEnd) || !Number.isInteger(rightStart)) return;
    for (const token of tokens) {
      if (token.start >= leftEnd && token.end <= rightStart &&
          (token.type?.label === label || token.value === label)) {
        offsets.add(token.start);
      }
    }
  };
  const visit = (node) => {
    if (!node || typeof node !== "object" || typeof node.type !== "string") return;
    if (node.type === "SequenceExpression") {
      for (let index = 1; index < node.expressions.length; index += 1) {
        forceBetween(node.expressions[index - 1], node.expressions[index], ",");
      }
    } else if (node.type === "ConditionalExpression") {
      forceBetween(node.test, node.consequent, "?");
      forceBetween(node.consequent, node.alternate, ":");
    } else if (node.type === "BinaryExpression" || node.type === "LogicalExpression" ||
               node.type === "AssignmentExpression") {
      forceBetween(node.left, node.right, node.operator);
    } else if (node.type === "AssignmentPattern") {
      forceBetween(node.left, node.right, "=");
    } else if (node.type === "VariableDeclarator" && node.init) {
      forceBetween(node.id, node.init, "=");
    } else if (node.type === "ArrowFunctionExpression") {
      const left = node.params?.at(-1) ?? node;
      forceBetween(left, node.body, "=>");
    } else if (node.type === "CallExpression" || node.type === "OptionalCallExpression" ||
               node.type === "NewExpression") {
      const boundary = node.arguments?.[0]?.start ?? node.end;
      forceBetween(node.callee, { start: boundary }, "(");
    } else if ((node.type === "MemberExpression" || node.type === "OptionalMemberExpression") &&
               node.computed) {
      forceBetween(node.object, node.property, "[");
    } else if (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") {
      forceBetween(node.object, node.property, node.optional ? "?." : ".");
    }
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "start", "end", "extra", "leadingComments", "innerComments", "trailingComments", "tokens", "comments"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(visit);
      else visit(value);
    }
  };
  visit(ast.program);
  return offsets;
}

function collectStructuralDelimiterOffsets(ast, tokens) {
  const offsets = new Set();
  const tokensInside = (node) => {
    const range = nodeRange(node);
    if (!range) return [];
    return tokens.filter((token) => token.start >= range.start && token.end <= range.end);
  };
  const visit = (node) => {
    if (!node || typeof node !== "object" || typeof node.type !== "string") return;
    if (node.type === "JSXOpeningElement" && node.selfClosing) {
      const inside = tokensInside(node);
      for (let index = 0; index < inside.length - 1; index += 1) {
        if (inside[index]?.type?.label === "/" && inside[index + 1]?.type?.label === "jsxTagEnd") {
          offsets.add(inside[index].start);
        }
      }
    }
    if (node.type === "TemplateLiteral") {
      const backticks = tokensInside(node).filter((token) => token.type?.label === "`");
      if (backticks.length > 1) offsets.add(backticks.at(-1).start);
    }
    if ((node.type === "ClassDeclaration" || node.type === "ClassExpression") &&
        Array.isArray(node.implements) && node.implements.length > 0) {
      const first = node.implements[0];
      const lower = node.superClass?.end ?? node.id?.end ?? node.start;
      for (const token of tokens) {
        if (token.start >= lower && token.end <= first.start &&
            (token.value === "implements" || token.type?.label === "implements")) {
          offsets.add(token.start);
        }
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "start", "end", "extra", "leadingComments", "innerComments", "trailingComments", "tokens", "comments"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(visit);
      else visit(value);
    }
  };
  visit(ast.program);
  return offsets;
}

function tokenSegmentForLine(token, line, sourceLines) {
  const text = sourceLines[line - 1] ?? "";
  const start = line === token.loc.start.line ? token.loc.start.column : 0;
  const end = line === token.loc.end.line ? token.loc.end.column : text.length;
  return text.slice(start, end);
}

function coverageSpan(nodeOrToken) {
  const loc = nodeOrToken?.loc;
  if (!loc?.start || !loc?.end) return null;
  return {
    start: { line: loc.start.line, column: loc.start.column },
    end: { line: loc.end.line, column: loc.end.column },
  };
}

function tokenBetween(tokens, leftEnd, rightStart, labels) {
  return tokens.find((token) => token.start >= leftEnd && token.end <= rightStart &&
    (labels.includes(token.type?.label) || labels.includes(token.value)));
}

function collectStaticImportOnlyLines(ast) {
  const imports = new Set();
  const other = new Set();
  for (const node of [...ast.program.directives, ...ast.program.body]) {
    const runtimeImport = node.type === "ImportDeclaration" && node.importKind !== "type" &&
      (node.specifiers.length === 0 || node.specifiers.some((item) => item.importKind !== "type"));
    const target = runtimeImport ? imports : other;
    for (let line = node.loc.start.line; line <= node.loc.end.line; line += 1) target.add(line);
  }
  for (const line of other) imports.delete(line);
  return imports;
}

function collectExtraRuntimeRanges(ast) {
  const ranges = [];
  const add = (node) => {
    const range = nodeRange(node);
    if (range) ranges.push(range);
  };
  const visit = (node) => {
    if (!node || typeof node !== "object" || typeof node.type !== "string") return;
    if (node.type === "ImportDeclaration") {
      const runtimeSpecifiers = node.specifiers.filter((item) => item.importKind !== "type");
      if (node.specifiers.length === 0 || runtimeSpecifiers.length > 0) add(node);
      return;
    }
    if (node.type === "Directive") add(node);
    // `ExportAllDeclaration` n'a PAS de `specifiers` : `export * from "x"` est
    // runtime dès qu'il n'est pas type-only.
    if (node.type === "ExportAllDeclaration") {
      if (node.exportKind !== "type" && node.source) add(node);
    }
    if (node.type === "ExportNamedDeclaration") {
      if (node.exportKind !== "type" && node.source &&
          (node.specifiers.length === 0 ||
           node.specifiers.some((item) => item.exportKind !== "type"))) add(node);
      if (node.type === "ExportNamedDeclaration" && node.exportKind !== "type" && !node.source) {
        const hasRuntimeSpecifier = node.specifiers
          .some((specifier) => specifier.exportKind !== "type");
        const declaration = node.declaration;
        const declarationIsTypeOnly = !declaration || declaration.declare === true ||
          /^(?:TSInterfaceDeclaration|TSTypeAliasDeclaration|TSDeclareFunction)$/.test(declaration.type);
        if (hasRuntimeSpecifier || !declarationIsTypeOnly) add(node);
      }
    }
    if (node.type === "ExportDefaultDeclaration") {
      const declaration = node.declaration;
      const declarationIsTypeOnly = !declaration || declaration.declare === true ||
        /^(?:TSInterfaceDeclaration|TSTypeAliasDeclaration|TSDeclareFunction)$/.test(declaration.type);
      if (!declarationIsTypeOnly) add(node);
    }
    if (node.type === "Decorator") add(node.expression);
    if (node.type === "JSXOpeningElement") add(node);
    if (node.type === "JSXText") {
      if (typeof node.value === "string" && node.value.trim() !== "") add(node);
    }
    if (node.type === "JSXExpressionContainer" && node.expression?.type !== "JSXEmptyExpression") {
      add(node.expression);
    }
    if (node.type === "JSXSpreadAttribute" || node.type === "JSXSpreadChild") add(node.argument);
    if (node.type === "TemplateLiteral") add(node);
    if (TS_EXPRESSION_WRAPPERS.has(node.type)) add(node.expression);
    if (node.type === "ClassDeclaration" || node.type === "ClassExpression") {
      if (node.type === "ClassDeclaration") add(node);
      else add(node.id);
      add(node.superClass);
      for (const decorator of node.decorators ?? []) add(decorator.expression);
    }
    if (/^(?:Class|Object)(?:Property|Method|PrivateProperty|PrivateMethod|AccessorProperty)$/.test(node.type)) {
      add(node.key);
      add(node.value);
      for (const decorator of node.decorators ?? []) add(decorator.expression);
    }
    if (node.type === "AssignmentPattern") add(node.right);
    if (isFunctionLikeNode(node)) {
      if (node.type === "FunctionDeclaration") add(node);
      else add(node.id);
      for (const param of node.params) add(param);
    }
    if (RUNTIME_TS_NODES.has(node.type)) add(node);
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "start", "end", "extra", "leadingComments", "innerComments", "trailingComments", "tokens", "comments"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(visit);
      else visit(value);
    }
  };
  visit(ast.program);
  return ranges;
}

function tokenOverlapsCoverage(token, seedRegions, extraRanges) {
  if (extraRanges.some((range) => token.start < range.end && token.end > range.start)) return true;
  const span = coverageSpan(token);
  if (!span) return false;
  return seedRegions.some((region) => region.kind !== "function" && !(
    span.end.line < region.span.start.line || span.start.line > region.span.end.line ||
    (span.end.line === region.span.start.line && span.end.column <= region.span.start.column) ||
    (span.start.line === region.span.end.line && span.start.column >= region.span.end.column)
  ));
}

function collectFunctionLineSpans(ast, runtimeLines) {
  const byLine = new Map();
  const visit = (node) => {
    if (!node || typeof node !== "object" || typeof node.type !== "string") return;
    if (isFunctionLikeNode(node)) {
      const span = coverageSpan(node);
      const body = coverageSpan(node.body);
      if (span && body) {
        const executableBodyNodes = node.body?.type === "BlockStatement"
          ? [...node.body.directives, ...node.body.body]
          : [node.body];
        for (const bodyNode of executableBodyNodes) {
          const bodyNodeSpan = coverageSpan(bodyNode);
          if (!bodyNodeSpan) continue;
          for (let line = bodyNodeSpan.start.line; line <= bodyNodeSpan.end.line; line += 1) {
            if (!runtimeLines.has(line)) continue;
            const values = byLine.get(line) ?? [];
            values.push(span);
            byLine.set(line, values);
          }
        }
      }
      const parameterRuntimeNodes = [];
      const collectParameterRuntime = (param) => {
        if (!param || typeof param !== "object" || typeof param.type !== "string") return;
        if (param.type === "Identifier") {
          parameterRuntimeNodes.push(param);
        } else if (param.type === "TSParameterProperty") {
          collectParameterRuntime(param.parameter);
        } else if (param.type === "AssignmentPattern") {
          parameterRuntimeNodes.push(param.right);
          collectParameterRuntime(param.left);
        } else if (param.type === "ObjectPattern") {
          for (const property of param.properties) {
            if (property?.type === "RestElement") parameterRuntimeNodes.push(property);
            else if (property?.type === "ObjectProperty") {
              if (property.computed) parameterRuntimeNodes.push(property.key);
              else parameterRuntimeNodes.push(property.key);
              collectParameterRuntime(property.value);
            }
          }
        } else if (param.type === "ArrayPattern") {
          parameterRuntimeNodes.push(param);
          for (const element of param.elements) collectParameterRuntime(element);
        } else if (param.type === "RestElement") {
          parameterRuntimeNodes.push(param);
          collectParameterRuntime(param.argument);
        }
      };
      for (const param of node.params) collectParameterRuntime(param);
      for (const runtimeNode of parameterRuntimeNodes) {
        const runtimeSpan = coverageSpan(runtimeNode);
        if (!runtimeSpan) continue;
        for (let line = runtimeSpan.start.line; line <= runtimeSpan.end.line; line += 1) {
          if (!runtimeLines.has(line)) continue;
          const values = byLine.get(line) ?? [];
          values.push(span);
          byLine.set(line, values);
        }
      }
    }
    if (/^(?:Class)(?:Property|PrivateProperty|AccessorProperty)$/.test(node.type) &&
        node.static !== true) {
      // Même sans initialiseur explicite, un champ d'instance crée une
      // propriété/slot lors de `new`. V8 expose un compteur de fonction
      // synthétique pour cette étape; le statement de classe seul ne suffit
      // donc jamais à prouver l'exécution de la ligne.
      const initializerSpan = coverageSpan(node.value ?? node.key);
      if (initializerSpan) {
        for (let line = initializerSpan.start.line; line <= initializerSpan.end.line; line += 1) {
          if (!runtimeLines.has(line)) continue;
          const values = byLine.get(line) ?? [];
          values.push(initializerSpan);
          byLine.set(line, values);
        }
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "start", "end", "extra", "leadingComments", "innerComments", "trailingComments", "tokens", "comments"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(visit);
      else visit(value);
    }
  };
  visit(ast.program);
  return byLine;
}

function collectGeneratorBodyLines(ast, runtimeLines) {
  const lines = new Set();
  const visit = (node) => {
    if (!node || typeof node !== "object" || typeof node.type !== "string") return;
    if (isFunctionLikeNode(node) && node.generator === true) {
      // La grammaire impose un corps de bloc à un générateur : pas d'arrow, pas
      // de corps expression. Le repli d'un corps non-bloc serait inatteignable.
      const executableBodyNodes = [...node.body.directives, ...node.body.body];
      for (const bodyNode of executableBodyNodes) {
        const body = coverageSpan(bodyNode);
        if (!body) continue;
        for (let line = body.start.line; line <= body.end.line; line += 1) {
          if (runtimeLines.has(line)) lines.add(line);
        }
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "start", "end", "extra", "leadingComments", "innerComments", "trailingComments", "tokens", "comments"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(visit);
      else visit(value);
    }
  };
  visit(ast.program);
  return lines;
}

function collectShortCircuitRules(ast, tokens, runtimeLines) {
  const byLine = new Map();
  const addRule = (node, rhs, operatorToken, reason) => {
    const nodeSpan = coverageSpan(node);
    const rhsNodeSpan = coverageSpan(rhs);
    const operatorSpan = coverageSpan(operatorToken);
    if (!nodeSpan || !rhsNodeSpan) return;
    const rhsSpan = operatorSpan
      ? { start: operatorSpan.start, end: rhsNodeSpan.end }
      : rhsNodeSpan;
    // La règle décide uniquement les lignes du RHS. La ligne qui ne contient
    // que l'opérateur (`&&`, `?.`, `?`) a bien été exécutée même si le RHS a
    // été court-circuité ; l'inclure transformerait la line coverage en branch
    // coverage. `rhsSpan` conserve néanmoins l'opérateur pour faire correspondre
    // les sous-régions V8/c8 lors du calcul de preuve.
    for (let line = rhsNodeSpan.start.line; line <= rhsNodeSpan.end.line; line += 1) {
      if (!runtimeLines.has(line)) continue;
      const rules = byLine.get(line) ?? [];
      rules.push({ nodeSpan, rhsSpan, reason });
      byLine.set(line, rules);
    }
  };
  const visit = (node) => {
    if (!node || typeof node !== "object" || typeof node.type !== "string") return;
    if (node.type === "LogicalExpression") {
      addRule(
        node,
        node.right,
        tokenBetween(tokens, node.left.end, node.right.start, [node.operator]),
        `logical:${node.operator}`,
      );
    } else if (node.type === "AssignmentPattern") {
      addRule(node, node.right, tokenBetween(tokens, node.left.end, node.right.start, ["="]), "default-parameter");
    } else if (node.type === "AssignmentExpression" && ["&&=", "||=", "??="].includes(node.operator)) {
      addRule(
        node,
        node.right,
        tokenBetween(tokens, node.left.end, node.right.start, [node.operator]),
        `logical-assignment:${node.operator}`,
      );
    } else if (node.type === "ConditionalExpression") {
      addRule(
        node,
        node.consequent,
        tokenBetween(tokens, node.test.end, node.consequent.start, ["?"]),
        "conditional:consequent",
      );
      addRule(
        node,
        node.alternate,
        tokenBetween(tokens, node.consequent.end, node.alternate.start, [":"]),
        "conditional:alternate",
      );
    } else if ((node.type === "OptionalMemberExpression" ||
                (node.type === "MemberExpression" && node.optional === true))) {
      // Une chaîne optionnelle court-circuite tout ce qui suit le `?.`, pas
      // seulement la propriété immédiate. La règle s'étend donc jusqu'à la fin
      // du nœud de chaîne afin qu'un appel/accès aval ne soit jamais crédité
      // quand sa base est nulle.
      addRule(
        node,
        node,
        tokenBetween(tokens, node.object.end, node.property.start, ["?."]),
        "optional-member",
      );
    } else if ((node.type === "OptionalCallExpression" ||
                (node.type === "CallExpression" && node.optional === true))) {
      const boundary = node.arguments?.[0]?.start ?? node.end;
      // Tous les arguments sont conditionnels. Utiliser le premier argument
      // comme borne de fin laisserait les suivants passer en faux positif.
      addRule(
        node,
        node,
        tokenBetween(tokens, node.callee.end, boundary, ["?."]),
        "optional-call",
      );
    }
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "start", "end", "extra", "leadingComments", "innerComments", "trailingComments", "tokens", "comments"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(visit);
      else visit(value);
    }
  };
  visit(ast.program);
  return byLine;
}

function runtimeSourceModel(source, filename, seedRegions) {
  let ast;
  try {
    ast = parse(source, {
      sourceType: "unambiguous",
      plugins: javascriptParserPlugins(filename),
      tokens: true,
      errorRecovery: false,
      ranges: true,
    });
  } catch (error) {
    throw new DiffCoverageError(`analyse syntaxique impossible ${filename}: ${error.message}`, "INSTRUMENTATION_ERROR");
  }
  const forbiddenIgnore = ast.comments.find((comment) =>
    /\b(?:(?:istanbul|c8|v8)\s+ignore|node:coverage\s+(?:ignore|disable|enable))\b/i
      .test(comment.value));
  if (forbiddenIgnore) {
    throw new DiffCoverageError(
      `directive de suppression de couverture interdite dans ${filename}`,
      "COVERAGE_IGNORE_FORBIDDEN",
    );
  }
  const masks = collectTypeOnlyRanges(ast);
  const forcedDelimiters = collectRuntimeDelimiterOffsets(ast, ast.tokens);
  const structuralDelimiters = collectStructuralDelimiterOffsets(ast, ast.tokens);
  const extraRuntimeRanges = collectExtraRuntimeRanges(ast);
  const sourceLines = source.split(/\r?\n/);
  const lines = new Set();
  const continuationLines = new Set();
  for (const token of ast.tokens) {
    const label = token?.type?.label;
    if (!label || label === "eof" || /^Comment/.test(label)) continue;
    if (structuralDelimiters.has(token.start)) continue;
    if (PURE_DELIMITER_TOKENS.has(label) && !forcedDelimiters.has(token.start)) continue;
    if (tokenIsMasked(token, masks)) continue;
    if (!tokenOverlapsCoverage(token, seedRegions, extraRuntimeRanges)) continue;
    const startLine = token.loc?.start?.line;
    const endLine = token.loc?.end?.line;
    if (!Number.isInteger(startLine) || !Number.isInteger(endLine)) continue;
    for (let line = startLine; line <= endLine; line += 1) {
      // Un token multiligne (JSXText/template) ne doit créditer que le segment
      // qu'il occupe réellement sur la ligne, jamais les tags/délimiteurs voisins.
      const segment = tokenSegmentForLine(token, line, sourceLines);
      // Le contenu d'un template est une donnée : même une ligne composée
      // uniquement d'espaces change la valeur. JSXText d'indentation reste
      // structurel ; son contenu non blanc est runtime.
      if (label === "template" ? segment.length > 0 : segment.trim()) {
        lines.add(line);
        if (forcedDelimiters.has(token.start) || label === "template" || label === "jsxText") {
          continuationLines.add(line);
        }
      }
    }
  }
  // Les lignes intérieures totalement vides d'un template représentent quand
  // même un saut de ligne dans la valeur et doivent rester au dénominateur.
  const addEmptyTemplateLines = (node) => {
    if (!node || typeof node !== "object" || typeof node.type !== "string") return;
    if (node.type === "TemplateElement") {
      const span = coverageSpan(node);
      if (span && !tokenIsMasked(node, masks) &&
          tokenOverlapsCoverage(node, seedRegions, extraRuntimeRanges)) {
        for (let line = span.start.line + 1; line < span.end.line; line += 1) {
          lines.add(line);
          continuationLines.add(line);
        }
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "start", "end", "extra", "leadingComments", "innerComments", "trailingComments", "tokens", "comments"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(addEmptyTemplateLines);
      else addEmptyTemplateLines(value);
    }
  };
  addEmptyTemplateLines(ast.program);
  return {
    lines,
    continuationLines,
    staticImportOnlyLines: collectStaticImportOnlyLines(ast),
    functionSpans: collectFunctionLineSpans(ast, lines),
    generatorBodyLines: collectGeneratorBodyLines(ast, lines),
    shortCircuitRules: collectShortCircuitRules(ast, ast.tokens, lines),
  };
}

const PYTHON_EXECUTABLE_LINES_SCRIPT = String.raw`
import json, sys, types
root = compile(sys.stdin.read(), sys.argv[1], "exec")
lines = set()
def visit(code):
    for _start, _end, line in code.co_lines():
        if isinstance(line, int) and line > 0:
            lines.add(line)
    for value in code.co_consts:
        if isinstance(value, types.CodeType):
            visit(value)
visit(root)
print(json.dumps(sorted(lines)))
`;

function canonicalPythonLines(source, filename) {
  const result = spawnSync("python3", ["-c", PYTHON_EXECUTABLE_LINES_SCRIPT, filename], {
    input: source,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new DiffCoverageError(`bytecode Python impossible ${filename}: ${result.stderr}`, "INSTRUMENTATION_ERROR");
  }
  return JSON.parse(result.stdout);
}

export function linesForRegions(changedLines, regions, source, filename) {
  if (typeof source !== "string" || typeof filename !== "string" || !filename) {
    throw new DiffCoverageError("source et filename requis pour le dénominateur JS", "INSTRUMENTATION_ERROR");
  }
  const model = regions?.runtimeModel ?? runtimeSourceModel(source, filename, regions);
  // Le rapport ne définit JAMAIS le dénominateur. Certaines constructions
  // exécutables (import side-effect, `extends factory()`, clé calculée de classe,
  // décorateur) ne reçoivent aucune région Istanbul canonical. Les exclure ici
  // serait un faux PASS. Les tokens/AST source font autorité ; un adaptateur qui
  // ne sait pas prouver leur hit rendra 0, donc fail-closed.
  void regions;
  return changedLines.filter((line) => model.lines.has(line));
}

function spanIsInside(candidate, expected) {
  const startsInside = candidate.start.line > expected.start.line ||
    (candidate.start.line === expected.start.line && candidate.start.column >= expected.start.column);
  const endsInside = candidate.end.line < expected.end.line ||
    (candidate.end.line === expected.end.line && candidate.end.column <= expected.end.column);
  return startsInside && endsInside;
}

function spanContainsPoint(span, point) {
  if (point.line < span.start.line) return false;
  if (point.line > span.end.line) return false;
  if (point.line === span.start.line) { if (point.column < span.start.column) return false; }
  if (point.line === span.end.line) { if (point.column > span.end.column) return false; }
  return true;
}

function sameSpan(left, right) {
  return left.start.line === right.start.line &&
    left.start.column === right.start.column &&
    left.end.line === right.end.line &&
    left.end.column === right.end.column;
}

function mostSpecificRegions(regions) {
  return regions.filter((region, index) => !regions.some((other, otherIndex) =>
    index !== otherIndex && !sameSpan(other.span, region.span) &&
    spanIsInside(other.span, region.span)));
}

function strictIstanbulLineHit(line, canonicalRegions, candidateRegions) {
  const canonical = canonicalRegions.filter(({ span }) => line >= span.start.line && line <= span.end.line);
  if (canonical.length === 0) return 0;
  const obligations = new Map();
  for (let index = 0; index < canonical.length; index += 1) {
    const region = canonical[index];
    const key = region.group ?? `${region.kind}:${index}`;
    const list = obligations.get(key) ?? [];
    list.push(region);
    obligations.set(key, list);
  }
  const obligationHits = [];
  for (const expectedRegions of obligations.values()) {
    let expectedHit = 0;
    for (const expected of expectedRegions) {
      for (const item of candidateRegions) {
        if (item.kind !== expected.kind) continue;
        const coversLine = line >= item.span.start.line && line <= item.span.end.line;
        if (coversLine && sameSpan(item.span, expected.span)) {
          expectedHit = Math.max(expectedHit, item.hits);
        }
      }
    }
    obligationHits.push(expectedHit);
  }
  if (obligationHits.length === 0) return 0;
  return Math.min(...obligationHits);
}

function lineDiscriminatingBranchGroups(line, canonicalRegions) {
  const groups = new Map();
  for (const region of canonicalRegions) {
    if (region.kind !== "branch") continue;
    const list = groups.get(region.group) ?? [];
    list.push(region);
    groups.set(region.group, list);
  }
  return [...groups.values()].filter((regions) => {
    if (regions.length < 2) return false;
    const relevant = regions.filter(({ span }) => line >= span.start.line && line <= span.end.line);
    return relevant.length > 0 && relevant.length < regions.length;
  });
}

function mostSpecificRegionHit(line, regions) {
  const covering = regions.filter(({ span }) => line >= span.start.line && line <= span.end.line);
  if (covering.length === 0) return 0;
  const best = mostSpecificRegions(covering);
  const byGroup = new Map();
  for (const region of best) {
    byGroup.set(region.group, Math.max(byGroup.get(region.group) ?? 0, region.hits));
  }
  return Math.min(...byGroup.values());
}

function c8LineHit(line, canonicalRegions, candidateRegions) {
  const model = canonicalRegions?.runtimeModel;
  // Un loader peut servir le code instrumenté sous l'URL du fichier original.
  // La fonction cov_* remappée crédite alors des actions jamais exécutées.
  // Ce candidat entier ne peut attester que le chargement d'un import statique
  // seul sur sa ligne ; les actions exigent leur couverture source attribuée.
  const transformed = candidateRegions.some((region) =>
    region.kind === "function" && /^cov_[A-Za-z0-9_$]+$/.test(region.functionName));
  if (transformed && !model?.staticImportOnlyLines?.has(line)) return 0;
  // V8/c8 crédite l'appel d'un générateur dès la création de l'itérateur,
  // même si le corps n'est jamais entré (`.next()` absent). Ce rapport ne peut
  // donc pas prouver une ligne du corps d'un générateur. Un rapport Istanbul
  // instrumenté distinct peut, lui, satisfaire l'obligation via le max inter-
  // rapports effectué par `hitForJavaScriptLine`.
  if (model?.generatorBodyLines?.has(line)) return 0;
  let statements = candidateRegions.filter((region) =>
    region.kind === "statement" && region.span.start.line === line);
  if (statements.length === 0 && model?.continuationLines?.has(line)) {
    const covering = candidateRegions.filter((region) =>
      region.kind === "statement" && line >= region.span.start.line && line <= region.span.end.line);
    if (covering.length > 0) {
      statements = mostSpecificRegions(covering);
    }
  }
  if (statements.length === 0) return 0;
  const obligations = [Math.min(...statements.map((region) => region.hits))];
  for (const expected of model?.functionSpans?.get(line) ?? []) {
    const functions = candidateRegions.filter((region) =>
      region.kind === "function" && line >= region.span.start.line && line <= region.span.end.line &&
      (spanIsInside(region.span, expected) || spanIsInside(expected, region.span)));
    if (functions.length === 0) obligations.push(0);
    else {
      obligations.push(Math.min(...mostSpecificRegions(functions).map((region) => region.hits)));
    }
  }
  // V8 crédite parfois toute une expression multiligne même si son RHS n'a
  // pas tourné. On ajoute l'obligation de branche seulement si la ligne
  // distingue réellement une alternative canonical (ex: RHS de && sur la
  // ligne suivante), pas pour transformer la line coverage en branch coverage.
  if (lineDiscriminatingBranchGroups(line, canonicalRegions).length > 0) {
    obligations.push(mostSpecificRegionHit(
      line,
      candidateRegions.filter((region) => region.kind === "branch"),
    ));
  }
  return Math.min(...obligations);
}

function shortCircuitRuleHit(line, rule, candidateRegions, reportKind) {
  const covering = candidateRegions.filter((region) =>
    region.kind === "branch" &&
    line >= region.span.start.line && line <= region.span.end.line &&
    spanIsInside(region.span, rule.nodeSpan) &&
    spanIsInside(region.span, rule.rhsSpan) &&
    !sameSpan(region.span, rule.nodeSpan));
  if (covering.length > 0) {
    const best = mostSpecificRegions(covering);
    const byGroup = new Map();
    for (const region of best) {
      byGroup.set(region.group, Math.max(byGroup.get(region.group) ?? 0, region.hits));
    }
    return Math.min(...byGroup.values());
  }
  if (reportKind !== "c8") return 0;

  // V8/c8 représente souvent un court-circuit exécuté par l'ABSENCE d'une
  // sous-région, et n'ajoute une région précise à 0 que lorsque le RHS est
  // sauté. Une région positive large (fonction/nœud) n'est donc recevable que
  // si aucune sous-région négative du RHS n'existe. Les paramètres par défaut
  // et affectations logiques ne sont pas distinguables de façon fiable par V8
  // actuel : sans région précise ci-dessus, ils restent volontairement à 0.
  if (rule.reason === "default-parameter" || rule.reason.startsWith("logical-assignment:")) {
    return 0;
  }
  // Un zéro local précis domine toute région englobante. Le zéro contenu dans
  // le `rhsSpan` de la règle vaut quelle que soit la ligne où V8 le rapporte :
  // sur `cfg?.a\n.b\n.c` court-circuité, V8 pose sa seule région à zéro sur
  // `?.a` (ligne 2), et la borner à la ligne notée laissait les continuations
  // 3 et 4 sans garde. La portée reste le `rhsSpan` — l'élargir au noeud entier
  // ferait qu'une alternative de ternaire non prise vétote sa soeur prise.
  const negative = candidateRegions.some((region) =>
    region.kind === "branch" && region.hits === 0 &&
    !sameSpan(region.span, rule.nodeSpan) &&
    (spanIsInside(region.span, rule.rhsSpan) ||
     (line >= region.span.start.line && line <= region.span.end.line &&
      spanIsInside(region.span, rule.nodeSpan))));
  if (negative) return 0;
  // Preuve locale : une sous-région positive STRICTEMENT contenue dans le noeud
  // discrimine réellement (c'est la forme que V8 émet pour une alternative de
  // `||`/`&&`). La direction inverse — une région qui ENGLOBE le noeud — est
  // supprimée : franchie que le RHS ait tourné ou non, elle ne discriminait
  // rien, et c8 en pose une sur le fichier entier dès le chargement du module.
  const preciseEvidence = candidateRegions.some((region) =>
    region.kind === "branch" && region.hits > 0 &&
    line >= region.span.start.line && line <= region.span.end.line &&
    spanIsInside(region.span, rule.nodeSpan) && !sameSpan(region.span, rule.nodeSpan));
  if (preciseEvidence) return 1;
  // Faute de preuve locale, V8 n'a émis aucune région pour ce RHS. C'est sa
  // façon de représenter un RHS PRIS — mais un RHS jamais atteint n'en produit
  // pas davantage. Il reste donc à prouver que le contrôle a atteint
  // l'opérateur, et seule la région LA PLUS PRÉCISE le contenant en témoigne :
  // toute région plus large resterait positive même si l'opérateur n'avait
  // jamais été évalué.
  const reaching = candidateRegions.filter((region) =>
    region.kind === "branch" && spanContainsPoint(region.span, rule.rhsSpan.start));
  if (reaching.length === 0) return 0;
  const reachingHits = Math.min(...mostSpecificRegions(reaching).map((region) => region.hits));
  return Number(reachingHits > 0);
}

export function hitForJavaScriptLine(line, canonicalRegions, candidates) {
  let best = 0;
  for (const candidate of candidates ?? []) {
    const report = Array.isArray(candidate)
      ? { kind: "istanbul", regions: candidate }
      : candidate;
    let hit = report.kind === "c8"
      ? c8LineHit(line, canonicalRegions, report.regions)
      : strictIstanbulLineHit(line, canonicalRegions, report.regions);
    const rules = canonicalRegions?.runtimeModel?.shortCircuitRules?.get(line) ?? [];
    for (const rule of rules) {
      hit = Math.min(hit, shortCircuitRuleHit(line, rule, report.regions, report.kind));
    }
    best = Math.max(best, hit);
  }
  return best;
}

export function loadLineReport(path, label) {
  if (!path) return new Map();
  let report;
  try {
    report = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new DiffCoverageError(`rapport ${label} illisible: ${error.message}`, "INVALID_REPORT");
  }
  if (report?.version !== 1 || !report.files || typeof report.files !== "object") {
    throw new DiffCoverageError(`rapport ${label} invalide`, "INVALID_REPORT");
  }
  const files = new Map();
  for (const [filename, item] of Object.entries(report.files)) {
    if (typeof item?.source_sha256 !== "string" || !item.hits || typeof item.hits !== "object") {
      throw new DiffCoverageError(`rapport ${label} invalide: ${filename}`, "INVALID_REPORT");
    }
    const hits = new Map();
    for (const [lineText, count] of Object.entries(item.hits)) {
      const line = Number(lineText);
      if (!Number.isInteger(line) || line < 1 || !Number.isInteger(count) || count < 0) {
        throw new DiffCoverageError(
          `compteur ${label} invalide: ${filename}:${lineText}`,
          "INVALID_COVERAGE_COUNTER",
        );
      }
      hits.set(line, count);
    }
    files.set(filename.replaceAll("\\", "/"), { sourceSha256: item.source_sha256, hits });
  }
  return files;
}

export function loadPythonReport(path) {
  return loadLineReport(path, "Python");
}

const SHELL_COVERAGE_IGNORE = /(?:boby|shell|bash)[-_: ]*coverage[-_: ]*(?:ignore|disable|skip)/i;

function shellLineEndsWithContinuation(line) {
  const match = line.match(/(\\+)\s*$/);
  return Boolean(match && match[1].length % 2 === 1);
}

function shellContinuationGroups(lines) {
  const groups = [];
  for (let index = 0; index < lines.length; index += 1) {
    const start = index;
    let end = index;
    while (end < lines.length - 1 && shellLineEndsWithContinuation(lines[end])) end += 1;
    if (end > start) groups.push({ start, end });
    index = end;
  }
  return groups;
}

/** Détecte uniquement les opérateurs du shell extérieur ; le texte single-quote reste une donnée. */
export function shellContinuationHasControl(text) {
  let singleQuoted = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (!singleQuoted && char === "\\") {
      escaped = true;
      continue;
    }
    if (char === "'") {
      singleQuoted = !singleQuoted;
      continue;
    }
    if (!singleQuoted && (char === ";" || char === "|" ||
        (char === "&" && text[index + 1] === "&"))) return true;
  }
  return false;
}

export function shellHeredocModel(source, filename) {
  const physical = source.split(/\r?\n/);
  const sanitized = [...physical];
  const payloadLines = new Set();
  const pending = [];
  const introducer = /(^|[^<])<<(-?)(?!<)[ \t]*(?:'([A-Za-z_][A-Za-z0-9_]*)'|"([A-Za-z_][A-Za-z0-9_]*)"|\\([A-Za-z_][A-Za-z0-9_]*)|([A-Za-z_][A-Za-z0-9_]*))/g;

  for (let index = 0; index < physical.length; index += 1) {
    const line = physical[index];
    if (pending.length > 0) {
      const current = pending[0];
      const candidate = current.stripTabs ? line.replace(/^\t+/, "") : line;
      payloadLines.add(index + 1);
      sanitized[index] = "";
      if (candidate === current.delimiter) {
        pending.shift();
      } else if (!current.quoted && /`|\$\(/.test(line)) {
        throw new DiffCoverageError(
          `expansion exécutable interdite dans here-doc non quoté: ${filename}:${index + 1}`,
          "SHELL_TRACE_SUPPRESSION",
        );
      }
      continue;
    }

    introducer.lastIndex = 0;
    for (let match = introducer.exec(line); match; match = introducer.exec(line)) {
      pending.push({
        stripTabs: match[2] === "-",
        delimiter: match[3] ?? match[4] ?? match[5] ?? match[6],
        quoted: Boolean(match[3] ?? match[4] ?? match[5]),
      });
    }
  }
  return { physical, sanitized, payloadLines };
}

/**
 * Définit le dénominateur shell depuis la source, jamais depuis les traces.
 * Bash xtrace attribue parfois une commande continuée à une autre ligne de son
 * groupe physique ; chaque ligne du groupe reste donc une obligation séparée,
 * que le collecteur crédite seulement si ce même groupe est réellement tracé.
 */
export function canonicalShellLines(source, filename) {
  const syntax = spawnSync("/bin/bash", ["--noprofile", "--norc", "-n"], {
    input: source,
    encoding: "utf8",
  });
  if (syntax.status !== 0) {
    let detail = syntax.stderr;
    if (detail === undefined || detail === null) detail = "";
    throw new DiffCoverageError(
      `syntaxe Bash impossible ${filename}: ${String(detail).trim()}`,
      "INSTRUMENTATION_ERROR",
    );
  }
  const heredoc = shellHeredocModel(source, filename);
  const sourceWithoutHeredocs = heredoc.sanitized.join("\n");
  if (SHELL_COVERAGE_IGNORE.test(sourceWithoutHeredocs)) {
    throw new DiffCoverageError(
      `directive de suppression de couverture interdite: ${filename}`,
      "COVERAGE_IGNORE_FORBIDDEN",
    );
  }
  const codeLines = heredoc.sanitized.filter((line) => !line.trimStart().startsWith("#"));
  const code = codeLines.join("\n");
  if (/(^|[;&|(\n])\s*(?:eval|source|\.)\s+/.test(code) ||
      /(^|[;&|()\n])\s*(?:builtin\s+)?set\s+\+(?:x|o\s+xtrace)(?:\s|$)/.test(code) ||
      /(^|[;&|()\n])\s*trap\b[^\n]*\bDEBUG\b/.test(code) ||
      /\b(?:PS4|BASH_XTRACEFD)\b/.test(code) ||
      /BOBY_SHELL_TRACE/.test(code) ||
      /\$\{!/.test(code) ||
      /(?:^|[^0-9])(?:3>|>&3|<&3)/m.test(code) ||
      /`/.test(code)) {
    throw new DiffCoverageError(
      `syntaxe capable d'altérer/contourner xtrace interdite: ${filename}`,
      "SHELL_TRACE_SUPPRESSION",
    );
  }
  if (codeLines.some((line) => /(?:\||&&|\|\|)\s*$/.test(line) && !shellLineEndsWithContinuation(line))) {
    throw new DiffCoverageError(
      `commande shell multiligne sans continuation explicite: ${filename}`,
      "INSTRUMENTATION_ERROR",
    );
  }
  const physical = heredoc.physical;
  const nonPropagatingGroups = [];
  for (const group of shellContinuationGroups(heredoc.sanitized)) {
    const text = heredoc.sanitized.slice(group.start, group.end + 1).join("\n");
    const completeForHeader = /^\s*(?:for|select)\b[\s\S]*;\s*do\s*$/.test(text);
    if (shellContinuationHasControl(text) && !completeForHeader) {
      nonPropagatingGroups.push({ start: group.start + 1, end: group.end + 1 });
    }
  }
  const executable = new Set();
  let continuationStart = null;
  let caseDepth = 0;
  for (let index = 0; index < physical.length; index += 1) {
    const lineNumber = index + 1;
    const text = physical[index];
    if (heredoc.payloadLines.has(lineNumber)) continue;
    const trimmed = text.trim();
    const continuing = continuationStart !== null;
    if (continuing) executable.add(lineNumber);
    if (!continuing) {
      if (!trimmed || trimmed.startsWith("#")) continue;
      if (/^(?:function\s+)?[A-Za-z_][A-Za-z0-9_]*\s*\(\s*\)\s*\{\s*$/.test(trimmed)) continue;
      if (/^esac\s*;?\s*$/.test(trimmed)) {
        caseDepth = Math.max(0, caseDepth - 1);
        continue;
      }
      if (/^(?:then|do|else|fi|done|\{|\}|;;)\s*;?\s*$/.test(trimmed)) continue;
      if (caseDepth > 0 && /^(?:\([^)]*\)|[^;&]+)\)\s*$/.test(trimmed)) continue;
      if (/^(?:if|elif|while|until|for|select)\s*$/.test(trimmed)) continue;
      executable.add(lineNumber);
      if (/^case\b.*\bin\s*$/.test(trimmed)) caseDepth += 1;
    }
    if (shellLineEndsWithContinuation(text)) {
      if (continuationStart === null) continuationStart = lineNumber;
    } else {
      continuationStart = null;
    }
  }
  const lines = [...executable].sort((a, b) => a - b);
  Object.defineProperty(lines, "nonPropagatingGroups", {
    value: nonPropagatingGroups,
    enumerable: false,
  });
  return lines;
}

function validateProof({ proofPath, context, reportPaths, expectedKinds }) {
  let proof;
  try {
    proof = JSON.parse(readFileSync(proofPath, "utf8"));
  } catch (error) {
    throw new DiffCoverageError(`preuve de run illisible: ${error.message}`, "INVALID_PROOF");
  }
  if (proof?.version !== 2 || proof.context_sha256 !== canonicalSha256(context)) {
    throw new DiffCoverageError("preuve non liée au contexte courant", "STALE_PROOF");
  }
  const absolutePaths = reportPaths.map((path) => resolve(path)).sort();
  const proofPaths = Object.keys(proof.reports ?? {}).map((path) => resolve(path)).sort();
  if (JSON.stringify(absolutePaths) !== JSON.stringify(proofPaths)) {
    throw new DiffCoverageError("jeu de rapports différent de la preuve", "STALE_PROOF");
  }
  const reportKinds = new Map();
  for (const path of reportPaths) {
    const absolute = resolve(path);
    const expected = proof.reports?.[absolute];
    const actual = sha256(readFileSync(absolute));
    const allowedKinds = expectedKinds.get(absolute);
    if (!expected || !allowedKinds || expected.sha256 !== actual ||
        !allowedKinds.includes(expected.kind)) {
      throw new DiffCoverageError(`rapport non lié ou modifié: ${absolute}`, "STALE_REPORT");
    }
    reportKinds.set(absolute, expected.kind);
  }
  return reportKinds;
}

export function verifyDiffCoverage({
  root,
  base,
  target,
  contextPath,
  proofPath,
  istanbulPaths,
  pythonPath,
  shellPath,
  threshold,
}) {
  if (root === undefined) root = process.cwd();
  if (istanbulPaths === undefined) istanbulPaths = [];
  if (pythonPath === undefined) pythonPath = null;
  if (shellPath === undefined) shellPath = null;
  if (threshold === undefined) threshold = DEFAULT_DIFF_COVERAGE_THRESHOLD;
  if (!Number.isFinite(threshold) || threshold < DEFAULT_DIFF_COVERAGE_THRESHOLD || threshold > 100) {
    throw new DiffCoverageError("seuil invalide", "INVALID_THRESHOLD");
  }
  if (!contextPath || !proofPath || istanbulPaths.length === 0) {
    throw new DiffCoverageError("--context, --proof et au moins un --istanbul sont obligatoires", "MISSING_REPORT");
  }
  const context = prepareCoverageContext({ root, base, target });
  const stored = JSON.parse(readFileSync(contextPath, "utf8"));
  if (canonicalSha256(stored) !== canonicalSha256(context)) {
    throw new DiffCoverageError("le diff ou les sources ont changé depuis le début du run", "STALE_CONTEXT");
  }
  const reportPaths = [
    ...istanbulPaths,
    ...(pythonPath ? [pythonPath] : []),
    ...(shellPath ? [shellPath] : []),
  ];
  const expectedKinds = new Map([
    ...istanbulPaths.map((path) => [resolve(path), ["c8", "istanbul"]]),
    ...(pythonPath ? [[resolve(pythonPath), ["python"]]] : []),
    ...(shellPath ? [[resolve(shellPath), ["shell"]]] : []),
  ]);
  const reportKinds = validateProof({ proofPath, context, reportPaths, expectedKinds });
  const expectedJavaScriptSources = new Map(
    context.files
      .filter((file) => file.kind === "javascript")
      .map((file) => [file.path, file.sourceSha256]),
  );
  const jsReports = loadIstanbulReports(
    context.repoRoot,
    istanbulPaths,
    reportKinds,
    expectedJavaScriptSources,
  );
  const pythonReport = loadPythonReport(pythonPath);
  const shellReport = loadLineReport(shellPath, "Shell");

  let total = 0;
  let covered = 0;
  const files = [];
  const missingCoverageFiles = [];
  for (const file of context.files) {
    const source = sourceAtTarget(context.repoRoot, context.targetKind, context.targetOid, file.path);
    if (sha256(source) !== file.sourceSha256) {
      throw new DiffCoverageError(`source cible divergente: ${file.path}`, "STALE_CONTEXT");
    }
    let executable = [];
    let missed = [];
    if (file.kind === "javascript") {
      const regions = canonicalJavaScriptRegions(source, file.path);
      executable = linesForRegions(file.changedLines, regions, source, file.path);
      const candidates = jsReports.get(file.path) ?? [];
      if (executable.length > 0 && candidates.length === 0) missingCoverageFiles.push(file.path);
      missed = executable.filter((line) => hitForJavaScriptLine(line, regions, candidates) === 0);
    } else {
      const isPython = file.kind === "python";
      const executableLines = isPython
        ? canonicalPythonLines(source, file.path)
        : canonicalShellLines(source, file.path);
      executable = file.changedLines.filter((line) => executableLines.includes(line));
      const item = (isPython ? pythonReport : shellReport).get(file.path);
      if (executable.length > 0 && !item) missingCoverageFiles.push(file.path);
      if (item && item.sourceSha256 !== file.sourceSha256) {
        throw new DiffCoverageError(
          `rapport ${isPython ? "Python" : "Shell"} périmé: ${file.path}`,
          "STALE_REPORT",
        );
      }
      missed = executable.filter((line) => !item || (item.hits.get(line) ?? 0) === 0);
    }
    if (executable.length === 0) continue;
    const hit = executable.length - missed.length;
    total += executable.length;
    covered += hit;
    files.push({
      file: file.path,
      covered: hit,
      total: executable.length,
      pct: 100 * hit / executable.length,
      missed,
    });
  }
  if (total === 0) {
    throw new DiffCoverageError("aucune ligne exécutable mesurée", "EMPTY_DENOMINATOR");
  }
  const pct = 100 * covered / total;
  const result = {
    threshold,
    covered,
    total,
    pct,
    context_sha256: canonicalSha256(context),
    diff_sha256: context.diffSha256,
    missingCoverageFiles: [...new Set(missingCoverageFiles)].sort(),
    files: files.sort((a, b) => a.pct - b.pct || b.total - a.total || a.file.localeCompare(b.file)),
  };
  if (result.missingCoverageFiles.length > 0) {
    throw Object.assign(
      new DiffCoverageError(
        `${result.missingCoverageFiles.length} fichier(s) runtime sans couverture`,
        "MISSING_COVERAGE_FILE",
      ),
      { result },
    );
  }
  if (pct + Number.EPSILON < threshold) {
    throw Object.assign(
      new DiffCoverageError(`${pct.toFixed(4)}% < ${threshold}%`, "THRESHOLD_NOT_MET"),
      { result },
    );
  }
  return result;
}

export function parseCliArgs(argv) {
  const parsed = { istanbulPaths: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    if (["--base", "--target", "--context", "--proof", "--istanbul", "--python", "--shell", "--threshold"].includes(arg)) {
      if (!value || value.startsWith("--")) throw new DiffCoverageError(`valeur manquante pour ${arg}`, "USAGE");
      i += 1;
      if (arg === "--istanbul") parsed.istanbulPaths.push(value);
      else if (arg === "--threshold") parsed.threshold = Number(value);
      else parsed[`${arg.slice(2)}Path`] = value;
      continue;
    }
    throw new DiffCoverageError(`argument inconnu: ${arg}`, "USAGE");
  }
  parsed.base = parsed.basePath;
  parsed.target = parsed.targetPath;
  delete parsed.basePath;
  delete parsed.targetPath;
  if (!parsed.base || !parsed.target || !parsed.contextPath || !parsed.proofPath ||
      parsed.istanbulPaths.length === 0) {
    throw new DiffCoverageError(
      "usage: coverage:diff -- --base <commit> --target INDEX|<commit> --context <json> --proof <json> --istanbul <json> [--python <json>] [--shell <json>]",
      "USAGE",
    );
  }
  return parsed;
}

export function runCli(argv) {
  if (argv === undefined) argv = process.argv.slice(2);
  try {
    const result = verifyDiffCoverage(parseCliArgs(argv));
    console.log(JSON.stringify(result, null, 2));
    console.log(`DIFF_COVERAGE_PASS ${result.pct.toFixed(2)}% >= ${result.threshold}%`);
    return 0;
  } catch (error) {
    if (error?.result) console.log(JSON.stringify(error.result, null, 2));
    let code = error?.code;
    if (code === undefined || code === null) code = "ERROR";
    let message = error?.message;
    if (message === undefined || message === null) message = error;
    console.error(`DIFF_COVERAGE_FAIL [${code}] ${message}`);
    if (error?.code === "USAGE") return 2;
    return 1;
  }
}

export function isMainModule(metaUrl, argv1) {
  if (argv1 === undefined) argv1 = process.argv[1];
  return typeof argv1 === "string" && metaUrl === pathToFileURL(resolve(argv1)).href;
}
