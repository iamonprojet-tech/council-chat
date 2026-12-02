// PR-MEM-V2 — Retrieval hybride : FTS5 BM25 + recency boost + priority boost.
//
// Score final = -bm25(fts5) + recency_boost + priority_boost
//   (FTS5 retourne bm25() négatif, plus c'est petit, mieux c'est ; on inverse)
//
//   recency_boost = max(0, 1 - days_since_source_ts / 30) * 0.5
//   priority_boost = chunk.priority_boost (0..1, CDC = 1.0)
//
// FTS5 query : on tokenise la query user, ajoute préfixe '*' à chaque token
// non-stopword, on encadre par OR pour rester permissif.
//
// Fallback : si FTS5 absent → LIKE basé (slow path mais marche).

import { db } from "../db.ts";
import { isV2FtsAvailable, type MemoryV2Chunk } from "./schema.ts";

export interface SearchResult extends MemoryV2Chunk {
  score: number;
  bm25: number;
  recency: number;
}

export interface MemoryScope {
  projectId?: string | null;
  conversationId?: string | null;
  /** Explicit opt-in for global code/docs, never for foreign conversations. */
  includeGlobal?: boolean;
}

/** Apply scope before LIMIT, and recheck the live parent to reject stale indexes. */
function scopeFilter(scope: MemoryScope | undefined): { sql: string; params: string[] } {
  if (scope === undefined) return { sql: "1=1", params: [] }; // explicit owner-only index inspection
  const clauses: string[] = [];
  const params: string[] = [];
  if (scope.conversationId) {
    clauses.push("(c.source='conversation' AND c.conversation_id=? AND EXISTS (SELECT 1 FROM conversations live WHERE live.id=c.conversation_id))");
    params.push(scope.conversationId);
  }
  if (scope.projectId) {
    clauses.push("(c.project_id=? AND (c.source!='conversation' OR EXISTS (SELECT 1 FROM conversations live WHERE live.id=c.conversation_id AND live.project_id=c.project_id)))");
    params.push(scope.projectId);
  }
  if (scope.includeGlobal === true) clauses.push("(c.source!='conversation' AND c.project_id IS NULL AND c.conversation_id IS NULL)");
  return { sql: clauses.length ? `(${clauses.join(" OR ")})` : "0=1", params };
}

export interface SearchOpts {
  scope?: MemoryScope;
  /** Owner index inspection only; an explicit scope remains restrictive. */
  unscoped?: boolean;
  /** Top-K (default 10). */
  k?: number;
  /** Filtre par source (optional). */
  source?: string;
  /** Days half-life pour recency boost. */
  recencyDays?: number;
}

const STOPWORDS = new Set([
  "a", "an", "the", "and", "or", "of", "in", "to", "for", "is", "are",
  "le", "la", "les", "un", "une", "de", "du", "des", "et", "ou", "à",
  "ce", "ces", "il", "elle", "que", "qui", "quoi", "où", "comment",
]);

function foldDiacritics(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

// Le moteur de secours lit aussi les extraits indexés avant cette version.
db.function("memory_v2_fold", { deterministic: true }, value => typeof value === "string" ? foldDiacritics(value) : "");
const TOKEN_RE = /[\p{L}\p{N}_-]{2,}/gu;

function tokenize(q: string): string[] {
  const matches = foldDiacritics(q).match(TOKEN_RE) ?? [];
  return matches.filter((t) => !STOPWORDS.has(t));
}

function buildFtsQuery(q: string): string {
  const toks = tokenize(q);
  if (toks.length === 0) return "";
  // On échappe les guillemets et on ajoute préfixe match
  const parts = toks.slice(0, 12).map((t) => {
    const safe = t.replace(/"/g, "");
    return `"${safe}"*`;
  });
  // OR = permissif. FTS5 score (bm25) pondère naturellement.
  return parts.join(" OR ");
}

function recencyBoost(sourceTs: string | null, halfLifeDays: number): number {
  if (!sourceTs) return 0;
  const t = Date.parse(sourceTs);
  if (!Number.isFinite(t)) return 0;
  const days = (Date.now() - t) / (24 * 3600 * 1000);
  if (days <= 0) return 0.5;
  const decay = Math.max(0, 1 - days / halfLifeDays);
  return decay * 0.5;
}

export function searchV2(query: string, opts: SearchOpts = {}): SearchResult[] {
  const k = Math.max(1, Math.min(opts.k ?? 10, 50));
  const recencyDays = opts.recencyDays ?? 30;
  const scope = opts.scope ?? (opts.unscoped === true ? undefined : {});

  if (!query.trim()) {
    // Retourne les top-K par priority_boost + recency (mode "what's hot")
    return topByPriority(k, recencyDays, opts.source, scope);
  }

  if (isV2FtsAvailable()) {
    return searchFts(query, k, recencyDays, opts.source, scope);
  }
  return searchLike(query, k, recencyDays, opts.source, scope);
}

function searchFts(
  query: string,
  k: number,
  recencyDays: number,
  source?: string,
  scope?: MemoryScope,
): SearchResult[] {
  const fts = buildFtsQuery(query);
  if (!fts) return topByPriority(k, recencyDays, source, scope);

  // FTS5 bm25() : plus petit = mieux. On prend les 4*K candidats pour rerank.
  const candLimit = k * 4;
  const filter = scopeFilter(scope);
  const sql = `SELECT c.*, bm25(memory_v2_chunks_fts) AS bm
       FROM memory_v2_chunks_fts
       JOIN memory_v2_chunks c ON c.rowid = memory_v2_chunks_fts.rowid
       WHERE memory_v2_chunks_fts MATCH ? ${source ? "AND c.source = ?" : ""} AND ${filter.sql}
       ORDER BY bm LIMIT ?`;
  let rows: Array<MemoryV2Chunk & { bm: number }>;
  try {
    rows = db.prepare(sql).all(fts, ...(source ? [source] : []), ...filter.params, candLimit) as unknown as typeof rows;
  } catch {
    return searchLike(query, k, recencyDays, source, scope);
  }

  // Normalisation min-max du BM25 sur l'ensemble des candidats (audit P3) :
  // avant, le BM25 brut (magnitude 5-20+) écrasait recency (0-0.5) et
  // priority_boost (0-1, CDC=1.0) → les boosts étaient sans effet réel. On
  // ramène le BM25 dans [0,1] pour que les 3 composantes pèsent comparable.
  const rawBms = rows.map((r) => -Number(r.bm)); // inverse : grand = mieux
  const minBm = Math.min(...rawBms);
  const maxBm = Math.max(...rawBms);
  const bmRange = maxBm - minBm;
  const scored: SearchResult[] = rows.map((r, i) => {
    const bm25 = bmRange > 0 ? (rawBms[i]! - minBm) / bmRange : 1; // [0,1]
    const rec = recencyBoost(r.source_ts, recencyDays);
    const score = bm25 + rec + Number(r.priority_boost);
    return {
      ...r,
      chunk_idx: Number(r.chunk_idx),
      byte_offset: Number(r.byte_offset),
      byte_length: Number(r.byte_length),
      priority_boost: Number(r.priority_boost),
      score,
      bm25,
      recency: rec,
    };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, k);
}

function searchLike(
  query: string,
  k: number,
  recencyDays: number,
  source?: string,
  scope?: MemoryScope,
): SearchResult[] {
  const toks = tokenize(query).slice(0, 4);
  if (toks.length === 0) return topByPriority(k, recencyDays, source, scope);
  // LIKE conjonctif sur les 4 premiers tokens
  const whereLike = toks.map(() => `(memory_v2_fold(c.title) LIKE ? OR memory_v2_fold(c.content) LIKE ?)`).join(" AND ");
  const params: unknown[] = [];
  for (const t of toks) {
    params.push(`%${t}%`, `%${t}%`);
  }
  const filter = scopeFilter(scope);
  if (source) params.push(source);
  params.push(...filter.params, k * 4);
  const sql = `SELECT c.* FROM memory_v2_chunks c
               WHERE ${whereLike} ${source ? "AND c.source = ?" : ""} AND ${filter.sql}
               ORDER BY c.indexed_at DESC LIMIT ?`;
  const rows = db.prepare(sql).all(...(params as never[])) as unknown as MemoryV2Chunk[];
  const scored: SearchResult[] = rows.map((r) => {
    const rec = recencyBoost(r.source_ts, recencyDays);
    const score = 0.5 + rec + Number(r.priority_boost);
    return {
      ...r,
      chunk_idx: Number(r.chunk_idx),
      byte_offset: Number(r.byte_offset),
      byte_length: Number(r.byte_length),
      priority_boost: Number(r.priority_boost),
      score,
      bm25: 0.5,
      recency: rec,
    };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, k);
}

function topByPriority(
  k: number,
  recencyDays: number,
  source?: string,
  scope?: MemoryScope,
): SearchResult[] {
  const filter = scopeFilter(scope);
  const sql = `SELECT c.* FROM memory_v2_chunks c
               WHERE ${filter.sql} ${source ? "AND c.source = ?" : ""}
               ORDER BY c.priority_boost DESC, c.source_ts DESC LIMIT ?`;
  const rows = db.prepare(sql).all(...filter.params, ...(source ? [source] : []), k * 2) as unknown as MemoryV2Chunk[];
  const scored: SearchResult[] = rows.map((r) => {
    const rec = recencyBoost(r.source_ts, recencyDays);
    return {
      ...r,
      chunk_idx: Number(r.chunk_idx),
      byte_offset: Number(r.byte_offset),
      byte_length: Number(r.byte_length),
      priority_boost: Number(r.priority_boost),
      score: Number(r.priority_boost) + rec,
      bm25: 0,
      recency: rec,
    };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, k);
}
