// Invariants @babel/parser sur lesquels repose le dénominateur canonique.
//
// `scripts/diff-coverage-core.mjs` lit directement `program`, `tokens`,
// `comments`, `params`, `properties`, `elements`, `specifiers`, `directives` et
// `body` sans repli : ces champs sont toujours présents. Ce test le VÉRIFIE sur
// tout le corpus réellement mesuré par la gate, plus des sources limites
// (destructuration, rest, générateurs, classes, import/export de types).
// Si une version de Babel cessait de les garantir, la gate le saurait ici.

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parse } from "@babel/parser";

const REPO = fileURLToPath(new URL("../..", import.meta.url));

function parserPlugins(filename: string): string[] {
  const plugins = ["decorators-legacy"];
  if (/\.[cm]?tsx?$/.test(filename)) plugins.push("typescript");
  if (/\.(?:js|jsx|mjs|cjs|tsx)$/.test(filename)) plugins.push("jsx");
  return plugins;
}

const FUNCTION_LIKE = /^(?:Function|ArrowFunction|ObjectMethod|Class(?:Private)?Method)/;

/** Vérifie les champs lus sans repli par le modèle runtime. */
function assertNodeInvariants(node: unknown, filename: string, seen: Set<unknown>): void {
  if (!node || typeof node !== "object") return;
  if (seen.has(node)) return;
  seen.add(node);
  const item = node as Record<string, unknown>;
  const type = item.type;
  if (typeof type === "string") {
    if (FUNCTION_LIKE.test(type)) {
      assert.ok(Array.isArray(item.params), `${filename}: ${type}.params`);
      if (item.generator === true) {
        const body = item.body as Record<string, unknown> | undefined;
        assert.equal(body?.type, "BlockStatement", `${filename}: générateur sans corps de bloc`);
      }
    }
    if (type === "ObjectPattern") {
      assert.ok(Array.isArray(item.properties), `${filename}: ObjectPattern.properties`);
    }
    if (type === "ArrayPattern") {
      assert.ok(Array.isArray(item.elements), `${filename}: ArrayPattern.elements`);
    }
    // `ExportAllDeclaration` fait exception : Babel ne lui donne pas de
    // `specifiers`. Le modèle runtime le traite donc séparément.
    if (type === "ImportDeclaration" || type === "ExportNamedDeclaration") {
      assert.ok(Array.isArray(item.specifiers), `${filename}: ${type}.specifiers`);
    }
    if (type === "ExportAllDeclaration") {
      assert.equal(item.specifiers, undefined, `${filename}: ExportAllDeclaration.specifiers`);
    }
    if (type === "BlockStatement") {
      assert.ok(Array.isArray(item.body), `${filename}: BlockStatement.body`);
      assert.ok(Array.isArray(item.directives), `${filename}: BlockStatement.directives`);
    }
    if (/^(?:Class)(?:Property|PrivateProperty|AccessorProperty)$/.test(type)) {
      assert.ok(item.key, `${filename}: ${type}.key`);
    }
  }
  for (const [key, value] of Object.entries(item)) {
    if (["loc", "start", "end", "extra", "leadingComments", "innerComments",
         "trailingComments", "tokens", "comments"].includes(key)) continue;
    if (Array.isArray(value)) for (const child of value) assertNodeInvariants(child, filename, seen);
    else assertNodeInvariants(value, filename, seen);
  }
}

function checkSource(source: string, filename: string): void {
  const ast = parse(source, {
    sourceType: "unambiguous",
    plugins: parserPlugins(filename) as never,
    tokens: true,
    errorRecovery: false,
    ranges: true,
  });
  assert.ok(ast.program, `${filename}: File.program`);
  assert.ok(Array.isArray(ast.tokens), `${filename}: File.tokens`);
  assert.ok(Array.isArray(ast.comments), `${filename}: File.comments`);
  assertNodeInvariants(ast.program, filename, new Set());
}

test("le corpus mesuré par la gate respecte les invariants d'AST du dénominateur", () => {
  const tracked = execFileSync("git", ["ls-files", "-z", "src", "scripts", "deploy", "vite.config.ts"], {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  }).split("\0").filter(Boolean);
  const sources = tracked.filter((path) => /\.[cm]?[jt]sx?$/.test(path) && !/\.d\.[cm]?ts$/.test(path));
  assert.ok(sources.length > 200, `corpus trop petit: ${sources.length}`);
  for (const path of sources) {
    checkSource(readFileSync(resolve(REPO, path), "utf8"), path);
  }
});

test("les formes limites gardent les mêmes invariants", () => {
  const cases: Array<[string, string]> = [
    ["destructuration", "function f({ a, ...r }, [b, , c] = [], ...rest) { return [a, r, b, c, rest]; }"],
    ["generateur", "function* g() { yield 1; }\nasync function* h() { yield 2; }"],
    ["classe", "class C { #x = 1; static y; z; m() {} get p() { return 1; } }"],
    ["imports", "import a from 'x';\nimport type { T } from 'y';\nimport 'z';\nexport * from 'w';\nexport type { T };\nexport { a };"],
    ["parametre-proprietes", "class D { constructor(private readonly a: number, public b = 1) {} }"],
    ["jsx", "const E = () => <div id=\"x\">{null}<span />texte</div>;"],
    ["vide", ""],
  ];
  for (const [name, source] of cases) {
    checkSource(source, name === "jsx" ? `${name}.tsx` : `${name}.ts`);
  }
});
