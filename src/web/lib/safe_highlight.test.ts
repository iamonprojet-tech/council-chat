import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import hljs from "highlight.js/lib/core";
import javascript from "highlight.js/lib/languages/javascript";
import type { HighlightResult } from "highlight.js";
import { renderSafeHighlight } from "./safe_highlight.ts";

hljs.registerLanguage("javascript", javascript);

function renderCode(node: ReturnType<typeof renderSafeHighlight>): string {
  return renderToStaticMarkup(createElement("code", null, node));
}

test("renderSafeHighlight conserve la coloration sans interpréter le code comme du HTML", () => {
  const source = 'const payload = "<img src=x onerror=alert(1)>";';
  const result = hljs.highlight(source, { language: "javascript" });
  const html = renderCode(renderSafeHighlight(result, source));

  assert.match(html, /class="hljs-keyword"/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<img\b/);
});

test("renderSafeHighlight retombe sur le texte React si l'arbre ne correspond pas à la source", () => {
  const forged = {
    _emitter: { rootNode: { children: ["different"] } },
  } as unknown as HighlightResult;
  const html = renderCode(renderSafeHighlight(forged, "<script>alert(1)</script>"));

  assert.equal(html, "<code>&lt;script&gt;alert(1)&lt;/script&gt;</code>");
});

test("renderSafeHighlight refuse les classes et graphes de tokens non fiables", () => {
  const unsafeScope = {
    _emitter: { rootNode: { children: [{ scope: 'x\" onmouseover=\"alert(1)', children: ["safe"] }] } },
  } as unknown as HighlightResult;
  assert.equal(renderCode(renderSafeHighlight(unsafeScope, "safe")), "<code>safe</code>");

  const cyclic: { children: unknown[] } = { children: [] };
  cyclic.children.push(cyclic);
  const cyclicResult = { _emitter: { rootNode: cyclic } } as unknown as HighlightResult;
  assert.equal(renderCode(renderSafeHighlight(cyclicResult, "fallback")), "<code>fallback</code>");
});
