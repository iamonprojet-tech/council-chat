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

export interface SearchOpts {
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

const TOKEN_RE = /[a-z0-9_\-]{2,}/gi;

function tokenize(q: string): string[] {
  const matches = q.toLowerCase().match(TOKEN_RE) ?? [];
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

  if (!query.trim()) {
    // Retourne les top-K par priority_boost + recency (mode "what's hot")
    return topByPriority(k, recencyDays, opts.source);
  }

  if (isV2FtsAvailable()) {
    return searchFts(query, k, recencyDays, opts.source);
  }
  return searchLike(query, k, recencyDays, opts.source);
}

function searchFts(
  query: string,
  k: number,
  recencyDays: number,
  source?: string,
): SearchResult[] {
  const fts = buildFtsQuery(query);
  if (!fts) return topByPriority(k, recencyDays, source);

  // FTS5 bm25() : plus petit = mieux. On prend les 4*K candidats pour rerank.
  const candLimit = k * 4;
  const sql = source
    ? `SELECT c.id, c.source, c.source_path, c.source_rev, c.chunk_idx,
              c.title, c.content, c.byte_offset, c.byte_length,
              c.priority_boost, c.indexed_at, c.source_ts,
              bm25(memory_v2_chunks_fts) AS bm
       FROM memory_v2_chunks_fts
       JOIN memory_v2_chunks c ON c.rowid = memory_v2_chunks_fts.rowid
       WHERE memory_v2_chunks_fts MATCH ? AND c.source = ?
       ORDER BY bm LIMIT ?`
    : `SELECT c.id, c.source, c.source_path, c.source_rev, c.chunk_idx,
              c.title, c.content, c.byte_offset, c.byte_length,
              c.priority_boost, c.indexed_at, c.source_ts,
              bm25(memory_v2_chunks_fts) AS bm
       FROM memory_v2_chunks_fts
       JOIN memory_v2_chunks c ON c.rowid = memory_v2_chunks_fts.rowid
       WHERE memory_v2_chunks_fts MATCH ?
       ORDER BY bm LIMIT ?`;

  let rows;
  try {
    rows = source
      ? (db.prepare(sql).all(fts, source, candLimit) as unknown as Array<MemoryV2Chunk & { bm: number }>)
      : (db.prepare(sql).all(fts, candLimit) as unknown as Array<MemoryV2Chunk & { bm: number }>);
  } catch (err) {
    // Si la query FTS5 est invalide (rare), fallback LIKE
    return searchLike(query, k, recencyDays, source);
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
): SearchResult[] {
  const toks = tokenize(query).slice(0, 4);
  if (toks.length === 0) return topByPriority(k, recencyDays, source);
  // LIKE conjonctif sur les 4 premiers tokens
  const whereLike = toks.map(() => `(title LIKE ? OR content LIKE ?)`).join(" AND ");
  const params: unknown[] = [];
  for (const t of toks) {
    params.push(`%${t}%`, `%${t}%`);
  }
  const srcClause = source ? `AND source = ?` : "";
  if (source) params.push(source);
  params.push(k * 4);
  const sql = `SELECT id, source, source_path, source_rev, chunk_idx,
                      title, content, byte_offset, byte_length,
                      priority_boost, indexed_at, source_ts
               FROM memory_v2_chunks
               WHERE ${whereLike} ${srcClause}
               ORDER BY updated_at_or_indexed DESC LIMIT ?`;
  // updated_at_or_indexed: on ne l'a pas — use indexed_at
  const fallback = sql.replace("updated_at_or_indexed", "indexed_at");
  let rows;
  try {
    rows = db.prepare(fallback).all(...(params as never[])) as unknown as MemoryV2Chunk[];
  } catch {
    return topByPriority(k, recencyDays, source);
  }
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
): SearchResult[] {
  const srcClause = source ? `WHERE source = ?` : "";
  const sql = `SELECT id, source, source_path, source_rev, chunk_idx,
                      title, content, byte_offset, byte_length,
                      priority_boost, indexed_at, source_ts
               FROM memory_v2_chunks
               ${srcClause}
               ORDER BY priority_boost DESC, source_ts DESC LIMIT ?`;
  const rows = source
    ? (db.prepare(sql).all(source, k * 2) as unknown as MemoryV2Chunk[])
    : (db.prepare(sql).all(k * 2) as unknown as MemoryV2Chunk[]);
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
