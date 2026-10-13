// PR-MEM-V2 — Schéma mass-indexed RAG (v0.85.0).
//
// V2 cohabite avec V1 (memory_items) — aucune migration de données.
// Tables : memory_v2_chunks (texte + métadonnées) + FTS5 virtual.
// Toutes les écritures passent par les helpers exportés ici.
//
// Garde-fous :
//   - jamais d'INSERT pour un chemin matchant la blocklist (cf. indexer.ts)
//   - source_path normalisé relatif au repo root
//   - chunk_idx unique par (source_path, source_rev) → upsert idempotent

import { db } from "../db.ts";

export type ChunkSource =
  | "code"          // src/**/*.{ts,tsx,py,sh,yaml}
  | "doc"           // docs/**/*.md, README, AGENTS, constitution
  | "git"           // commit (hash + message + body)
  | "classroom"     // classroom/reports/*.md
  | "conversation"  // messages.content (chunk par message `done` non vide)
  | "cdc";          // CDC_BOBY.md — priorité absolue

export interface MemoryV2Chunk {
  project_id?: string | null;
  conversation_id?: string | null;
  id: string;
  source: ChunkSource;
  source_path: string;        // rel path or "git:<hash>" or "conv:<id>:<msg_id>"
  source_rev: string | null;  // git sha, mtime ms, or null
  chunk_idx: number;          // 0-based within source
  title: string;              // first line / commit subject / heading
  content: string;            // raw chunk text
  byte_offset: number;        // start offset in original
  byte_length: number;
  priority_boost: number;     // additive to BM25 score (CDC = +1.0)
  indexed_at: string;         // ISO
  source_ts: string | null;   // file mtime ISO or commit date
}

db.exec(`
  CREATE TABLE IF NOT EXISTS memory_v2_chunks (
    id              TEXT PRIMARY KEY,
    source          TEXT NOT NULL,
    source_path     TEXT NOT NULL,
    source_rev      TEXT,
    chunk_idx       INTEGER NOT NULL DEFAULT 0,
    title           TEXT NOT NULL DEFAULT '',
    content         TEXT NOT NULL,
    byte_offset     INTEGER NOT NULL DEFAULT 0,
    byte_length     INTEGER NOT NULL DEFAULT 0,
    priority_boost  REAL NOT NULL DEFAULT 0.0,
    indexed_at      TEXT NOT NULL,
    source_ts       TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_v2_chunks_path
    ON memory_v2_chunks(source_path, chunk_idx);
  CREATE INDEX IF NOT EXISTS idx_v2_chunks_source
    ON memory_v2_chunks(source, indexed_at DESC);
  CREATE INDEX IF NOT EXISTS idx_v2_chunks_source_ts
    ON memory_v2_chunks(source_ts DESC);
  CREATE INDEX IF NOT EXISTS idx_v2_chunks_priority
    ON memory_v2_chunks(priority_boost DESC, source_ts DESC);
`);

// Legacy chunks remain on disk, but are excluded from scoped injection until reindexed.
const columns = db.prepare("PRAGMA table_info(memory_v2_chunks)").all() as Array<{ name: string }>;
for (const name of ["project_id", "conversation_id"]) {
  if (!columns.some(c => c.name === name)) db.exec(`ALTER TABLE memory_v2_chunks ADD COLUMN ${name} TEXT`);
}
db.exec("CREATE INDEX IF NOT EXISTS idx_v2_chunks_scope ON memory_v2_chunks(project_id, conversation_id)");

// upsert dédupliquant par (source_path, chunk_idx) — drop chunks orphelins
// (source disparue) via removeChunksForPath avant ré-indexation.

let v2FtsAvailable = false;
try {
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS memory_v2_chunks_fts USING fts5(
      title, content, source UNINDEXED, source_path UNINDEXED,
      content='memory_v2_chunks', content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2'
    );
    CREATE TRIGGER IF NOT EXISTS memory_v2_chunks_ai AFTER INSERT ON memory_v2_chunks BEGIN
      INSERT INTO memory_v2_chunks_fts(rowid, title, content, source, source_path)
        VALUES (new.rowid, new.title, new.content, new.source, new.source_path);
    END;
    CREATE TRIGGER IF NOT EXISTS memory_v2_chunks_ad AFTER DELETE ON memory_v2_chunks BEGIN
      INSERT INTO memory_v2_chunks_fts(memory_v2_chunks_fts, rowid, title, content, source, source_path)
        VALUES ('delete', old.rowid, old.title, old.content, old.source, old.source_path);
    END;
    CREATE TRIGGER IF NOT EXISTS memory_v2_chunks_au AFTER UPDATE ON memory_v2_chunks BEGIN
      INSERT INTO memory_v2_chunks_fts(memory_v2_chunks_fts, rowid, title, content, source, source_path)
        VALUES ('delete', old.rowid, old.title, old.content, old.source, old.source_path);
      INSERT INTO memory_v2_chunks_fts(rowid, title, content, source, source_path)
        VALUES (new.rowid, new.title, new.content, new.source, new.source_path);
    END;
  `);
  v2FtsAvailable = true;
} catch {
  v2FtsAvailable = false;
}

export function isV2FtsAvailable(): boolean {
  return v2FtsAvailable;
}

const insertChunkStmt = db.prepare(`
  INSERT INTO memory_v2_chunks
    (id, source, source_path, source_rev, chunk_idx, title, content,
     byte_offset, byte_length, priority_boost, indexed_at, source_ts, project_id, conversation_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const deleteForPathStmt = db.prepare(
  `DELETE FROM memory_v2_chunks WHERE source_path = ?`,
);

const countAllStmt = db.prepare(`SELECT COUNT(*) AS n FROM memory_v2_chunks`);
const countBySourceStmt = db.prepare(
  `SELECT source, COUNT(*) AS n FROM memory_v2_chunks GROUP BY source ORDER BY n DESC`,
);
const lastIndexedStmt = db.prepare(
  `SELECT MAX(indexed_at) AS last FROM memory_v2_chunks`,
);

export interface InsertChunkInput {
  project_id?: string | null;
  conversation_id?: string | null;
  id: string;
  source: ChunkSource;
  source_path: string;
  source_rev?: string | null;
  chunk_idx: number;
  title: string;
  content: string;
  byte_offset?: number;
  byte_length?: number;
  priority_boost?: number;
  source_ts?: string | null;
}

export function insertChunk(c: InsertChunkInput): void {
  const now = new Date().toISOString();
  insertChunkStmt.run(
    c.id,
    c.source,
    c.source_path,
    c.source_rev ?? null,
    c.chunk_idx,
    c.title,
    c.content,
    c.byte_offset ?? 0,
    c.byte_length ?? c.content.length,
    c.priority_boost ?? 0,
    now,
    c.source_ts ?? null,
    c.project_id ?? null,
    c.conversation_id ?? null,
  );
}

export function removeChunksForPath(path: string): number {
  const r = deleteForPathStmt.run(path);
  return Number(r.changes);
}

export function countChunks(): number {
  const r = countAllStmt.get() as { n: number } | undefined;
  return r ? Number(r.n) : 0;
}

export function countChunksBySource(): { source: string; n: number }[] {
  const rows = countBySourceStmt.all() as { source: string; n: number }[];
  return rows.map((r) => ({ source: String(r.source), n: Number(r.n) }));
}

export function lastIndexedAt(): string | null {
  const r = lastIndexedStmt.get() as { last: string | null } | undefined;
  return r?.last ?? null;
}

const allChunksStmt = db.prepare(
  `SELECT id, source, source_path, source_rev, chunk_idx, title, content,
          byte_offset, byte_length, priority_boost, indexed_at, source_ts
   FROM memory_v2_chunks
   ORDER BY indexed_at DESC
   LIMIT ? OFFSET ?`,
);

export function listChunks(limit = 50, offset = 0): MemoryV2Chunk[] {
  const rows = allChunksStmt.all(limit, offset) as unknown as MemoryV2Chunk[];
  return rows.map((r) => ({
    ...r,
    chunk_idx: Number(r.chunk_idx),
    byte_offset: Number(r.byte_offset),
    byte_length: Number(r.byte_length),
    priority_boost: Number(r.priority_boost),
  }));
}

const filterBySourceStmt = db.prepare(
  `SELECT id, source, source_path, source_rev, chunk_idx, title, content,
          byte_offset, byte_length, priority_boost, indexed_at, source_ts
   FROM memory_v2_chunks
   WHERE source = ?
   ORDER BY indexed_at DESC
   LIMIT ? OFFSET ?`,
);

export function listChunksBySource(source: string, limit = 50, offset = 0): MemoryV2Chunk[] {
  const rows = filterBySourceStmt.all(source, limit, offset) as unknown as MemoryV2Chunk[];
  return rows.map((r) => ({
    ...r,
    chunk_idx: Number(r.chunk_idx),
    byte_offset: Number(r.byte_offset),
    byte_length: Number(r.byte_length),
    priority_boost: Number(r.priority_boost),
  }));
}

const timelineStmt = db.prepare(
  `SELECT id, source, source_path, source_rev, chunk_idx, title, content,
          byte_offset, byte_length, priority_boost, indexed_at, source_ts
   FROM memory_v2_chunks
   WHERE source_ts IS NOT NULL
   ORDER BY source_ts DESC
   LIMIT ?`,
);

export function timelineChunks(limit = 50): MemoryV2Chunk[] {
  const rows = timelineStmt.all(limit) as unknown as MemoryV2Chunk[];
  return rows.map((r) => ({
    ...r,
    chunk_idx: Number(r.chunk_idx),
    byte_offset: Number(r.byte_offset),
    byte_length: Number(r.byte_length),
    priority_boost: Number(r.priority_boost),
  }));
}

const getChunkStmt = db.prepare(
  `SELECT id, source, source_path, source_rev, chunk_idx, title, content,
          byte_offset, byte_length, priority_boost, indexed_at, source_ts
   FROM memory_v2_chunks WHERE id = ?`,
);

export function getChunk(id: string): MemoryV2Chunk | null {
  const row = getChunkStmt.get(id) as unknown as MemoryV2Chunk | undefined;
  if (!row) return null;
  return {
    ...row,
    chunk_idx: Number(row.chunk_idx),
    byte_offset: Number(row.byte_offset),
    byte_length: Number(row.byte_length),
    priority_boost: Number(row.priority_boost),
  };
}

const purgeAllStmt = db.prepare(`DELETE FROM memory_v2_chunks`);

export function purgeAllChunks(): number {
  const r = purgeAllStmt.run();
  return Number(r.changes);
}
