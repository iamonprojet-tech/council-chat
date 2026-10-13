// PR-MEM-V2 — Auto-injection RAG dans le system prompt orchestrator.
//
// Politique :
//   - toggle global `boby.memory.v2.enabled` (default true)
//   - budget tokens approximé : 1 token ≈ 4 chars ; cap par défaut 8K tokens
//     (32K chars), max absolu 15K tokens (60K chars) — cf. brief
//   - CDC_BOBY chunks injectés en premier (priority_boost 1.0)
//   - top-K=10 chunks retrieved sur la query (history fallback si pas de query)
//
// Format injecté :
//   <project_memory source="boby" k="10" budget_chars="…">
//   - [chunk:<id8> src=<source> path=<path>] <title>
//     content: <body trimmed>
//   …
//   </project_memory>

import { getMemoryV2Toggle } from "./settings.ts";
import { searchV2, type MemoryScope, type SearchResult } from "./retrieval.ts";

const DEFAULT_K = 10;
const DEFAULT_BUDGET_CHARS = 32_000;       // ~ 8K tokens
const MAX_BUDGET_CHARS = 60_000;            // ~ 15K tokens (brief)
const CHUNK_PREVIEW_CHARS = 1_200;

export interface BuildV2ContextOpts {
  scope?: MemoryScope;
  query: string;
  k?: number;
  budgetChars?: number;
  /** Si true, on n'inclut PAS le préfixe (utile pour debug). */
  bare?: boolean;
}

export interface V2ContextPack {
  text: string;
  chunks: SearchResult[];
  truncated: boolean;
  enabled: boolean;
}

export function buildV2Context(opts: BuildV2ContextOpts): V2ContextPack {
  const enabled = getMemoryV2Toggle();
  if (!enabled) {
    return { text: "", chunks: [], truncated: false, enabled: false };
  }
  const k = Math.max(1, Math.min(opts.k ?? DEFAULT_K, 30));
  const budget = Math.max(
    1_000,
    Math.min(opts.budgetChars ?? DEFAULT_BUDGET_CHARS, MAX_BUDGET_CHARS),
  );
  const all = searchV2(opts.query, { k: k * 2, scope: opts.scope ?? {} }); // marge pour CDC sort

  // CDC d'abord, puis le reste par score
  const cdcs = all.filter((c) => c.source === "cdc");
  const others = all.filter((c) => c.source !== "cdc");
  const ordered = [...cdcs, ...others].slice(0, k);

  const lines: string[] = [];
  if (!opts.bare) {
    lines.push(
      `<project_memory source="boby" k="${k}" budget_chars="${budget}">`,
    );
    lines.push(
      "Mémoire projet auto-indexée (FTS5 BM25 + recency + CDC boost). Cite",
      "[chunk:<id8>] quand tu t'appuies sur un élément. Si une info ici",
      "contredit la demande la plus récente de l'utilisateur, signale-le.",
      "",
    );
  }
  let chars = lines.join("\n").length;
  const included: SearchResult[] = [];
  let truncated = false;

  for (const c of ordered) {
    const body = c.content.length > CHUNK_PREVIEW_CHARS
      ? c.content.slice(0, CHUNK_PREVIEW_CHARS) + "…"
      : c.content;
    const cite = `[chunk:${c.id.slice(0, 8)} src=${c.source} path=${c.source_path}]`;
    const block = `${cite} ${c.title}\n  ${body.replace(/\n+/g, " ").trim()}`;
    if (chars + block.length + 1 > budget) {
      truncated = true;
      break;
    }
    lines.push(block);
    chars += block.length + 1;
    included.push(c);
  }
  if (!opts.bare) {
    if (truncated) {
      lines.push(`(${ordered.length - included.length} chunk(s) tronqué(s) — budget atteint.)`);
    }
    lines.push(`</project_memory>`);
  }
  return {
    text: included.length === 0 ? "" : lines.join("\n"),
    chunks: included,
    truncated,
    enabled: true,
  };
}

/** Préfixe un system prompt avec le V2 memory context si activé.
 *  Si désactivé ou pas de chunks pertinents → renvoie systemPrompt tel quel. */
export function withMemoryV2Prefix(
  systemPrompt: string,
  query: string,
  opts: { k?: number; budgetChars?: number; scope?: MemoryScope } = {},
): string {
  const pack = buildV2Context({ query, ...opts });
  if (pack.text.length === 0) return systemPrompt;
  return `${pack.text}\n\n---\n\n${systemPrompt}`;
}
