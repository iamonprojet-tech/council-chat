import { Fragment, createElement } from "react";
import type { ReactNode } from "react";
import type { HighlightResult } from "highlight.js";

type TokenNode = string | {
  children: TokenNode[];
  scope?: string;
};

type TokenEmitter = {
  rootNode?: TokenNode;
};

const SAFE_SCOPE = /^[A-Za-z0-9_-]+(?:(?:\.|:)[A-Za-z0-9_-]+)*$/;
const MAX_SCOPE_LENGTH = 160;
const MAX_TOKEN_DEPTH = 64;
const MAX_TOKEN_NODES = 250_000;

function scopeClassName(scope: string): string | null {
  if (scope.length === 0 || scope.length > MAX_SCOPE_LENGTH || !SAFE_SCOPE.test(scope)) return null;
  if (scope.startsWith("language:")) return `language-${scope.slice("language:".length)}`;
  const [head, ...rest] = scope.split(".");
  return [`hljs-${head}`, ...rest.map((part, index) => `${part}${"_".repeat(index + 1)}`)].join(" ");
}

/**
 * Rend l'arbre de tokens brut de highlight.js avec React. Les chaînes restent
 * des nœuds texte (donc React les échappe) et seuls des <span class="…">
 * validés sont créés. Si l'API privée de highlight.js change ou si l'arbre ne
 * reconstitue pas exactement la source, le rendu retombe sur le texte brut.
 */
export function renderSafeHighlight(result: HighlightResult, source: string): ReactNode {
  try {
    const root = (result._emitter as unknown as TokenEmitter).rootNode;
    if (!root || typeof root !== "object" || !Array.isArray(root.children)) return source;

    const seen = new Set<object>();
    const text: string[] = [];
    let nodeCount = 0;

    const visit = (node: TokenNode, path: string, depth: number): ReactNode | null => {
      nodeCount += 1;
      if (nodeCount > MAX_TOKEN_NODES || depth > MAX_TOKEN_DEPTH) throw new Error("highlight tree too large");
      if (typeof node === "string") {
        text.push(node);
        return node;
      }
      if (!node || typeof node !== "object" || seen.has(node) || !Array.isArray(node.children)) {
        throw new Error("invalid highlight tree");
      }
      seen.add(node);
      if (node.scope !== undefined && typeof node.scope !== "string") throw new Error("invalid highlight scope");

      const children = node.children.map((child, index) => visit(child, `${path}.${index}`, depth + 1));
      if (children.some((child) => child === null)) throw new Error("invalid highlight child");
      if (node.scope === undefined) return createElement(Fragment, { key: path }, ...children);

      const className = scopeClassName(node.scope);
      if (!className) throw new Error("unsafe highlight scope");
      return createElement("span", { className, key: path }, ...children);
    };

    const rendered = root.children.map((node, index) => visit(node, `h${index}`, 1));
    if (text.join("") !== source) return source;
    return rendered;
  } catch {
    return source;
  }
}
